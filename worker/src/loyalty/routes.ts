/* =====================================================================
   EDEN GLOW REWARDS — Worker endpoints, WhatsApp webhook, outbox, cron.
   ---------------------------------------------------------------------
   Owner only (Firebase ID token + admins/{uid}; CORS: ADMIN_ORIGINS),
   all POST:
     /loyalty/status                 what is configured (never values)
     /loyalty/settings               { patch }       service coins, expiry, tiers, referral, WhatsApp
     /loyalty/rewards/save           { id?, reward }
     /loyalty/customers/enroll       { customerId, whatsappOptIn?, consentNote?, referrerId? }
     /loyalty/invoices/process       { invoiceId, linkCustomerId? }   earn coins for a paid bill
     /loyalty/coins/adjust           { customerId, amount, reason, requestId }
     /loyalty/transactions/reverse   { txId, reason }
     /loyalty/redemptions/create     { customerId, rewardId, requestId, note? }
     /loyalty/redemptions/action     { id, action, invoiceId?, note? }
     /loyalty/referrals/reject       { customerId, reason }
     /loyalty/outbox/retry           { id }
     /loyalty/jobs/run               run expiry/reminders/outbox now
     /loyalty/invoices/share         { invoiceId, days }   private customer link (token shown once)
     /loyalty/invoices/share/revoke  { id, reason? }
   Public (site origins only), see invoiceShare.ts:
     POST /bill/view                 { token }
   Meta (signature-checked):
     GET/POST /whatsapp/webhook
   Browsers never send coin amounts that are trusted: every amount is
   computed here from the admin's settings and the stored ledger.
   ===================================================================== */
import { createBudget, type Budget } from '../budget.js';
import { emulatorHosts, LOYALTY_CONFIG, missingConfig, type Env } from '../env.js';
import { errorResponse, HttpError, json, readJson, SECURITY_HEADERS } from '../http.js';
import { bearer, localDiag, requireOwner } from '../auth/ownerAuth.js';
import { createFirestoreRest, FirestoreError } from '../firestore/rest.js';
import { botSession, BotSignInError, loyaltyBot } from '../firestore/botSession.js';
import { importKey } from '../instagram/tokenCrypto.js';
import { K } from '../store/kv.js';
import * as L from './ledger.js';
import { createShare, revokeShare, viewShare } from './invoiceShare.js';
import { RuleError, type RedemptionAction } from './model.js';
import { parseWebhook, sendWhatsApp, sha256Hex, validSignature, webhookConfigured, whatsappConfigured, WhatsAppError } from './whatsapp.js';

export function loyaltyDeps(env: Env, budget: Budget, now?: () => string): L.LoyaltyDeps {
  const fs = createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, emulatorHost: emulatorHosts(env).firestore, fetch: budget.fetch });
  let session: Promise<string> | null = null;
  const bot = () =>
    (session ??= importKey(env.TOKEN_KEY)
      .then((key) => botSession(env, key, budget.fetch, Date.now(), loyaltyBot(env)))
      .then((b) => b.token)
      .catch((e) => {
        session = null;
        throw e;
      }));
  return { fs, bot, now };
}

function requireLoyaltyConfig(env: Env) {
  const missing = missingConfig(env, LOYALTY_CONFIG);
  if (missing.length) throw new HttpError(503, 'not-configured', `Eden Glow Rewards is not configured on the Worker yet (missing: ${missing.join(', ')}).`);
}

/** Turns internal failures into messages the owner can act on (never secrets). */
export function loyaltyError(e: unknown, cors: Record<string, string>): Response {
  if (e instanceof RuleError) return json({ error: { code: e.code, message: e.message, fields: e.fields || null } }, e.status, cors);
  if (e instanceof HttpError) return errorResponse(e, cors);
  if (e instanceof BotSignInError) return errorResponse(new HttpError(503, 'bot-sign-in', 'The Loyalty Bot could not sign in. Check the LOYALTY_BOT_EMAIL / LOYALTY_BOT_PASSWORD Worker secrets.'), cors);
  if (e instanceof FirestoreError && e.isDenied) return errorResponse(new HttpError(503, 'bot-not-authorised', 'The Loyalty Bot is not allowed to write rewards data. Check its loyaltyBots/{uid} record and that the rewards Firestore rules are published.'), cors);
  if (e instanceof FirestoreError && e.isPrecondition) return errorResponse(new HttpError(409, 'conflict', 'This was changed at the same time by another action. Please refresh and try again.'), cors);
  console.error('Rewards request failed', e instanceof Error ? e.name : 'unknown');
  return errorResponse(new HttpError(500, 'internal', 'Something went wrong. Please try again.'), cors);
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export async function loyaltyRoute(request: Request, env: Env, path: string, cors: Record<string, string>): Promise<Response> {
  if (path === '/loyalty/status') {
    // configuration flags only, still owner-only
    const budget = createBudget();
    const fs = createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, emulatorHost: emulatorHosts(env).firestore, fetch: budget.fetch });
    await requireOwner(request, fs, { projectId: env.FIREBASE_PROJECT_ID, emulator: !!emulatorHosts(env).auth, diag: localDiag(request) });
    return json({ botConfigured: !missingConfig(env, LOYALTY_CONFIG).length, whatsappConfigured: whatsappConfigured(env), webhookConfigured: webhookConfigured(env) }, 200, cors);
  }
  requireLoyaltyConfig(env);
  const budget = createBudget();
  const d = loyaltyDeps(env, budget);
  const uid = await requireOwner(request, d.fs, { projectId: env.FIREBASE_PROJECT_ID, emulator: !!emulatorHosts(env).auth, diag: localDiag(request) });
  const actor: L.Actor = { uid, token: bearer(request) };
  const body = await readJson<Record<string, unknown>>(request, path === '/loyalty/settings' ? 128 * 1024 : 16 * 1024);

  switch (path) {
    case '/loyalty/settings':
      return json(await L.saveSettings(d, actor, (body.patch || {}) as Record<string, unknown>), 200, cors);
    case '/loyalty/rewards/save':
      return json(await L.saveReward(d, actor, body.id ? str(body.id) : null, (body.reward || {}) as Record<string, unknown>), 200, cors);
    case '/loyalty/customers/enroll':
      return json(
        await L.enrollCustomer(d, actor, str(body.customerId), {
          whatsappOptIn: typeof body.whatsappOptIn === 'boolean' ? body.whatsappOptIn : undefined,
          consentNote: str(body.consentNote),
          referrerId: body.referrerId ? str(body.referrerId) : null,
        }),
        200,
        cors,
      );
    case '/loyalty/invoices/process':
      return json(await L.processInvoice(d, actor, str(body.invoiceId), body.linkCustomerId ? str(body.linkCustomerId) : null), 200, cors);
    case '/loyalty/coins/adjust':
      return json(await L.adjust(d, actor, str(body.customerId), Number(body.amount), str(body.reason), body.requestId), 200, cors);
    case '/loyalty/transactions/reverse':
      return json(await L.reverse(d, actor, str(body.txId), str(body.reason)), 200, cors);
    case '/loyalty/redemptions/create':
      return json(await L.createRedemption(d, actor, str(body.customerId), str(body.rewardId), body.requestId, str(body.note)), 200, cors);
    case '/loyalty/redemptions/action': {
      const action = str(body.action) as RedemptionAction;
      if (action === 'expire') throw new HttpError(400, 'invalid-argument', 'Holds expire automatically.');
      return json(await L.redemptionAction(d, actor, str(body.id), action, { invoiceId: body.invoiceId ? str(body.invoiceId) : null, note: str(body.note) }), 200, cors);
    }
    case '/loyalty/referrals/reject':
      return json(await L.rejectReferral(d, actor, str(body.customerId), str(body.reason)), 200, cors);
    case '/loyalty/outbox/retry':
      return json(await retryOutbox(d, actor, str(body.id)), 200, cors);
    case '/loyalty/invoices/share':
      return json(await createShare(d, actor, str(body.invoiceId), body.days), 200, cors);
    case '/loyalty/invoices/share/revoke':
      return json(await revokeShare(d, actor, str(body.id), str(body.reason)), 200, cors);
    case '/loyalty/jobs/run': {
      const job = await L.dailyJob(d, 4);
      const outbox = await processOutbox(env, d, budget, 3);
      return json({ job, outbox }, 200, cors);
    }
  }
  throw new HttpError(404, 'not-found', 'Not found.');
}

/* ---------------- outbox delivery ---------------- */
const BACKOFF_MIN = [1, 5, 30, 120, 360];
const MAX_ATTEMPTS = 5;

async function retryOutbox(d: L.LoyaltyDeps, actor: L.Actor, id: string) {
  L.requireId(id, 'message');
  const now = d.now?.() ?? new Date().toISOString();
  return L.runTx(d, async (r) => {
    const doc = await r.get(L.COL.outbox(id));
    if (!doc) throw new HttpError(404, 'not-found', 'Message not found.');
    const st = String(doc.data.status);
    const stuck = st === 'SENDING' && String(doc.data.leaseUntil || '') < now;
    if (st !== 'FAILED' && !stuck) throw new HttpError(409, 'bad-state', 'Only a failed message can be retried.');
    return {
      writes: [
        { path: L.COL.outbox(id), data: { status: 'PENDING', nextAttemptAt: now, attempts: 0, leaseUntil: null }, mask: ['status', 'nextAttemptAt', 'attempts', 'leaseUntil'], mustExist: true },
        { path: L.COL.audit(`au_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`), data: { action: 'whatsapp.retry', actorUid: actor.uid, target: id, reason: '', summary: {}, at: now }, mustNotExist: true },
      ],
      result: { ok: true },
    };
  });
}

/** Sends up to `max` due WhatsApp messages. Failures never touch balances: the message is just retried later or marked FAILED. */
export async function processOutbox(env: Env, d: L.LoyaltyDeps, budget: Budget, max = 5) {
  const now = d.now?.() ?? new Date().toISOString();
  const token = await d.bot();
  const settings = await L.readSettings({ get: (p) => d.fs.get(p, token) });
  const due = await d.fs.query({ collection: 'loyaltyOutbox', where: [['status', 'PENDING'], ['nextAttemptAt', 'LESS_THAN_OR_EQUAL', now]], orderBy: [['nextAttemptAt', 'ASCENDING']], limit: max }, token);
  const out = { sent: 0, failed: 0, skipped: 0, waiting: 0 };
  for (const m of due) {
    const tooOld = Date.parse(now) - Date.parse(String(m.data.createdAt)) > 48 * 3600e3;
    const skip = !settings.whatsapp.enabled ? 'WhatsApp is switched off' : tooOld ? 'Not sent within 48 hours' : null;
    if (skip) {
      await d.fs.commit([{ path: L.COL.outbox(m.id), data: { status: 'SKIPPED', skipReason: skip, statusAt: now }, mask: ['status', 'skipReason', 'statusAt'], mustExist: true }], token);
      out.skipped += 1;
      continue;
    }
    if (!whatsappConfigured(env)) {
      out.waiting += 1;
      continue;
    }
    if (budget.remaining() < 4) break;
    // claim it (so two cron runs never send the same message)
    const claimed = await L.runTx(d, async (r) => {
      const cur = await r.get(L.COL.outbox(m.id));
      if (!cur || cur.data.status !== 'PENDING') return { writes: [], result: null };
      const attempts = Number(cur.data.attempts || 0) + 1;
      return {
        writes: [{ path: L.COL.outbox(m.id), data: { status: 'SENDING', attempts, leaseUntil: new Date(Date.parse(now) + 120e3).toISOString() }, mask: ['status', 'attempts', 'leaseUntil'], mustExist: true }],
        result: { ...(cur.data as unknown as L.OutboxDoc), attempts },
      };
    }).catch(() => null);
    if (!claimed) continue;
    try {
      const wamid = await sendWhatsApp(env, budget.fetch, {
        to: String(claimed.phone),
        kind: claimed.kind,
        template: claimed.template || undefined,
        language: claimed.language || undefined,
        params: claimed.params,
        text: claimed.text || undefined,
      });
      await d.fs.commit([{ path: L.COL.outbox(m.id), data: { status: 'SENT', providerMessageId: wamid, sentAt: now, statusAt: now, lastError: null, leaseUntil: null }, mask: ['status', 'providerMessageId', 'sentAt', 'statusAt', 'lastError', 'leaseUntil'], mustExist: true }], token);
      out.sent += 1;
    } catch (e) {
      const retry = e instanceof WhatsAppError ? e.retryable : true;
      const message = e instanceof Error ? e.message.slice(0, 300) : 'Send failed';
      const again = retry && claimed.attempts < MAX_ATTEMPTS;
      const next = new Date(Date.parse(now) + BACKOFF_MIN[Math.min(claimed.attempts, BACKOFF_MIN.length) - 1] * 60e3).toISOString();
      await d.fs
        .commit([{ path: L.COL.outbox(m.id), data: { status: again ? 'PENDING' : 'FAILED', lastError: message, nextAttemptAt: again ? next : now, statusAt: now, leaseUntil: null }, mask: ['status', 'lastError', 'nextAttemptAt', 'statusAt', 'leaseUntil'], mustExist: true }], token)
        .catch(() => null);
      out.failed += 1;
    }
  }
  return out;
}

/* ---------------- WhatsApp webhook ---------------- */
export async function whatsappWebhook(request: Request, env: Env): Promise<Response> {
  const text = (status: number, body: string) => new Response(body, { status, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (!webhookConfigured(env)) return text(503, 'Not configured');
  if (request.method === 'GET') {
    // Meta's one-time subscription check
    const u = new URL(request.url);
    const token = u.searchParams.get('hub.verify_token') || '';
    const ok = u.searchParams.get('hub.mode') === 'subscribe' && token.length === env.WHATSAPP_VERIFY_TOKEN!.length && (await sha256Hex(token)) === (await sha256Hex(env.WHATSAPP_VERIFY_TOKEN!));
    return ok ? text(200, (u.searchParams.get('hub.challenge') || '').slice(0, 100)) : text(403, 'Forbidden');
  }
  if (request.method !== 'POST') return text(405, 'Method not allowed');
  const raw = await request.text();
  if (raw.length > 256 * 1024) return text(413, 'Too large');
  if (!(await validSignature(raw, request.headers.get('X-Hub-Signature-256'), env.WHATSAPP_APP_SECRET!))) return text(401, 'Invalid signature');
  if (missingConfig(env, LOYALTY_CONFIG).length) return text(200, 'OK');
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return text(400, 'Bad request');
  }
  const { messages, statuses } = parseWebhook(payload);
  const budget = createBudget();
  const d = loyaltyDeps(env, budget);
  // a failure here makes Meta retry the webhook; handled messages are recognised by their reply record
  let failed = false;
  for (const s of statuses) await L.applyStatus(d, s).catch(() => (failed = true));
  for (const m of messages) {
    const key = (await sha256Hex(m.id)).slice(0, 32);
    await L.handleInbound(d, m, key).catch((e) => {
      console.error('WhatsApp message failed', e instanceof Error ? e.name : 'unknown');
      failed = true;
    });
  }
  // send replies straight away (within the same request budget)
  if (messages.length) await processOutbox(env, d, budget, 3).catch(() => null);
  return text(failed ? 500 : 200, failed ? 'Retry' : 'OK');
}

/* ---------------- cron ---------------- */
const istDay = (now: number) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);

export async function loyaltyCron(env: Env, now = Date.now()): Promise<unknown> {
  if (missingConfig(env, LOYALTY_CONFIG).length) return { skipped: 'not-configured' };
  const budget = createBudget();
  const d = loyaltyDeps(env, budget);
  const result: Record<string, unknown> = {};
  const marker = K.loyaltyDaily(istDay(now));
  if (!(await env.IG_KV.get(marker))) {
    const job = await L.dailyJob(d, 4).catch((e) => ({ error: e instanceof Error ? e.name : 'unknown', done: false }));
    result.job = job;
    if ((job as { done?: boolean }).done) await env.IG_KV.put(marker, '1', { expirationTtl: 3 * 86400 });
  }
  result.outbox = await processOutbox(env, d, budget, 5).catch((e) => ({ error: e instanceof Error ? e.name : 'unknown' }));
  return result;
}

/* ---------------- public: a customer's private invoice link ---------------- */
export async function billRoute(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  try {
    if (missingConfig(env, LOYALTY_CONFIG).length) throw new HttpError(503, 'unavailable', 'Invoices cannot be shown right now. Please try again later.');
    const body = await readJson<{ token?: unknown }>(request, 1024);
    const d = loyaltyDeps(env, createBudget());
    return json(await viewShare(d, body.token), 200, { ...cors, 'X-Robots-Tag': 'noindex, nofollow' });
  } catch (e) {
    // customers only ever see a short, generic message (never configuration details)
    if (e instanceof HttpError && e.status < 500) return errorResponse(e, cors);
    if (!(e instanceof HttpError)) console.error('Invoice link failed', e instanceof Error ? e.name : 'unknown');
    return errorResponse(new HttpError(503, 'unavailable', 'Invoices cannot be shown right now. Please try again later.'), cors);
  }
}

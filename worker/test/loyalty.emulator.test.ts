import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { createBudget } from '../src/budget.ts';
import type { Env } from '../src/env.ts';
import { handle } from '../src/index.ts';
import { createFirestoreRest } from '../src/firestore/rest.ts';
import { loyaltyCron, loyaltyDeps } from '../src/loyalty/routes.ts';
import * as L from '../src/loyalty/ledger.ts';
import { addMonths } from '../src/loyalty/model.ts';
import { createShare, shareIdFor } from '../src/loyalty/invoiceShare.ts';
import { memoryKV, TEST_KEY_B64 } from './helpers.ts';

/* Eden Glow Rewards end to end: the Worker's routes and ledger against the Auth + Firestore
   EMULATORS with the REAL firestore.rules, as the owner (admin token) and the Loyalty Bot.
   WhatsApp is a fake graph.facebook.com: no real message can be sent. Never touches production. */
const PROJECT = 'demo-eden-glow';
const AUTH = '127.0.0.1:9099';
const FS = '127.0.0.1:8080';
const RUN = Date.now().toString(36);
const email = (who: string) => `loyalty-${who}-${RUN}@example.com`;
const APP_SECRET = 'test-app-secret';
let rules: RulesTestEnvironment;
const users: Record<string, { uid: string; token: string }> = {};

async function authUser(mail: string): Promise<{ uid: string; token: string }> {
  const url = (op: string) => `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:${op}?key=demo-key`;
  const body = JSON.stringify({ email: mail, password: 'emulator-only-password', returnSecureToken: true });
  let r = await fetch(url('signUp'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  if (!r.ok) r = await fetch(url('signInWithPassword'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  const j = (await r.json()) as { localId: string; idToken: string };
  return { uid: j.localId, token: j.idToken };
}

const kvm = memoryKV();
const env: Env = {
  IG_KV: kvm.kv, FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'demo-key', INSTAGRAM_APP_ID: '', INSTAGRAM_REDIRECT_URI: '', ADMIN_ORIGINS: 'http://localhost:5173',
  INSTAGRAM_APP_SECRET: '', TOKEN_KEY: TEST_KEY_B64, SYNC_BOT_EMAIL: '', SYNC_BOT_PASSWORD: '',
  LOYALTY_BOT_EMAIL: email('bot'), LOYALTY_BOT_PASSWORD: 'emulator-only-password',
  WHATSAPP_ACCESS_TOKEN: 'fake-token', WHATSAPP_PHONE_NUMBER_ID: '1234567890', WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: 'verify-me',
  FIRESTORE_EMULATOR_HOST: FS, AUTH_EMULATOR_HOST: AUTH,
};
const raw = createFirestoreRest({ projectId: PROJECT, emulatorHost: FS, fetch: (u, i) => fetch(u, i) });

/* ---------- fake WhatsApp (graph.facebook.com only; everything else goes to the emulators) ---------- */
const realFetch = globalThis.fetch;
let sent: { url: string; body: any }[] = [];
let graphFails = false;
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://graph.facebook.com/')) {
      sent.push({ url, body: JSON.parse(String(init?.body || '{}')) });
      if (graphFails) return new Response(JSON.stringify({ error: { message: 'Service unavailable', code: 2 } }), { status: 503 });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: 200 });
    }
    // like production Firestore: a signed-in user (the Loyalty Bot) may not start server-side transactions
    if (url.endsWith(':beginTransaction')) return new Response(JSON.stringify({ error: { code: 403, message: 'Missing or insufficient permissions.', status: 'PERMISSION_DENIED' } }), { status: 403 });
    if (!url.startsWith('http://127.0.0.1')) throw new Error(`Unexpected network call in test: ${url}`);
    return realFetch(input, init);
  });
});
afterAll(() => vi.unstubAllGlobals());

/* ---------- helpers ---------- */
async function call(path: string, body: unknown = {}, token = users.owner.token) {
  const res = await handle(new Request(`http://worker.test${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
  return { status: res.status, body: (await res.json()) as any };
}
async function ok(path: string, body: unknown = {}) {
  const r = await call(path, body);
  if (r.status !== 200) throw new Error(`${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const bot = () => users.bot.token;
const member = async (id: string) => (await raw.get(`loyaltyCustomers/${id}`, users.owner.token))?.data as any;
const ledger = async (customerId: string) => (await raw.query({ collection: 'loyaltyTransactions', where: [['customerId', customerId]] }, users.owner.token)).map((d) => ({ id: d.id, ...(d.data as any) }));
const outbox = async () => (await raw.query({ collection: 'loyaltyOutbox' }, users.owner.token)).map((d) => ({ id: d.id, ...(d.data as any) }));

let invoiceN = 0;
async function invoice(customerId: string | null, services: string[], over: Record<string, unknown> = {}) {
  invoiceN += 1;
  const id = `inv${invoiceN}`;
  const items = services.map((s) => ({ serviceId: s, name: s, category: 'Hair', durationMin: 30, price: 500, qty: 1, discount: 0 }));
  const total = 500 * services.length;
  await rules.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'invoices', id), {
      date: '2026-12-03', customerId, walkIn: customerId ? null : { name: 'Walk-in', phone: '' }, appointmentId: null, staff: '', items, billDiscount: 0, discountReason: '', notes: '',
      taxRate: 0, taxLabel: '', subtotal: total, discount: 0, tax: 0, total, status: 'issued', number: `INV-2026-${String(invoiceN).padStart(4, '0')}`, issuedAt: '2026-12-03T10:00:00Z',
      createdAt: '2026-12-03T10:00:00Z', internalNote: '', paid: total, balance: 0, paymentStatus: 'paid', ...over,
    });
  });
  return id;
}
const earn = (invoiceId: string, extra: Record<string, unknown> = {}) => call('/loyalty/invoices/process', { invoiceId, ...extra });
async function reward(code: string, coins: number, over: Record<string, unknown> = {}) {
  return (await ok('/loyalty/rewards/save', { reward: { name: `Reward ${code}`, code, type: 'FREE_SERVICE', serviceId: 's_hair', coins, ...over } })).id as string;
}
async function webhook(payload: unknown, sign = true) {
  const body = JSON.stringify(payload);
  const sig = `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
  return handle(new Request('http://worker.test/whatsapp/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(sign ? { 'X-Hub-Signature-256': sig } : {}) }, body }), env);
}
const waText = (from: string, id: string, text: string) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { messages: [{ from, id, timestamp: '1', type: 'text', text: { body: text } }] } }] }] });
const TEMPLATES = Object.fromEntries(['COIN_CREDIT', 'MILESTONE', 'REDEMPTION_RECEIVED', 'REDEMPTION_CONFIRMED', 'REDEMPTION_CANCELLED', 'REFERRAL_CREDIT', 'EXPIRY_REMINDER'].map((t) => [t, { name: `eg_${t.toLowerCase()}`, language: 'en' }]));

beforeAll(async () => {
  rules = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
  users.bot = await authUser(email('bot'));
  users.owner = await authUser(email('owner'));
  users.stranger = await authUser(email('stranger'));
});
afterAll(() => rules?.cleanup());
afterEach(() => {
  graphFails = false;
});
beforeEach(async () => {
  await rules.clearFirestore().catch(() => rules.clearFirestore());
  for (const k of [...kvm.data.keys()]) kvm.data.delete(k);
  sent = [];
  await rules.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'loyaltyBots', users.bot.uid), { note: 'Loyalty Worker' });
    await setDoc(doc(db, 'admins', users.owner.uid), { name: 'Owner', email: 'owner@example.com' });
    const cust = (name: string, phone: string) => ({ name, phone, email: '', area: '', notes: '', status: 'active', createdAt: '2026-10-01' });
    await setDoc(doc(db, 'customers', 'c1'), cust('Asha Rao', '+91 90000 00001'));
    await setDoc(doc(db, 'customers', 'c2'), cust('Bina Shah', '90000 00002'));
    await setDoc(doc(db, 'customers', 'c3'), cust('Chitra N', '90000 00003'));
    const svc = (name: string) => ({ name, category: 'Hair', price: 500, durationMin: 30, image: '', active: true, published: true });
    await setDoc(doc(db, 'services', 's_hair'), svc('Haircut'));
    await setDoc(doc(db, 'services', 's_spa'), svc('Hair Spa'));
  });
  await ok('/loyalty/settings', { patch: { serviceCoins: { s_hair: { coins: 20, enabled: true }, s_spa: { coins: 50, enabled: true } }, whatsapp: { enabled: true, templates: TEMPLATES } } });
});

/** Sets a customer's balance with a manual adjustment (audited, like the admin would). */
async function giveCoins(customerId: string, amount: number) {
  await ok('/loyalty/customers/enroll', { customerId });
  return ok('/loyalty/coins/adjust', { customerId, amount, reason: 'Test opening balance', requestId: `test-${customerId}-${amount}-${Math.random().toString(36).slice(2, 10)}` });
}

describe('earning coins (only from fully paid, issued bills; once per bill)', () => {
  it('1. a haircut earns 20 coins', async () => {
    const r = await earn(await invoice('c1', ['s_hair']));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'credited', coins: 20, balance: 20 });
    expect(await member('c1')).toMatchObject({ balance: 20, lifetimeEarned: 20, tier: 'bronze' });
  });

  it('2. haircut + hair spa earns 70 coins', async () => {
    expect((await earn(await invoice('c1', ['s_hair', 's_spa']))).body).toMatchObject({ coins: 70, balance: 70 });
  });

  it('3. an unpaid or partly paid invoice earns nothing', async () => {
    const r = await earn(await invoice('c1', ['s_hair'], { paid: 0, balance: 500, paymentStatus: 'unpaid' }));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('not-paid');
    expect((await earn(await invoice('c1', ['s_hair'], { paid: 200, balance: 300, paymentStatus: 'partial' }))).status).toBe(409);
    expect(await member('c1')).toBeUndefined();
  });

  it('4. repeated and simultaneous requests for the same invoice credit it once', async () => {
    const id = await invoice('c1', ['s_hair', 's_spa']);
    const results = await Promise.all([earn(id), earn(id), earn(id)]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await earn(id)).body.status).toBe('already-credited');
    expect((await member('c1')).balance).toBe(70);
    expect((await ledger('c1')).filter((t) => t.type === 'EARN')).toHaveLength(1);
  });

  it('settings changes apply to new bills only; past entries keep their amounts', async () => {
    await earn(await invoice('c1', ['s_hair']));
    await ok('/loyalty/settings', { patch: { serviceCoins: { s_hair: { coins: 35, enabled: true } } } });
    await earn(await invoice('c1', ['s_hair']));
    expect((await ledger('c1')).filter((t) => t.type === 'EARN').map((t) => t.amount).sort()).toEqual([20, 35]);
    await ok('/loyalty/settings', { patch: { serviceCoins: { s_hair: { coins: 35, enabled: false } } } });
    expect((await earn(await invoice('c1', ['s_hair']))).body.coins).toBe(0);
  });

  it('walk-in bills earn only when linked to a registered customer; appointments must be completed', async () => {
    const walk = await invoice(null, ['s_hair'], { walkIn: { name: 'Bina', phone: '9000000002' } });
    expect((await earn(walk)).body.error.code).toBe('walk-in');
    expect((await earn(walk, { linkCustomerId: 'c1' })).body.error.code).toBe('phone-mismatch');
    expect((await earn(walk, { linkCustomerId: 'c2' })).body).toMatchObject({ coins: 20, customerId: 'c2' });
    await rules.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'appointments', 'a1'), { customerId: 'c1', serviceIds: ['s_hair'], date: '2026-12-03', time: '10:00', staff: '', status: 'in_progress', notes: '', invoiceId: null, createdAt: '2026-12-01' }));
    expect((await earn(await invoice('c1', ['s_hair'], { appointmentId: 'a1' }))).body.error.code).toBe('not-completed');
  });

  it('18. a reversal takes back earned coins once, with a reason', async () => {
    const id = await invoice('c1', ['s_hair', 's_spa']);
    await earn(id);
    expect((await call('/loyalty/transactions/reverse', { txId: `earn_${id}`, reason: '' })).status).toBe(400);
    expect(await ok('/loyalty/transactions/reverse', { txId: `earn_${id}`, reason: 'Service refunded' })).toMatchObject({ balance: 0 });
    expect(await member('c1')).toMatchObject({ balance: 0, lifetimeEarned: 0 });
    expect((await call('/loyalty/transactions/reverse', { txId: `earn_${id}`, reason: 'again' })).body.error.code).toBe('already-reversed');
    const audit = await raw.query({ collection: 'loyaltyAudit', where: [['action', 'tx.reverse']] }, users.owner.token);
    expect(audit).toHaveLength(1);
  });
});

describe('rewards and redemptions (exact cost, FIFO, no double spend)', () => {
  it('5. crossing a reward threshold sends ONE milestone message (only to opted-in customers)', async () => {
    await reward('HAIRCUT', 300);
    await ok('/loyalty/customers/enroll', { customerId: 'c1', whatsappOptIn: true, consentNote: 'Agreed at reception' });
    await giveCoins('c1', 280);
    await earn(await invoice('c1', ['s_hair'])); // 280 → 300
    await earn(await invoice('c1', ['s_hair'])); // 300 → 320: nothing new unlocked
    const milestones = (await outbox()).filter((m) => m.type === 'MILESTONE');
    expect(milestones).toHaveLength(1);
    expect(milestones[0]).toMatchObject({ status: 'PENDING', phone: '919000000001', template: 'eg_milestone' });
    expect(milestones[0].params.join(' ')).toContain('HAIRCUT');
    expect(milestones[0].params.every((p: string) => !/[\n\t]/.test(p))).toBe(true);

    // the cron sends it through the (fake) WhatsApp Cloud API
    await loyaltyCron(env);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ to: '919000000001', type: 'template', template: { name: 'eg_milestone' } });
    expect((await outbox()).find((m) => m.type === 'MILESTONE')).toMatchObject({ status: 'SENT', providerMessageId: 'wamid.1' });

    // a customer without consent gets nothing (recorded as skipped)
    await giveCoins('c3', 290);
    await earn(await invoice('c3', ['s_hair']));
    expect((await outbox()).find((m) => m.customerId === 'c3' && m.type === 'MILESTONE')).toMatchObject({ status: 'SKIPPED', skipReason: 'Customer has not opted in' });
  });

  it('6/7/8. 450 coins: a 300-coin haircut is requested and exactly 300 are taken (450 → 150)', async () => {
    const hair = await reward('HAIRCUT', 300);
    await reward('SPA', 650, { serviceId: 's_spa' });
    await giveCoins('c1', 450);
    const rd = await ok('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: 'req-00000001' });
    expect(rd).toMatchObject({ status: 'RESERVED', coins: 300 });
    expect(await member('c1')).toMatchObject({ balance: 150, reserved: 300 });
    // the same request again is not a second redemption
    expect(await ok('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: 'req-00000001' })).toMatchObject({ id: rd.id, duplicate: true });
    expect((await member('c1')).balance).toBe(150);
    await ok('/loyalty/redemptions/action', { id: rd.id, action: 'approve' });
    expect((await call('/loyalty/redemptions/action', { id: rd.id, action: 'redeem' })).status).toBe(400); // needs invoice or note
    await ok('/loyalty/redemptions/action', { id: rd.id, action: 'redeem', note: 'Approved by owner at counter' });
    expect(await member('c1')).toMatchObject({ balance: 150, reserved: 0, lifetimeRedeemed: 300 });
  });

  it('9. 300 coins and a 120-coin discount reward leave 180', async () => {
    const off = await reward('OFF100', 120, { type: 'DISCOUNT', serviceId: null, discountAmount: 100 });
    await giveCoins('c1', 300);
    await ok('/loyalty/redemptions/create', { customerId: 'c1', rewardId: off, requestId: 'req-00000002' });
    expect((await member('c1')).balance).toBe(180);
  });

  it('10. a redemption without enough coins is refused', async () => {
    const hair = await reward('HAIRCUT', 300);
    await giveCoins('c1', 299);
    const r = await call('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: 'req-00000003' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('insufficient');
    expect(await member('c1')).toMatchObject({ balance: 299, reserved: 0 });
  });

  it('11. simultaneous redemptions cannot spend the same coins twice', async () => {
    const hair = await reward('HAIRCUT', 300);
    await giveCoins('c1', 300);
    const results = await Promise.all([1, 2, 3].map((n) => call('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: `race-0000000${n}` })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await member('c1')).toMatchObject({ balance: 0, reserved: 300 });
  });

  it('12. cancelling a reserved redemption gives the coins back', async () => {
    const hair = await reward('HAIRCUT', 300);
    await giveCoins('c1', 450);
    const rd = await ok('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: 'req-00000004' });
    await ok('/loyalty/redemptions/action', { id: rd.id, action: 'cancel', note: 'Customer changed plans' });
    expect(await member('c1')).toMatchObject({ balance: 450, reserved: 0 });
    expect((await ledger('c1')).find((t) => t.type === 'RELEASE')).toMatchObject({ amount: 300 });
    expect((await call('/loyalty/redemptions/action', { id: rd.id, action: 'redeem', note: 'too late now' })).status).toBe(409);
  });

  it('a reward applied on a bill is redeemed against that invoice, and the free unit earns no coins', async () => {
    const hair = await reward('HAIRCUT', 300);
    await giveCoins('c1', 300);
    const rd = await ok('/loyalty/redemptions/create', { customerId: 'c1', rewardId: hair, requestId: 'req-00000005' });
    const inv = await invoice('c1', ['s_hair', 's_spa'], { discountReason: `Rewards [reward:${rd.id}]` });
    expect((await call('/loyalty/redemptions/action', { id: rd.id, action: 'redeem', invoiceId: await invoice('c2', ['s_hair']) })).status).toBe(400);
    expect(await ok('/loyalty/redemptions/action', { id: rd.id, action: 'redeem', invoiceId: inv })).toMatchObject({ status: 'REDEEMED', invoiceId: inv });
    expect((await earn(inv)).body.coins).toBe(50); // the spa only
  });

  it('16. expired coins cannot be redeemed', async () => {
    const hair = await reward('HAIRCUT', 300);
    await giveCoins('c1', 300);
    const later = addMonths(new Date().toISOString(), 13);
    const d = loyaltyDeps(env, createBudget(500), () => later);
    await expect(L.createRedemption(d, { uid: users.owner.uid, token: users.owner.token }, 'c1', hair, 'late-0000001')).rejects.toMatchObject({ code: 'insufficient' });
    // the refused request changed nothing (atomic); the daily job records the expiry
    expect((await member('c1')).reserved).toBe(0);
    expect(await raw.query({ collection: 'loyaltyRedemptions' }, users.owner.token)).toHaveLength(0);
    await L.dailyJob(d);
    expect(await member('c1')).toMatchObject({ balance: 0, lifetimeExpired: 300 });
    expect((await ledger('c1')).find((t) => t.type === 'EXPIRE')).toMatchObject({ amount: -300 });
  });

  it('the daily job expires coins and reminds before expiry (once)', async () => {
    await ok('/loyalty/customers/enroll', { customerId: 'c1', whatsappOptIn: true });
    await giveCoins('c1', 100);
    const in11 = addMonths(new Date().toISOString(), 11);
    const nearly = new Date(Date.parse(addMonths(new Date().toISOString(), 12)) - 5 * 86400e3).toISOString();
    const d1 = loyaltyDeps(env, createBudget(500), () => in11);
    await L.dailyJob(d1);
    await L.dailyJob(d1);
    const d2 = loyaltyDeps(env, createBudget(500), () => nearly);
    await L.dailyJob(d2);
    const reminders = (await outbox()).filter((m) => m.type === 'EXPIRY_REMINDER');
    expect(reminders).toHaveLength(2); // the 30-day and the 7-day reminder
    await L.dailyJob(loyaltyDeps(env, createBudget(500), () => addMonths(new Date().toISOString(), 13)));
    expect(await member('c1')).toMatchObject({ balance: 0, lifetimeExpired: 100 });
  });
});

describe('referrals', () => {
  it('15. a referral is rewarded once, on the new customer’s first paid service', async () => {
    await ok('/loyalty/customers/enroll', { customerId: 'c1' });
    expect((await call('/loyalty/customers/enroll', { customerId: 'c2', referrerId: 'c2' })).body.error.code).toBe('self-referral');
    await ok('/loyalty/customers/enroll', { customerId: 'c2', referrerId: 'c1' });
    expect((await call('/loyalty/customers/enroll', { customerId: 'c2', referrerId: 'c3' })).body.error.code).toBe('already-referred');
    await earn(await invoice('c2', ['s_hair']));
    await earn(await invoice('c2', ['s_spa']));
    expect(await member('c1')).toMatchObject({ balance: 100, lifetimeEarned: 0 });
    expect((await ledger('c1')).filter((t) => t.type === 'REFERRAL_BONUS')).toHaveLength(1);
    expect((await raw.get('loyaltyReferrals/c2', users.owner.token))!.data).toMatchObject({ status: 'CREDITED', bonusCoins: 100 });
  });

  it('existing customers cannot be referred', async () => {
    await invoice('c3', ['s_hair']);
    expect((await call('/loyalty/customers/enroll', { customerId: 'c3', referrerId: 'c1' })).body.error.code).toBe('existing-customer');
  });
});

describe('WhatsApp', () => {
  it('13/14. reward requests by WhatsApp: duplicates ignored, unknown senders get no data', async () => {
    await reward('HAIRCUT', 300);
    await giveCoins('c1', 320);
    const msg = waText('919000000001', 'wamid.IN1', 'haircut');
    expect((await webhook(msg)).status).toBe(200);
    expect((await webhook(msg)).status).toBe(200); // Meta re-delivers the same message
    expect((await webhook(waText('919000000001', 'wamid.IN2', 'HAIRCUT'))).status).toBe(200); // asks again
    const reqs = await raw.query({ collection: 'loyaltyRedemptions' }, users.owner.token);
    expect(reqs).toHaveLength(1);
    expect(reqs[0].data).toMatchObject({ status: 'REQUESTED', source: 'WHATSAPP', coins: 300 });
    expect((await member('c1')).balance).toBe(320); // nothing taken until staff reserve it

    // unknown number
    await webhook(waText('919999999999', 'wamid.IN3', 'BALANCE'));
    const unknown = (await outbox()).find((m) => m.phone === '919999999999');
    expect(unknown.text).toBe(L.replies.unknown);
    expect(unknown.text).not.toMatch(/320|Asha|coins:/);

    // staff reserve the WhatsApp request: now the coins are held
    await ok('/loyalty/redemptions/action', { id: reqs[0].id, action: 'reserve' });
    expect(await member('c1')).toMatchObject({ balance: 20, reserved: 300 });
  });

  it('6. a balance reply lists only the rewards the customer can afford', async () => {
    await reward('HAIRCUT', 300);
    await reward('SPA', 650, { serviceId: 's_spa' });
    await giveCoins('c1', 320);
    await webhook(waText('919000000001', 'wamid.IN4', 'balance'));
    const reply = (await outbox()).find((m) => m.type === 'REPLY');
    expect(reply.text).toContain('HAIRCUT');
    expect(reply.text).not.toContain('SPA');
  });

  it('rejects webhooks without a valid Meta signature', async () => {
    expect((await webhook(waText('919000000001', 'wamid.X', 'hi'), false)).status).toBe(401);
    const verify = await handle(new Request('http://worker.test/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42'), env);
    expect(await verify.text()).toBe('42');
    expect((await handle(new Request('http://worker.test/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42'), env)).status).toBe(403);
  });

  it('17. a WhatsApp failure never changes balances; the message is retried', async () => {
    await reward('HAIRCUT', 300);
    await ok('/loyalty/customers/enroll', { customerId: 'c1', whatsappOptIn: true });
    await giveCoins('c1', 290);
    graphFails = true;
    await earn(await invoice('c1', ['s_hair']));
    await loyaltyCron(env);
    expect(sent.length).toBeGreaterThan(0);
    expect(await member('c1')).toMatchObject({ balance: 310 });
    const m = (await outbox()).find((x) => x.type === 'MILESTONE');
    expect(m).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(m.lastError).toContain('Service unavailable');
  });

  it('switched off: nothing is queued for sending', async () => {
    await ok('/loyalty/settings', { patch: { whatsapp: { enabled: false } } });
    await reward('HAIRCUT', 300);
    await ok('/loyalty/customers/enroll', { customerId: 'c1', whatsappOptIn: true });
    await giveCoins('c1', 290);
    await earn(await invoice('c1', ['s_hair']));
    await loyaltyCron(env);
    expect(sent).toHaveLength(0);
    expect((await outbox()).every((m) => m.status === 'SKIPPED')).toBe(true);
  });
});

describe('security (real rules)', () => {
  it('the browser (owner) can read but never write balances; others can do neither', async () => {
    await giveCoins('c1', 100);
    const owner = users.owner.token;
    await expect(raw.commit([{ path: 'loyaltyCustomers/c1', data: { balance: 99999 }, mask: ['balance'] }], owner)).rejects.toMatchObject({ status: 403 });
    await expect(raw.commit([{ path: 'loyaltyTransactions/fake', data: { customerId: 'c1', type: 'EARN', amount: 500, balanceAfter: 600, reservedAfter: 0, actorUid: 'x', createdAt: 'now' } }], owner)).rejects.toMatchObject({ status: 403 });
    await expect(raw.get('loyaltyCustomers/c1', users.stranger.token)).rejects.toMatchObject({ status: 403 });
    expect((await call('/loyalty/coins/adjust', { customerId: 'c1', amount: 50, reason: 'x', requestId: 'stranger-0001' }, users.stranger.token)).status).toBe(403);
  });

  it('the Loyalty Bot cannot change billing data or rewrite the ledger', async () => {
    await giveCoins('c1', 100);
    const inv = await invoice('c1', ['s_hair']);
    // it may READ a bill and its customer (to serve a private invoice link), never write them
    expect(await raw.get(`invoices/${inv}`, bot())).not.toBeNull();
    await expect(raw.commit([{ path: `invoices/${inv}`, data: { paid: 0 }, mask: ['paid'] }], bot())).rejects.toMatchObject({ status: 403 });
    await expect(raw.commit([{ path: 'customers/c1', data: { name: 'Changed' }, mask: ['name'] }], bot())).rejects.toMatchObject({ status: 403 });
    await expect(raw.commit([{ path: 'payments/p_bot', data: { invoiceId: inv, amount: 1, method: 'cash', reference: '', at: 'x' } }], bot())).rejects.toMatchObject({ status: 403 });
    await expect(raw.get('settings/other', bot())).rejects.toMatchObject({ status: 403 });
    const [t] = await ledger('c1');
    await expect(raw.commit([{ path: `loyaltyTransactions/${t.id}`, data: { amount: 9999 }, mask: ['amount'] }], bot())).rejects.toMatchObject({ status: 403 });
    await expect(raw.commit([{ path: `loyaltyTransactions/${t.id}`, delete: true }], bot())).rejects.toMatchObject({ status: 403 });
    await expect(raw.commit([{ path: 'loyaltyCustomers/c1', data: { balance: -5 }, mask: ['balance'] }], bot())).rejects.toMatchObject({ status: 403 });
  });

  it('a manual adjustment needs a reason and is audited', async () => {
    await ok('/loyalty/customers/enroll', { customerId: 'c1' });
    expect((await call('/loyalty/coins/adjust', { customerId: 'c1', amount: 50, reason: '', requestId: 'adj-00000001' })).status).toBe(400);
    await ok('/loyalty/coins/adjust', { customerId: 'c1', amount: 50, reason: 'Goodwill', requestId: 'adj-00000002' });
    await ok('/loyalty/coins/adjust', { customerId: 'c1', amount: 50, reason: 'Goodwill', requestId: 'adj-00000002' }); // retried: once
    expect((await call('/loyalty/coins/adjust', { customerId: 'c1', amount: -80, reason: 'Correction', requestId: 'adj-00000003' })).body.error.code).toBe('insufficient');
    expect((await member('c1')).balance).toBe(50);
    const audit = await raw.query({ collection: 'loyaltyAudit', where: [['action', 'coins.add']] }, users.owner.token);
    expect(audit).toHaveLength(1);
    expect(audit[0].data).toMatchObject({ actorUid: users.owner.uid, reason: 'Goodwill' });
  });
});

/* ---------------- private customer invoice links ---------------- */
async function view(token: unknown, origin?: string) {
  const res = await handle(new Request('http://worker.test/bill/view', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ token }) }), env);
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
}
const shareLink = (invoiceId: string, days = 30) => call('/loyalty/invoices/share', { invoiceId, days });

describe('private invoice links (no customer login)', () => {
  it('a link opens exactly its own invoice; only a hash of the random token is stored', async () => {
    const a = await invoice('c1', ['s_hair', 's_spa']);
    const b = await invoice('c2', ['s_hair']);
    const la = await shareLink(a);
    expect(la.status).toBe(200);
    expect(la.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const lb = (await shareLink(b)).body;
    expect(lb.token).not.toBe(la.body.token);
    // stored under sha256(token); the token appears nowhere in the record
    const stored = await raw.get(`invoiceShares/${la.body.id}`, users.owner.token);
    expect(la.body.id).toBe(await shareIdFor(la.body.token));
    expect(JSON.stringify(stored)).not.toContain(la.body.token);

    const va = await view(la.body.token, 'http://localhost:5173');
    expect(va.status).toBe(200);
    expect(va.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(va.body.invoice).toMatchObject({ number: expect.stringMatching(/^INV-2026-\d{4}$/), customerName: 'Asha Rao', total: 1000, paymentStatus: 'paid' });
    expect(va.body.invoice.number).not.toBe((await view(lb.token)).body.invoice.number);
    expect((await view(lb.token)).body.invoice).toMatchObject({ customerName: 'Bina Shah' });
  });

  it('shows only the minimum personal data (masked mobile, no email or internal notes)', async () => {
    await rules.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'customers', 'c1'), { name: 'Asha Rao', phone: '+91 90000 00001', email: 'asha@example.com', area: 'Indiranagar', notes: 'Sensitive skin', status: 'active', createdAt: '2026-10-01' });
    });
    const id = await invoice('c1', ['s_hair'], { internalNote: 'owner-only note', discountReason: 'Loyal customer [reward:rd_abc123]' });
    const v = await view((await shareLink(id)).body.token);
    const text = JSON.stringify(v.body);
    expect(v.body.invoice.customerPhone).toBe('•••••• 0001');
    for (const secret of ['9000000001', '90000 00001', 'asha@example.com', 'Indiranagar', 'Sensitive skin', 'owner-only note', 'reward:rd_']) expect(text).not.toContain(secret);
    expect(v.body.invoice.discountReason).toBe('Loyal customer');
  });

  it('before payment the coins are "expected"; after payment they are "credited", with the wallet and history', async () => {
    const id = await invoice('c1', ['s_hair', 's_spa'], { paid: 0, balance: 1000, paymentStatus: 'unpaid' });
    const token = (await shareLink(id)).body.token;
    const before = (await view(token)).body.rewards;
    expect(before).toMatchObject({ status: 'expected', coins: 70, available: 0, history: [] });
    expect(before.lines.map((l: any) => [l.name, l.coins])).toEqual([['s_hair', 20], ['s_spa', 50]]);
    // paid later (as the admin would), then credited once
    await rules.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'invoices', id), { paid: 1000, balance: 0, paymentStatus: 'paid' }, { merge: true }));
    expect((await earn(id)).body.status).toBe('credited');
    const after = (await view(token)).body.rewards;
    expect(after).toMatchObject({ status: 'credited', coins: 70, available: 70, totalEarned: 70, totalRedeemed: 0 });
    expect(after.history[0]).toMatchObject({ type: 'EARN', label: 'Coins earned', amount: 70, invoiceNumber: (await view(token)).body.invoice.number, services: ['s_hair', 's_spa'] });
  });

  it('a walk-in bill has no rewards section', async () => {
    const v = await view((await shareLink(await invoice(null, ['s_hair']))).body.token);
    expect(v.status).toBe(200);
    expect(v.body.rewards).toBeNull();
  });

  it('revoked, expired, unknown and malformed links all get the same answer', async () => {
    const id = await invoice('c1', ['s_hair']);
    const live = (await shareLink(id)).body;
    expect((await call('/loyalty/invoices/share/revoke', { id: live.id, reason: 'Sent to wrong number' })).body).toMatchObject({ revoked: true });
    expect((await call('/loyalty/invoices/share/revoke', { id: live.id })).body).toMatchObject({ already: true });
    // expired: made 40 days ago, valid 30
    const old = await createShare(loyaltyDeps(env, createBudget(), () => new Date(Date.now() - 40 * 86400e3).toISOString()), { uid: users.owner.uid, token: users.owner.token }, id, 30);
    const unknown = 'A'.repeat(43);
    for (const t of [live.token, old.token, unknown, 'short', '', null, `${unknown}#x`]) {
      const r = await view(t);
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('link-invalid');
    }
    // revoking is audited
    const audit = await raw.query({ collection: 'loyaltyAudit', where: [['action', 'invoiceShare.revoke']] }, users.owner.token);
    expect(audit[0].data).toMatchObject({ target: id, reason: 'Sent to wrong number' });
  });

  it('only the owner can create or revoke links; drafts and bad validity are refused', async () => {
    const id = await invoice('c1', ['s_hair']);
    expect((await call('/loyalty/invoices/share', { invoiceId: id, days: 30 }, users.stranger.token)).status).toBe(403);
    expect((await call('/loyalty/invoices/share', { invoiceId: id, days: 30 }, 'not-a-token')).status).toBe(401);
    expect((await shareLink(id, 0)).status).toBe(400);
    expect((await shareLink(id, 400)).status).toBe(400);
    expect((await shareLink('missing-invoice')).status).toBe(404);
    const draft = await invoice('c1', ['s_hair'], { status: 'draft', number: null });
    expect((await shareLink(draft)).status).toBe(409);
    const live = (await shareLink(id)).body;
    expect((await call('/loyalty/invoices/share/revoke', { id: live.id }, users.stranger.token)).status).toBe(403);
  });

  it('other websites cannot call the link endpoint', async () => {
    const t = (await shareLink(await invoice('c1', ['s_hair']))).body.token;
    expect((await view(t, 'https://evil.example')).status).toBe(403);
    const get = await handle(new Request('http://worker.test/bill/view', { method: 'GET' }), env);
    expect(get.status).toBe(405);
  });
});

describe('refunds and corrections never rewrite history', () => {
  it('a reversal adds a new entry and the shared bill history shows it', async () => {
    const id = await invoice('c1', ['s_spa']);
    await earn(id);
    const r = await call('/loyalty/transactions/reverse', { txId: `earn_${id}`, reason: 'Refunded: service cancelled' });
    expect(r.status).toBe(200);
    const entries = await ledger('c1');
    expect(entries.find((t) => t.id === `earn_${id}`)).toMatchObject({ type: 'EARN', amount: 50 });
    expect(entries.find((t) => t.type === 'REVERSAL')).toMatchObject({ amount: -50 });
    const v = (await view((await shareLink(id)).body.token)).body.rewards;
    expect(v.available).toBe(0);
    expect(v.history.map((h: any) => h.type).sort()).toEqual(['EARN', 'REVERSAL']);
    // the admin's reason is not shown to the customer
    expect(JSON.stringify(v)).not.toContain('Refunded');
  });
});

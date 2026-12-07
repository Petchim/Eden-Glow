/* =====================================================================
   EDEN GLOW REWARDS — TRUSTED LEDGER (runs only in the Worker).
   ---------------------------------------------------------------------
   Every coin movement happens here, inside a Firestore read-write
   transaction made as the Loyalty Bot (firestore.rules let only that
   bot write loyalty* documents; the admin browser can only read them).
   Billing data (invoices, appointments, customers, services) is read
   with the signed-in admin's own ID token, so the bot has no access to
   it at all.

   Guarantees
   • Atomic: balance, lots, ledger entry, redemption, outbox message
     and audit record are committed together or not at all; a
     concurrent change makes Firestore abort and the operation retries.
   • Idempotent: deterministic ids (earn_<invoice>, rev_<tx>, adj_<key>,
     rd_<key>, …) — a repeated request finds its own earlier result.
   • Immutable ledger: entries are only ever created; a mistake is
     corrected by a REVERSAL entry, never by editing history.
   • Exact deduction: a reward takes exactly its cost, oldest coins
     first (FIFO); expired coins can never be spent.
   ===================================================================== */
import { FirestoreError, type Doc, type FirestoreRestTx, type StructuredQuery, type WriteOp } from '../firestore/rest.js';
import { HttpError } from '../http.js';
import * as M from './model.js';

/* ---------------- stored shapes ---------------- */
export interface LoyaltyCustomer {
  customerId: string;
  name: string;
  phone: string;
  phoneKey: string | null;
  /** Coins available to spend now (sum of open lots). */
  balance: number;
  /** Coins held by reserved/approved redemptions. */
  reserved: number;
  /** Net coins earned from paid services (membership is based on this; never lowered by spending or expiry). */
  lifetimeEarned: number;
  /** All coins ever credited (services, referrals, manual additions) minus reversals. */
  lifetimeCredited: number;
  lifetimeRedeemed: number;
  lifetimeExpired: number;
  tier: string;
  whatsappOptIn: boolean;
  optInAt: string | null;
  optInBy: string | null;
  optInNote: string;
  referredBy: string | null;
  firstEarnAt: string | null;
  firstEarnInvoiceId: string | null;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}
export type LotStatus = 'OPEN' | 'DEPLETED' | 'EXPIRED';
export interface Lot {
  customerId: string;
  sourceTxId: string;
  sourceType: M.LedgerType;
  earned: number;
  remaining: number;
  expired: number;
  earnedAt: string;
  expiresAt: string;
  status: LotStatus;
  reminded: number[];
}
export interface Redemption {
  customerId: string;
  customerName: string;
  phoneKey: string | null;
  rewardId: string;
  reward: {
    name: string;
    code: string;
    type: M.RewardType;
    serviceId: string | null;
    serviceName: string | null;
    discountAmount: number | null;
    minInvoiceAmount: number | null;
    coins: number;
  };
  coins: number;
  status: M.RedemptionStatus;
  source: 'ADMIN' | 'WHATSAPP';
  allocations: M.Allocation[];
  invoiceId: string | null;
  invoiceNumber: string | null;
  note: string;
  holdUntil: string;
  requestedAt: string;
  reservedAt: string | null;
  approvedAt: string | null;
  redeemedAt: string | null;
  closedAt: string | null;
  waMessageId: string | null;
  history: { status: M.RedemptionStatus; at: string; by: string; note: string }[];
  updatedAt: string;
}

/* ---------------- plumbing ---------------- */
export interface LoyaltyDeps {
  fs: FirestoreRestTx;
  /** The Loyalty Bot's ID token. */
  bot: () => Promise<string>;
  now?: () => string;
}
/** Who is acting: the signed-in admin (with their token for billing reads) or the system. */
export interface Actor {
  uid: string;
  token: string | null;
}
export const SYSTEM: Actor = { uid: 'system', token: null };
export const WHATSAPP_ACTOR: Actor = { uid: 'whatsapp', token: null };

export const COL = {
  settings: 'loyaltySettings/program',
  customer: (id: string) => `loyaltyCustomers/${id}`,
  tx: (id: string) => `loyaltyTransactions/${id}`,
  lot: (id: string) => `loyaltyLots/${id}`,
  reward: (id: string) => `loyaltyRewards/${id}`,
  redemption: (id: string) => `loyaltyRedemptions/${id}`,
  referral: (id: string) => `loyaltyReferrals/${id}`,
  outbox: (id: string) => `loyaltyOutbox/${id}`,
  audit: (id: string) => `loyaltyAudit/${id}`,
};

function fail(status: number, code: string, message: string): never {
  throw new HttpError(status, code, message);
}
const isDocId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);
export const requireId = (v: unknown, what: string): string => (isDocId(v) ? v : fail(400, 'invalid-argument', `Missing or invalid ${what}.`));
const reasonOf = (v: unknown, min = 3) => {
  const r = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 300) : '';
  return r.length >= min ? r : fail(400, 'invalid-argument', 'Please give a reason (at least 3 characters).');
};

interface TxReader {
  get(path: string): Promise<Doc | null>;
  getAll(paths: string[]): Promise<Map<string, Doc | null>>;
  query(q: StructuredQuery): Promise<Doc[]>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read → decide → commit atomically, the way the Firebase SDKs run transactions for signed-in users
 * (production Firestore refuses documents:beginTransaction for them: PERMISSION_DENIED).
 * Every document read is remembered with its update time; the commit then requires each one to be
 * unchanged (written documents carry the precondition, the others get a verify-only check), so a
 * concurrent change makes the whole commit fail and the step is re-run on fresh data.
 * Queries are not re-checked: every balance/lot change also rewrites loyaltyCustomers/{id}, which
 * is always read first, so a concurrent change to the same account still conflicts.
 */
export async function runTx<T>(d: LoyaltyDeps, fn: (r: TxReader) => Promise<{ writes: WriteOp[]; result: T }>): Promise<T> {
  const token = await d.bot();
  let deniedRetried = false;
  for (let attempt = 0; ; attempt += 1) {
    let committing = false;
    const seen = new Map<string, string | null>(); // path → update time ('' if unknown), null = did not exist
    const note = (p: string, doc: Doc | null | undefined) => {
      if (!seen.has(p)) seen.set(p, doc ? doc.updateTime || '' : null);
    };
    try {
      const reader: TxReader = {
        get: async (p) => {
          const doc = (await d.fs.batchGet([p], token)).get(p) ?? null;
          note(p, doc);
          return doc;
        },
        getAll: async (ps) => {
          const unique = [...new Set(ps)];
          const got = await d.fs.batchGet(unique, token);
          for (const p of unique) note(p, got.get(p));
          return got;
        },
        query: (q) => d.fs.query(q, token),
      };
      const { writes, result } = await fn(reader);
      if (writes.length > 100) fail(409, 'too-large', 'This change is too large to save at once. Please try a smaller change.');
      committing = true;
      if (writes.length) await d.fs.commit(withReadChecks(writes, seen), token);
      return result;
    } catch (e) {
      // a precondition failed = something read here changed meanwhile (or was just created): re-run on fresh data
      const aborted = e instanceof FirestoreError && (e.reason === 'ABORTED' || e.isPrecondition || e.status === 409);
      if (aborted && attempt < 5) {
        await sleep(40 + Math.floor(Math.random() * 120) * (attempt + 1));
        continue;
      }
      if (aborted) fail(409, 'busy', 'The rewards account is busy. Please try again.');
      // Rules are checked before preconditions: a "create" of an immutable ledger entry that a simultaneous
      // request has just created is refused as an update. Re-read once; a genuine refusal repeats and is reported.
      if (committing && e instanceof FirestoreError && e.isDenied && !deniedRetried) {
        deniedRetried = true;
        await sleep(40 + Math.floor(Math.random() * 120));
        continue;
      }
      throw e;
    }
  }
}

/** Adds "unchanged since read" preconditions: on the writes themselves, and verify-only checks for the rest. */
export function withReadChecks(writes: WriteOp[], seen: Map<string, string | null>): WriteOp[] {
  const pending = new Map(seen);
  const out = writes.map((w) => {
    if (!pending.has(w.path)) return w;
    const t = pending.get(w.path)!;
    pending.delete(w.path);
    if (t === null) return w.mustExist ? w : { ...w, mustNotExist: true };
    return t ? { ...w, mustNotExist: false, mustExist: false, updateTime: t } : { ...w, mustNotExist: false, mustExist: true };
  });
  for (const [path, t] of pending) out.push(t === null ? { path, verify: true, mustNotExist: true } : t ? { path, verify: true, updateTime: t } : { path, verify: true, mustExist: true });
  return out;
}

const data = <T>(doc: Doc | null | undefined): T | null => (doc ? (doc.data as T) : null);

export async function readSettings(r: { get(p: string): Promise<Doc | null> }): Promise<M.LoyaltySettings> {
  const s = data<Partial<M.LoyaltySettings>>(await r.get(COL.settings));
  const base = M.defaultSettings();
  if (!s) return base;
  return {
    ...base,
    ...s,
    serviceCoins: s.serviceCoins || {},
    whatsapp: { ...base.whatsapp, ...(s.whatsapp || {}), templates: { ...base.whatsapp.templates, ...(s.whatsapp?.templates || {}) } },
  };
}

function auditOp(now: string, actor: Actor, action: string, target: string, reason: string, summary: Record<string, unknown>): WriteOp {
  return { path: COL.audit(M.newId('au')), data: { action, actorUid: actor.uid, target, reason, summary, at: now }, mustNotExist: true };
}

/* ---------------- WhatsApp outbox ---------------- */
export interface OutboxDoc {
  customerId: string | null;
  phone: string | null;
  kind: 'template' | 'text';
  type: M.NotificationType | 'REPLY';
  template: string | null;
  language: string | null;
  params: string[];
  text: string | null;
  relatedId: string;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';
  skipReason: string | null;
  providerMessageId: string | null;
  attempts: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  statusAt: string | null;
}

/** A templated notification; recorded as SKIPPED (never sent) unless WhatsApp is on, a template is set and the customer opted in. */
export function notification(settings: M.LoyaltySettings, c: Pick<LoyaltyCustomer, 'customerId' | 'phoneKey' | 'whatsappOptIn'>, type: M.NotificationType, relatedId: string, params: unknown[], now: string): WriteOp {
  const tpl = settings.whatsapp.templates[type];
  const skipReason = !settings.whatsapp.enabled
    ? 'WhatsApp is switched off'
    : !c.whatsappOptIn
      ? 'Customer has not opted in'
      : !c.phoneKey
        ? 'No valid mobile number'
        : !tpl?.name
          ? 'No approved template set for this message'
          : null;
  const doc: OutboxDoc = {
    customerId: c.customerId,
    phone: c.phoneKey,
    kind: 'template',
    type,
    template: tpl?.name || null,
    language: tpl?.language || 'en',
    params: params.map((p) => M.sanitizeParam(p)),
    text: null,
    relatedId,
    status: skipReason ? 'SKIPPED' : 'PENDING',
    skipReason,
    providerMessageId: null,
    attempts: 0,
    nextAttemptAt: now,
    leaseUntil: null,
    lastError: null,
    createdAt: now,
    sentAt: null,
    statusAt: null,
  };
  return { path: COL.outbox(`${type.toLowerCase()}_${relatedId}`.slice(0, 140)), data: doc as unknown as Record<string, unknown>, mustNotExist: true };
}

/** A free-form reply to a customer's own message (allowed for 24 hours after they write). */
export function replyOp(settings: M.LoyaltySettings, phone: string, customerId: string | null, id: string, text: string, now: string): WriteOp {
  const doc: OutboxDoc = {
    customerId,
    phone,
    kind: 'text',
    type: 'REPLY',
    template: null,
    language: null,
    params: [],
    text: text.slice(0, 1000),
    relatedId: id,
    status: settings.whatsapp.enabled ? 'PENDING' : 'SKIPPED',
    skipReason: settings.whatsapp.enabled ? null : 'WhatsApp is switched off',
    providerMessageId: null,
    attempts: 0,
    nextAttemptAt: now,
    leaseUntil: null,
    lastError: null,
    createdAt: now,
    sentAt: null,
    statusAt: null,
  };
  return { path: COL.outbox(`reply_${id}`), data: doc as unknown as Record<string, unknown>, mustNotExist: true };
}

/* ---------------- a customer's coin account inside one transaction ---------------- */
class Account {
  readonly writes: WriteOp[] = [];
  private readonly dirty = new Set<string>();
  private constructor(
    readonly c: LoyaltyCustomer,
    readonly lots: Map<string, Lot>,
    readonly settings: M.LoyaltySettings,
    readonly now: string,
    readonly actor: Actor,
    private readonly existed: boolean,
  ) {}

  /** Loads the account (creating it from `profile` if new), its open lots and any extra lots by id. */
  static async load(r: TxReader, customerId: string, settings: M.LoyaltySettings, now: string, actor: Actor, opts: { profile?: { name: string; phone: string }; extraLots?: string[] } = {}): Promise<Account> {
    const [cDoc, open, extra] = await Promise.all([
      r.get(COL.customer(customerId)),
      r.query({ collection: 'loyaltyLots', where: [['customerId', customerId], ['status', 'OPEN']], limit: 300 }),
      opts.extraLots?.length ? r.getAll(opts.extraLots.map(COL.lot)) : Promise.resolve(new Map<string, Doc | null>()),
    ]);
    let c = data<LoyaltyCustomer>(cDoc);
    if (!c && !opts.profile) fail(404, 'not-enrolled', 'This customer has no rewards account yet.');
    if (!c) {
      c = {
        customerId,
        name: opts.profile!.name,
        phone: opts.profile!.phone,
        phoneKey: M.normalizePhone(opts.profile!.phone),
        balance: 0,
        reserved: 0,
        lifetimeEarned: 0,
        lifetimeCredited: 0,
        lifetimeRedeemed: 0,
        lifetimeExpired: 0,
        tier: M.tierFor(0, settings.tiers).id,
        whatsappOptIn: false,
        optInAt: null,
        optInBy: null,
        optInNote: '',
        referredBy: null,
        firstEarnAt: null,
        firstEarnInvoiceId: null,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      };
    } else if (opts.profile) {
      c = { ...c, name: opts.profile.name, phone: opts.profile.phone, phoneKey: M.normalizePhone(opts.profile.phone) };
    }
    const lots = new Map<string, Lot>();
    for (const d of open) lots.set(d.id, d.data as unknown as Lot);
    for (const [path, d] of extra) if (d) lots.set(path.slice('loyaltyLots/'.length), d.data as unknown as Lot);
    const a = new Account(c, lots, settings, now, actor, !!cDoc);
    a.expireDue();
    return a;
  }

  get isNew() {
    return !this.existed;
  }

  private touch(id: string) {
    this.dirty.add(id);
  }

  /** Replaces a lot's record (saved by finish()). */
  setLot(id: string, lot: Lot) {
    this.lots.set(id, lot);
    this.touch(id);
  }

  /** Coins in open lots that have passed their expiry become EXPIRED (one ledger entry for all of them). */
  expireDue(): number {
    const due = [...this.lots.entries()].filter(([, l]) => l.status === 'OPEN' && l.expiresAt <= this.now && l.remaining > 0);
    if (!due.length) return 0;
    let total = 0;
    const allocations: M.Allocation[] = [];
    for (const [id, l] of due) {
      total += l.remaining;
      allocations.push({ lotId: id, coins: l.remaining });
      this.lots.set(id, { ...l, expired: l.expired + l.remaining, remaining: 0, status: 'EXPIRED' });
      this.touch(id);
    }
    this.c.balance -= total;
    this.c.lifetimeExpired += total;
    this.ledger(`exp_${due.map(([id]) => id).sort()[0]}_${this.now.slice(0, 10).replace(/-/g, '')}_${M.newId('x').slice(2, 8)}`, 'EXPIRE', -total, { allocations, reason: 'Coins expired' }, SYSTEM);
    return total;
  }

  /** Adds a ledger entry (create-only). */
  ledger(id: string, type: M.LedgerType, amount: number, extra: Record<string, unknown> = {}, actor: Actor = this.actor) {
    this.writes.push({
      path: COL.tx(id),
      mustNotExist: true,
      data: {
        customerId: this.c.customerId,
        type,
        amount,
        balanceAfter: this.c.balance,
        reservedAfter: this.c.reserved,
        invoiceId: null,
        invoiceNumber: null,
        redemptionId: null,
        rewardId: null,
        rewardName: null,
        allocations: [],
        lines: [],
        reason: '',
        reversesTxId: null,
        actorUid: actor.uid,
        createdAt: this.now,
        ...extra,
      },
    });
  }

  /** New coins as a lot that expires after the current expiry period. */
  credit(txId: string, type: M.LedgerType, amount: number, extra: Record<string, unknown>, opts: { qualifying: boolean }) {
    if (amount > 0) {
      const lotId = `lot_${txId}`;
      this.lots.set(lotId, {
        customerId: this.c.customerId,
        sourceTxId: txId,
        sourceType: type,
        earned: amount,
        remaining: amount,
        expired: 0,
        earnedAt: this.now,
        expiresAt: M.addMonths(this.now, this.settings.expiryMonths),
        status: 'OPEN',
        reminded: [],
      });
      this.touch(lotId);
      this.c.balance += amount;
      this.c.lifetimeCredited += amount;
      if (opts.qualifying) this.c.lifetimeEarned += amount;
    }
    this.ledger(txId, type, amount, { ...extra, ...(amount > 0 ? { lotId: `lot_${txId}`, expiresAt: this.lots.get(`lot_${txId}`)!.expiresAt } : {}) });
  }

  /** Takes exactly `amount` coins, oldest first; null if the balance is too low. */
  take(amount: number, prefer?: string): M.Allocation[] | null {
    const lots = [...this.lots.entries()].filter(([, l]) => l.status === 'OPEN').map(([id, l]) => ({ id, remaining: l.remaining, expiresAt: l.expiresAt, earnedAt: l.earnedAt }));
    let allocations: M.Allocation[] | null;
    if (prefer && this.lots.get(prefer)?.status === 'OPEN') {
      // a reversal comes out of the lot it created first
      const first = Math.min(this.lots.get(prefer)!.remaining, amount);
      const rest = amount - first;
      const others = rest ? M.allocateFifo(lots.filter((l) => l.id !== prefer), rest, this.now) : [];
      allocations = others ? [...(first ? [{ lotId: prefer, coins: first }] : []), ...others] : null;
    } else allocations = M.allocateFifo(lots, amount, this.now);
    if (!allocations) return null;
    for (const a of allocations) {
      const l = this.lots.get(a.lotId)!;
      const remaining = l.remaining - a.coins;
      this.lots.set(a.lotId, { ...l, remaining, status: remaining === 0 ? 'DEPLETED' : 'OPEN' });
      this.touch(a.lotId);
    }
    this.c.balance -= amount;
    return allocations;
  }

  /** Gives held coins back to their lots; coins whose lot has since expired count as expired. */
  restore(allocations: M.Allocation[]): { returned: number; expired: number } {
    let returned = 0;
    let expired = 0;
    for (const a of allocations) {
      const l = this.lots.get(a.lotId);
      if (!l) {
        // the lot record is missing (should not happen): treat the coins as expired, never invent them
        expired += a.coins;
        continue;
      }
      if (l.expiresAt <= this.now) {
        this.lots.set(a.lotId, { ...l, expired: l.expired + a.coins, status: l.remaining > 0 ? l.status : 'EXPIRED' });
        expired += a.coins;
      } else {
        this.lots.set(a.lotId, { ...l, remaining: l.remaining + a.coins, status: 'OPEN' });
        returned += a.coins;
      }
      this.touch(a.lotId);
    }
    this.c.balance += returned;
    this.c.lifetimeExpired += expired;
    return { returned, expired };
  }

  /** Customer record + changed lots, to commit with the other writes. */
  finish(): WriteOp[] {
    if (this.c.balance < 0 || this.c.reserved < 0) fail(409, 'conflict', 'This would make the balance negative.');
    this.c.tier = M.tierFor(this.c.lifetimeEarned, this.settings.tiers).id;
    this.c.lastActivityAt = this.now;
    this.c.updatedAt = this.now;
    const out: WriteOp[] = [{ path: COL.customer(this.c.customerId), data: this.c as unknown as Record<string, unknown> }];
    for (const id of this.dirty) out.push({ path: COL.lot(id), data: this.lots.get(id) as unknown as Record<string, unknown> });
    return [...out, ...this.writes];
  }
}

/* ---------------- billing reads (admin token) ---------------- */
interface InvoiceDoc {
  status: string;
  number: string | null;
  customerId: string | null;
  walkIn: { name?: string; phone?: string } | null;
  appointmentId: string | null;
  items: { serviceId: string; name: string; qty: number }[];
  subtotal: number;
  total: number;
  paid: number;
  balance: number;
  paymentStatus: string;
  discountReason: string;
  date: string;
}
interface CustomerDoc {
  name: string;
  phone: string;
  status: string;
}

async function adminGet<T>(d: LoyaltyDeps, actor: Actor, path: string): Promise<T | null> {
  if (!actor.token) fail(401, 'unauthenticated', 'Please sign in again.');
  try {
    return data<T>(await d.fs.get(path, actor.token!));
  } catch (e) {
    if (e instanceof FirestoreError && e.isDenied) fail(403, 'forbidden', 'Your account cannot read this record.');
    throw e;
  }
}
async function customerProfile(d: LoyaltyDeps, actor: Actor, id: string) {
  const c = await adminGet<CustomerDoc>(d, actor, `customers/${id}`);
  if (!c) fail(404, 'not-found', 'Customer not found.');
  return { name: String(c!.name || ''), phone: String(c!.phone || '') };
}

/* =====================================================================
   SETTINGS & CATALOGUE
   ===================================================================== */
export async function saveSettings(d: LoyaltyDeps, actor: Actor, patch: Record<string, unknown>) {
  const now = d.now?.() ?? new Date().toISOString();
  if (!patch || typeof patch !== 'object') fail(400, 'invalid-argument', 'Nothing to save.');
  const svcIds = patch.serviceCoins && typeof patch.serviceCoins === 'object' ? Object.keys(patch.serviceCoins) : [];
  return runTx(d, async (r) => {
    const current = await readSettings(r);
    const next = M.applySettingsPatch(current, patch);
    next.updatedAt = now;
    next.updatedBy = actor.uid;
    const changed = Object.keys(patch).filter((k) => JSON.stringify((current as any)[k]) !== JSON.stringify((next as any)[k]));
    const summary: Record<string, unknown> = { changed };
    if (svcIds.length) summary.services = Object.fromEntries(svcIds.slice(0, 40).map((id) => [id, { before: current.serviceCoins[id] ?? null, after: next.serviceCoins[id] ?? null }]));
    for (const k of ['expiryMonths', 'referralBonus', 'referralEnabled', 'holdDays', 'notifyEveryCredit', 'reminderDays'] as const) if (changed.includes(k)) summary[k] = { before: current[k], after: next[k] };
    if (changed.includes('tiers')) summary.tiers = { before: current.tiers, after: next.tiers };
    if (changed.includes('whatsapp')) summary.whatsapp = { enabledBefore: current.whatsapp.enabled, enabledAfter: next.whatsapp.enabled };
    return {
      writes: changed.length ? [{ path: COL.settings, data: next as unknown as Record<string, unknown> }, auditOp(now, actor, 'settings.update', 'program', '', summary)] : [],
      result: next,
    };
  });
}

export async function saveReward(d: LoyaltyDeps, actor: Actor, id: string | null, input: M.RewardInput) {
  const now = d.now?.() ?? new Date().toISOString();
  const v = M.validateReward(input);
  let serviceName: string | null = null;
  if (v.type === 'FREE_SERVICE') {
    const svc = await adminGet<{ name: string }>(d, actor, `services/${v.serviceId}`);
    if (!svc) fail(400, 'invalid-argument', 'That service no longer exists.');
    serviceName = String(svc!.name);
  }
  const rewardId = id ? requireId(id, 'reward') : M.newId('rw');
  return runTx(d, async (r) => {
    const [existing, sameCode] = await Promise.all([r.get(COL.reward(rewardId)), r.query({ collection: 'loyaltyRewards', where: [['code', v.code]], limit: 2 })]);
    if (id && !existing) fail(404, 'not-found', 'Reward not found.');
    if (sameCode.some((x) => x.id !== rewardId)) fail(409, 'duplicate-code', `Another reward already uses the code ${v.code}.`);
    const before = data<M.Reward>(existing);
    const reward = { ...v, serviceName, claimedCount: before?.claimedCount ?? 0, redeemedCount: before?.redeemedCount ?? 0, createdAt: (before as any)?.createdAt ?? now, updatedAt: now, updatedBy: actor.uid };
    const summary = before ? { before: { name: before.name, coins: before.coins, active: before.active, type: before.type, serviceId: before.serviceId, discountAmount: before.discountAmount }, after: { name: v.name, coins: v.coins, active: v.active, type: v.type, serviceId: v.serviceId, discountAmount: v.discountAmount } } : { created: { name: v.name, coins: v.coins, type: v.type, serviceId: v.serviceId } };
    return {
      writes: [{ path: COL.reward(rewardId), data: reward, ...(before ? { mustExist: true } : { mustNotExist: true }) }, auditOp(now, actor, before ? 'reward.update' : 'reward.create', rewardId, '', summary)],
      result: { id: rewardId, ...reward },
    };
  });
}

/* =====================================================================
   CUSTOMERS: enrolment, WhatsApp consent, referrals
   ===================================================================== */
export async function enrollCustomer(d: LoyaltyDeps, actor: Actor, customerId: string, opts: { whatsappOptIn?: boolean; consentNote?: string; referrerId?: string | null }) {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(customerId, 'customer');
  const profile = await customerProfile(d, actor, customerId);
  let referrer: { name: string; phone: string } | null = null;
  if (opts.referrerId) {
    requireId(opts.referrerId, 'referrer');
    if (opts.referrerId === customerId) fail(400, 'self-referral', 'A customer cannot refer themselves.');
    referrer = await customerProfile(d, actor, opts.referrerId);
    const pk = M.normalizePhone(profile.phone);
    if (pk && pk === M.normalizePhone(referrer.phone)) fail(400, 'self-referral', 'The referrer has the same mobile number as this customer.');
    // only genuinely new customers: no issued bill yet
    const bills = await d.fs.query({ collection: 'invoices', where: [['customerId', customerId]], limit: 20 }, actor.token!);
    if (bills.some((b) => b.data.status === 'issued')) fail(409, 'existing-customer', 'Referral bonuses are only for new customers (this customer already has a bill).');
  }
  return runTx(d, async (r) => {
    const settings = await readSettings(r);
    const a = await Account.load(r, customerId, settings, now, actor, { profile });
    const writes: WriteOp[] = [];
    if (opts.whatsappOptIn !== undefined && opts.whatsappOptIn !== a.c.whatsappOptIn) {
      a.c.whatsappOptIn = opts.whatsappOptIn;
      a.c.optInAt = now;
      a.c.optInBy = actor.uid;
      a.c.optInNote = String(opts.consentNote || '').slice(0, 200);
      writes.push(auditOp(now, actor, opts.whatsappOptIn ? 'consent.optIn' : 'consent.optOut', customerId, a.c.optInNote, {}));
    }
    if (opts.referrerId && referrer) {
      if (!settings.referralEnabled) fail(409, 'referrals-off', 'Referral rewards are switched off in the rewards settings.');
      const existing = await r.get(COL.referral(customerId));
      if (existing) fail(409, 'already-referred', 'This customer already has a referrer.');
      if (a.c.firstEarnAt || a.c.lifetimeCredited > 0) fail(409, 'existing-customer', 'Referral bonuses are only for new customers.');
      // the referrer gets an account too (so the bonus has somewhere to go)
      const ref = await Account.load(r, opts.referrerId, settings, now, actor, { profile: referrer });
      if (ref.c.referredBy === customerId) fail(400, 'circular', 'These customers cannot refer each other.');
      a.c.referredBy = opts.referrerId;
      writes.push({ path: COL.referral(customerId), mustNotExist: true, data: { newCustomerId: customerId, newCustomerName: profile.name, referrerId: opts.referrerId, referrerName: referrer.name, status: 'PENDING', bonusCoins: null, invoiceId: null, creditTxId: null, reason: '', createdAt: now, createdBy: actor.uid, updatedAt: now } });
      writes.push(auditOp(now, actor, 'referral.create', customerId, '', { referrerId: opts.referrerId }));
      if (ref.isNew) writes.push(...ref.finish());
    }
    return { writes: [...a.finish(), ...writes], result: a.c };
  });
}

export async function rejectReferral(d: LoyaltyDeps, actor: Actor, newCustomerId: string, reason: string) {
  const now = d.now?.() ?? new Date().toISOString();
  const why = reasonOf(reason);
  return runTx(d, async (r) => {
    const ref = await r.get(COL.referral(requireId(newCustomerId, 'referral')));
    if (!ref) fail(404, 'not-found', 'Referral not found.');
    if (ref!.data.status !== 'PENDING') fail(409, 'not-pending', 'Only a pending referral can be rejected.');
    return {
      writes: [{ path: COL.referral(newCustomerId), data: { ...ref!.data, status: 'REJECTED', reason: why, updatedAt: now } }, auditOp(now, actor, 'referral.reject', newCustomerId, why, {})],
      result: { ok: true },
    };
  });
}

/* =====================================================================
   EARNING — coins for a fully paid, issued invoice (once, ever)
   ===================================================================== */
export interface EarnResult {
  status: 'credited' | 'already-credited';
  txId: string;
  customerId: string;
  coins: number;
  balance: number;
  lines: M.CoinLine[];
  unlocked: string[];
  referralBonus: number;
}

export async function processInvoice(d: LoyaltyDeps, actor: Actor, invoiceId: string, linkCustomerId?: string | null): Promise<EarnResult> {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(invoiceId, 'invoice');
  const inv = await adminGet<InvoiceDoc>(d, actor, `invoices/${invoiceId}`);
  if (!inv) fail(404, 'not-found', 'Invoice not found.');
  if (inv!.status !== 'issued') fail(409, 'not-issued', 'Coins are earned only on an issued invoice.');
  if (inv!.paymentStatus !== 'paid' || Number(inv!.balance) > 0.009 || Number(inv!.paid) + 0.009 < Number(inv!.total)) fail(409, 'not-paid', 'Coins are earned only when the invoice is fully paid.');
  if (inv!.appointmentId) {
    const appt = await adminGet<{ status: string }>(d, actor, `appointments/${inv!.appointmentId}`);
    if (appt && appt.status !== 'completed') fail(409, 'not-completed', 'Mark the appointment as completed before crediting coins.');
  }
  let customerId = inv!.customerId;
  if (customerId && linkCustomerId && linkCustomerId !== customerId) fail(400, 'invalid-argument', 'This invoice belongs to a different customer.');
  if (!customerId) {
    if (!linkCustomerId) fail(409, 'walk-in', 'This is an unidentified walk-in bill. Link it to a registered customer to give coins.');
    customerId = requireId(linkCustomerId, 'customer');
  }
  const profile = await customerProfile(d, actor, customerId!);
  if (!inv!.customerId && inv!.walkIn?.phone) {
    const a = M.normalizePhone(inv!.walkIn.phone);
    const b = M.normalizePhone(profile.phone);
    if (a && b && a !== b) fail(400, 'phone-mismatch', 'The walk-in mobile number on this bill does not match that customer.');
  }
  const tags = M.rewardTagsIn(inv!.discountReason);
  const txId = `earn_${invoiceId}`;

  return runTx(d, async (r) => {
    const settings = await readSettings(r);
    const pre = await r.getAll([COL.tx(txId), COL.referral(customerId!), ...tags.map(COL.redemption)]);
    const done = pre.get(COL.tx(txId));
    if (done) {
      const t = done.data as { customerId: string; amount: number; lines: M.CoinLine[] };
      const c = data<LoyaltyCustomer>(await r.get(COL.customer(t.customerId)));
      return { writes: [], result: { status: 'already-credited', txId, customerId: t.customerId, coins: t.amount, balance: c?.balance ?? 0, lines: t.lines || [], unlocked: [], referralBonus: 0 } as EarnResult };
    }
    // a service given free by a reward on this bill earns nothing
    const free: Record<string, number> = {};
    for (const id of tags) {
      const rd = data<Redemption>(pre.get(COL.redemption(id)));
      if (rd && rd.customerId === customerId && rd.reward.type === 'FREE_SERVICE' && rd.reward.serviceId && !['CANCELLED', 'REJECTED', 'EXPIRED'].includes(rd.status)) free[rd.reward.serviceId] = (free[rd.reward.serviceId] || 0) + 1;
    }
    const { lines, total } = M.coinsForBill((inv!.items || []).map((i) => ({ serviceId: i.serviceId, name: i.name, qty: i.qty })), settings, free);
    const a = await Account.load(r, customerId!, settings, now, actor, { profile });
    const rewards = (await r.query({ collection: 'loyaltyRewards', where: [['active', true]], limit: 200 })).map((x) => ({ id: x.id, ...(x.data as Omit<M.Reward, 'id'>) }));
    const before = a.c.balance;
    a.credit(txId, 'EARN', total, { invoiceId, invoiceNumber: inv!.number, lines, reason: inv!.customerId ? '' : 'Walk-in bill linked to customer' }, { qualifying: true });
    const writes: WriteOp[] = [];
    const first = total > 0 && !a.c.firstEarnAt;
    if (first) {
      a.c.firstEarnAt = now;
      a.c.firstEarnInvoiceId = invoiceId;
    }
    const unlocked = total > 0 ? M.newlyUnlocked(rewards, before, a.c.balance, now) : [];
    if (unlocked.length) {
      writes.push(notification(settings, a.c, 'MILESTONE', txId, [M.firstName(a.c.name), a.c.balance, M.rewardListText(M.affordableRewards(rewards, a.c.balance, now)), settings.whatsapp.redeemInstructions], now));
    } else if (total > 0 && settings.notifyEveryCredit) {
      writes.push(notification(settings, a.c, 'COIN_CREDIT', txId, [M.firstName(a.c.name), total, a.c.balance], now));
    }
    if (!inv!.customerId) writes.push(auditOp(now, actor, 'earn.linkWalkIn', invoiceId, '', { customerId, invoiceNumber: inv!.number }));

    // referral bonus: on the new customer's first paid service that earns coins
    let referralBonus = 0;
    const ref = pre.get(COL.referral(customerId!));
    if (first && ref && ref.data.status === 'PENDING' && settings.referralEnabled && settings.referralBonus > 0) {
      const referrerId = String(ref.data.referrerId);
      const rp = await r.get(`loyaltyCustomers/${referrerId}`);
      if (rp) {
        const ra = await Account.load(r, referrerId, settings, now, actor);
        const bonusId = `refbonus_${customerId}`;
        const rBefore = ra.c.balance;
        referralBonus = settings.referralBonus;
        ra.credit(bonusId, 'REFERRAL_BONUS', referralBonus, { invoiceId, reason: `Referred ${a.c.name}`, referralOf: customerId }, { qualifying: false });
        writes.push({ path: COL.referral(customerId!), data: { ...ref.data, status: 'CREDITED', bonusCoins: referralBonus, invoiceId, creditTxId: bonusId, updatedAt: now } });
        writes.push(...ra.finish());
        const rUnlocked = M.newlyUnlocked(rewards, rBefore, ra.c.balance, now);
        writes.push(notification(settings, ra.c, 'REFERRAL_CREDIT', bonusId, [M.firstName(ra.c.name), referralBonus, M.firstName(a.c.name), ra.c.balance], now));
        if (rUnlocked.length) writes.push(notification(settings, ra.c, 'MILESTONE', bonusId, [M.firstName(ra.c.name), ra.c.balance, M.rewardListText(M.affordableRewards(rewards, ra.c.balance, now)), settings.whatsapp.redeemInstructions], now));
      }
    }
    return {
      writes: [...a.finish(), ...writes],
      result: { status: 'credited', txId, customerId: customerId!, coins: total, balance: a.c.balance, lines, unlocked: unlocked.map((u) => u.name), referralBonus } as EarnResult,
    };
  });
}

/* =====================================================================
   MANUAL ADJUSTMENTS & REVERSALS (admin only, reason required)
   ===================================================================== */
export async function adjust(d: LoyaltyDeps, actor: Actor, customerId: string, amount: number, reason: string, requestId: unknown) {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(customerId, 'customer');
  if (!M.isInt(Math.abs(amount), 1, 1_000_000) || !Number.isInteger(amount)) fail(400, 'invalid-argument', 'Enter a whole number of coins (not 0).');
  const why = reasonOf(reason);
  const txId = M.idFromKey('adj', requestId);
  const profile = actor.token ? await customerProfile(d, actor, customerId) : undefined;
  return runTx<{ txId: string; balance?: number; duplicate?: boolean }>(d, async (r) => {
    const settings = await readSettings(r);
    if (await r.get(COL.tx(txId))) return { writes: [], result: { duplicate: true, txId } };
    const a = await Account.load(r, customerId, settings, now, actor, { profile });
    const writes: WriteOp[] = [];
    if (amount > 0) a.credit(txId, 'ADJUST_ADD', amount, { reason: why }, { qualifying: false });
    else {
      const allocations = a.take(-amount);
      if (!allocations) fail(409, 'insufficient', `Only ${a.c.balance} coins are available to deduct.`);
      a.ledger(txId, 'ADJUST_DEDUCT', amount, { reason: why, allocations });
    }
    writes.push(auditOp(now, actor, amount > 0 ? 'coins.add' : 'coins.deduct', customerId, why, { amount, txId, balanceAfter: a.c.balance }));
    return { writes: [...a.finish(), ...writes], result: { txId, balance: a.c.balance } };
  });
}

const REVERSIBLE: M.LedgerType[] = ['EARN', 'REFERRAL_BONUS', 'ADJUST_ADD', 'ADJUST_DEDUCT'];

/** Undo a credit or manual deduction with a REVERSAL entry. (A future refund module calls this for `earn_<invoiceId>`.) */
export async function reverse(d: LoyaltyDeps, actor: Actor, txId: string, reason: string) {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(txId, 'transaction');
  const why = reasonOf(reason);
  const revId = `rev_${txId}`.slice(0, 140);
  return runTx(d, async (r) => {
    const settings = await readSettings(r);
    const [orig, prior] = await Promise.all([r.get(COL.tx(txId)), r.get(COL.tx(revId))]);
    if (!orig) fail(404, 'not-found', 'Transaction not found.');
    if (prior) fail(409, 'already-reversed', 'This transaction has already been reversed.');
    const t = orig!.data as { customerId: string; type: M.LedgerType; amount: number; allocations?: M.Allocation[]; lotId?: string; invoiceId?: string | null };
    if (!REVERSIBLE.includes(t.type)) fail(400, 'not-reversible', 'Only credits and manual deductions can be reversed. Cancel a redemption instead.');
    if (!t.amount) fail(400, 'not-reversible', 'This entry has no coins to reverse.');
    const a = await Account.load(r, t.customerId, settings, now, actor, { extraLots: [...(t.lotId ? [t.lotId] : []), ...(t.allocations || []).map((x) => x.lotId)] });
    if (t.type === 'ADJUST_DEDUCT') {
      const { returned, expired } = a.restore(t.allocations || []);
      a.ledger(revId, 'REVERSAL', returned, { reversesTxId: txId, reason: why, expiredOnReturn: expired, allocations: t.allocations || [] });
    } else {
      const allocations = a.take(t.amount, t.lotId);
      if (!allocations) fail(409, 'insufficient', `The customer has only ${a.c.balance} coins available, but ${t.amount} must be reversed. Cancel open redemptions or deduct manually instead.`);
      a.c.lifetimeCredited -= t.amount;
      if (t.type === 'EARN') a.c.lifetimeEarned = Math.max(0, a.c.lifetimeEarned - t.amount);
      a.ledger(revId, 'REVERSAL', -t.amount, { reversesTxId: txId, reason: why, allocations, invoiceId: t.invoiceId ?? null });
    }
    return { writes: [...a.finish(), auditOp(now, actor, 'tx.reverse', txId, why, { type: t.type, amount: t.amount, customerId: t.customerId })], result: { txId: revId, balance: a.c.balance } };
  });
}

/* =====================================================================
   REDEMPTIONS
   ===================================================================== */
const snapshot = (rw: M.Reward): Redemption['reward'] => ({
  name: rw.name,
  code: rw.code,
  type: rw.type,
  serviceId: rw.serviceId,
  serviceName: rw.serviceName,
  discountAmount: rw.discountAmount,
  minInvoiceAmount: rw.minInvoiceAmount,
  coins: rw.coins,
});

/** Checks the reward can be claimed by this customer now (validity, limits). */
async function checkClaim(r: TxReader, rw: M.Reward | null, customerId: string, now: string, ignoreRedemption?: string) {
  if (!rw) fail(404, 'not-found', 'Reward not found.');
  if (!M.rewardOpen(rw!, now)) fail(409, 'reward-unavailable', rw!.maxTotal !== null && rw!.claimedCount >= rw!.maxTotal ? 'This reward has reached its limit.' : 'This reward is not available right now.');
  if (rw!.maxPerCustomer !== null) {
    const mine = await r.query({ collection: 'loyaltyRedemptions', where: [['customerId', customerId], ['rewardId', rw!.id]], limit: 200 });
    const used = mine.filter((x) => x.id !== ignoreRedemption && ['RESERVED', 'APPROVED', 'REDEEMED'].includes(String(x.data.status))).length;
    if (used >= rw!.maxPerCustomer) fail(409, 'limit-reached', `This customer has already used this reward ${used} time(s) (limit ${rw!.maxPerCustomer}).`);
  }
}

/** Admin creates a redemption: the reward's exact cost is taken from the balance and held. */
export async function createRedemption(d: LoyaltyDeps, actor: Actor, customerId: string, rewardId: string, requestId: unknown, note = '') {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(customerId, 'customer');
  requireId(rewardId, 'reward');
  const id = M.idFromKey('rd', requestId);
  return runTx(d, async (r) => {
    const settings = await readSettings(r);
    const [existing, rwDoc] = await Promise.all([r.get(COL.redemption(id)), r.get(COL.reward(rewardId))]);
    if (existing) return { writes: [], result: { id, ...(existing.data as unknown as Redemption), duplicate: true } };
    const rw = rwDoc ? ({ id: rwDoc.id, ...rwDoc.data } as M.Reward) : null;
    await checkClaim(r, rw, customerId, now);
    const a = await Account.load(r, customerId, settings, now, actor);
    const allocations = a.take(rw!.coins);
    if (!allocations) fail(409, 'insufficient', `Not enough coins: ${a.c.balance} available, ${rw!.coins} needed.`);
    a.c.reserved += rw!.coins;
    const rd: Redemption = {
      customerId,
      customerName: a.c.name,
      phoneKey: a.c.phoneKey,
      rewardId,
      reward: snapshot(rw!),
      coins: rw!.coins,
      status: 'RESERVED',
      source: 'ADMIN',
      allocations,
      invoiceId: null,
      invoiceNumber: null,
      note: String(note || '').slice(0, 300),
      holdUntil: M.addDays(now, settings.holdDays),
      requestedAt: now,
      reservedAt: now,
      approvedAt: null,
      redeemedAt: null,
      closedAt: null,
      waMessageId: null,
      history: [{ status: 'RESERVED', at: now, by: actor.uid, note: String(note || '').slice(0, 300) }],
      updatedAt: now,
    };
    a.ledger(`res_${id}`, 'RESERVE', -rw!.coins, { redemptionId: id, rewardId, rewardName: rw!.name, allocations });
    return {
      writes: [
        ...a.finish(),
        { path: COL.redemption(id), data: rd as unknown as Record<string, unknown>, mustNotExist: true },
        { path: COL.reward(rewardId), data: { claimedCount: rw!.claimedCount + 1 }, mask: ['claimedCount'], mustExist: true },
        notification(settings, a.c, 'REDEMPTION_RECEIVED', id, [M.firstName(a.c.name), rw!.name, rw!.coins], now),
      ],
      result: { id, ...rd },
    };
  });
}

interface InvoiceCheck {
  invoiceId: string;
  invoiceNumber: string | null;
}

/** The invoice a reward was applied to must be issued, for this customer, carry the reward tag and include the service. */
async function checkRedeemInvoice(d: LoyaltyDeps, actor: Actor, rd: Redemption, redemptionId: string, invoiceId: string): Promise<InvoiceCheck> {
  const inv = await adminGet<InvoiceDoc>(d, actor, `invoices/${requireId(invoiceId, 'invoice')}`);
  if (!inv) fail(404, 'not-found', 'Invoice not found.');
  if (inv!.status !== 'issued') fail(409, 'not-issued', 'Generate the invoice first.');
  const mine = inv!.customerId ? inv!.customerId === rd.customerId : !!rd.phoneKey && M.normalizePhone(inv!.walkIn?.phone) === rd.phoneKey;
  if (!mine) fail(400, 'wrong-customer', 'That invoice is for a different customer.');
  if (!M.rewardTagsIn(inv!.discountReason).includes(redemptionId)) fail(400, 'not-applied', 'This reward was not applied on that invoice.');
  if (rd.reward.type === 'FREE_SERVICE' && !(inv!.items || []).some((i) => i.serviceId === rd.reward.serviceId)) fail(400, 'service-missing', `The invoice does not include ${rd.reward.serviceName}.`);
  if (rd.reward.minInvoiceAmount && Number(inv!.subtotal) < rd.reward.minInvoiceAmount) fail(400, 'below-minimum', `This reward needs a bill of at least ₹${rd.reward.minInvoiceAmount}.`);
  return { invoiceId, invoiceNumber: inv!.number };
}

/** Moves a redemption along: reserve (a WhatsApp request), approve, redeem, cancel, reject, expire. */
export async function redemptionAction(d: LoyaltyDeps, actor: Actor, id: string, action: M.RedemptionAction, opts: { invoiceId?: string | null; note?: string } = {}) {
  const now = d.now?.() ?? new Date().toISOString();
  requireId(id, 'redemption');
  if (!(action in M.REDEMPTION_TO)) fail(400, 'invalid-argument', 'Unknown action.');
  const note = String(opts.note || '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (action === 'reject' && note.length < 3) fail(400, 'invalid-argument', 'Please give a reason for rejecting.');
  let inv: InvoiceCheck | null = null;
  if (action === 'redeem') {
    if (opts.invoiceId) {
      const pre = await d.fs.get(COL.redemption(id), await d.bot());
      if (!pre) fail(404, 'not-found', 'Redemption not found.');
      inv = await checkRedeemInvoice(d, actor, pre!.data as unknown as Redemption, id, opts.invoiceId);
    } else if (note.length < 5) fail(400, 'invalid-argument', 'Link the invoice the reward was used on, or write who authorised it.');
  }
  return runTx(d, async (r) => {
    const settings = await readSettings(r);
    const doc = await r.get(COL.redemption(id));
    if (!doc) fail(404, 'not-found', 'Redemption not found.');
    const rd = doc!.data as unknown as Redemption;
    const target = M.REDEMPTION_TO[action];
    if (rd.status === target) return { writes: [], result: { id, ...rd, unchanged: true } };
    if (!M.REDEMPTION_FROM[action].includes(rd.status)) fail(409, 'bad-state', `A ${rd.status.toLowerCase()} redemption cannot be ${target.toLowerCase()}.`);
    const holding = M.HOLDS_COINS.includes(rd.status);
    const a = await Account.load(r, rd.customerId, settings, now, actor, { extraLots: rd.allocations.map((x) => x.lotId) });
    const writes: WriteOp[] = [];
    const next: Redemption = { ...rd, status: target, updatedAt: now, history: [...rd.history, { status: target, at: now, by: actor.uid, note }].slice(-30) };

    if (action === 'reserve') {
      const rwDoc = await r.get(COL.reward(rd.rewardId));
      const rw = rwDoc ? ({ id: rwDoc.id, ...rwDoc.data } as M.Reward) : null;
      await checkClaim(r, rw, rd.customerId, now, id);
      const allocations = a.take(rw!.coins);
      if (!allocations) fail(409, 'insufficient', `Not enough coins: ${a.c.balance} available, ${rw!.coins} needed.`);
      a.c.reserved += rw!.coins;
      Object.assign(next, { reward: snapshot(rw!), coins: rw!.coins, allocations, reservedAt: now, holdUntil: M.addDays(now, settings.holdDays) });
      a.ledger(`res_${id}`, 'RESERVE', -rw!.coins, { redemptionId: id, rewardId: rd.rewardId, rewardName: rw!.name, allocations });
      writes.push({ path: COL.reward(rd.rewardId), data: { claimedCount: rw!.claimedCount + 1 }, mask: ['claimedCount'], mustExist: true });
    } else if (action === 'approve') {
      next.approvedAt = now;
    } else if (action === 'redeem') {
      a.c.reserved -= rd.coins;
      a.c.lifetimeRedeemed += rd.coins;
      Object.assign(next, { redeemedAt: now, closedAt: now, invoiceId: inv?.invoiceId ?? null, invoiceNumber: inv?.invoiceNumber ?? null, note: note || rd.note });
      a.ledger(`rdm_${id}`, 'REDEEM', 0, { redemptionId: id, rewardId: rd.rewardId, rewardName: rd.reward.name, coinsUsed: rd.coins, invoiceId: inv?.invoiceId ?? null, invoiceNumber: inv?.invoiceNumber ?? null, reason: note });
      const rwDoc = await r.get(COL.reward(rd.rewardId));
      if (rwDoc) writes.push({ path: COL.reward(rd.rewardId), data: { redeemedCount: Number(rwDoc.data.redeemedCount || 0) + 1 }, mask: ['redeemedCount'] });
      writes.push(notification(settings, a.c, 'REDEMPTION_CONFIRMED', id, [M.firstName(a.c.name), rd.reward.name, rd.coins, a.c.balance], now));
    } else {
      // cancel / reject / expire: held coins go back (or expire if their lots have expired meanwhile)
      next.closedAt = now;
      if (holding) {
        a.c.reserved -= rd.coins;
        const { returned, expired } = a.restore(rd.allocations);
        a.ledger(`rel_${id}`, 'RELEASE', returned, { redemptionId: id, rewardId: rd.rewardId, rewardName: rd.reward.name, allocations: rd.allocations, expiredOnReturn: expired, reason: note || target.toLowerCase() });
        const rwDoc = await r.get(COL.reward(rd.rewardId));
        if (rwDoc) writes.push({ path: COL.reward(rd.rewardId), data: { claimedCount: Math.max(0, Number(rwDoc.data.claimedCount || 0) - 1) }, mask: ['claimedCount'] });
        writes.push(notification(settings, a.c, 'REDEMPTION_CANCELLED', id, [M.firstName(a.c.name), rd.reward.name, returned, a.c.balance], now));
      }
    }
    if (actor.uid !== 'system') writes.push(auditOp(now, actor, `redemption.${action}`, id, note, { from: rd.status, to: target, coins: rd.coins, customerId: rd.customerId, invoiceId: inv?.invoiceId ?? null }));
    return { writes: [...a.finish(), { path: COL.redemption(id), data: next as unknown as Record<string, unknown> }, ...writes], result: { id, ...next } };
  });
}

/* =====================================================================
   WHATSAPP INBOUND — a customer's own messages
   ===================================================================== */
export const replies = {
  unknown: 'Sorry, we could not find an Eden Glow Rewards account for this WhatsApp number. Please contact Eden Glow Studio reception for help.',
  stop: 'You will no longer receive Eden Glow Rewards updates on WhatsApp. Reply START at any time to turn them back on.',
  start: 'Thank you! You will now receive Eden Glow Rewards updates on WhatsApp. Reply STOP at any time to stop them.',
};

function balanceText(c: LoyaltyCustomer, affordable: M.Reward[], all: M.Reward[], settings: M.LoyaltySettings, now: string) {
  const tier = M.tierFor(c.lifetimeEarned, settings.tiers).name;
  let s = `Hi ${M.firstName(c.name)}, you have ${c.balance} Eden Glow coins (${tier} member).`;
  if (c.reserved) s += ` ${c.reserved} more are held for a reward you requested.`;
  if (affordable.length) s += `\n\nYou can redeem:\n${affordable.slice(0, 8).map((r) => `• ${r.name} – ${r.coins} coins: reply ${r.code}`).join('\n')}`;
  else {
    const next = all.filter((r) => M.rewardOpen(r, now)).sort((a, b) => a.coins - b.coins)[0];
    if (next) s += `\n\nEarn ${next.coins - c.balance} more coins to unlock ${next.name}.`;
  }
  return s;
}

export async function handleInbound(d: LoyaltyDeps, msg: { id: string; from: string; text: string }, msgKey: string) {
  const now = d.now?.() ?? new Date().toISOString();
  const word = msg.text.trim().toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim();
  return runTx<Record<string, unknown>>(d, async (r) => {
    const settings = await readSettings(r);
    if (!settings.whatsapp.enabled) return { writes: [], result: { ignored: 'disabled' } };
    if (await r.get(COL.outbox(`reply_${msgKey}`))) return { writes: [], result: { duplicate: true } };
    const phone = M.normalizePhone(msg.from) || msg.from;
    const matches = await r.query({ collection: 'loyaltyCustomers', where: [['phoneKey', phone]], limit: 2 });
    // unknown or shared number: a generic answer, never anyone's data
    if (matches.length !== 1) return { writes: [replyOp(settings, phone, null, msgKey, replies.unknown, now)], result: { unknown: true } };
    const customerId = matches[0].id;
    const a = await Account.load(r, customerId, settings, now, WHATSAPP_ACTOR);
    const writes: WriteOp[] = [];
    const reply = (text: string) => writes.push(replyOp(settings, phone, customerId, msgKey, text, now));

    if (['STOP', 'UNSUBSCRIBE', 'STOP ALL'].includes(word)) {
      if (a.c.whatsappOptIn) {
        Object.assign(a.c, { whatsappOptIn: false, optInAt: now, optInBy: 'whatsapp', optInNote: 'Customer replied STOP' });
        writes.push(auditOp(now, WHATSAPP_ACTOR, 'consent.optOut', customerId, 'Customer replied STOP', {}));
      }
      reply(replies.stop);
    } else if (word === 'START') {
      if (!a.c.whatsappOptIn) {
        Object.assign(a.c, { whatsappOptIn: true, optInAt: now, optInBy: 'whatsapp', optInNote: 'Customer replied START' });
        writes.push(auditOp(now, WHATSAPP_ACTOR, 'consent.optIn', customerId, 'Customer replied START', {}));
      }
      reply(replies.start);
    } else {
      const rewards = (await r.query({ collection: 'loyaltyRewards', where: [['active', true]], limit: 200 })).map((x) => ({ id: x.id, ...(x.data as Omit<M.Reward, 'id'>) }));
      const code = word.replace(/\s+/g, '');
      const rw = rewards.find((x) => x.code === code);
      if (!rw) reply(balanceText(a.c, M.affordableRewards(rewards, a.c.balance, now), rewards, settings, now));
      else if (!M.rewardOpen(rw, now)) reply(`Sorry, ${rw.name} is not available right now.`);
      else if (rw.coins > a.c.balance) reply(`${rw.name} needs ${rw.coins} coins and you have ${a.c.balance}. Earn ${rw.coins - a.c.balance} more to redeem it.`);
      else {
        const mine = await r.query({ collection: 'loyaltyRedemptions', where: [['customerId', customerId], ['rewardId', rw.id]], limit: 200 });
        const open = mine.find((x) => M.OPEN_REDEMPTION.includes(x.data.status as M.RedemptionStatus));
        const used = mine.filter((x) => ['RESERVED', 'APPROVED', 'REDEEMED'].includes(String(x.data.status))).length;
        if (open) reply(`You already have a request for ${rw.name}. Our team will confirm it with you.`);
        else if (rw.maxPerCustomer !== null && used >= rw.maxPerCustomer) reply(`Sorry, you have already used ${rw.name} the maximum number of times.`);
        else {
          const id = `rd_wa${msgKey.slice(0, 28)}`;
          const rd: Redemption = {
            customerId,
            customerName: a.c.name,
            phoneKey: a.c.phoneKey,
            rewardId: rw.id,
            reward: snapshot(rw),
            coins: rw.coins,
            status: 'REQUESTED',
            source: 'WHATSAPP',
            allocations: [],
            invoiceId: null,
            invoiceNumber: null,
            note: '',
            holdUntil: M.addDays(now, settings.holdDays),
            requestedAt: now,
            reservedAt: null,
            approvedAt: null,
            redeemedAt: null,
            closedAt: null,
            waMessageId: msg.id,
            history: [{ status: 'REQUESTED', at: now, by: 'whatsapp', note: '' }],
            updatedAt: now,
          };
          writes.push({ path: COL.redemption(id), data: rd as unknown as Record<string, unknown>, mustNotExist: true });
          reply(`Thank you ${M.firstName(a.c.name)}! We have received your request for ${rw.name} (${rw.coins} coins). Our team will confirm it before your visit. Your coins are not used until then.`);
        }
      }
    }
    return { writes: [...a.finish(), ...writes], result: { customerId } };
  });
}

/** Delivery status from Meta for a message we sent. */
export async function applyStatus(d: LoyaltyDeps, s: { id: string; status: string; error: string | null }) {
  const token = await d.bot();
  const rows = await d.fs.query({ collection: 'loyaltyOutbox', where: [['providerMessageId', s.id]], limit: 1 }, token);
  if (!rows.length) return false;
  const order = ['SENDING', 'SENT', 'DELIVERED', 'READ'];
  const cur = String(rows[0].data.status);
  const next = s.status.toUpperCase();
  if (next !== 'FAILED' && order.indexOf(next) <= order.indexOf(cur)) return false;
  const now = d.now?.() ?? new Date().toISOString();
  await d.fs.commit([{ path: COL.outbox(rows[0].id), data: { status: next, statusAt: now, lastError: s.error ?? rows[0].data.lastError ?? null }, mask: ['status', 'statusAt', 'lastError'], mustExist: true }], token);
  return true;
}

/* =====================================================================
   DAILY JOB — expiry, reminders, expired holds (resumable in chunks)
   ===================================================================== */
export async function dailyJob(d: LoyaltyDeps, maxAccounts = 5): Promise<{ done: boolean; expired: number; reminded: number; holdsExpired: number }> {
  const now = d.now?.() ?? new Date().toISOString();
  const token = await d.bot();
  const out = { done: true, expired: 0, reminded: 0, holdsExpired: 0 };
  let budget = maxAccounts;

  // 1. coins past their expiry
  const due = await d.fs.query({ collection: 'loyaltyLots', where: [['status', 'OPEN'], ['expiresAt', 'LESS_THAN_OR_EQUAL', now]], orderBy: [['expiresAt', 'ASCENDING']], limit: 30 }, token);
  const expCustomers = [...new Set(due.map((x) => String(x.data.customerId)))];
  for (const cid of expCustomers) {
    if (budget-- <= 0) return { ...out, done: false };
    out.expired += await runTx(d, async (r) => {
      const settings = await readSettings(r);
      const a = await Account.load(r, cid, settings, now, SYSTEM);
      const before = a.c.lifetimeExpired;
      return { writes: a.finish(), result: a.c.lifetimeExpired - before };
    }).catch(() => 0);
  }
  if (due.length === 30) return { ...out, done: false };

  // 2. reminders before expiry (the nearest reminder first, so a late 30-day one is never sent after a 7-day one)
  const settings = await readSettings({ get: (p) => d.fs.get(p, token) });
  const days = [...settings.reminderDays].sort((a, b) => a - b);
  for (const day of days) {
    const until = M.addDays(now, day);
    const soon = await d.fs.query({ collection: 'loyaltyLots', where: [['status', 'OPEN'], ['expiresAt', 'LESS_THAN_OR_EQUAL', until]], orderBy: [['expiresAt', 'ASCENDING']], limit: 50 }, token);
    const pending = soon.filter((x) => !((x.data.reminded as number[]) || []).includes(day));
    const customers = [...new Set(pending.map((x) => String(x.data.customerId)))];
    for (const cid of customers) {
      if (budget-- <= 0) return { ...out, done: false };
      out.reminded += await runTx(d, async (r) => {
        const s = await readSettings(r);
        const a = await Account.load(r, cid, s, now, SYSTEM);
        const lots = [...a.lots.entries()].filter(([, l]) => l.status === 'OPEN' && l.remaining > 0 && l.expiresAt <= until && !(l.reminded || []).includes(day));
        if (!lots.length) return { writes: a.finish(), result: 0 };
        const coins = lots.reduce((n, [, l]) => n + l.remaining, 0);
        const first = lots.map(([, l]) => l.expiresAt).sort()[0];
        for (const [id, l] of lots) a.setLot(id, { ...l, reminded: [...new Set([...(l.reminded || []), ...s.reminderDays.filter((x) => x >= day)])] });
        const writes = a.finish();
        writes.push(notification(s, a.c, 'EXPIRY_REMINDER', `${cid}_${day}_${lots[0][0]}`.slice(0, 120), [M.firstName(a.c.name), coins, M.fmtDate(first), a.c.balance], now));
        return { writes, result: 1 };
      }).catch(() => 0);
    }
    if (soon.length === 50) return { ...out, done: false };
  }

  // 3. reserved/requested rewards whose hold has run out
  const holds = await d.fs.query({ collection: 'loyaltyRedemptions', where: [['status', 'IN', M.OPEN_REDEMPTION], ['holdUntil', 'LESS_THAN_OR_EQUAL', now]], orderBy: [['holdUntil', 'ASCENDING']], limit: 10 }, token);
  for (const h of holds) {
    if (budget-- <= 0) return { ...out, done: false };
    const ok = await redemptionAction(d, SYSTEM, h.id, 'expire', { note: 'Hold period ended' }).then(() => 1, () => 0);
    out.holdsExpired += ok;
  }
  if (holds.length === 10) out.done = false;
  return out;
}

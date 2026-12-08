/* =====================================================================
   EDEN GLOW REWARDS — admin API.
   ---------------------------------------------------------------------
   Reads: loyalty* collections, straight from Firestore (firestore.rules
          let the owner READ them, never write them).
   Writes: every change (settings, rewards, coins, redemptions, consent,
          referrals) is a POST to the Cloudflare Worker with the owner's
          Firebase ID token. The Worker re-checks the owner, computes all
          amounts itself and writes as the Loyalty Bot. The browser never
          sends a balance or a reward cost that is trusted.
   Demo mode (VITE_ADMIN_DEMO=true): rewards need the real backend, so
   every call explains that instead of inventing data.
   ===================================================================== */
import { collection, doc, documentId, getCountFromServer, getDoc, getDocs, limit, orderBy, query, where, type DocumentData, type QueryConstraint } from 'firebase/firestore';
import { firebase } from '../../lib/firebase.ts';
import { workerUrl } from '../../lib/firebaseConfig.ts';
import { ApiError } from './engine.ts';
import { pageConstraints } from './firestorePaging.ts';
import type { PageRequest } from '../lib/paging.ts';
import { USING_MOCK } from './index.ts';
import { adminGuard } from './firestoreApi.ts';
import {
  defaultSettings,
  type AuditEntry,
  type EarnResult,
  type InvoiceShare,
  type InvoiceShareCreated,
  type LedgerEntry,
  type LoyaltySettings,
  type Lot,
  type Member,
  type OutboxMessage,
  type Redemption,
  type RedemptionAction,
  type RedemptionStatus,
  type Referral,
  type Reward,
  type RewardInput,
  type WorkerStatus,
} from '../lib/loyalty.ts';

const demoOnly = () => {
  throw new ApiError(503, 'Eden Glow Rewards works only with the real Firebase backend (it is not available in demo mode).');
};
/**
 * The owner is already verified when Firestore refuses a rewards read, so a refusal means the
 * Firestore rules in use don't include the Eden Glow Rewards section (they were not published yet).
 * Say exactly that instead of the generic "sign in again".
 */
export const REWARDS_RULES_MESSAGE =
  'Your owner account is signed in and verified, but Firestore refused to read the rewards data. The Firestore rules published in Firebase do not include the Eden Glow Rewards section yet — publish firestore.rules (firebase deploy --only firestore:rules) to switch it on.';
export function explainRewardsError(e: unknown): unknown {
  if (e instanceof ApiError && e.status === 403 && e.code === 'rules-denied') return new ApiError(403, REWARDS_RULES_MESSAGE, undefined, 'rules-denied');
  return e;
}
const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => {
  if (USING_MOCK) return demoOnly as unknown as (...args: A) => Promise<R>;
  const guarded = adminGuard(fn);
  return async (...args: A): Promise<R> => {
    try {
      return (await guarded(...args)) as R;
    } catch (e) {
      throw explainRewardsError(e);
    }
  };
};

/** One line of the Rewards setup checklist. */
export interface SetupCheck {
  id: 'owner' | 'rules' | 'workerUrl' | 'worker' | 'bot';
  label: string;
  ok: boolean | null;
  detail: string;
}

/** POST to the Worker as the signed-in owner; its messages are written for the owner. */
async function worker<T>(path: string, body: unknown = {}): Promise<T> {
  if (!workerUrl) throw new ApiError(503, 'The rewards service is not set up yet: VITE_WORKER_URL (the Rewards Worker address) is empty in this build.');
  const user = firebase().auth.currentUser;
  if (!user) throw new ApiError(401, 'Your session has expired. Please sign in again.');
  let res: Response;
  try {
    res = await fetch(`${workerUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
    });
  } catch {
    throw new ApiError(503, 'Can’t reach the rewards service. Check the internet connection and try again.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string; fields?: Record<string, string> | null } }) | null;
  if (!res.ok) {
    const fields = data?.error?.fields ? Object.fromEntries(Object.entries(data.error.fields).map(([k, v]) => [k.replace(/^.*\./, ''), v])) : undefined;
    throw new ApiError(res.status === 400 ? 422 : res.status, data?.error?.message || 'Something went wrong. Please try again.', fields);
  }
  return data as T;
}

const db = () => firebase().db;
const rows = async <T>(name: string, ...c: QueryConstraint[]): Promise<T[]> =>
  (await getDocs(query(collection(db(), name), ...c))).docs.map((d) => ({ id: d.id, ...(d.data() as DocumentData) }) as T);
const one = async <T>(name: string, id: string): Promise<T | null> => {
  const s = await getDoc(doc(db(), name, id));
  return s.exists() ? ({ id: s.id, ...s.data() } as T) : null;
};
/** Firestore allows 30 values in one `in` filter. */
const chunks = <T>(list: T[], size = 30): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
/** One page of a customer's records, newest first, with the total for the pager. */
async function customerPage<T>(name: string, sortField: string, customerId: string, request: PageRequest): Promise<{ items: T[]; count: number }> {
  const mine = where('customerId', '==', customerId);
  const [items, total] = await Promise.all([rows<T>(name, mine, ...pageConstraints(sortField, 'desc', request)), getCountFromServer(query(collection(db(), name), mine))]);
  return { items, count: total.data().count };
}
const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export async function readProgram(): Promise<LoyaltySettings> {
  const s = (await getDoc(doc(db(), 'loyaltySettings', 'program'))).data() as Partial<LoyaltySettings> | undefined;
  const base = defaultSettings();
  if (!s) return base;
  return { ...base, ...s, serviceCoins: s.serviceCoins || {}, whatsapp: { ...base.whatsapp, ...(s.whatsapp || {}), templates: { ...base.whatsapp.templates, ...(s.whatsapp?.templates || {}) } } };
}

/**
 * What is and isn't set up, checked one step at a time so the owner sees the exact missing piece
 * (owner record → Firestore rules → Worker address → Worker reachable → Loyalty Bot secrets).
 */
async function diagnose(): Promise<SetupCheck[]> {
  const checks: SetupCheck[] = [];
  const owner = await adminGuard(async () => true)().then(
    () => ({ ok: true, detail: 'Signed in with the account listed in admins/{uid}.' }),
    (e) => ({ ok: false, detail: asMessage(e) }),
  );
  checks.push({ id: 'owner', label: 'Owner account', ...owner });
  if (!owner.ok) return checks;
  const rules = await getDoc(doc(db(), 'loyaltySettings', 'program')).then(
    () => ({ ok: true, detail: 'Firestore lets the owner read rewards data.' }),
    (e) =>
      (e as { code?: string })?.code === 'permission-denied'
        ? { ok: false, detail: 'The published Firestore rules have no Eden Glow Rewards section. Publish firestore.rules.' }
        : { ok: null, detail: `Could not check: ${asMessage(e)}` },
  );
  checks.push({ id: 'rules', label: 'Firestore rules for Rewards', ...rules });
  checks.push({ id: 'workerUrl', label: 'Rewards Worker address', ok: !!workerUrl, detail: workerUrl ? 'VITE_WORKER_URL is set in this build.' : 'VITE_WORKER_URL is empty in this build (Cloudflare Pages → Settings → Variables), so saving and crediting coins cannot work yet.' });
  if (!workerUrl) return checks;
  const st = await worker<WorkerStatus>('/loyalty/status').then(
    (r) => ({ r, err: null as string | null }),
    (e) => ({ r: null, err: asMessage(e) }),
  );
  checks.push({ id: 'worker', label: 'Rewards Worker reachable', ok: !!st.r, detail: st.r ? 'The Worker answered and accepted your owner sign-in.' : st.err || 'No answer.' });
  if (st.r) checks.push({ id: 'bot', label: 'Loyalty Bot secrets', ok: st.r.botConfigured, detail: st.r.botConfigured ? 'LOYALTY_BOT_EMAIL / LOYALTY_BOT_PASSWORD are set on the Worker.' : 'Set LOYALTY_BOT_EMAIL and LOYALTY_BOT_PASSWORD as Worker secrets.' });
  return checks;
}
const asMessage = (e: unknown) => (e instanceof Error ? e.message : 'Unknown error');

export const loyaltyApi = {
  available: !USING_MOCK,
  newKey: key,
  status: guard(() => worker<WorkerStatus>('/loyalty/status')),
  /** Step-by-step setup check (never throws; each step says what is missing). */
  diagnose: USING_MOCK ? async (): Promise<SetupCheck[]> => [] : diagnose,

  settings: {
    get: guard(readProgram),
    /** Saved only after the Worker validates it; an audit entry records what changed. */
    save: guard((patch: Partial<LoyaltySettings>) => worker<LoyaltySettings>('/loyalty/settings', { patch })),
  },

  rewards: {
    list: guard(async () => (await rows<Reward>('loyaltyRewards')).sort((a, b) => Number(b.active) - Number(a.active) || a.coins - b.coins)),
    save: guard((id: string | null, reward: Partial<RewardInput>) => worker<Reward>('/loyalty/rewards/save', { id, reward })),
  },

  members: {
    get: guard((customerId: string) => one<Member>('loyaltyCustomers', customerId)),
    list: guard(async (max: number = 500) => rows<Member>('loyaltyCustomers', orderBy('lastActivityAt', 'desc'), limit(max))),
    enroll: guard((customerId: string, opts: { whatsappOptIn?: boolean; consentNote?: string; referrerId?: string | null } = {}) => worker<Member>('/loyalty/customers/enroll', { customerId, ...opts })),
    /** The latest entries (newest first). */
    ledger: guard(async (customerId: string, max: number = 200) => rows<LedgerEntry>('loyaltyTransactions', where('customerId', '==', customerId), orderBy('createdAt', 'desc'), limit(max))),
    /** One page of the coin history, plus which rows on it were reversed (the reversal may be on another page). */
    ledgerPage: guard(async (customerId: string, request: PageRequest) => {
      const page = await customerPage<LedgerEntry>('loyaltyTransactions', 'createdAt', customerId, request);
      const ids = page.items.filter((t) => t.amount !== 0).map((t) => t.id);
      const reversals = await Promise.all(chunks(ids).map((c) => rows<LedgerEntry>('loyaltyTransactions', where('reversesTxId', 'in', c))));
      return { ...page, reversed: reversals.flat().map((t) => t.reversesTxId as string) };
    }),
    /** Coin balance for each id (0 = no rewards account yet): one query per 30 customers, not one read each. */
    balances: guard(async (customerIds: string[]) => {
      const found = await Promise.all(chunks(customerIds).map((c) => rows<Member>('loyaltyCustomers', where(documentId(), 'in', c))));
      const balance = new Map(found.flat().map((m) => [m.customerId, m.balance]));
      return Object.fromEntries(customerIds.map((id) => [id, balance.get(id) ?? 0])) as Record<string, number>;
    }),
    lots: guard(async (customerId: string) => (await rows<Lot>('loyaltyLots', where('customerId', '==', customerId), limit(300))).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))),
    adjust: guard((customerId: string, amount: number, reason: string, requestId: string) => worker<{ txId: string; balance: number }>('/loyalty/coins/adjust', { customerId, amount, reason, requestId })),
  },

  ledger: {
    recent: guard(async (sinceIso: string, max: number = 1000) => rows<LedgerEntry>('loyaltyTransactions', where('createdAt', '>=', sinceIso), orderBy('createdAt', 'desc'), limit(max))),
    entry: guard((txId: string) => one<LedgerEntry>('loyaltyTransactions', txId)),
    reverse: guard((txId: string, reason: string) => worker<{ txId: string; balance: number }>('/loyalty/transactions/reverse', { txId, reason })),
  },

  invoices: {
    /** Earn coins for a fully paid invoice (the Worker checks payment and completion; safe to repeat). */
    process: guard((invoiceId: string, linkCustomerId?: string | null) => worker<EarnResult>('/loyalty/invoices/process', { invoiceId, linkCustomerId: linkCustomerId || null })),
    earning: guard((invoiceId: string) => one<LedgerEntry>('loyaltyTransactions', `earn_${invoiceId}`)),
    /** A private customer link (the token is returned once and never stored). */
    share: guard((invoiceId: string, days: number) => worker<InvoiceShareCreated>('/loyalty/invoices/share', { invoiceId, days })),
    revokeShare: guard((id: string, reason = '') => worker<{ id: string; revoked: true }>('/loyalty/invoices/share/revoke', { id, reason })),
    shares: guard(async (invoiceId: string) => (await rows<InvoiceShare>('invoiceShares', where('invoiceId', '==', invoiceId), limit(100))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
  },

  redemptions: {
    list: guard(async (statuses: RedemptionStatus[], max: number = 200) => (await rows<Redemption>('loyaltyRedemptions', where('status', 'in', statuses), limit(max))).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))),
    forCustomer: guard(async (customerId: string) => (await rows<Redemption>('loyaltyRedemptions', where('customerId', '==', customerId), limit(200))).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))),
    pageForCustomer: guard((customerId: string, request: PageRequest) => customerPage<Redemption>('loyaltyRedemptions', 'requestedAt', customerId, request)),
    get: guard((id: string) => one<Redemption>('loyaltyRedemptions', id)),
    create: guard((customerId: string, rewardId: string, requestId: string, note = '') => worker<Redemption>('/loyalty/redemptions/create', { customerId, rewardId, requestId, note })),
    act: guard((id: string, action: RedemptionAction, opts: { invoiceId?: string | null; note?: string } = {}) => worker<Redemption>('/loyalty/redemptions/action', { id, action, ...opts })),
  },

  referrals: {
    list: guard(async () => (await rows<Referral>('loyaltyReferrals', limit(500))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
    reject: guard((customerId: string, reason: string) => worker<{ ok: true }>('/loyalty/referrals/reject', { customerId, reason })),
  },

  expiry: {
    lots: guard(async (untilIso: string) => (await rows<Lot>('loyaltyLots', where('status', '==', 'OPEN'), where('expiresAt', '<=', untilIso), orderBy('expiresAt', 'asc'), limit(300))).filter((l) => l.remaining > 0)),
    runNow: guard(() => worker<{ job: unknown; outbox: unknown }>('/loyalty/jobs/run')),
  },

  whatsapp: {
    log: guard(async (status: OutboxMessage['status'] | 'ALL', max: number = 200) =>
      status === 'ALL'
        ? rows<OutboxMessage>('loyaltyOutbox', orderBy('createdAt', 'desc'), limit(max))
        : (await rows<OutboxMessage>('loyaltyOutbox', where('status', '==', status), limit(max))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    ),
    retry: guard((id: string) => worker<{ ok: true }>('/loyalty/outbox/retry', { id })),
  },

  audit: {
    list: guard(async (max: number = 300) => rows<AuditEntry>('loyaltyAudit', orderBy('at', 'desc'), limit(max))),
  },
};

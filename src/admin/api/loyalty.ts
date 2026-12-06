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
import { collection, doc, getDoc, getDocs, limit, orderBy, query, where, type DocumentData, type QueryConstraint } from 'firebase/firestore';
import { firebase } from '../../lib/firebase.ts';
import { workerUrl } from '../../lib/firebaseConfig.ts';
import { ApiError } from './engine.ts';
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
const guard = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => (USING_MOCK ? (demoOnly as unknown as (...args: A) => Promise<R>) : adminGuard(fn));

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
const key = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export async function readProgram(): Promise<LoyaltySettings> {
  const s = (await getDoc(doc(db(), 'loyaltySettings', 'program'))).data() as Partial<LoyaltySettings> | undefined;
  const base = defaultSettings();
  if (!s) return base;
  return { ...base, ...s, serviceCoins: s.serviceCoins || {}, whatsapp: { ...base.whatsapp, ...(s.whatsapp || {}), templates: { ...base.whatsapp.templates, ...(s.whatsapp?.templates || {}) } } };
}

export const loyaltyApi = {
  available: !USING_MOCK,
  newKey: key,
  status: guard(() => worker<WorkerStatus>('/loyalty/status')),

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
    ledger: guard(async (customerId: string, max: number = 200) => (await rows<LedgerEntry>('loyaltyTransactions', where('customerId', '==', customerId), limit(max))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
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

/* =====================================================================
   EDEN GLOW REWARDS — shapes and DISPLAY-ONLY helpers for the admin.
   ---------------------------------------------------------------------
   The browser only previews (e.g. "this bill will earn 70 coins"). The
   real amounts are always computed again by the Worker from the stored
   settings and ledger; nothing here can change a balance.
   Mirrors worker/src/loyalty/model.ts (keep the two in step).
   ===================================================================== */

export type RewardType = 'FREE_SERVICE' | 'DISCOUNT';
export type RedemptionStatus = 'REQUESTED' | 'RESERVED' | 'APPROVED' | 'REDEEMED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
export type RedemptionAction = 'reserve' | 'approve' | 'redeem' | 'cancel' | 'reject';
export type LedgerType = 'EARN' | 'REFERRAL_BONUS' | 'ADJUST_ADD' | 'ADJUST_DEDUCT' | 'RESERVE' | 'RELEASE' | 'REDEEM' | 'EXPIRE' | 'REVERSAL';
export type NotificationType = 'COIN_CREDIT' | 'MILESTONE' | 'REDEMPTION_RECEIVED' | 'REDEMPTION_CONFIRMED' | 'REDEMPTION_CANCELLED' | 'REFERRAL_CREDIT' | 'EXPIRY_REMINDER';
export const NOTIFICATION_TYPES: NotificationType[] = ['COIN_CREDIT', 'MILESTONE', 'REDEMPTION_RECEIVED', 'REDEMPTION_CONFIRMED', 'REDEMPTION_CANCELLED', 'REFERRAL_CREDIT', 'EXPIRY_REMINDER'];

export const NOTIFICATION_LABEL: Record<NotificationType | 'REPLY', string> = {
  COIN_CREDIT: 'Coins credited',
  MILESTONE: 'Reward unlocked',
  REDEMPTION_RECEIVED: 'Redemption received',
  REDEMPTION_CONFIRMED: 'Redemption confirmed',
  REDEMPTION_CANCELLED: 'Redemption cancelled',
  REFERRAL_CREDIT: 'Referral bonus',
  EXPIRY_REMINDER: 'Expiry reminder',
  REPLY: 'Reply to customer',
};
/** Template body variables, in order ({{1}}, {{2}}, …) — what to put in each template on Meta. */
export const TEMPLATE_PARAMS: Record<NotificationType, string[]> = {
  COIN_CREDIT: ['customer name', 'coins earned', 'coin balance'],
  MILESTONE: ['customer name', 'coin balance', 'rewards you can redeem now (one line)', 'how to redeem'],
  REDEMPTION_RECEIVED: ['customer name', 'reward', 'coins'],
  REDEMPTION_CONFIRMED: ['customer name', 'reward', 'coins used', 'coin balance'],
  REDEMPTION_CANCELLED: ['customer name', 'reward', 'coins returned', 'coin balance'],
  REFERRAL_CREDIT: ['customer name', 'bonus coins', 'friend’s first name', 'coin balance'],
  EXPIRY_REMINDER: ['customer name', 'coins expiring', 'expiry date', 'coin balance'],
};

export const LEDGER_LABEL: Record<LedgerType, string> = {
  EARN: 'Earned',
  REFERRAL_BONUS: 'Referral bonus',
  ADJUST_ADD: 'Added by admin',
  ADJUST_DEDUCT: 'Deducted by admin',
  RESERVE: 'Reserved for reward',
  RELEASE: 'Returned from reward',
  REDEEM: 'Reward redeemed',
  EXPIRE: 'Expired',
  REVERSAL: 'Reversal',
};
export const REVERSIBLE: LedgerType[] = ['EARN', 'REFERRAL_BONUS', 'ADJUST_ADD', 'ADJUST_DEDUCT'];
export const STATUS_LABEL: Record<RedemptionStatus, string> = {
  REQUESTED: 'Requested',
  RESERVED: 'Reserved',
  APPROVED: 'Approved',
  REDEEMED: 'Redeemed',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};
export const OPEN_STATUSES: RedemptionStatus[] = ['REQUESTED', 'RESERVED', 'APPROVED'];

export interface ServiceCoinRule {
  coins: number;
  enabled: boolean;
  description?: string;
}
export interface Tier {
  id: string;
  name: string;
  minCoins: number;
  benefits: string;
}
export interface LoyaltySettings {
  serviceCoins: Record<string, ServiceCoinRule>;
  expiryMonths: number;
  referralEnabled: boolean;
  referralBonus: number;
  holdDays: number;
  tiers: Tier[];
  reminderDays: number[];
  notifyEveryCredit: boolean;
  whatsapp: { enabled: boolean; templates: Record<NotificationType, { name: string; language: string }>; redeemInstructions: string };
  updatedAt?: string;
  updatedBy?: string;
}
/** Shown until the admin saves the programme for the first time (no service earns anything yet). */
export function defaultSettings(): LoyaltySettings {
  return {
    serviceCoins: {},
    expiryMonths: 12,
    referralEnabled: true,
    referralBonus: 100,
    holdDays: 30,
    tiers: [
      { id: 'bronze', name: 'Bronze', minCoins: 0, benefits: '' },
      { id: 'silver', name: 'Silver', minCoins: 500, benefits: '' },
      { id: 'gold', name: 'Gold', minCoins: 1000, benefits: '' },
      { id: 'platinum', name: 'Platinum', minCoins: 2000, benefits: '' },
    ],
    reminderDays: [30, 7],
    notifyEveryCredit: false,
    whatsapp: {
      enabled: false,
      templates: Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, { name: '', language: 'en' }])) as LoyaltySettings['whatsapp']['templates'],
      redeemInstructions: 'Reply with the reward code, or contact Eden Glow Studio reception to redeem.',
    },
  };
}

export interface Reward {
  id: string;
  code: string;
  name: string;
  description: string;
  type: RewardType;
  serviceId: string | null;
  serviceName: string | null;
  discountAmount: number | null;
  coins: number;
  active: boolean;
  validFrom: string | null;
  validUntil: string | null;
  maxPerCustomer: number | null;
  maxTotal: number | null;
  minInvoiceAmount: number | null;
  terms: string;
  claimedCount: number;
  redeemedCount: number;
  updatedAt?: string;
}
export type RewardInput = Omit<Reward, 'id' | 'serviceName' | 'claimedCount' | 'redeemedCount' | 'updatedAt'>;

export interface Member {
  customerId: string;
  name: string;
  phone: string;
  phoneKey: string | null;
  balance: number;
  reserved: number;
  lifetimeEarned: number;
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
  lastActivityAt: string;
  createdAt: string;
}
export interface Allocation {
  lotId: string;
  coins: number;
}
export interface CoinLine {
  serviceId: string;
  name: string;
  qty: number;
  coinsEach: number;
  coins: number;
}
export interface LedgerEntry {
  id: string;
  customerId: string;
  type: LedgerType;
  amount: number;
  balanceAfter: number;
  reservedAfter: number;
  invoiceId: string | null;
  invoiceNumber: string | null;
  redemptionId: string | null;
  rewardName: string | null;
  lines: CoinLine[];
  reason: string;
  reversesTxId: string | null;
  actorUid: string;
  createdAt: string;
  coinsUsed?: number;
  expiresAt?: string;
}
export interface Lot {
  id: string;
  customerId: string;
  sourceType: LedgerType;
  earned: number;
  remaining: number;
  expired: number;
  earnedAt: string;
  expiresAt: string;
  status: 'OPEN' | 'DEPLETED' | 'EXPIRED';
}
export interface Redemption {
  id: string;
  customerId: string;
  customerName: string;
  rewardId: string;
  reward: { name: string; code: string; type: RewardType; serviceId: string | null; serviceName: string | null; discountAmount: number | null; minInvoiceAmount: number | null; coins: number };
  coins: number;
  status: RedemptionStatus;
  source: 'ADMIN' | 'WHATSAPP';
  invoiceId: string | null;
  invoiceNumber: string | null;
  note: string;
  holdUntil: string;
  requestedAt: string;
  reservedAt: string | null;
  redeemedAt: string | null;
  closedAt: string | null;
  history: { status: RedemptionStatus; at: string; by: string; note: string }[];
}
export interface Referral {
  id: string;
  newCustomerId: string;
  newCustomerName: string;
  referrerId: string;
  referrerName: string;
  status: 'PENDING' | 'CREDITED' | 'REJECTED';
  bonusCoins: number | null;
  invoiceId: string | null;
  reason: string;
  createdAt: string;
}
export interface OutboxMessage {
  id: string;
  customerId: string | null;
  phone: string | null;
  kind: 'template' | 'text';
  type: NotificationType | 'REPLY';
  template: string | null;
  params: string[];
  text: string | null;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';
  skipReason: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  statusAt: string | null;
}
export interface AuditEntry {
  id: string;
  action: string;
  actorUid: string;
  target: string;
  reason: string;
  summary: Record<string, unknown>;
  at: string;
}
export interface EarnResult {
  status: 'credited' | 'already-credited';
  txId: string;
  customerId: string;
  coins: number;
  balance: number;
  lines: CoinLine[];
  unlocked: string[];
  referralBonus: number;
}
export interface WorkerStatus {
  botConfigured: boolean;
  whatsappConfigured: boolean;
  webhookConfigured: boolean;
}

/* ---------------- display-only previews ---------------- */
export function previewCoins(lines: { serviceId: string; name: string; qty: number }[], settings: Pick<LoyaltySettings, 'serviceCoins'>, freeUnits: Record<string, number> = {}): { lines: CoinLine[]; total: number } {
  const left = { ...freeUnits };
  const out = lines.map((l) => {
    const rule = settings.serviceCoins[l.serviceId];
    const qty = Math.max(0, Math.floor(Number(l.qty) || 0));
    const free = Math.min(qty, left[l.serviceId] || 0);
    left[l.serviceId] = (left[l.serviceId] || 0) - free;
    const coinsEach = rule && rule.enabled ? rule.coins : 0;
    return { serviceId: l.serviceId, name: l.name, qty: qty - free, coinsEach, coins: coinsEach * (qty - free) };
  });
  return { lines: out, total: out.reduce((s, l) => s + l.coins, 0) };
}
export function tierFor(lifetimeEarned: number, tiers: Tier[]): Tier {
  const sorted = [...tiers].sort((a, b) => a.minCoins - b.minCoins);
  let t = sorted[0];
  for (const x of sorted) if (lifetimeEarned >= x.minCoins) t = x;
  return t;
}
export function nextTier(lifetimeEarned: number, tiers: Tier[]): Tier | null {
  return [...tiers].sort((a, b) => a.minCoins - b.minCoins).find((t) => t.minCoins > lifetimeEarned) || null;
}
const todayIso = () => new Date().toISOString().slice(0, 10);
export function rewardOpen(r: Reward, day = todayIso()): boolean {
  return r.active && (!r.validFrom || day >= r.validFrom) && (!r.validUntil || day <= r.validUntil) && (r.maxTotal === null || r.claimedCount < r.maxTotal);
}
export const affordable = (rewards: Reward[], balance: number) => rewards.filter((r) => rewardOpen(r) && r.coins <= balance).sort((a, b) => b.coins - a.coins);
export const newlyUnlocked = (rewards: Reward[], before: number, after: number) => affordable(rewards, after).filter((r) => r.coins > before);
export const rewardTag = (redemptionId: string) => `[reward:${redemptionId}]`;
export const rewardTagsIn = (text: string) => [...String(text || '').matchAll(/\[reward:(rd_[a-z0-9_]{6,40})\]/g)].map((m) => m[1]);
export const coins = (n: number | null | undefined) => `${new Intl.NumberFormat('en-IN').format(Number(n) || 0)} coins`;

/* ---------------- private customer invoice links ---------------- */
/** invoiceShares/{sha256(token)} — written only by the Worker. */
export interface InvoiceShare {
  id: string;
  invoiceId: string;
  customerId: string | null;
  createdAt: string;
  expiresAt: string;
  createdBy: string;
  revoked: boolean;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string;
}
export interface InvoiceShareCreated {
  id: string;
  token: string;
  invoiceId: string;
  expiresAt: string;
}
export const SHARE_DAY_CHOICES = [7, 30, 90, 365] as const;
/** The customer page keeps the token after "#", so it is never sent to a server log or a Referer header. */
export const invoiceLinkUrl = (origin: string, token: string) => `${origin.replace(/\/+$/, '')}/bill#${token}`;
export const shareState = (s: Pick<InvoiceShare, 'revoked' | 'expiresAt'>, nowIso: string): 'active' | 'revoked' | 'expired' => (s.revoked ? 'revoked' : s.expiresAt > nowIso ? 'active' : 'expired');

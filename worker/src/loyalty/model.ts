/* =====================================================================
   EDEN GLOW REWARDS — PURE BUSINESS RULES (no I/O; unit-tested).
   ---------------------------------------------------------------------
   Nothing here hard-codes a business value: coins per service, reward
   costs, expiry, referral bonus, membership thresholds and WhatsApp
   templates all come from loyaltySettings/program and loyaltyRewards,
   which only the salon admin changes (through the Worker).

   Coins: whole numbers. Each credit is a "lot" that expires after the
   expiry period in force when it was earned. Spending always takes the
   oldest unexpired lots first (FIFO) and exactly the reward's cost.
   ===================================================================== */

export type RewardType = 'FREE_SERVICE' | 'DISCOUNT';
export type RedemptionStatus = 'REQUESTED' | 'RESERVED' | 'APPROVED' | 'REDEEMED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
export type RedemptionAction = 'reserve' | 'approve' | 'redeem' | 'cancel' | 'reject' | 'expire';
export type LedgerType =
  | 'EARN'
  | 'REFERRAL_BONUS'
  | 'ADJUST_ADD'
  | 'ADJUST_DEDUCT'
  | 'RESERVE'
  | 'RELEASE'
  | 'REDEEM'
  | 'EXPIRE'
  | 'REVERSAL';
export type NotificationType =
  | 'COIN_CREDIT'
  | 'MILESTONE'
  | 'REDEMPTION_RECEIVED'
  | 'REDEMPTION_CONFIRMED'
  | 'REDEMPTION_CANCELLED'
  | 'REFERRAL_CREDIT'
  | 'EXPIRY_REMINDER';

export const NOTIFICATION_TYPES: NotificationType[] = [
  'COIN_CREDIT',
  'MILESTONE',
  'REDEMPTION_RECEIVED',
  'REDEMPTION_CONFIRMED',
  'REDEMPTION_CANCELLED',
  'REFERRAL_CREDIT',
  'EXPIRY_REMINDER',
];

/** Body variables each WhatsApp template must have, in order ({{1}}, {{2}}, …). */
export const TEMPLATE_PARAMS: Record<NotificationType, string[]> = {
  COIN_CREDIT: ['customer name', 'coins earned', 'coin balance'],
  MILESTONE: ['customer name', 'coin balance', 'rewards you can redeem now (one line)', 'how to redeem'],
  REDEMPTION_RECEIVED: ['customer name', 'reward', 'coins'],
  REDEMPTION_CONFIRMED: ['customer name', 'reward', 'coins used', 'coin balance'],
  REDEMPTION_CANCELLED: ['customer name', 'reward', 'coins returned', 'coin balance'],
  REFERRAL_CREDIT: ['customer name', 'bonus coins', 'friend’s first name', 'coin balance'],
  EXPIRY_REMINDER: ['customer name', 'coins expiring', 'expiry date', 'coin balance'],
};

export interface ServiceCoinRule {
  coins: number;
  enabled: boolean;
  /** Optional note shown to the owner (e.g. "Double coins in December"). */
  description?: string;
}
export interface Tier {
  id: string;
  name: string;
  minCoins: number;
  benefits: string;
}
export interface TemplateRef {
  name: string;
  language: string;
}
export interface LoyaltySettings {
  serviceCoins: Record<string, ServiceCoinRule>;
  expiryMonths: number;
  referralEnabled: boolean;
  referralBonus: number;
  /** Days a reserved reward is held before it expires and the coins return. */
  holdDays: number;
  tiers: Tier[];
  reminderDays: number[];
  /** Also message after every credit (otherwise only when a new reward is unlocked). */
  notifyEveryCredit: boolean;
  whatsapp: {
    enabled: boolean;
    templates: Record<NotificationType, TemplateRef>;
    redeemInstructions: string;
  };
  updatedAt?: string;
  updatedBy?: string;
}

/** A blank programme: no service earns coins until the admin sets it (nothing is hard-coded). */
export function defaultSettings(): LoyaltySettings {
  const templates = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, { name: '', language: 'en' }])) as Record<NotificationType, TemplateRef>;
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
    whatsapp: { enabled: false, templates, redeemInstructions: 'Reply with the reward code, or contact Eden Glow Studio reception to redeem.' },
  };
}

export interface Reward {
  id: string;
  code: string;
  name: string;
  description: string;
  type: RewardType;
  /** FREE_SERVICE: the salon service given free. */
  serviceId: string | null;
  serviceName: string | null;
  /** DISCOUNT: rupees off eligible services. */
  discountAmount: number | null;
  coins: number;
  active: boolean;
  validFrom: string | null;
  validUntil: string | null;
  maxPerCustomer: number | null;
  maxTotal: number | null;
  minInvoiceAmount: number | null;
  terms: string;
  /** Currently reserved or redeemed (for maxTotal). */
  claimedCount: number;
  redeemedCount: number;
}

export interface LotLike {
  id: string;
  remaining: number;
  expiresAt: string;
  earnedAt: string;
}
export interface Allocation {
  lotId: string;
  coins: number;
}

/* ---------------- validation ---------------- */
export class RuleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'RuleError';
  }
}
const bad = (message: string, fields?: Record<string, string>): never => {
  throw new RuleError(400, 'invalid-argument', message, fields);
};

export const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const SERVICE_ID = /^[A-Za-z0-9_-]{1,100}$/;
export const isServiceId = (v: unknown): v is string => typeof v === 'string' && SERVICE_ID.test(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Merge an admin's settings change into the current settings, validating every field it touches. */
export function applySettingsPatch(current: LoyaltySettings, patch: Record<string, unknown>): LoyaltySettings {
  const next: LoyaltySettings = structuredClone(current);
  const fields: Record<string, string> = {};
  if (patch.serviceCoins !== undefined) {
    if (!patch.serviceCoins || typeof patch.serviceCoins !== 'object') bad('Service coins must be a list.');
    for (const [id, rule] of Object.entries(patch.serviceCoins as Record<string, unknown>)) {
      if (!isServiceId(id)) bad('Unknown service.');
      if (rule === null) {
        delete next.serviceCoins[id];
        continue;
      }
      const r = rule as Partial<ServiceCoinRule>;
      if (!isInt(r.coins, 0, 100000)) fields[`serviceCoins.${id}`] = 'Coins must be a whole number from 0 to 100,000.';
      else if (r.description !== undefined && (typeof r.description !== 'string' || r.description.length > 120)) fields[`serviceCoins.${id}`] = 'The reward description can be up to 120 characters.';
      else {
        const description = typeof r.description === 'string' ? r.description.trim().replace(/\s+/g, ' ') : '';
        next.serviceCoins[id] = { coins: r.coins, enabled: r.enabled !== false, ...(description ? { description } : {}) };
      }
    }
    if (Object.keys(next.serviceCoins).length > 1000) bad('Too many services.');
  }
  if (patch.expiryMonths !== undefined) {
    if (!isInt(patch.expiryMonths, 1, 120)) fields.expiryMonths = 'Choose 1 to 120 months.';
    else next.expiryMonths = patch.expiryMonths;
  }
  if (patch.referralBonus !== undefined) {
    if (!isInt(patch.referralBonus, 0, 100000)) fields.referralBonus = 'Use a whole number from 0 to 100,000.';
    else next.referralBonus = patch.referralBonus;
  }
  if (patch.referralEnabled !== undefined) next.referralEnabled = patch.referralEnabled === true;
  if (patch.holdDays !== undefined) {
    if (!isInt(patch.holdDays, 1, 365)) fields.holdDays = 'Choose 1 to 365 days.';
    else next.holdDays = patch.holdDays;
  }
  if (patch.notifyEveryCredit !== undefined) next.notifyEveryCredit = patch.notifyEveryCredit === true;
  if (patch.reminderDays !== undefined) {
    const d = patch.reminderDays;
    if (!Array.isArray(d) || d.length > 4 || !d.every((x) => isInt(x, 1, 180)) || new Set(d).size !== d.length) fields.reminderDays = 'Up to 4 different reminders, each 1 to 180 days before expiry.';
    else next.reminderDays = [...(d as number[])].sort((a, b) => b - a);
  }
  if (patch.tiers !== undefined) {
    const tiers = patch.tiers as Partial<Tier>[];
    const ok =
      Array.isArray(tiers) &&
      tiers.length >= 1 &&
      tiers.length <= 8 &&
      tiers.every((t) => t && /^[a-z0-9-]{1,30}$/.test(String(t.id)) && str(t.name, 40).length >= 1 && isInt(t.minCoins, 0, 10_000_000));
    if (!ok) fields.tiers = 'Each level needs a name and a whole-number coin threshold.';
    else {
      const sorted = tiers.map((t) => ({ id: String(t.id), name: str(t.name, 40), minCoins: t.minCoins as number, benefits: str(t.benefits, 300) })).sort((a, b) => a.minCoins - b.minCoins);
      if (sorted[0].minCoins !== 0) fields.tiers = 'The first level must start at 0 coins.';
      else if (new Set(sorted.map((t) => t.minCoins)).size !== sorted.length || new Set(sorted.map((t) => t.id)).size !== sorted.length) fields.tiers = 'Each level needs its own threshold.';
      else next.tiers = sorted;
    }
  }
  if (patch.whatsapp !== undefined) {
    const w = patch.whatsapp as Partial<LoyaltySettings['whatsapp']>;
    if (!w || typeof w !== 'object') bad('Invalid WhatsApp settings.');
    if (w.enabled !== undefined) next.whatsapp.enabled = w.enabled === true;
    if (w.redeemInstructions !== undefined) next.whatsapp.redeemInstructions = sanitizeParam(str(w.redeemInstructions, 300));
    if (w.templates !== undefined) {
      for (const [type, ref] of Object.entries(w.templates as Record<string, Partial<TemplateRef>>)) {
        if (!NOTIFICATION_TYPES.includes(type as NotificationType)) continue;
        const name = str(ref?.name, 512);
        const language = str(ref?.language, 10) || 'en';
        if (name && !/^[a-z0-9_]{1,512}$/.test(name)) fields[`templates.${type}`] = 'Template names use lowercase letters, numbers and _.';
        else if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) fields[`templates.${type}`] = 'Language code like en or en_US.';
        else next.whatsapp.templates[type as NotificationType] = { name, language };
      }
    }
  }
  if (Object.keys(fields).length) bad('Please check the highlighted settings.', fields);
  return next;
}

export interface RewardInput {
  code?: unknown;
  name?: unknown;
  description?: unknown;
  type?: unknown;
  serviceId?: unknown;
  discountAmount?: unknown;
  coins?: unknown;
  active?: unknown;
  validFrom?: unknown;
  validUntil?: unknown;
  maxPerCustomer?: unknown;
  maxTotal?: unknown;
  minInvoiceAmount?: unknown;
  terms?: unknown;
}

const optInt = (v: unknown, min: number, max: number, field: string, fields: Record<string, string>, msg: string): number | null => {
  if (v === null || v === undefined || v === '') return null;
  if (!isInt(v, min, max)) {
    fields[field] = msg;
    return null;
  }
  return v;
};
const optDate = (v: unknown, field: string, fields: Record<string, string>): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v))) {
    fields[field] = 'Use a valid date.';
    return null;
  }
  return v;
};

/** Validated reward fields (the service name is filled in by the caller from the real service). */
export function validateReward(input: RewardInput): Omit<Reward, 'id' | 'serviceName' | 'claimedCount' | 'redeemedCount'> {
  const fields: Record<string, string> = {};
  const name = str(input.name, 80);
  if (name.length < 2) fields.name = 'Give the reward a name.';
  const code = str(input.code, 16).toUpperCase();
  if (!/^[A-Z0-9]{3,16}$/.test(code)) fields.code = 'Code: 3–16 letters or numbers, e.g. HAIRCUT.';
  const type = input.type === 'DISCOUNT' ? 'DISCOUNT' : input.type === 'FREE_SERVICE' ? 'FREE_SERVICE' : null;
  if (!type) fields.type = 'Choose a reward type.';
  const serviceId = type === 'FREE_SERVICE' ? (isServiceId(input.serviceId) ? input.serviceId : null) : null;
  if (type === 'FREE_SERVICE' && !serviceId) fields.serviceId = 'Choose the service given free.';
  const discountAmount = type === 'DISCOUNT' ? optInt(input.discountAmount, 1, 100000, 'discountAmount', fields, 'Discount: ₹1 to ₹1,00,000.') : null;
  if (type === 'DISCOUNT' && discountAmount === null && !fields.discountAmount) fields.discountAmount = 'Enter the discount in rupees.';
  if (!isInt(input.coins, 1, 1_000_000)) fields.coins = 'Coins: a whole number from 1.';
  const validFrom = optDate(input.validFrom, 'validFrom', fields);
  const validUntil = optDate(input.validUntil, 'validUntil', fields);
  if (validFrom && validUntil && validUntil < validFrom) fields.validUntil = 'Must be on or after the start date.';
  const maxPerCustomer = optInt(input.maxPerCustomer, 1, 1000, 'maxPerCustomer', fields, 'A whole number from 1, or leave empty.');
  const maxTotal = optInt(input.maxTotal, 1, 1_000_000, 'maxTotal', fields, 'A whole number from 1, or leave empty.');
  const minInvoiceAmount = optInt(input.minInvoiceAmount, 0, 10_000_000, 'minInvoiceAmount', fields, 'Whole rupees, or leave empty.');
  if (Object.keys(fields).length) bad('Please check the highlighted fields.', fields);
  return {
    code,
    name,
    description: str(input.description, 300),
    type: type as RewardType,
    serviceId,
    discountAmount,
    coins: input.coins as number,
    active: input.active !== false,
    validFrom,
    validUntil,
    maxPerCustomer,
    maxTotal,
    minInvoiceAmount,
    terms: str(input.terms, 1000),
  };
}

/* ---------------- earning ---------------- */
export interface BillLine {
  serviceId: string;
  name: string;
  qty: number;
}
export interface CoinLine {
  serviceId: string;
  name: string;
  qty: number;
  coinsEach: number;
  coins: number;
}

/** Coins for a bill from the CURRENT service settings. `freeUnits` = units given free by a reward (they earn nothing). */
export function coinsForBill(lines: BillLine[], settings: Pick<LoyaltySettings, 'serviceCoins'>, freeUnits: Record<string, number> = {}): { lines: CoinLine[]; total: number } {
  const left = { ...freeUnits };
  const out: CoinLine[] = [];
  for (const l of lines) {
    const rule = settings.serviceCoins[l.serviceId];
    const qty = Math.max(0, Math.floor(l.qty || 0));
    const free = Math.min(qty, left[l.serviceId] || 0);
    left[l.serviceId] = (left[l.serviceId] || 0) - free;
    const coinsEach = rule && rule.enabled ? rule.coins : 0;
    out.push({ serviceId: l.serviceId, name: l.name, qty: qty - free, coinsEach, coins: coinsEach * (qty - free) });
  }
  return { lines: out, total: out.reduce((s, l) => s + l.coins, 0) };
}

/* ---------------- membership ---------------- */
export function tierFor(lifetimeEarned: number, tiers: Tier[]): Tier {
  const sorted = [...tiers].sort((a, b) => a.minCoins - b.minCoins);
  let t = sorted[0];
  for (const x of sorted) if (lifetimeEarned >= x.minCoins) t = x;
  return t;
}

/* ---------------- rewards ---------------- */
export const dayOf = (iso: string) => iso.slice(0, 10);

export function rewardOpen(r: Pick<Reward, 'active' | 'validFrom' | 'validUntil' | 'maxTotal' | 'claimedCount'>, nowIso: string): boolean {
  const day = dayOf(nowIso);
  if (!r.active) return false;
  if (r.validFrom && day < r.validFrom) return false;
  if (r.validUntil && day > r.validUntil) return false;
  if (r.maxTotal !== null && r.claimedCount >= r.maxTotal) return false;
  return true;
}

/** Rewards the customer can afford now, most valuable first. */
export function affordableRewards<R extends Reward>(rewards: R[], balance: number, nowIso: string): R[] {
  return rewards.filter((r) => rewardOpen(r, nowIso) && r.coins <= balance).sort((a, b) => b.coins - a.coins || a.name.localeCompare(b.name));
}

/** Rewards that a credit from `before` to `after` coins newly makes affordable (a milestone). */
export function newlyUnlocked<R extends Reward>(rewards: R[], before: number, after: number, nowIso: string): R[] {
  return affordableRewards(rewards, after, nowIso).filter((r) => r.coins > before);
}

/* ---------------- spending (FIFO) ---------------- */
export const lotOrder = (a: LotLike, b: LotLike) => a.expiresAt.localeCompare(b.expiresAt) || a.earnedAt.localeCompare(b.earnedAt) || a.id.localeCompare(b.id);

/** Exactly `amount` coins from the oldest unexpired lots first; null if they don't hold enough. */
export function allocateFifo(lots: LotLike[], amount: number, nowIso: string): Allocation[] | null {
  if (!isInt(amount, 1, Number.MAX_SAFE_INTEGER)) return null;
  const live = lots.filter((l) => l.remaining > 0 && l.expiresAt > nowIso).sort(lotOrder);
  const out: Allocation[] = [];
  let need = amount;
  for (const l of live) {
    if (!need) break;
    const take = Math.min(l.remaining, need);
    out.push({ lotId: l.id, coins: take });
    need -= take;
  }
  return need === 0 ? out : null;
}

/* ---------------- redemptions ---------------- */
export const REDEMPTION_FROM: Record<RedemptionAction, RedemptionStatus[]> = {
  reserve: ['REQUESTED'],
  approve: ['RESERVED'],
  redeem: ['RESERVED', 'APPROVED'],
  cancel: ['REQUESTED', 'RESERVED', 'APPROVED'],
  reject: ['REQUESTED', 'RESERVED'],
  expire: ['REQUESTED', 'RESERVED', 'APPROVED'],
};
export const REDEMPTION_TO: Record<RedemptionAction, RedemptionStatus> = {
  reserve: 'RESERVED',
  approve: 'APPROVED',
  redeem: 'REDEEMED',
  cancel: 'CANCELLED',
  reject: 'REJECTED',
  expire: 'EXPIRED',
};
/** Statuses in which the reward's coins are held (taken from the balance but not yet spent). */
export const HOLDS_COINS: RedemptionStatus[] = ['RESERVED', 'APPROVED'];
export const OPEN_REDEMPTION: RedemptionStatus[] = ['REQUESTED', 'RESERVED', 'APPROVED'];

/** "[reward:rd_…]" marks a reward applied to an invoice (in its discount reason). */
export const REWARD_TAG = /\[reward:(rd_[a-z0-9_]{6,40})\]/g;
export const rewardTag = (redemptionId: string) => `[reward:${redemptionId}]`;
export function rewardTagsIn(text: string): string[] {
  return [...String(text || '').matchAll(REWARD_TAG)].map((m) => m[1]);
}

/* ---------------- dates, ids, phones ---------------- */
export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString();
}
export const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86400e3).toISOString();

export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}_${[...b].map((x) => (x % 36).toString(36)).join('')}`;
}
/** A safe document id from a client idempotency key (or a fresh one). */
export function idFromKey(prefix: string, key: unknown): string {
  return typeof key === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(key) ? `${prefix}_${key.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)}` : newId(prefix);
}

/** Mobile number as WhatsApp sends it: country code + number, digits only (India default). */
export function normalizePhone(raw: unknown, countryCode = '91'): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(d)) return countryCode + d;
  if (/^0[6-9]\d{9}$/.test(d)) return countryCode + d.slice(1);
  if (d.length === 12 && d.startsWith(countryCode)) return d;
  if (d.length >= 11 && d.length <= 15 && !d.startsWith('0')) return d;
  return null;
}

/* ---------------- WhatsApp text ---------------- */
/** Meta rejects template variables with new lines, tabs or 4+ spaces in a row. */
export function sanitizeParam(v: unknown, max = 900): string {
  const s = String(v ?? '')
    .replace(/[\r\n\t]+/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s || '-';
}
export function rewardListText(rewards: Pick<Reward, 'name' | 'coins' | 'code'>[], max = 8): string {
  const shown = rewards.slice(0, max).map((r, i) => `${i + 1}. ${r.name} – ${r.coins} coins (code ${r.code})`);
  if (rewards.length > max) shown.push(`and ${rewards.length - max} more`);
  return sanitizeParam(shown.join(' · '));
}
export const firstName = (name: string) => String(name || '').trim().split(/\s+/)[0] || 'there';
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

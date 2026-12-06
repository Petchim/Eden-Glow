/* =====================================================================
   PRIVATE INVOICE LINKS — a customer opens their bill without logging in.
   ---------------------------------------------------------------------
   Owner only (POST, admin CORS):
     /loyalty/invoices/share          { invoiceId, days }  → { token, id, expiresAt }   (token shown once)
     /loyalty/invoices/share/revoke   { id, reason? }
   Public (POST, site origins only):
     /bill/view                       { token }  → that one invoice, the customer's coins

   - The token is 32 random bytes (crypto.getRandomValues), base64url.
   - Only its SHA-256 is stored: invoiceShares/{sha256(token)}. A database
     reader cannot rebuild a working link, and an id never reveals a token.
   - A link opens exactly one issued invoice, until it expires or the owner
     revokes it. Every failure gives the same answer ("not valid or expired"),
     so a link cannot be probed.
   - Customer data returned is the minimum for a bill: name and a masked
     mobile number; no email, notes, staff notes or internal reasons.
   ===================================================================== */
import type { Doc } from '../firestore/rest.js';
import { HttpError } from '../http.js';
import * as L from './ledger.js';
import * as M from './model.js';
import { sha256Hex } from './whatsapp.js';

export const SHARE_DAYS_MIN = 1;
export const SHARE_DAYS_MAX = 365;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const HISTORY_MAX = 25;

export const shareCol = (id: string) => `invoiceShares/${id}`;

/** 256-bit random token, base64url without padding (43 characters). */
export function newShareToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export const isShareToken = (t: unknown): t is string => typeof t === 'string' && TOKEN_RE.test(t);
export const shareIdFor = (token: string) => sha256Hex(`invoice-share:${token}`);

/** "+91 ••••• •4321" — enough for the customer to recognise, useless to anyone else. */
export function maskPhone(phone: string): string {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length < 4) return '';
  return `•••••• ${d.slice(-4)}`;
}

const fail = (status: number, code: string, message: string): never => {
  throw new HttpError(status, code, message);
};
const INVALID = () => fail(404, 'link-invalid', 'This invoice link is not valid or has expired. Please ask Eden Glow Studio for a new link.');

interface ShareDoc {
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

/* ---------------- owner: create / revoke ---------------- */
export async function createShare(d: L.LoyaltyDeps, actor: L.Actor, invoiceId: string, days: unknown) {
  const now = d.now?.() ?? new Date().toISOString();
  L.requireId(invoiceId, 'invoice');
  if (!M.isInt(days, SHARE_DAYS_MIN, SHARE_DAYS_MAX)) fail(400, 'invalid-argument', `Choose a link validity of ${SHARE_DAYS_MIN} to ${SHARE_DAYS_MAX} days.`);
  if (!actor.token) fail(401, 'unauthenticated', 'Please sign in again.');
  // read with the owner's own token: proves they can see this invoice
  const inv = await d.fs.get(`invoices/${invoiceId}`, actor.token!);
  if (!inv) fail(404, 'not-found', 'Invoice not found.');
  if (inv!.data.status !== 'issued') fail(409, 'not-issued', 'Only an issued invoice can be shared.');

  const token = newShareToken();
  const id = await shareIdFor(token);
  const expiresAt = M.addDays(now, days as number);
  const share: ShareDoc = {
    invoiceId,
    customerId: (inv!.data.customerId as string | null) ?? null,
    createdAt: now,
    expiresAt,
    createdBy: actor.uid,
    revoked: false,
    revokedAt: null,
    revokedBy: null,
    revokeReason: '',
  };
  await d.fs.commit(
    [
      { path: shareCol(id), data: share as unknown as Record<string, unknown>, mustNotExist: true },
      { path: L.COL.audit(M.newId('au')), data: { action: 'invoiceShare.create', actorUid: actor.uid, target: invoiceId, reason: '', summary: { shareId: id, expiresAt }, at: now }, mustNotExist: true },
    ],
    await d.bot(),
  );
  // the token leaves the Worker exactly once, here
  return { id, token, invoiceId, expiresAt };
}

export async function revokeShare(d: L.LoyaltyDeps, actor: L.Actor, id: string, reason: string) {
  const now = d.now?.() ?? new Date().toISOString();
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) fail(400, 'invalid-argument', 'Missing or invalid link.');
  const why = (typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : '').slice(0, 200);
  return L.runTx<{ id: string; revoked: true; already: boolean }>(d, async (r) => {
    const cur = await r.get(shareCol(id));
    if (!cur) fail(404, 'not-found', 'Link not found.');
    if (cur!.data.revoked === true) return { writes: [], result: { id, revoked: true, already: true } };
    return {
      writes: [
        { path: shareCol(id), data: { revoked: true, revokedAt: now, revokedBy: actor.uid, revokeReason: why }, mask: ['revoked', 'revokedAt', 'revokedBy', 'revokeReason'], mustExist: true },
        { path: L.COL.audit(M.newId('au')), data: { action: 'invoiceShare.revoke', actorUid: actor.uid, target: String(cur!.data.invoiceId), reason: why, summary: { shareId: id }, at: now }, mustNotExist: true },
      ],
      result: { id, revoked: true, already: false },
    };
  });
}

/* ---------------- public: view ---------------- */
export interface PublicInvoice {
  invoice: {
    number: string;
    date: string;
    issuedAt: string | null;
    customerName: string;
    customerPhone: string;
    items: { name: string; durationMin: number | null; price: number; qty: number; discount: number }[];
    subtotal: number;
    discount: number;
    discountReason: string;
    taxLabel: string;
    taxRate: number;
    tax: number;
    total: number;
    paid: number;
    balance: number;
    paymentStatus: string;
    notes: string;
    payments: { at: string; method: string; amount: number }[];
  };
  footer: string;
  expiresAt: string;
  rewards: null | {
    /** 'credited' (paid and credited), 'expected' (credited once fully paid), 'none' */
    status: 'credited' | 'expected' | 'none';
    coins: number;
    lines: { name: string; qty: number; coinsEach: number; coins: number }[];
    available: number;
    held: number;
    totalEarned: number;
    totalRedeemed: number;
    history: { type: string; label: string; amount: number; at: string; invoiceNumber: string | null; services: string[] }[];
  };
}

const TX_LABEL: Record<string, string> = {
  EARN: 'Coins earned',
  REFERRAL_BONUS: 'Referral bonus',
  ADJUST_ADD: 'Coins added by the studio',
  ADJUST_DEDUCT: 'Coins corrected by the studio',
  RESERVE: 'Coins held for a reward',
  RELEASE: 'Held coins returned',
  REDEEM: 'Reward redeemed',
  EXPIRE: 'Coins expired',
  REVERSAL: 'Correction',
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const s = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const STRIP_TAGS = (t: string) => t.replace(/\[reward:[A-Za-z0-9_-]+\]/g, '').replace(/\s+/g, ' ').trim();

export async function viewShare(d: L.LoyaltyDeps, token: unknown): Promise<PublicInvoice> {
  const now = d.now?.() ?? new Date().toISOString();
  if (!isShareToken(token)) INVALID();
  const id = await shareIdFor(token as string);
  const bot = await d.bot();
  const share = (await d.fs.get(shareCol(id), bot))?.data as ShareDoc | undefined;
  if (!share || share.revoked === true || !(String(share.expiresAt) > now)) INVALID();

  const invPath = `invoices/${share!.invoiceId}`;
  const cid = share!.customerId;
  const got = await d.fs.batchGet([invPath, 'settings/studio', L.COL.settings, `loyaltyTransactions/earn_${share!.invoiceId}`, ...(cid ? [`customers/${cid}`, L.COL.customer(cid)] : [])], bot);
  const inv = got.get(invPath)?.data;
  // the invoice must still be the same issued bill for the same customer
  if (!inv || inv.status !== 'issued' || ((inv.customerId as string | null) ?? null) !== cid) INVALID();

  const payments = (await d.fs.query({ collection: 'payments', where: [['invoiceId', share!.invoiceId]], limit: 50 }, bot))
    .map((p) => ({ at: s(p.data.at, 40), method: s(p.data.method, 20), amount: num(p.data.amount) }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const customer = cid ? got.get(`customers/${cid}`)?.data : null;
  const walkIn = (inv!.walkIn || null) as { name?: string; phone?: string } | null;
  const studio = got.get('settings/studio')?.data || {};

  const out: PublicInvoice = {
    invoice: {
      number: s(inv!.number, 40),
      date: s(inv!.date, 20),
      issuedAt: s(inv!.issuedAt, 40) || null,
      customerName: s(customer?.name ?? walkIn?.name ?? 'Customer', 80),
      customerPhone: maskPhone(s(customer?.phone ?? walkIn?.phone ?? '', 20)),
      items: ((inv!.items as Record<string, unknown>[]) || []).slice(0, 50).map((i) => ({
        name: s(i.name, 120),
        durationMin: typeof i.durationMin === 'number' ? i.durationMin : null,
        price: num(i.price),
        qty: num(i.qty),
        discount: num(i.discount),
      })),
      subtotal: num(inv!.subtotal),
      discount: num(inv!.discount),
      discountReason: STRIP_TAGS(s(inv!.discountReason, 200)),
      taxLabel: s(inv!.taxLabel, 20),
      taxRate: num(inv!.taxRate),
      tax: num(inv!.tax),
      total: num(inv!.total),
      paid: num(inv!.paid),
      balance: num(inv!.balance),
      paymentStatus: s(inv!.paymentStatus, 10),
      notes: s(inv!.notes, 500),
      payments,
    },
    footer: s(studio.invoiceFooter, 300),
    expiresAt: share!.expiresAt,
    rewards: null,
  };
  if (!cid) return out; // walk-in bill: no rewards account

  const settings = await L.readSettings({ get: async (p) => got.get(p) ?? null });
  const acct = got.get(L.COL.customer(cid))?.data as Partial<L.LoyaltyCustomer> | undefined;
  const earned = got.get(`loyaltyTransactions/earn_${share!.invoiceId}`)?.data;
  let status: 'credited' | 'expected' | 'none';
  let coins: number;
  let lines: M.CoinLine[];
  if (earned) {
    status = 'credited';
    coins = num(earned.amount);
    lines = (earned.lines as M.CoinLine[]) || [];
  } else {
    // what it will earn once fully paid, with the CURRENT settings (same rule as the credit)
    const free = await freeUnits(d, bot, s(inv!.discountReason, 200), cid);
    const calc = M.coinsForBill(((inv!.items as { serviceId: string; name: string; qty: number }[]) || []).map((i) => ({ serviceId: i.serviceId, name: i.name, qty: i.qty })), settings, free);
    coins = calc.total;
    lines = calc.lines;
    status = coins > 0 ? 'expected' : 'none';
  }
  const history = acct
    ? (await d.fs.query({ collection: 'loyaltyTransactions', where: [['customerId', cid]], orderBy: [['createdAt', 'DESCENDING']], limit: HISTORY_MAX }, bot)).map((t: Doc) => ({
        type: s(t.data.type, 20),
        label: TX_LABEL[String(t.data.type)] || 'Update',
        amount: num(t.data.amount),
        at: s(t.data.createdAt, 40),
        invoiceNumber: s(t.data.invoiceNumber, 40) || null,
        services: ((t.data.lines as M.CoinLine[] | undefined) || []).filter((l) => l.coins > 0).map((l) => s(l.name, 120)),
      }))
    : [];
  out.rewards = {
    status,
    coins,
    lines: lines.filter((l) => l.coins > 0).map((l) => ({ name: s(l.name, 120), qty: l.qty, coinsEach: l.coinsEach, coins: l.coins })),
    available: num(acct?.balance),
    held: num(acct?.reserved),
    totalEarned: num(acct?.lifetimeCredited),
    totalRedeemed: num(acct?.lifetimeRedeemed),
    history,
  };
  return out;
}

/** Units given free by a reward tagged on this bill earn no coins (same rule as processInvoice). */
async function freeUnits(d: L.LoyaltyDeps, bot: string, discountReason: string, customerId: string): Promise<Record<string, number>> {
  const tags = M.rewardTagsIn(discountReason);
  if (!tags.length) return {};
  const got = await d.fs.batchGet(tags.map(L.COL.redemption), bot);
  const free: Record<string, number> = {};
  for (const id of tags) {
    const rd = got.get(L.COL.redemption(id))?.data as { customerId?: string; status?: string; reward?: { type?: string; serviceId?: string } } | undefined;
    if (rd && rd.customerId === customerId && rd.reward?.type === 'FREE_SERVICE' && rd.reward.serviceId && !['CANCELLED', 'REJECTED', 'EXPIRED'].includes(String(rd.status)))
      free[rd.reward.serviceId] = (free[rd.reward.serviceId] || 0) + 1;
  }
  return free;
}

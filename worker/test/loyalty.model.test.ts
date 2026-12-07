import { describe, expect, it } from 'vitest';
import { withReadChecks } from '../src/loyalty/ledger.ts';
import { createFirestoreRest } from '../src/firestore/rest.ts';
import * as M from '../src/loyalty/model.ts';
import { maskPhone, newShareToken, isShareToken } from '../src/loyalty/invoiceShare.ts';

const NOW = '2026-12-03T10:00:00.000Z';
const settings = (coins: Record<string, number>, extra: Partial<M.LoyaltySettings> = {}): M.LoyaltySettings => ({
  ...M.defaultSettings(),
  serviceCoins: Object.fromEntries(Object.entries(coins).map(([k, v]) => [k, { coins: v, enabled: true }])),
  ...extra,
});
const reward = (over: Partial<M.Reward>): M.Reward => ({
  id: 'rw_x', code: 'X', name: 'X', description: '', type: 'FREE_SERVICE', serviceId: 's1', serviceName: 'S', discountAmount: null,
  coins: 300, active: true, validFrom: null, validUntil: null, maxPerCustomer: null, maxTotal: null, minInvoiceAmount: null, terms: '',
  claimedCount: 0, redeemedCount: 0, ...over,
});

describe('coins for a bill (from admin settings only)', () => {
  const s = settings({ haircut: 20, spa: 50, beard: 0 });
  it('Haircut earns 20', () => expect(M.coinsForBill([{ serviceId: 'haircut', name: 'Haircut', qty: 1 }], s).total).toBe(20));
  it('Haircut + Hair Spa earns 70', () => expect(M.coinsForBill([{ serviceId: 'haircut', name: 'Haircut', qty: 1 }, { serviceId: 'spa', name: 'Spa', qty: 1 }], s).total).toBe(70));
  it('quantity multiplies; unknown, zero and disabled services earn nothing', () => {
    const s2 = { serviceCoins: { ...s.serviceCoins, spa: { coins: 50, enabled: false } } };
    const r = M.coinsForBill([{ serviceId: 'haircut', name: 'H', qty: 2 }, { serviceId: 'spa', name: 'S', qty: 1 }, { serviceId: 'beard', name: 'B', qty: 1 }, { serviceId: 'new', name: 'N', qty: 1 }], s2);
    expect(r.total).toBe(40);
    expect(r.lines.map((l) => l.coins)).toEqual([40, 0, 0, 0]);
  });
  it('a service given free by a reward earns nothing for that unit', () => {
    expect(M.coinsForBill([{ serviceId: 'haircut', name: 'H', qty: 2 }], s, { haircut: 1 }).total).toBe(20);
  });
  it('changing the setting changes new bills (nothing hard-coded)', () => {
    const changed = M.applySettingsPatch(s, { serviceCoins: { haircut: { coins: 35, enabled: true } } });
    expect(M.coinsForBill([{ serviceId: 'haircut', name: 'H', qty: 1 }], changed).total).toBe(35);
    expect(M.defaultSettings().serviceCoins).toEqual({});
  });
});

describe('FIFO spending', () => {
  const lots: M.LotLike[] = [
    { id: 'b', remaining: 200, earnedAt: '2026-06-01T00:00:00Z', expiresAt: '2027-06-01T00:00:00Z' },
    { id: 'a', remaining: 250, earnedAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
  ];
  it('takes exactly the cost from the oldest coins first (450 → 150 after 300)', () => {
    const alloc = M.allocateFifo(lots, 300, NOW)!;
    expect(alloc).toEqual([{ lotId: 'a', coins: 250 }, { lotId: 'b', coins: 50 }]);
    expect(450 - alloc.reduce((n, a) => n + a.coins, 0)).toBe(150);
  });
  it('300 → 180 after a 120-coin reward', () => {
    const alloc = M.allocateFifo([{ id: 'x', remaining: 300, earnedAt: NOW, expiresAt: '2027-12-01T00:00:00Z' }], 120, NOW)!;
    expect(300 - alloc[0].coins).toBe(180);
  });
  it('refuses when the balance is too low', () => expect(M.allocateFifo(lots, 451, NOW)).toBeNull());
  it('never spends expired coins', () => {
    const withExpired = [...lots, { id: 'old', remaining: 500, earnedAt: '2025-01-01T00:00:00Z', expiresAt: '2026-01-01T00:00:00Z' }];
    expect(M.allocateFifo(withExpired, 500, NOW)).toBeNull();
    expect(M.allocateFifo(withExpired, 100, NOW)![0].lotId).toBe('a');
  });
});

describe('rewards', () => {
  const rs = [reward({ id: 'h', name: 'Haircut', coins: 300 }), reward({ id: 's', name: 'Spa', coins: 650 }), reward({ id: 'd', name: 'Off', coins: 120, type: 'DISCOUNT' }), reward({ id: 'off', name: 'Inactive', coins: 10, active: false })];
  it('shows only affordable, active rewards', () => expect(M.affordableRewards(rs, 300, NOW).map((r) => r.id)).toEqual(['h', 'd']));
  it('detects a milestone only when a new reward becomes affordable', () => {
    expect(M.newlyUnlocked(rs, 280, 300, NOW).map((r) => r.id)).toEqual(['h']);
    expect(M.newlyUnlocked(rs, 300, 320, NOW)).toEqual([]);
  });
  it('respects validity dates and total limits', () => {
    expect(M.rewardOpen(reward({ validUntil: '2026-12-02' }), NOW)).toBe(false);
    expect(M.rewardOpen(reward({ validFrom: '2026-12-04' }), NOW)).toBe(false);
    expect(M.rewardOpen(reward({ validFrom: '2026-12-03', validUntil: '2026-12-03' }), NOW)).toBe(true);
    expect(M.rewardOpen(reward({ maxTotal: 2, claimedCount: 2 }), NOW)).toBe(false);
  });
  it('validates admin input', () => {
    expect(() => M.validateReward({ name: 'Free cut', code: 'cut', type: 'FREE_SERVICE', serviceId: 'svc1', coins: 0 })).toThrow(M.RuleError);
    const ok = M.validateReward({ name: 'Free cut', code: 'cut1', type: 'FREE_SERVICE', serviceId: 'svc1', coins: 300 });
    expect(ok.code).toBe('CUT1');
    expect(() => M.validateReward({ name: 'Off', code: 'OFF100', type: 'DISCOUNT', coins: 120 })).toThrow(M.RuleError);
    expect(M.validateReward({ name: 'Off', code: 'OFF100', type: 'DISCOUNT', coins: 120, discountAmount: 100, minInvoiceAmount: 500 }).minInvoiceAmount).toBe(500);
  });
});

describe('membership and settings', () => {
  const tiers = M.defaultSettings().tiers;
  it('assigns tiers by lifetime earned coins', () => {
    expect(M.tierFor(0, tiers).id).toBe('bronze');
    expect(M.tierFor(499, tiers).id).toBe('bronze');
    expect(M.tierFor(500, tiers).id).toBe('silver');
    expect(M.tierFor(1999, tiers).id).toBe('gold');
    expect(M.tierFor(2000, tiers).id).toBe('platinum');
  });
  it('validates settings changes', () => {
    const s = M.defaultSettings();
    expect(() => M.applySettingsPatch(s, { expiryMonths: 0 })).toThrow(M.RuleError);
    expect(() => M.applySettingsPatch(s, { serviceCoins: { svc: { coins: -1, enabled: true } } })).toThrow(M.RuleError);
    expect(() => M.applySettingsPatch(s, { tiers: [{ id: 'a', name: 'A', minCoins: 10 }] })).toThrow(M.RuleError);
    const n = M.applySettingsPatch(s, { referralBonus: 150, expiryMonths: 6, reminderDays: [7, 30], tiers: [{ id: 'g', name: 'Gold', minCoins: 800 }, { id: 'b', name: 'Base', minCoins: 0 }] });
    expect([n.referralBonus, n.expiryMonths, n.reminderDays, n.tiers.map((t) => t.id)]).toEqual([150, 6, [30, 7], ['b', 'g']]);
    const z = M.applySettingsPatch(n, { serviceCoins: { svc: { coins: 0, enabled: true } } });
    expect(z.serviceCoins.svc.coins).toBe(0);
  });
});

describe('helpers', () => {
  it('normalises Indian mobile numbers', () => {
    expect(M.normalizePhone('98765 43210')).toBe('919876543210');
    expect(M.normalizePhone('+91 98765-43210')).toBe('919876543210');
    expect(M.normalizePhone('098765 43210')).toBe('919876543210');
    expect(M.normalizePhone('12345')).toBeNull();
  });
  it('adds months without overflowing short months', () => {
    expect(M.addMonths('2026-01-31T10:00:00.000Z', 1)).toBe('2026-02-28T10:00:00.000Z');
    expect(M.addMonths('2026-12-03T10:00:00.000Z', 12)).toBe('2027-12-03T10:00:00.000Z');
  });
  it('makes WhatsApp template parameters safe (no new lines or tabs)', () => {
    expect(M.sanitizeParam('a\nb\t c    d')).toBe('a · b · c d');
    expect(M.rewardListText([{ name: 'Haircut', coins: 300, code: 'HAIR' }])).not.toMatch(/[\n\t]/);
  });
  it('reads reward tags from a discount reason', () => {
    expect(M.rewardTagsIn(`Reward ${M.rewardTag('rd_abc12345')} applied`)).toEqual(['rd_abc12345']);
  });
});

/* ---------- service reward coins (spec examples) and private invoice links ---------- */
describe('service reward coins', () => {
  const settings = { serviceCoins: { facial: { coins: 50, enabled: true }, spa: { coins: 75, enabled: true }, bridal: { coins: 250, enabled: true }, cut: { coins: 10, enabled: false } } };
  it('each service separately, times quantity, then the total', () => {
    const lines = [
      { serviceId: 'facial', name: 'Facial', qty: 2 },
      { serviceId: 'spa', name: 'Hair Spa', qty: 1 },
      { serviceId: 'bridal', name: 'Bridal Makeup', qty: 1 },
      { serviceId: 'cut', name: 'Hair Cut', qty: 3 },
      { serviceId: 'unknown', name: 'Other', qty: 1 },
    ];
    const r = M.coinsForBill(lines, settings);
    expect(r.lines.map((l) => l.coins)).toEqual([100, 75, 250, 0, 0]);
    expect(r.total).toBe(425);
    expect(M.coinsForBill(lines, settings, { facial: 1 }).total).toBe(375);
  });
  it('a service can carry a reward description, validated on the Worker', () => {
    const s = M.applySettingsPatch(M.defaultSettings(), { serviceCoins: { facial: { coins: 50, enabled: true, description: '  Festive   double coins ' } } });
    expect(s.serviceCoins.facial).toEqual({ coins: 50, enabled: true, description: 'Festive double coins' });
    expect(M.applySettingsPatch(s, { serviceCoins: { facial: { coins: 50, enabled: true } } }).serviceCoins.facial).toEqual({ coins: 50, enabled: true });
    expect(() => M.applySettingsPatch(s, { serviceCoins: { facial: { coins: 50, enabled: true, description: 'x'.repeat(121) } } })).toThrow(M.RuleError);
    expect(() => M.applySettingsPatch(s, { serviceCoins: { facial: { coins: 1.5, enabled: true } } })).toThrow(M.RuleError);
  });
});
describe('private invoice link tokens', () => {
  it('are 256-bit, URL-safe and unique', () => {
    const seen = new Set(Array.from({ length: 200 }, () => newShareToken()));
    expect(seen.size).toBe(200);
    for (const t of seen) expect(isShareToken(t)).toBe(true);
    expect(isShareToken('short')).toBe(false);
  });
  it('the mobile number is masked', () => {
    expect(maskPhone('+91 90000 00001')).toBe('•••••• 0001');
    expect(maskPhone('12')).toBe('');
  });
});

describe('transactions without documents:beginTransaction (production refuses it for the Loyalty Bot)', () => {
  it('every document read must be unchanged at commit: preconditions on writes, verify-only checks for the rest', () => {
    const seen = new Map<string, string | null>([
      ['loyaltyCustomers/c1', '2026-12-06T10:00:00.000001Z'],
      ['loyaltyTransactions/earn_i1', null],
      ['loyaltySettings/program', '2026-12-01T00:00:00Z'],
      ['loyaltyReferrals/c1', null],
    ]);
    const out = withReadChecks(
      [
        { path: 'loyaltyCustomers/c1', data: { balance: 5 } },
        { path: 'loyaltyTransactions/earn_i1', data: { amount: 5 }, mustNotExist: true },
        { path: 'loyaltyLots/lot_earn_i1', data: { earned: 5 }, mustNotExist: true },
      ],
      seen,
    );
    expect(out).toEqual([
      { path: 'loyaltyCustomers/c1', data: { balance: 5 }, mustNotExist: false, mustExist: false, updateTime: '2026-12-06T10:00:00.000001Z' },
      { path: 'loyaltyTransactions/earn_i1', data: { amount: 5 }, mustNotExist: true },
      { path: 'loyaltyLots/lot_earn_i1', data: { earned: 5 }, mustNotExist: true },
      { path: 'loyaltySettings/program', verify: true, updateTime: '2026-12-01T00:00:00Z' },
      { path: 'loyaltyReferrals/c1', verify: true, mustNotExist: true },
    ]);
  });
  it('the REST commit sends verify-only checks and update-time preconditions the way Firestore expects', async () => {
    let body: any = null;
    const fs = createFirestoreRest({ projectId: 'p', fetch: async (_u: string, init?: RequestInit) => ((body = JSON.parse(String(init?.body))), new Response('{}')) });
    await fs.commit([{ path: 'a/1', data: { x: 1 }, updateTime: 'T1' }, { path: 'b/2', verify: true, mustNotExist: true }, { path: 'c/3', verify: true, updateTime: 'T3' }], 'tok');
    const root = 'projects/p/databases/(default)/documents';
    expect(body.transaction).toBeUndefined();
    expect(body.writes[0].currentDocument).toEqual({ updateTime: 'T1' });
    expect(body.writes[1]).toEqual({ verify: `${root}/b/2`, currentDocument: { exists: false } });
    expect(body.writes[2]).toEqual({ verify: `${root}/c/3`, currentDocument: { updateTime: 'T3' } });
    await expect(fs.commit([{ path: 'd/4', verify: true }], 'tok')).rejects.toThrow();
  });
});

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, writeBatch } from 'firebase/firestore';
import { firestoreApi as api } from '../src/admin/api/firestoreApi.ts';
import { loyaltyApi } from '../src/admin/api/loyalty.ts';
import { createEngine, expenseCursor } from '../src/admin/api/engine.ts';
import { FIRST_PAGE, navTo, repairNav, rowCursor, type PageNav, type PageRequest } from '../src/admin/lib/paging.ts';
import type { DataSnapshot, Expense } from '../src/types/models.ts';

/* Server pages (the Firestore queries behind the grids) against the emulators, rules enforced.
   The emulator does not require composite indexes, so those are checked in firestore.indexes.json. */
const PROJECT = 'demo-eden-glow';
const AUTH = 'http://127.0.0.1:9099';
const OWNER = { email: 'owner@example.com', password: 'owner-pass-123' };
let env: RulesTestEnvironment;

const pad = (n: number) => String(n).padStart(2, '0');
// 27 expenses over 9 days, three on each day, so pages break between equal dates
const EXPENSES: Expense[] = Array.from({ length: 27 }, (_, i) => ({
  id: `exp${pad(i)}`,
  date: `2026-01-${pad(1 + Math.floor(i / 3))}`,
  category: i % 3 === 0 ? 'Products' : i % 3 === 1 ? 'Staff' : 'Old category',
  description: `Expense ${i}`,
  amount: 100 + i,
  method: 'upi',
}));
const newestFirst = (list: Expense[]) => [...list].sort((a, b) => expenseCursor(b).localeCompare(expenseCursor(a)));
const at = (i: number) => `2026-02-01T10:${pad(i)}:00.000Z`;

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
  await env.clearFirestore();
  await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...OWNER, returnSecureToken: true }),
  });
  const uid = ((await r.json()) as { localId: string }).localId;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'admins', uid), { name: 'Studio Owner', email: OWNER.email });
    const batch = writeBatch(db);
    for (const { id, ...e } of EXPENSES) batch.set(doc(db, 'expenses', id), e);
    // 23 coin entries for one customer (the oldest one reversed by the newest), 2 for another
    for (let i = 0; i < 23; i += 1)
      batch.set(doc(db, 'loyaltyTransactions', `tx${pad(i)}`), { customerId: 'cust1', type: i === 22 ? 'REVERSAL' : 'EARN', amount: i === 22 ? -5 : 5, createdAt: at(i), reversesTxId: i === 22 ? 'tx00' : null });
    for (let i = 0; i < 2; i += 1) batch.set(doc(db, 'loyaltyTransactions', `other${i}`), { customerId: 'cust2', type: 'EARN', amount: 5, createdAt: at(i), reversesTxId: null });
    for (let i = 0; i < 12; i += 1) batch.set(doc(db, 'loyaltyRedemptions', `red${pad(i)}`), { customerId: 'cust1', requestedAt: at(i), coins: 10 });
    for (let i = 0; i < 65; i += 2) batch.set(doc(db, 'loyaltyCustomers', `m${i}`), { customerId: `m${i}`, balance: i * 10 });
    await batch.commit();
  });
  await api.auth.login(OWNER);
});
afterAll(() => env?.cleanup());

/** Press Next until the end, as the pager does. */
async function walk<T>(load: (r: PageRequest) => Promise<{ items: T[]; count: number }>, cursorOf: (row: T) => string, pageSize: number) {
  const pages: T[][] = [];
  let nav: PageNav | null = FIRST_PAGE;
  while (nav) {
    const page: { items: T[]; count: number } = await load({ pageSize, cursor: nav.cursor });
    pages.push(page.items);
    nav = navTo(nav.page + 1, nav.page, page.items.map(cursorOf), page.count, pageSize);
  }
  return pages;
}
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe('expense pages', () => {
  const cursorOf = (e: Expense) => expenseCursor(e);

  it('walks every expense once, newest first, for each page size', async () => {
    for (const size of [10, 25, 100]) {
      const pages = await walk((r) => api.expenses.page({ ...r }), cursorOf, size);
      expect(pages.map((p) => p.length)).toEqual(size === 10 ? [10, 10, 7] : size === 25 ? [25, 2] : [27]);
      expect(ids(pages.flat())).toEqual(ids(newestFirst(EXPENSES)));
    }
  });

  it('reads the last page directly and goes back with Previous', async () => {
    const all = ids(newestFirst(EXPENSES));
    const last = await api.expenses.page({ pageSize: 10, cursor: navTo(3, 1, [], 27, 10)!.cursor });
    expect(ids(last.items)).toEqual(all.slice(20));
    const middle = await api.expenses.page({ pageSize: 10, cursor: navTo(2, 3, last.items.map(cursorOf), 27, 10)!.cursor });
    expect(ids(middle.items)).toEqual(all.slice(10, 20));
    const five = await api.expenses.page({ pageSize: 5, cursor: { before: cursorOf(middle.items[0]) } });
    expect(ids(five.items)).toEqual(all.slice(5, 10));
  });

  it('keeps totals and the chart for the whole filter, not just the page', async () => {
    const page = await api.expenses.page({ pageSize: 10 });
    expect(page.count).toBe(27);
    expect(page.total).toBe(EXPENSES.reduce((t, e) => t + e.amount, 0));
    expect(page.byCategory.reduce((t, c) => t + c.value, 0)).toBe(page.total);
    // a category no longer in Settings is still counted
    expect(page.byCategory.map((c) => c.label).sort()).toEqual(['Other categories', 'Products', 'Staff']);
  });

  it('applies the category and date filters to rows, count and total', async () => {
    const q = { category: 'Staff', from: '2026-01-02', to: '2026-01-06' };
    const expected = newestFirst(EXPENSES.filter((e) => e.category === q.category && e.date >= q.from && e.date <= q.to));
    const pages = await walk((r) => api.expenses.page({ ...q, ...r }), cursorOf, 2);
    expect(ids(pages.flat())).toEqual(ids(expected));
    const first = await api.expenses.page(q);
    expect([first.count, first.total]).toEqual([expected.length, expected.reduce((t, e) => t + e.amount, 0)]);
    expect(await api.expenses.page({ from: '2030-01-01' })).toMatchObject({ items: [], count: 0, total: 0, byCategory: [] });
  });

  it('refuses a broken cursor', async () => {
    await expect(api.expenses.page({ cursor: { after: 'nonsense' } })).rejects.toMatchObject({ status: 400 });
  });

  it('answers the same pages as the in-memory engine used by demo mode', async () => {
    const { views } = createEngine(() => ({ expenses: EXPENSES }) as unknown as DataSnapshot);
    const cursor = { after: cursorOf(newestFirst(EXPENSES)[6]) };
    const server = await api.expenses.page({ pageSize: 10, cursor });
    expect(ids(views.expenses.page({ pageSize: 10, cursor }).items)).toEqual(ids(server.items));
  });

  it('stays on a real page when the last row of the last page is deleted, and shows a new one first', async () => {
    // 27 rows, 2 per page: page 14 holds only the oldest
    const nav: PageNav = { page: 14, cursor: { last: 1 } };
    const oldest = (await api.expenses.page({ pageSize: 2, cursor: nav.cursor })).items[0];
    await api.expenses.remove(oldest.id);
    const after = await api.expenses.page({ pageSize: 2, cursor: nav.cursor });
    const next = repairNav(nav, after.items.length, after.count, 2)!;
    expect(next).toEqual({ page: 13, cursor: { last: 2 } });
    expect(ids((await api.expenses.page({ pageSize: 2, cursor: next.cursor })).items)).toEqual(ids(newestFirst(EXPENSES).slice(24, 26)));

    const added = await api.expenses.save({ date: '2026-01-20', category: 'Products', description: 'Newest', amount: 5, method: 'cash' });
    const first = await api.expenses.page({ pageSize: 10 });
    expect([first.items[0].id, first.count]).toEqual([added.id, 27]);
  });
});

describe('rewards pages', () => {
  it('walks one customer’s coin history without anyone else’s entries', async () => {
    const pages = await walk((r) => loyaltyApi.members.ledgerPage('cust1', r), (t) => rowCursor(t.createdAt, t.id), 10);
    expect(pages.map((p) => p.length)).toEqual([10, 10, 3]);
    expect(ids(pages.flat())).toEqual(Array.from({ length: 23 }, (_, i) => `tx${pad(22 - i)}`));
    expect((await loyaltyApi.members.ledgerPage('cust1', { pageSize: 10, cursor: {} })).count).toBe(23);
  });

  it('marks an entry as reversed even when the reversal is on another page', async () => {
    const last = await loyaltyApi.members.ledgerPage('cust1', { pageSize: 10, cursor: { last: 3 } });
    expect(ids(last.items)).toEqual(['tx02', 'tx01', 'tx00']);
    expect(last.reversed).toEqual(['tx00']);
    const everything = await loyaltyApi.members.ledgerPage('cust1', { pageSize: 100, cursor: {} }); // more than one `in` batch limit
    expect(everything.reversed).toEqual(['tx00']);
  });

  it('gives the latest entries when only a few are asked for', async () => {
    expect(ids(await loyaltyApi.members.ledger('cust1', 3))).toEqual(['tx22', 'tx21', 'tx20']);
  });

  it('pages a customer’s redemptions', async () => {
    const pages = await walk((r) => loyaltyApi.redemptions.pageForCustomer('cust1', r), (x) => rowCursor(x.requestedAt, x.id), 10);
    expect(pages.map((p) => p.length)).toEqual([10, 2]);
    expect(await loyaltyApi.redemptions.pageForCustomer('nobody', { pageSize: 10, cursor: {} })).toEqual({ items: [], count: 0 });
  });

  it('reads many balances in batches, with 0 for customers without an account', async () => {
    const wanted = Array.from({ length: 65 }, (_, i) => `m${i}`);
    const balances = await loyaltyApi.members.balances(wanted);
    expect(Object.keys(balances)).toHaveLength(65);
    expect([balances.m0, balances.m1, balances.m64]).toEqual([0, 0, 640]);
    expect(await loyaltyApi.members.balances([])).toEqual({});
  });
});

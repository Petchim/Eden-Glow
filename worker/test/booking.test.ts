import { describe, expect, it } from 'vitest';
import { phoneKey } from '../../src/lib/phoneKey.ts';
import { FirestoreError, type Doc, type FirestoreRest, type WriteOp } from '../src/firestore/rest.ts';
import { appointmentIdFor, parseBooking, saveBooking, type BookingDeps } from '../src/booking/booking.ts';
import { bookingRoute, RATE_MAX } from '../src/booking/routes.ts';
import { HttpError } from '../src/http.ts';
import type { Env } from '../src/env.ts';
import { memoryKV } from './helpers.ts';
import type { Appointment, Customer } from '../../src/types/models.ts';

/** The collections these tests read back, with the app's model for each. */
interface Stored {
  customers: Customer;
  appointments: Appointment;
}

/* An in-memory Firestore with real commit semantics: all-or-nothing, "must not exist" /
   update-time preconditions, and (like the real one) a create of an existing document is
   refused. Reads yield to other requests so simultaneous bookings genuinely interleave. */
function memoryFirestore(seed: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  let clock = 0;
  const stamp = () => `2026-12-07T10:00:00.${String(++clock).padStart(6, '0')}Z`;
  for (const [p, data] of Object.entries(seed)) docs.set(p, { data, updateTime: stamp() });
  const stats = { commits: 0, failedCommits: 0 };
  const tick = () => new Promise((r) => setTimeout(r, Math.random() * 4));
  const read = (p: string): Doc | null => {
    const d = docs.get(p);
    return d ? { id: p.split('/').pop()!, data: structuredClone(d.data), updateTime: d.updateTime } : null;
  };
  const fs: FirestoreRest = {
    async get(p) {
      await tick();
      return read(p);
    },
    async query() {
      throw new Error('the booking flow must not query (the bot has no list access)');
    },
    async batchGet(paths) {
      await tick();
      return new Map(paths.map((p) => [p, read(p)]));
    },
    async commit(ops: WriteOp[]) {
      await tick();
      stats.commits += 1;
      for (const op of ops) {
        const cur = docs.get(op.path);
        if (op.mustNotExist && cur) {
          stats.failedCommits += 1;
          throw new FirestoreError(409, 'Document already exists', 'ALREADY_EXISTS');
        }
        if (op.mustExist && !cur) {
          stats.failedCommits += 1;
          throw new FirestoreError(404, 'No document to update', 'NOT_FOUND');
        }
        if (op.updateTime && cur?.updateTime !== op.updateTime) {
          stats.failedCommits += 1;
          throw new FirestoreError(400, 'Stale', 'FAILED_PRECONDITION');
        }
      }
      for (const op of ops) {
        if (op.verify) continue;
        const data = { ...(op.data || {}) };
        for (const f of op.serverTime || []) data[f] = 'REQUEST_TIME';
        docs.set(op.path, { data, updateTime: stamp() });
      }
    },
  };
  // Every document in a collection, typed as the app's own model for it (the id is the document id).
  const all = <C extends keyof Stored>(col: C): Stored[C][] =>
    [...docs.entries()].filter(([p]) => p.startsWith(`${col}/`)).map(([p, d]) => ({ id: p.split('/')[1], ...d.data }) as Stored[C]);
  return { fs, docs, stats, all };
}

const NOW = '2026-12-07T06:00:00.000Z'; // 11:30 in India
let ids = 0;
const deps = (fs: FirestoreRest): BookingDeps => ({ fs, bot: async () => 'bot-token', now: () => NOW, newId: () => `cust${++ids}` });
const rid = () => `req-${crypto.randomUUID()}`;
const body = (over: Record<string, unknown> = {}) => ({
  requestId: rid(), name: 'Asha Kumar', phone: '+91 98765 43210', email: '', service: 'Hair', treatment: 'Haircuts & styling', date: '2026-12-20', time: '15:30', message: 'Long hair', ...over,
});
const book = (fs: FirestoreRest, over: Record<string, unknown> = {}) => saveBooking(deps(fs), parseBooking(body(over), NOW));

const EXISTING = {
  'customers/c-old': { name: 'Asha K', phone: '98765 43210', email: 'asha@example.com', area: 'Anna Nagar', notes: 'VIP', status: 'active', createdAt: '2026-01-05', phoneKey: '919876543210' },
  'customerPhones/919876543210': { customerId: 'c-old', createdAt: '2026-01-05T00:00:00Z' },
};

describe('phone numbers', () => {
  it('normalises every way of writing the same Indian mobile number to one key', () => {
    for (const v of ['9876543210', '09876543210', '+919876543210', '+91 98765 43210', '91-98765-43210', '0091 98765 43210', '+91 0 98765 43210', '(+91) 98765-43210']) {
      expect(phoneKey(v), v).toBe('919876543210');
    }
  });
  it('keeps different numbers apart and refuses what is not clearly a mobile number', () => {
    expect(phoneKey('9876543211')).toBe('919876543211');
    expect(phoneKey('+44 7911 123456')).toBe('447911123456');
    for (const v of ['', '12345', '044 2345 6789', '+91 12345 67890', '5876543210', 'abc']) expect(phoneKey(v), v).toBeNull();
  });
});

describe('website bookings', () => {
  it('reuses the existing customer for a known number and changes nothing about them', async () => {
    const m = memoryFirestore(EXISTING);
    const before = structuredClone(m.docs.get('customers/c-old')!.data);
    const r = await book(m.fs, { phone: '09876543210', name: 'Someone Else' });
    expect(r.linked).toBe('existing');
    expect(m.all('customers')).toHaveLength(1);
    expect(m.docs.get('customers/c-old')!.data).toEqual(before);
    const appt = m.docs.get(`appointments/${r.appointmentId}`)!.data;
    expect(appt.customerId).toBe('c-old');
    expect(appt.source).toBe('website');
    expect(appt.status).toBe('upcoming');
    expect((appt.request as Record<string, unknown>).name).toBe('Someone Else'); // what the visitor typed, kept on the booking only
  });

  it('creates exactly one customer for a new number, with the email only when given', async () => {
    const m = memoryFirestore();
    const r = await book(m.fs, { phone: '8124208240', name: 'Petchi S', email: '' });
    expect(r.linked).toBe('new');
    const [c] = m.all('customers');
    expect(c).toMatchObject({ name: 'Petchi S', phone: '+91 81242 08240', email: '', area: '', notes: '', status: 'active', createdAt: '2026-12-07', phoneKey: '918124208240', source: 'website' });
    expect(m.docs.get('customerPhones/918124208240')!.data.customerId).toBe(c.id);
    expect(m.docs.get(`appointments/${r.appointmentId}`)!.data.customerId).toBe(c.id);

    const m2 = memoryFirestore();
    await book(m2.fs, { phone: '8124208241', email: 'p@example.com' });
    expect(m2.all('customers')[0].email).toBe('p@example.com');
  });

  it('the same number booked twice → one customer, two appointments', async () => {
    const m = memoryFirestore();
    await book(m.fs, { phone: '9000000001' });
    await book(m.fs, { phone: '+91 90000 00001', date: '2026-12-21' });
    expect(m.all('customers')).toHaveLength(1);
    expect(m.all('appointments')).toHaveLength(2);
    expect(new Set(m.all('appointments').map((a) => a.customerId)).size).toBe(1);
  });

  it('the same request sent twice (double tap / retry) → one appointment', async () => {
    const m = memoryFirestore();
    const b = body({ phone: '9000000002' });
    const first = await saveBooking(deps(m.fs), parseBooking(b, NOW));
    const again = await saveBooking(deps(m.fs), parseBooking(b, NOW));
    expect(again).toMatchObject({ appointmentId: first.appointmentId, duplicate: true });
    expect(m.all('appointments')).toHaveLength(1);
    expect(m.all('customers')).toHaveLength(1);
    // …even when both arrive at the same moment
    const b2 = body({ phone: '9000000003' });
    await Promise.all([1, 2, 3].map(() => saveBooking(deps(m.fs), parseBooking(b2, NOW))));
    expect(m.all('appointments').filter((a) => a.id === appointmentIdFor(b2.requestId as string))).toHaveLength(1);
    expect(m.all('customers').filter((c) => c.phoneKey === '919000000003')).toHaveLength(1);
  });

  it('simultaneous bookings for one new number in different formats → one customer', async () => {
    const m = memoryFirestore();
    const formats = ['9123456780', '+91 91234 56780', '09123456780', '0091-9123456780', '91 9123456780', '+91 0 91234 56780'];
    const results = await Promise.all(formats.map((phone) => book(m.fs, { phone })));
    expect(m.all('customers')).toHaveLength(1);
    expect(m.all('appointments')).toHaveLength(formats.length);
    const cid = m.all('customers')[0].id;
    expect(m.all('appointments').every((a) => a.customerId === cid)).toBe(true);
    expect(results.filter((r) => r.linked === 'new')).toHaveLength(1);
    expect(m.stats.failedCommits).toBeGreaterThan(0); // the race really happened and was resolved
  });

  it('different numbers are never merged', async () => {
    const m = memoryFirestore(EXISTING);
    await Promise.all([book(m.fs, { phone: '9876543211' }), book(m.fs, { phone: '9876543212' }), book(m.fs, { phone: '9876543210' })]);
    expect(m.all('customers')).toHaveLength(3);
    expect(new Set(m.all('appointments').map((a) => a.customerId)).size).toBe(3);
  });

  it('checks the input on the server', () => {
    const bad = (over: Record<string, unknown>) => () => parseBooking(body(over), NOW);
    expect(bad({ phone: '12345' })).toThrow(HttpError);
    expect(bad({ phone: '044 2345 6789' })).toThrow(/mobile/);
    expect(bad({ name: 'A' })).toThrow(/name/);
    expect(bad({ email: 'nope' })).toThrow(/email/);
    expect(bad({ date: '2026-12-06' })).toThrow(/today/);
    expect(bad({ date: '2028-01-01' })).toThrow(/year/);
    expect(bad({ time: '25:00' })).toThrow(/time/);
    expect(bad({ service: '' })).toThrow(/service/);
    expect(bad({ requestId: 'x' })).toThrow(/refresh/);
    // a customer id from the browser is simply ignored
    const parsed = parseBooking({ ...body(), customerId: 'someone-elses-id' }, NOW) as unknown as Record<string, unknown>;
    expect(parsed.customerId).toBeUndefined();
  });
});

describe('POST /booking', () => {
  const env = (kv = memoryKV().kv): Env =>
    ({ IG_KV: kv, FIREBASE_PROJECT_ID: 'demo-eden-glow', FIREBASE_API_KEY: 'k', TOKEN_KEY: 't', BOOKING_BOT_EMAIL: 'b@x', BOOKING_BOT_PASSWORD: 'p', ADMIN_ORIGINS: 'http://localhost:5173' }) as unknown as Env;
  const req = (b: unknown) => new Request('https://w/booking', { method: 'POST', body: JSON.stringify(b), headers: { 'CF-Connecting-IP': '1.2.3.4' } });

  it('answers only { ok } (never whether the number was already a customer)', async () => {
    const m = memoryFirestore(EXISTING);
    const res = await bookingRoute(req(body()), env(), {}, deps(m.fs));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('limits bookings per connection per hour', async () => {
    const m = memoryFirestore();
    const e = env();
    for (let i = 0; i < RATE_MAX; i += 1) expect((await bookingRoute(req(body({ phone: `90000001${String(i).padStart(2, '0')}` })), e, {}, deps(m.fs))).status).toBe(200);
    expect((await bookingRoute(req(body()), e, {}, deps(m.fs))).status).toBe(429);
  });

  it('is unavailable (generic message) until the Booking Bot is configured', async () => {
    const e = { ...env(), BOOKING_BOT_PASSWORD: '' } as Env;
    const res = await bookingRoute(req(body()), e, {}, deps(memoryFirestore().fs));
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toMatch(/BOOKING_BOT/);
  });
});

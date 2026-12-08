import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';

/* firestore.rules against the Firestore emulator. */
let env: RulesTestEnvironment;
const OWNER = 'owner-uid';
const BOOKING_BOT = 'booking-bot-uid';

const service = (over = {}) => ({ name: 'Cut', category: 'Hair', price: 800, durationMin: 45, image: '', active: true, published: false, ...over });
const issued = (over = {}) => ({
  date: '2026-10-28', customerId: 'c1', walkIn: null, appointmentId: null, staff: '', items: [{ serviceId: 's1', name: 'Cut', price: 800, qty: 1, discount: 0 }],
  billDiscount: 0, discountReason: '', notes: '', taxRate: 0, taxLabel: '', subtotal: 800, discount: 0, tax: 0, total: 800,
  status: 'issued', number: 'INV-2026-0001', issuedAt: '2026-10-28T10:00:00Z', createdAt: '2026-10-28T10:00:00Z', internalNote: '',
  paid: 0, balance: 800, paymentStatus: 'unpaid', ...over,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-eden-glow', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
});
afterAll(() => env?.cleanup());
beforeEach(async () => {
  // The emulator can cancel the first clear while an earlier test file's connections close.
  await env.clearFirestore().catch(() => env.clearFirestore());
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'admins', OWNER), { name: 'Owner', email: 'owner@example.com' });
    await setDoc(doc(db, 'bookingBots', BOOKING_BOT), { note: 'website bookings' });
    await setDoc(doc(db, 'services', 'pub'), service({ published: true }));
    await setDoc(doc(db, 'services', 'priv'), service({ name: 'Secret', published: false }));
    await setDoc(doc(db, 'customers', 'c1'), { name: 'Customer', phone: '+91 90000 00001', email: '', area: '', notes: '', status: 'active', createdAt: '2026-10-01' });
    await setDoc(doc(db, 'invoices', 'i1'), issued());
    await setDoc(doc(db, 'payments', 'p0'), { invoiceId: 'i1', amount: 1, method: 'cash', reference: '', at: 'x', createdAt: new Date() });
    await setDoc(doc(db, 'counters', 'invoices-2026'), { last: 1 });
  });
});

const visitor = () => env.unauthenticatedContext().firestore();
const stranger = () => env.authenticatedContext('someone-else').firestore();
const owner = () => env.authenticatedContext(OWNER).firestore();
const bookingBot = () => env.authenticatedContext(BOOKING_BOT).firestore();

describe('public visitors', () => {
  it('can read published services only', async () => {
    await assertSucceeds(getDoc(doc(visitor(), 'services', 'pub')));
    await assertSucceeds(getDocs(query(collection(visitor(), 'services'), where('published', '==', true))));
    await assertFails(getDoc(doc(visitor(), 'services', 'priv')));
    await assertFails(getDocs(collection(visitor(), 'services')));
  });
  it('cannot read or write private records', async () => {
    for (const name of ['customers', 'appointments', 'invoices', 'payments', 'expenses', 'settings', 'counters', 'requestKeys', 'admins']) {
      await assertFails(getDocs(collection(visitor(), name)));
    }
    await assertFails(getDoc(doc(visitor(), 'customers', 'c1')));
    await assertFails(getDoc(doc(visitor(), 'invoices', 'i1')));
    await assertFails(setDoc(doc(visitor(), 'services', 'x'), service({ name: 'Hack' })));
    await assertFails(addDoc(collection(visitor(), 'customers'), { name: 'X' }));
  });
});

describe('website bookings', () => {
  const booking = (over = {}) => ({
    customerId: '', serviceIds: [], date: '2026-12-20', time: '15:30', staff: '', status: 'upcoming', notes: 'Bridal trial', invoiceId: null,
    createdAt: '2026-12-07T10:00:00.000Z', source: 'website',
    request: { name: 'Asha', phone: '+91 98765 43210', service: 'Hair', treatment: 'Haircuts & styling' }, ...over,
  });
  it('a visitor can add a booking but not read, change or delete one', async () => {
    await assertSucceeds(addDoc(collection(visitor(), 'appointments'), booking()));
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'appointments', 'a1'), booking()));
    await assertFails(getDoc(doc(visitor(), 'appointments', 'a1')));
    await assertFails(updateDoc(doc(visitor(), 'appointments', 'a1'), { status: 'cancelled' }));
    await assertFails(deleteDoc(doc(visitor(), 'appointments', 'a1')));
  });
  it('rejects a booking that is not a plain website request', async () => {
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ status: 'completed' })));
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ customerId: 'c1' })));
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ source: 'admin' })));
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ date: 'tomorrow' })));
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ isAdmin: true })));
    await assertFails(addDoc(collection(visitor(), 'appointments'), booking({ request: { name: 'A', phone: '123', service: '', treatment: '' } })));
  });
  it('the owner can see it, set its status and later link a customer and services', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'appointments', 'a1'), booking()));
    await assertSucceeds(getDoc(doc(owner(), 'appointments', 'a1')));
    await assertSucceeds(updateDoc(doc(owner(), 'appointments', 'a1'), { status: 'cancelled', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(owner(), 'appointments', 'a1'), { customerId: 'c1', serviceIds: ['pub'], status: 'upcoming', updatedAt: serverTimestamp() }));
  });
});

describe('the Booking Bot (website bookings through the Worker)', () => {
  const KEY = '918124208240';
  const newCustomer = (over = {}) => ({ name: 'Petchi S', phone: '+91 81242 08240', email: '', area: '', notes: '', status: 'active', createdAt: '2026-12-07', phoneKey: KEY, source: 'website', ...over });
  const linkedBooking = (customerId: string, over = {}) => ({
    customerId, serviceIds: [], date: '2026-12-20', time: '15:30', staff: '', status: 'upcoming', notes: '', invoiceId: null, createdAt: '2026-12-07T10:00:00.000Z', source: 'website',
    request: { name: 'Petchi S', phone: '8124208240', service: 'Hair', treatment: '', phoneKey: KEY, linked: 'new' }, ...over,
  });
  const ownerCustomer = (key: string) => {
    const { source: _web, ...rest } = newCustomer({ phoneKey: key });
    return rest;
  };
  const seedExisting = () =>
    env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'customers', 'c-old'), { name: 'Old', phone: '81242 08240', email: '', area: '', notes: '', status: 'active', createdAt: '2026-01-01', phoneKey: KEY });
      await setDoc(doc(ctx.firestore(), 'customerPhones', KEY), { customerId: 'c-old', createdAt: new Date() });
    });

  it('creates a new customer, its phone entry and the linked booking in one commit', async () => {
    const db = bookingBot();
    const b = writeBatch(db);
    b.set(doc(db, 'customers', 'c-new'), newCustomer());
    b.set(doc(db, 'customerPhones', KEY), { customerId: 'c-new', createdAt: serverTimestamp() });
    b.set(doc(db, 'appointments', 'web_1'), linkedBooking('c-new'));
    await assertSucceeds(b.commit());
  });
  it('cannot create a customer for a number that already has one, nor a customer without its phone entry', async () => {
    await seedExisting();
    const db = bookingBot();
    const b = writeBatch(db);
    b.set(doc(db, 'customers', 'c-dup'), newCustomer());
    b.set(doc(db, 'appointments', 'web_2'), linkedBooking('c-dup'));
    await assertFails(b.commit());
    await assertFails(setDoc(doc(bookingBot(), 'customers', 'c-lone'), newCustomer({ phoneKey: '919000000009' })));
  });
  it('links an existing customer only through the phone entry, never an id of its choosing', async () => {
    await seedExisting();
    await assertSucceeds(setDoc(doc(bookingBot(), 'appointments', 'web_3'), linkedBooking('c-old', { request: { name: 'X Y', phone: '8124208240', service: 'Hair', treatment: '', phoneKey: KEY, linked: 'existing' } })));
    await assertFails(setDoc(doc(bookingBot(), 'appointments', 'web_4'), linkedBooking('c1')));
    await assertFails(setDoc(doc(bookingBot(), 'appointments', 'web_5'), linkedBooking('c-old', { status: 'completed' })));
  });
  it('can look up one phone entry but cannot read, list or change customers', async () => {
    await seedExisting();
    await assertSucceeds(getDoc(doc(bookingBot(), 'customerPhones', KEY)));
    await assertFails(getDocs(collection(bookingBot(), 'customerPhones')));
    await assertFails(getDoc(doc(bookingBot(), 'customers', 'c-old')));
    await assertFails(getDocs(collection(bookingBot(), 'customers')));
    await assertFails(updateDoc(doc(bookingBot(), 'customers', 'c-old'), { name: 'Changed' }));
    await assertFails(updateDoc(doc(bookingBot(), 'customerPhones', KEY), { customerId: 'c1' }));
    await assertFails(deleteDoc(doc(bookingBot(), 'customerPhones', KEY)));
    await assertFails(getDocs(collection(bookingBot(), 'appointments')));
    await assertFails(getDocs(collection(bookingBot(), 'invoices')));
  });
  it('visitors cannot read or write customers or the phone index', async () => {
    await seedExisting();
    await assertFails(getDoc(doc(visitor(), 'customerPhones', KEY)));
    await assertFails(getDocs(collection(visitor(), 'customerPhones')));
    await assertFails(getDoc(doc(visitor(), 'customers', 'c-old')));
    await assertFails(setDoc(doc(visitor(), 'customerPhones', '919000000001'), { customerId: 'c1', createdAt: serverTimestamp() }));
    await assertFails(setDoc(doc(visitor(), 'customers', 'cx'), newCustomer({ phoneKey: '919000000001' })));
  });
  it('the owner keeps a customer and its phone entry in step', async () => {
    const db = owner();
    const b = writeBatch(db);
    b.set(doc(db, 'customers', 'c-own'), ownerCustomer('919000000002'));
    b.set(doc(db, 'customerPhones', '919000000002'), { customerId: 'c-own', createdAt: serverTimestamp() });
    await assertSucceeds(b.commit());
    // a phoneKey that doesn't point back to the customer is refused
    await assertFails(setDoc(doc(owner(), 'customers', 'c-bad'), ownerCustomer('919000000002')));
  });
});

describe('signed-in users who are not the owner', () => {
  it('get nothing private and cannot make themselves admin', async () => {
    await assertFails(getDoc(doc(stranger(), 'customers', 'c1')));
    await assertFails(getDocs(collection(stranger(), 'payments')));
    await assertFails(setDoc(doc(stranger(), 'admins', 'someone-else'), { name: 'me' }));
    await assertFails(updateDoc(doc(stranger(), 'services', 'pub'), { price: 1 }));
  });
});

describe('the owner', () => {
  it('can save a starting price ("₹499+") as priceFrom: true, and nothing else in that field', async () => {
    const db = owner();
    await assertSucceeds(setDoc(doc(db, 'services', 'from1'), { ...service({ name: 'Clean Up', price: 499, durationMin: null, active: false, published: true }), priceFrom: true, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'services', 'from2'), { ...service({ name: 'X' }), priceFrom: false, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'services', 'from3'), { ...service({ name: 'Y' }), priceFrom: 'yes', updatedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'services', 'from4'), { ...service({ name: 'Z', price: null, active: false }), priceFrom: true, updatedAt: serverTimestamp() }));
    // visitors read it with the rest of a published service
    await assertSucceeds(getDoc(doc(visitor(), 'services', 'from1')));
  });
  it('reads and edits business records', async () => {
    await assertSucceeds(getDocs(collection(owner(), 'customers')));
    await assertSucceeds(getDocs(collection(owner(), 'services')));
    await assertSucceeds(updateDoc(doc(owner(), 'services', 'pub'), { price: 900, updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(owner(), 'customers', 'c1'), { notes: 'Prefers mornings' }));
  });
  it('cannot store invalid or unknown fields', async () => {
    await assertFails(updateDoc(doc(owner(), 'services', 'pub'), { price: -5 }));
    await assertFails(updateDoc(doc(owner(), 'services', 'pub'), { price: null })); // active needs a price
    await assertFails(updateDoc(doc(owner(), 'customers', 'c1'), { isAdmin: true }));
    await assertFails(updateDoc(doc(owner(), 'services', 'pub'), { updatedAt: new Date(0) }));
  });
  it('can delete a service; nobody else can', async () => {
    await assertFails(deleteDoc(doc(visitor(), 'services', 'priv')));
    await assertFails(deleteDoc(doc(stranger(), 'services', 'priv')));
    await assertSucceeds(deleteDoc(doc(owner(), 'services', 'priv')));
  });
  it('cannot delete customers or the owner record', async () => {
    await assertFails(deleteDoc(doc(owner(), 'customers', 'c1')));
    await assertFails(deleteDoc(doc(owner(), 'admins', OWNER)));
  });
  it('cannot rewrite or delete an issued invoice', async () => {
    await assertFails(updateDoc(doc(owner(), 'invoices', 'i1'), { total: 1 }));
    await assertFails(updateDoc(doc(owner(), 'invoices', 'i1'), { number: 'INV-2026-0009' }));
    await assertFails(deleteDoc(doc(owner(), 'invoices', 'i1')));
    await assertSucceeds(updateDoc(doc(owner(), 'invoices', 'i1'), { internalNote: 'called' }));
  });
  it('records payments only together with the invoice total, and never edits them', async () => {
    const db = owner();
    // payment without moving the invoice's paid total
    await assertFails(setDoc(doc(db, 'payments', 'p1'), { invoiceId: 'i1', amount: 300, method: 'upi', reference: '', at: 'now', createdAt: serverTimestamp() }));
    const b = writeBatch(db);
    b.set(doc(db, 'payments', 'p1'), { invoiceId: 'i1', amount: 300, method: 'upi', reference: '', at: 'now', createdAt: serverTimestamp() });
    b.update(doc(db, 'invoices', 'i1'), { paid: 300, balance: 500, paymentStatus: 'partial' });
    await assertSucceeds(b.commit());
    await assertFails(updateDoc(doc(db, 'payments', 'p1'), { amount: 3 }));
    await assertFails(deleteDoc(doc(db, 'payments', 'p0')));
    // paid can't go down
    await assertFails(updateDoc(doc(db, 'invoices', 'i1'), { paid: 0, balance: 800, paymentStatus: 'unpaid' }));
  });
  it('can only move the invoice counter forward', async () => {
    await assertFails(setDoc(doc(owner(), 'counters', 'invoices-2026'), { last: 1 }));
    await assertSucceeds(setDoc(doc(owner(), 'counters', 'invoices-2026'), { last: 2 }));
  });
  it('can delete drafts and expenses', async () => {
    const draft = issued({ status: 'draft', number: null, draftPayment: null });
    await assertSucceeds(setDoc(doc(owner(), 'invoices', 'd1'), draft));
    await assertSucceeds(deleteDoc(doc(owner(), 'invoices', 'd1')));
    await assertSucceeds(setDoc(doc(owner(), 'expenses', 'e1'), { date: '2026-10-01', category: 'Products', description: 'Shampoo', amount: 500, method: 'cash' }));
    await assertSucceeds(deleteDoc(doc(owner(), 'expenses', 'e1')));
  });
});

/* ---------- private invoice links, WhatsApp click-to-chat (new collections) ---------- */
const BOT = 'loyalty-bot-uid';
const bot = () => env.authenticatedContext(BOT).firestore();
const share = (over = {}) => ({
  invoiceId: 'i1', customerId: 'c1', createdAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', createdBy: OWNER,
  revoked: false, revokedAt: null, revokedBy: null, revokeReason: '', ...over,
});
const SHARE_ID = 'a'.repeat(64);
const logEntry = (over = {}) => ({
  customerId: 'c1', phone: '919000000001', type: 'INVOICE', relatedType: 'invoice', relatedId: 'i1', message: 'Hello',
  status: 'WHATSAPP_OPENED_NOT_CONFIRMED', channel: 'wa.me', adminUid: OWNER, createdAt: serverTimestamp(), ...over,
});

describe('customer data stays private (private links are served by the Worker, never by the browser)', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'loyaltyBots', BOT), { note: 'bot' });
      await setDoc(doc(ctx.firestore(), 'invoiceShares', SHARE_ID), share());
    });
  });
  it('visitors and other signed-in users cannot read invoices, payments, customers or invoice links', async () => {
    for (const db of [visitor(), stranger()]) {
      await assertFails(getDoc(doc(db, 'invoices', 'i1')));
      await assertFails(getDocs(collection(db, 'payments')));
      await assertFails(getDoc(doc(db, 'customers', 'c1')));
      await assertFails(getDoc(doc(db, 'invoiceShares', SHARE_ID)));
      await assertFails(getDocs(collection(db, 'invoiceShares')));
      await assertFails(setDoc(doc(db, 'invoiceShares', 'b'.repeat(64)), share()));
    }
  });
  it('the Loyalty Bot can read billing records but never change them', async () => {
    await assertSucceeds(getDoc(doc(bot(), 'invoices', 'i1')));
    await assertSucceeds(getDocs(query(collection(bot(), 'payments'), where('invoiceId', '==', 'i1'))));
    await assertSucceeds(getDoc(doc(bot(), 'customers', 'c1')));
    await assertSucceeds(getDoc(doc(bot(), 'settings', 'studio')));
    await assertFails(getDoc(doc(bot(), 'settings', 'other')));
    await assertFails(updateDoc(doc(bot(), 'invoices', 'i1'), { paid: 800 }));
    await assertFails(updateDoc(doc(bot(), 'customers', 'c1'), { name: 'Changed' }));
    await assertFails(addDoc(collection(bot(), 'payments'), { invoiceId: 'i1', amount: 1, method: 'cash', reference: '', at: 'x', createdAt: serverTimestamp() }));
  });
  it('only the bot writes invoice links; the owner can only read them', async () => {
    await assertSucceeds(getDoc(doc(owner(), 'invoiceShares', SHARE_ID)));
    await assertFails(setDoc(doc(owner(), 'invoiceShares', 'b'.repeat(64)), share()));
    await assertFails(updateDoc(doc(owner(), 'invoiceShares', SHARE_ID), { revoked: true }));
    await assertSucceeds(setDoc(doc(bot(), 'invoiceShares', 'b'.repeat(64)), share()));
    await assertFails(setDoc(doc(bot(), 'invoiceShares', 'not-a-hash'), share()));
    await assertFails(setDoc(doc(bot(), 'invoiceShares', 'c'.repeat(64)), share({ revoked: true })));
    await assertFails(setDoc(doc(bot(), 'invoiceShares', 'd'.repeat(64)), share({ token: 'secret' })));
  });
  it('a link can only be revoked (one way), never re-pointed or extended', async () => {
    await assertFails(updateDoc(doc(bot(), 'invoiceShares', SHARE_ID), { invoiceId: 'other' }));
    await assertFails(updateDoc(doc(bot(), 'invoiceShares', SHARE_ID), { expiresAt: '2099-01-01T00:00:00Z' }));
    await assertSucceeds(updateDoc(doc(bot(), 'invoiceShares', SHARE_ID), { revoked: true, revokedAt: 'now', revokedBy: OWNER, revokeReason: 'sent to wrong number' }));
    await assertFails(updateDoc(doc(bot(), 'invoiceShares', SHARE_ID), { revoked: false }));
    await assertFails(deleteDoc(doc(bot(), 'invoiceShares', SHARE_ID)));
  });
});

describe('WhatsApp templates and activity log (admin only)', () => {
  it('only the owner edits templates, for known message types', async () => {
    const t = (uid: string, body = 'Hello {{customerName}}') => ({ body, updatedBy: uid, updatedAt: serverTimestamp() });
    await assertSucceeds(setDoc(doc(owner(), 'notificationTemplates', 'INVOICE'), t(OWNER)));
    await assertSucceeds(getDoc(doc(owner(), 'notificationTemplates', 'INVOICE')));
    await assertFails(setDoc(doc(owner(), 'notificationTemplates', 'MARKETING'), t(OWNER)));
    await assertFails(setDoc(doc(owner(), 'notificationTemplates', 'INVOICE'), t(OWNER, '')));
    await assertFails(setDoc(doc(owner(), 'notificationTemplates', 'INVOICE'), t('someone-else')));
    await assertFails(setDoc(doc(stranger(), 'notificationTemplates', 'INVOICE'), t('someone-else')));
    await assertFails(getDoc(doc(visitor(), 'notificationTemplates', 'INVOICE')));
    await assertFails(deleteDoc(doc(owner(), 'notificationTemplates', 'INVOICE')));
  });
  it('the log is append-only and can never claim a message was sent or delivered', async () => {
    const ref = await assertSucceeds(addDoc(collection(owner(), 'notificationLog'), logEntry()));
    await assertSucceeds(getDocs(query(collection(owner(), 'notificationLog'), where('relatedId', '==', 'i1'))));
    for (const status of ['SENT', 'DELIVERED', 'READ']) await assertFails(addDoc(collection(owner(), 'notificationLog'), logEntry({ status })));
    await assertFails(addDoc(collection(owner(), 'notificationLog'), logEntry({ adminUid: 'someone-else' })));
    await assertFails(addDoc(collection(owner(), 'notificationLog'), logEntry({ phone: '+91 90000' })));
    await assertFails(addDoc(collection(owner(), 'notificationLog'), logEntry({ createdAt: '2020-01-01' })));
    await assertFails(addDoc(collection(owner(), 'notificationLog'), logEntry({ extra: 1 })));
    await assertFails(updateDoc(doc(owner(), 'notificationLog', ref.id), { status: 'SENT' }));
    await assertFails(deleteDoc(doc(owner(), 'notificationLog', ref.id)));
    await assertFails(addDoc(collection(stranger(), 'notificationLog'), logEntry({ adminUid: 'someone-else' })));
    await assertFails(getDocs(collection(stranger(), 'notificationLog')));
  });
});

describe('Eden Glow Rewards data: the owner reads it, nobody else does', () => {
  const LOYALTY = ['loyaltySettings', 'loyaltyCustomers', 'loyaltyTransactions', 'loyaltyLots', 'loyaltyRewards', 'loyaltyRedemptions', 'loyaltyReferrals', 'loyaltyOutbox', 'loyaltyAudit'];
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'loyaltyBots', 'loyalty-bot-uid'), { note: 'bot' });
      for (const name of LOYALTY) await setDoc(doc(db, name, name === 'loyaltySettings' ? 'program' : 'x1'), { customerId: 'c1', balance: 10 });
    });
  });
  it('the owner (admins/{uid}) can read every rewards collection', async () => {
    for (const name of LOYALTY) {
      await assertSucceeds(getDoc(doc(owner(), name, name === 'loyaltySettings' ? 'program' : 'x1')));
      await assertSucceeds(getDocs(collection(owner(), name)));
    }
  });
  it('visitors, other signed-in users (e.g. customers) cannot read any rewards data', async () => {
    for (const db of [visitor(), stranger()]) {
      for (const name of LOYALTY) {
        await assertFails(getDoc(doc(db, name, name === 'loyaltySettings' ? 'program' : 'x1')));
        await assertFails(getDocs(collection(db, name)));
      }
      await assertFails(getDoc(doc(db, 'loyaltyBots', 'loyalty-bot-uid')));
    }
  });
  it('even the owner cannot change balances from the browser (only the Worker\'s Loyalty Bot writes)', async () => {
    await assertFails(updateDoc(doc(owner(), 'loyaltyCustomers', 'x1'), { balance: 9999 }));
    await assertFails(setDoc(doc(owner(), 'loyaltyTransactions', 'fake'), { customerId: 'c1', type: 'EARN', amount: 500 }));
    await assertFails(setDoc(doc(owner(), 'loyaltySettings', 'program'), { serviceCoins: {} }));
    await assertFails(setDoc(doc(stranger(), 'loyaltyBots', 'someone-else'), { note: 'me too' }));
  });
});

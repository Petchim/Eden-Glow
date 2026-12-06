import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';

/* firestore.rules against the Firestore emulator. */
let env: RulesTestEnvironment;
const OWNER = 'owner-uid';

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

describe('signed-in users who are not the owner', () => {
  it('get nothing private and cannot make themselves admin', async () => {
    await assertFails(getDoc(doc(stranger(), 'customers', 'c1')));
    await assertFails(getDocs(collection(stranger(), 'payments')));
    await assertFails(setDoc(doc(stranger(), 'admins', 'someone-else'), { name: 'me' }));
    await assertFails(updateDoc(doc(stranger(), 'services', 'pub'), { price: 1 }));
  });
});

describe('the owner', () => {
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
  it('cannot delete services, customers or the owner record', async () => {
    await assertFails(deleteDoc(doc(owner(), 'services', 'priv')));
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

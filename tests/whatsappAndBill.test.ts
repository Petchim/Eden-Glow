import { describe, expect, it } from 'vitest';
import { DEFAULT_WA_TEMPLATES, renderTemplate, unknownPlaceholders, waPhone, waUrl } from '../src/admin/lib/whatsappLink.ts';
import { validLogInput } from '../src/admin/api/notifications.ts';
import { buildInvoicePdf, type PdfInvoice } from '../src/admin/lib/invoicePdf.ts';
import { previewCoins, invoiceLinkUrl, shareState } from '../src/admin/lib/loyalty.ts';
import { rewardCoinsText, tokenFromHash, toPdfInvoice, type PublicInvoice } from '../src/pages/CustomerInvoice.tsx';

describe('WhatsApp click-to-chat', () => {
  it('fills the invoice template', () => {
    const text = renderTemplate(DEFAULT_WA_TEMPLATES.INVOICE, {
      customerName: 'Asha', invoiceNumber: 'INV-2026-0007', totalAmount: '1,500', paidAmount: '1,500', paymentStatus: 'Paid', rewardCoins: 75, invoiceLink: 'https://x.test/bill#abc',
    });
    expect(text).toContain('Hello Asha,');
    expect(text).toContain('Your invoice INV-2026-0007 is ready.');
    expect(text).toContain('Total Amount: ₹1,500');
    expect(text).toContain('Reward Coins Earned: 75');
    expect(text).toContain('https://x.test/bill#abc');
    expect(text).not.toMatch(/\{\{/);
  });
  it('drops a line whose value is missing instead of leaving half a sentence', () => {
    const text = renderTemplate(DEFAULT_WA_TEMPLATES.INVOICE, { customerName: 'Asha', invoiceNumber: 'INV-1', totalAmount: '10', paidAmount: '0', paymentStatus: 'Unpaid', rewardCoins: 0 });
    expect(text).not.toContain('View or download your bill');
    expect(text).toContain('Reward Coins Earned: 0');
    expect(text).not.toMatch(/\n{3,}/);
  });
  it('fills appointment, reminder and rewards templates', () => {
    expect(renderTemplate(DEFAULT_WA_TEMPLATES.APPOINTMENT_CONFIRMATION, { customerName: 'B', serviceName: 'Facial, Hair Spa', appointmentDate: '5 Dec 2026', appointmentTime: '4:30 PM' })).toContain('Service: Facial, Hair Spa\nDate: 5 Dec 2026\nTime: 4:30 PM');
    expect(renderTemplate(DEFAULT_WA_TEMPLATES.PAYMENT_REMINDER, { customerName: 'B', balanceDue: '500', invoiceNumber: 'INV-2' })).toContain('pending payment of ₹500 for invoice INV-2');
    expect(renderTemplate(DEFAULT_WA_TEMPLATES.REWARDS, { customerName: 'B', rewardCoins: 50, availableCoins: 120 })).toContain('balance is 120 coins');
  });
  it('flags unknown placeholders', () => {
    expect(unknownPlaceholders('REWARDS', 'Hi {{customerName}} {{invoiceNumber}} {{ rewardCoins }}')).toEqual(['invoiceNumber']);
  });
  it('normalises WhatsApp numbers', () => {
    expect(waPhone('+91 90000 00001')).toBe('919000000001');
    expect(waPhone('90000-00001')).toBe('919000000001');
    expect(waPhone('09000000001')).toBe('919000000001');
    expect(waPhone('0091 9000000001')).toBe('919000000001');
    expect(waPhone('+44 7700 900123')).toBe('447700900123');
    expect(waPhone('12345')).toBeNull();
    expect(waPhone('')).toBeNull();
    expect(waPhone(null)).toBeNull();
  });
  it('URL-encodes every character of the message', () => {
    const msg = 'Hi Asha & co?\nTotal: ₹1,500 #1 100% 😊 a+b=c /bill#tok';
    const url = waUrl('919000000001', msg);
    expect(url.startsWith('https://wa.me/919000000001?text=')).toBe(true);
    const q = url.split('?text=')[1];
    expect(q).not.toMatch(/[\s&#?+]/);
    expect(decodeURIComponent(q)).toBe(msg);
    expect(new URL(url).searchParams.get('text')).toBe(msg);
    expect(() => waUrl('+919000000001', 'x')).toThrow();
    expect(() => waUrl('91900', 'x')).toThrow();
  });
  it('a log entry is checked before it is written', () => {
    const ok = { customerId: 'c1', phone: '919000000001', type: 'INVOICE' as const, relatedType: 'invoice' as const, relatedId: 'i1', message: 'Hi' };
    expect(validLogInput(ok)).toBeNull();
    expect(validLogInput({ ...ok, phone: '+91 9000' })).not.toBeNull();
    expect(validLogInput({ ...ok, type: 'SPAM' as never })).not.toBeNull();
    expect(validLogInput({ ...ok, relatedId: '' })).not.toBeNull();
    expect(validLogInput({ ...ok, message: 'x'.repeat(4000) })).not.toBeNull();
  });
});

describe('service reward coins (admin preview)', () => {
  it('each service separately, times quantity, then the total', () => {
    const settings = { serviceCoins: { facial: { coins: 50, enabled: true }, spa: { coins: 75, enabled: true }, bridal: { coins: 250, enabled: true }, cut: { coins: 10, enabled: false } } };
    const lines = [
      { serviceId: 'facial', name: 'Facial', qty: 2 },
      { serviceId: 'spa', name: 'Hair Spa', qty: 1 },
      { serviceId: 'bridal', name: 'Bridal Makeup', qty: 1 },
      { serviceId: 'cut', name: 'Hair Cut', qty: 3 },
    ];
    expect(previewCoins(lines, settings).total).toBe(425);
    expect(previewCoins(lines, settings, { facial: 1 }).total).toBe(375);
  });
});

describe('private invoice link helpers', () => {
  it('the link keeps the token after "#" and the page reads it back', () => {
    const t = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
    const url = invoiceLinkUrl('https://eden-glow.pages.dev/', t);
    expect(url).toBe(`https://eden-glow.pages.dev/bill#${t}`);
    expect(tokenFromHash(new URL(url).hash)).toBe(t);
    expect(tokenFromHash('#short')).toBeNull();
    expect(tokenFromHash('')).toBeNull();
  });
  it('reports link state', () => {
    expect(shareState({ revoked: false, expiresAt: '2026-12-31' }, '2026-12-01')).toBe('active');
    expect(shareState({ revoked: false, expiresAt: '2026-11-30' }, '2026-12-01')).toBe('expired');
    expect(shareState({ revoked: true, expiresAt: '2026-12-31' }, '2026-12-01')).toBe('revoked');
  });
});

describe('PDF invoice', () => {
  const inv: PdfInvoice = {
    number: 'INV-2026-0042', date: '2026-12-05', customerName: 'Asha Rao', customer: { phone: '•••••• 0001' }, paymentStatus: 'partial',
    items: [
      { name: 'Facial', durationMin: 60, price: 1000, qty: 2, discount: 0 },
      { name: 'Hair Spa', durationMin: null, price: 1500, qty: 1, discount: 100 },
    ],
    subtotal: 3500, discount: 100, discountReason: 'Festive', taxLabel: 'GST', taxRate: 18, tax: 612, total: 4012, paid: 2000, balance: 2012, notes: '',
    payments: [{ at: '2026-12-05T10:00:00Z', method: 'upi', amount: 2000 }],
  };
  const text = async (extras = {}) => {
    const doc = await buildInvoicePdf(inv, 'Thank you!', extras);
    return { raw: doc.output(), pages: doc.getNumberOfPages() };
  };
  it('is a real PDF with the bill details, GST and reward coins', async () => {
    const { raw, pages } = await text({ rewardCoins: '175 (credited when fully paid)' });
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(pages).toBe(1);
    for (const s of ['INV-2026-0042', 'Asha Rao', 'Facial', '60 mins', 'Hair Spa', 'GST \\(18%\\)','Rs. 4,012', 'Rs. 2,012', 'Balance due', 'Payment method', 'UPI', 'Reward coins', '175 \\(on full payment\\)', 'Partially Paid'])
      expect(raw).toContain(s);
  });
  it('builds the same PDF for the customer page from the public data', async () => {
    const pub: PublicInvoice = {
      invoice: { ...inv, number: 'INV-2026-0042', issuedAt: null, customerPhone: '•••••• 0001' },
      footer: '', expiresAt: '2027-01-01', rewards: { status: 'credited', coins: 175, lines: [], available: 200, held: 0, totalEarned: 300, totalRedeemed: 100, history: [] },
    };
    expect(rewardCoinsText(pub.rewards)).toBe('175');
    expect(rewardCoinsText(null)).toBeNull();
    const doc = await buildInvoicePdf(toPdfInvoice(pub), 'Thanks', { rewardCoins: rewardCoinsText(pub.rewards) });
    expect(doc.output()).toContain('INV-2026-0042');
  });
});

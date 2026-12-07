import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import AIcon from '../components/AIcon.tsx';
import { Avatar, Badge, Card, ErrorNote, Field, Loading, Modal, PageHeader } from '../components/ui.tsx';
import { api, newIdempotencyKey, type InvoiceDetail as Invoice, type InvoiceView } from '../api/index.ts';
import { loyaltyApi } from '../api/loyalty.ts';
import { asApiError, useAction, useAdminTitle, useApi } from '../hooks.ts';
import { PAYMENT_METHODS, PAYMENT_STATUS_LABEL, fmtDateTime, methodLabel, money } from '../lib/format.ts';
import { buildInvoicePdf, downloadInvoicePdf } from '../lib/invoicePdf.ts';
import { invoiceLinkUrl } from '../lib/loyalty.ts';
import { amount, waPhone, waUrl, type WaType, type WaVars } from '../lib/whatsappLink.ts';
import InvoiceRewards from '../components/InvoiceRewards.tsx';
import InvoicePaper from '../components/InvoicePaper.tsx';
import type { CreatedLink } from '../components/InvoiceLinkCard.tsx';
import WhatsAppSend from '../components/WhatsAppSend.tsx';
import { coinsText, useInvoiceCoins } from '../components/useInvoiceCoins.ts';

interface PaymentModalProps {
  inv: Pick<Invoice, 'id' | 'balance'>;
  open: boolean;
  onClose: () => void;
  onSaved: (invoice: InvoiceView) => void;
}

function PaymentModal({ inv, open, onClose, onSaved }: PaymentModalProps) {
  const [form, setForm] = useState({
    amount: '',
    method: 'cash',
    reference: '',
  });
  const key = useRef(newIdempotencyKey());
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (open) {
      setForm({ amount: String(inv.balance), method: 'cash', reference: '' });
      key.current = newIdempotencyKey();
    }
  }, [open, inv.balance]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api.invoices.addPayment(inv.id, { ...form, amount: Number(form.amount) }, key.current));
    if (r) onSaved(r);
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Record Payment"
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ad-pay-form" className="ad-btn ad-btn--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Record Payment'}
          </button>
        </>
      }
    >
      <form id="ad-pay-form" className="ad-form-grid" onSubmit={submit} noValidate>
        <p className="ad-span-2 ad-muted">Outstanding balance: {money(inv.balance)}. Record only money actually received.</p>
        {error && <p className="ad-alert ad-alert--error ad-span-2">{error.message}</p>}
        <Field label="Amount received (₹)" required error={error?.fields?.amount}>
          {(p) => <input {...p} className="ad-input" type="number" min="1" max={inv.balance} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />}
        </Field>
        <Field label="Method">
          {(p) => (
            <select {...p} className="ad-select" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Reference (optional)" className="ad-span-2">
          {(p) => <input {...p} className="ad-input" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} maxLength={60} />}
        </Field>
      </form>
    </Modal>
  );
}

export default function InvoiceDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: inv, error, loading, reload, setData } = useApi(() => api.invoices.get(id ?? ''), [id]);
  const settings = useApi(() => api.settings.get(), []);
  useAdminTitle(inv?.number || 'Invoice');
  const [note, setNote] = useState('');
  const [noteSaved, setNoteSaved] = useState(false);
  const [paying, setPaying] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const noteAction = useAction();
  const [coinsVersion, setCoinsVersion] = useState(0);
  const coins = useInvoiceCoins(inv && inv.status === 'issued' ? inv : null, coinsVersion + (inv?.paid ?? 0));
  // a private link made on this visit (its token cannot be read back later)
  const [link, setLink] = useState<CreatedLink | null>(null);
  const [linkErr, setLinkErr] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  useEffect(() => setLink(null), [id]);

  useEffect(() => {
    if (inv?.status === 'draft') nav(`/admin/invoices/new?draft=${inv.id}`, { replace: true });
    if (inv) setNote(inv.internalNote || '');
  }, [inv, nav]);

  if (loading && !inv) return <Loading rows={8} />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!inv || inv.status === 'draft') return null;

  const footer = settings.data?.invoiceFooter || 'Thank you for choosing Eden Glow Studio. We look forward to serving you again.';
  const cust: { phone?: string; email?: string } = inv.customer || inv.walkIn || {};
  const rewardCoins = coinsText(coins.data);

  const createLink = async (days: number): Promise<CreatedLink> => {
    const r = await loyaltyApi.invoices.share(inv.id, days);
    const made = {
      url: invoiceLinkUrl(window.location.origin, r.token),
      expiresAt: r.expiresAt,
    };
    setLink(made);
    return made;
  };
  const waTypes: WaType[] = ['INVOICE', ...(inv.balance > 0 ? (['PAYMENT_REMINDER'] as const) : []), ...(inv.customerId && coins.data?.status === 'credited' ? (['REWARDS'] as const) : [])];
  const waVars = async (type: WaType): Promise<WaVars> => {
    const base: WaVars = {
      customerName: inv.customerName,
      invoiceNumber: inv.number,
      totalAmount: amount(inv.total),
      paidAmount: amount(inv.paid),
      balanceDue: amount(inv.balance),
      paymentStatus: PAYMENT_STATUS_LABEL[inv.paymentStatus],
      rewardCoins: type === 'REWARDS' ? coins.data?.coins : (rewardCoins ?? '0'),
      availableCoins: coins.data?.available,
    };
    if ((type === 'INVOICE' || type === 'PAYMENT_REMINDER') && loyaltyApi.available) {
      // the private link: reuse the one made on this visit, otherwise make one (30 days)
      try {
        base.invoiceLink = (link ?? (await createLink(30))).url;
        setLinkErr(null);
      } catch (e) {
        // the message still works without the link line
        setLinkErr(`No private link was added: ${asApiError(e).message}`);
      }
    }
    return base;
  };

  const pdf = async () => {
    setPdfBusy(true);
    try {
      await downloadInvoicePdf(inv, footer, { rewardCoins });
    } finally {
      setPdfBusy(false);
      setMenu(false);
    }
  };
  /* Share the bill PDF on WhatsApp by hand. Where the browser can share files (phones, Chrome on
     Windows) the share sheet opens with the PDF attached: pick WhatsApp and the customer. Otherwise
     the PDF is downloaded and the customer's WhatsApp chat opens: attach the file and press Send. */
  const waNumber = waPhone(cust.phone || '');
  const shareText = `Hello ${inv.customerName}, here is your Eden Glow Studio invoice ${inv.number} for ₹${amount(inv.total)}${inv.balance ? ` (balance due ₹${amount(inv.balance)})` : ''}. Thank you!`;
  const sharePdf = async () => {
    const fileName = `${inv.number || 'invoice'}.pdf`;
    const probe = new File([''], fileName, { type: 'application/pdf' });
    const canShareFile = typeof navigator.canShare === 'function' && navigator.canShare({ files: [probe] });
    // open the chat tab now, while the click still counts (popup blockers), then fill it in
    const chat = !canShareFile && waNumber ? window.open('', '_blank') : null;
    setShareBusy(true);
    setShareMsg(null);
    try {
      const doc = await buildInvoicePdf(inv, footer, { rewardCoins });
      const file = new File([doc.output('blob')], fileName, { type: 'application/pdf' });
      if (canShareFile) {
        try {
          await navigator.share({ files: [file], text: shareText });
          setShareMsg('Choose WhatsApp and the customer in the share window, then press Send.');
        } catch (e) {
          if ((e as Error).name !== 'AbortError') throw e;
        }
        return;
      }
      doc.save(fileName);
      if (chat) {
        chat.location.href = waUrl(waNumber!, shareText);
        setShareMsg(`${fileName} was downloaded. In the WhatsApp chat that opened, attach it (📎 → Document) and press Send.`);
      } else {
        setShareMsg(`${fileName} was downloaded. Open WhatsApp, attach it to the customer's chat and press Send.`);
      }
    } catch (e) {
      chat?.close();
      setShareMsg(`Could not prepare the PDF: ${asApiError(e).message}`);
    } finally {
      setShareBusy(false);
    }
  };
  const saveNote = async () => {
    const r = await noteAction.run(() => api.invoices.saveNote(inv.id, note));
    if (r) {
      setData({ ...inv, internalNote: r.internalNote });
      setNoteSaved(true);
      setTimeout(() => setNoteSaved(false), 2500);
    }
  };

  return (
    <div className="ad-page">
      <PageHeader
        crumbs={[{ label: 'Billing', to: '/admin/invoices' }, { label: 'Invoices', to: '/admin/invoices' }, { label: inv.number ?? '' }]}
        title="Invoice Details"
        badge={<Badge status={inv.paymentStatus} />}
        sub={`Created on ${fmtDateTime(inv.issuedAt || inv.createdAt)}`}
        actions={
          <>
            {inv.balance > 0 && (
              <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setPaying(true)}>
                <AIcon name="rupee" size={18} /> Record Payment
              </button>
            )}
            <div className="ad-menu">
              <button type="button" className="ad-btn ad-btn--primary" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
                <AIcon name="printer" size={18} /> Print / Download <AIcon name="chevron" size={16} />
              </button>
              {menu && (
                <div className="ad-pop ad-pop--right">
                  <button type="button" className="ad-pop-item" onClick={() => (setMenu(false), window.print())}>
                    <AIcon name="printer" size={18} />
                    <span>Print Invoice</span>
                  </button>
                  <button type="button" className="ad-pop-item" onClick={pdf} disabled={pdfBusy}>
                    <AIcon name="download" size={18} />
                    <span>{pdfBusy ? 'Preparing PDF…' : 'Download PDF'}</span>
                  </button>
                </div>
              )}
            </div>
          </>
        }
      />

      <div className="ad-inv-layout">
        <InvoicePaper inv={inv} footer={footer} rewardCoins={rewardCoins} />

        <aside className="ad-inv-side ad-inv-cards">
          <Card title="Payment Information" icon="wallet">
            <p className={`ad-pay-state ad-pay-state--${inv.paymentStatus}`}>
              <AIcon name={inv.paymentStatus === 'paid' ? 'check' : 'info'} size={16} />
              {inv.paymentStatus === 'paid' ? 'Payment Completed' : inv.paymentStatus === 'partial' ? `Balance ${money(inv.balance)} due` : 'Not paid yet'}
            </p>
            {!inv.payments.length && <p className="ad-muted">No payment recorded.</p>}
            {inv.payments.map((p) => (
              <dl key={p.id} className="ad-kv">
                <div>
                  <dt>Payment Method</dt>
                  <dd>{methodLabel(p.method)}</dd>
                </div>
                <div>
                  <dt>Amount Received</dt>
                  <dd>{money(p.amount)}</dd>
                </div>
                {p.reference && (
                  <div>
                    <dt>Reference</dt>
                    <dd>{p.reference}</dd>
                  </div>
                )}
                <div>
                  <dt>Payment Date</dt>
                  <dd>{fmtDateTime(p.at)}</dd>
                </div>
              </dl>
            ))}
          </Card>

          <InvoiceRewards invoice={inv} expected={coins.data?.status === 'expected' ? coins.data.coins : coins.data ? 0 : null} onCredited={() => setCoinsVersion((v) => v + 1)} />

          <Card title="Customer Information" icon="user">
            {inv.customer ? (
              <Link to={`/admin/customers?id=${inv.customer.id}`} className="ad-row ad-row--link">
                <Avatar name={inv.customerName} size={52} />
                <span className="ad-row-main">
                  <b>{inv.customerName}</b>
                  <small>{inv.customer.phone}</small>
                  {inv.customer.email && <small>{inv.customer.email}</small>}
                </span>
                <AIcon name="chevronRight" size={18} />
              </Link>
            ) : (
              <p className="ad-muted">
                Walk-in customer
                {inv.walkIn?.name && inv.walkIn.name !== 'Walk-in customer' ? ` · ${inv.walkIn.name}` : ''}
                {inv.walkIn?.phone ? ` · ${inv.walkIn.phone}` : ''}
              </p>
            )}
          </Card>
        </aside>

        <div className="ad-inv-side ad-inv-below">
          <Card title="Actions" icon="settings">
            <div className="ad-stack">
              <button type="button" className="ad-qa" onClick={() => window.print()}>
                <AIcon name="printer" size={20} /> Print Invoice
              </button>
              <button type="button" className="ad-qa" onClick={pdf} disabled={pdfBusy}>
                <AIcon name="download" size={20} /> {pdfBusy ? 'Preparing PDF…' : 'Download PDF'}
              </button>
              <button type="button" className="ad-qa" onClick={sharePdf} disabled={shareBusy}>
                <AIcon name="phone" size={20} /> {shareBusy ? 'Preparing PDF…' : 'Share PDF on WhatsApp'}
              </button>
              {shareMsg && <p className="ad-alert ad-alert--info">{shareMsg}</p>}
              {cust.phone && (
                <WhatsAppSend
                  customer={{
                    id: inv.customerId,
                    name: inv.customerName,
                    phone: cust.phone,
                  }}
                  types={waTypes}
                  relatedType="invoice"
                  relatedId={inv.id}
                  vars={waVars}
                  note={(t) => ((t === 'INVOICE' || t === 'PAYMENT_REMINDER') && loyaltyApi.available ? linkErr || 'The message includes a private link to this bill (made when you open this preview, valid 30 days).' : null)}
                />
              )}
            </div>
          </Card>

          <Card title="Notes (Internal)" icon="note">
            <label className="visually-hidden" htmlFor="ad-inv-note">
              Internal note
            </label>
            <textarea id="ad-inv-note" className="ad-textarea" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Only visible to you, never printed." maxLength={1000} />
            <div className="ad-row-actions">
              <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" onClick={saveNote} disabled={noteAction.busy || note === (inv.internalNote || '')}>
                Save Note
              </button>
              {noteSaved && <span className="ad-ok">Saved</span>}
            </div>
          </Card>
        </div>
      </div>

      <PaymentModal
        inv={inv}
        open={paying}
        onClose={() => setPaying(false)}
        onSaved={(r) => {
          setPaying(false);
          setData({ ...inv, ...r });
        }}
      />
    </div>
  );
}

/* =====================================================================
   CUSTOMER INVOICE — the private page behind a link like
   https://<site>/bill#<token>. No login: the random token is the key,
   and it opens exactly one bill until it expires or is revoked.
   The token stays after "#", so the browser never sends it to the
   website's server or in a Referer header; it goes only in the body of
   one POST to the Rewards Worker.
   ===================================================================== */
import { useEffect, useState } from 'react';
import '../admin/admin.css';
import AIcon from '../admin/components/AIcon.tsx';
import InvoicePaper from '../admin/components/InvoicePaper.tsx';
import { Badge } from '../admin/components/ui.tsx';
import { fmtDate, fmtDateTime, num, PAYMENT_STATUS_LABEL } from '../admin/lib/format.ts';
import { downloadInvoicePdf, type PdfInvoice } from '../admin/lib/invoicePdf.ts';
import { usePageMeta } from '../hooks/usePageMeta.ts';
import { workerUrl } from '../lib/firebaseConfig.ts';
import type { PaymentStatus } from '../types/models.ts';

/** Mirrors PublicInvoice in worker/src/loyalty/invoiceShare.ts. */
export interface PublicInvoice {
  invoice: Omit<PdfInvoice, 'customerName' | 'customer' | 'walkIn' | 'appointment'> & { number: string; issuedAt: string | null; customerName: string; customerPhone: string };
  footer: string;
  expiresAt: string;
  rewards: null | {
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

const DEFAULT_FOOTER = 'Thank you for choosing Eden Glow Studio. We look forward to serving you again.';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const tokenFromHash = (hash: string): string | null => {
  const t = hash.replace(/^#/, '').trim();
  return TOKEN_RE.test(t) ? t : null;
};

export function toPdfInvoice(p: PublicInvoice): PdfInvoice {
  const i = p.invoice;
  return { ...i, customer: i.customerPhone ? { phone: i.customerPhone } : null, walkIn: null, appointment: null };
}

export const rewardCoinsText = (r: PublicInvoice['rewards']): string | null =>
  !r ? null : r.status === 'credited' ? String(r.coins) : r.status === 'expected' ? `${r.coins} (credited when fully paid)` : '0';

async function loadInvoice(token: string): Promise<PublicInvoice> {
  if (!workerUrl) throw new Error('Invoices cannot be shown right now. Please contact Eden Glow Studio.');
  let res: Response;
  try {
    res = await fetch(`${workerUrl}/bill/view`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('Can’t connect right now. Check your internet connection and try again.');
  }
  const body = (await res.json().catch(() => null)) as (PublicInvoice & { error?: { message?: string } }) | null;
  if (!res.ok || !body) throw new Error(body?.error?.message || 'This invoice link is not valid or has expired. Please ask Eden Glow Studio for a new link.');
  return body;
}

export default function CustomerInvoice() {
  usePageMeta('Your invoice', 'Your Eden Glow Studio invoice.', { noindex: true });
  const [state, setState] = useState<{ data: PublicInvoice | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [pdfBusy, setPdfBusy] = useState(false);

  useEffect(() => {
    document.body.classList.add('is-admin');
    const run = () => {
      const token = tokenFromHash(window.location.hash);
      if (!token) return setState({ data: null, error: 'This invoice link is incomplete. Please open the full link you received from Eden Glow Studio.', loading: false });
      setState((s) => ({ ...s, loading: true }));
      loadInvoice(token).then(
        (data) => setState({ data, error: null, loading: false }),
        (e: Error) => setState({ data: null, error: e.message, loading: false }),
      );
    };
    run();
    window.addEventListener('hashchange', run);
    return () => {
      window.removeEventListener('hashchange', run);
      document.body.classList.remove('is-admin');
    };
  }, []);

  const { data, error, loading } = state;
  const pdf = async () => {
    if (!data) return;
    setPdfBusy(true);
    try {
      await downloadInvoicePdf(toPdfInvoice(data), data.footer || DEFAULT_FOOTER, { rewardCoins: rewardCoinsText(data.rewards) });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <main className="ad-public">
      <div className="ad-public-wrap">
        {loading && <p className="ad-muted ad-public-msg">Loading your invoice…</p>}
        {!loading && error && (
          <div className="ad-card ad-public-msg" role="alert">
            <h1 className="ad-public-title">Invoice not available</h1>
            <p>{error}</p>
          </div>
        )}
        {data && (
          <>
            <div className="ad-public-bar">
              <div>
                <h1 className="ad-public-title">Invoice {data.invoice.number}</h1>
                <p className="ad-muted">
                  {fmtDate(data.invoice.date)} · <Badge status={data.invoice.paymentStatus}>{PAYMENT_STATUS_LABEL[data.invoice.paymentStatus as PaymentStatus] || data.invoice.paymentStatus}</Badge>
                </p>
              </div>
              <div className="ad-row-actions">
                <button type="button" className="ad-btn ad-btn--ghost" onClick={() => window.print()}>
                  <AIcon name="printer" size={18} /> Print
                </button>
                <button type="button" className="ad-btn ad-btn--primary" onClick={pdf} disabled={pdfBusy}>
                  <AIcon name="download" size={18} /> {pdfBusy ? 'Preparing PDF…' : 'Download PDF'}
                </button>
              </div>
            </div>

            {data.invoice.balance > 0 && (
              <p className="ad-alert ad-alert--info ad-public-gap">
                <AIcon name="info" size={16} /> Balance due: ₹{num(data.invoice.balance)}
              </p>
            )}

            <InvoicePaper inv={toPdfInvoice(data)} footer={data.footer || DEFAULT_FOOTER} rewardCoins={rewardCoinsText(data.rewards)} />

            {data.rewards && <RewardsWallet r={data.rewards} />}

            <p className="ad-muted ad-public-foot">
              This private link is for you only and works until {fmtDateTime(data.expiresAt)}. Please don’t share it. For a new link, contact Eden Glow Studio.
            </p>
          </>
        )}
      </div>
    </main>
  );
}

function RewardsWallet({ r }: { r: NonNullable<PublicInvoice['rewards']> }) {
  const stats = [
    { label: 'Available coins', value: r.available },
    { label: 'Total coins earned', value: r.totalEarned },
    { label: 'Total coins redeemed', value: r.totalRedeemed },
    ...(r.held ? [{ label: 'Held for a reward', value: r.held }] : []),
  ];
  return (
    <section className="ad-card ad-public-rewards" aria-labelledby="rw-title">
      <h2 id="rw-title" className="ad-public-title">
        <AIcon name="sparkle" size={18} /> Eden Glow Rewards
      </h2>
      <div className="ad-mini-stats">
        {stats.map((s) => (
          <div key={s.label} className="ad-mini">
            <span>
              <small>{s.label}</small>
              <b className="ad-rw-coins">{num(s.value)}</b>
            </span>
          </div>
        ))}
      </div>
      {r.status !== 'none' && (
        <div className="ad-rw-panel ad-public-gap">
          <h3>{r.status === 'credited' ? `This bill earned ${num(r.coins)} coins` : `This bill will earn ${num(r.coins)} coins once fully paid`}</h3>
          <ul className="ad-rw-list">
            {r.lines.map((l, i) => (
              <li key={i}>
                <span>
                  {l.name} × {l.qty}
                </span>
                <span>+{num(l.coins)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <h3 className="ad-public-sub">Coin history</h3>
      {!r.history.length ? (
        <p className="ad-muted">No coin activity yet.</p>
      ) : (
        <div className="ad-table-wrap">
          <table className="ad-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Activity</th>
                <th>Invoice</th>
                <th>Services</th>
                <th className="num">Coins</th>
              </tr>
            </thead>
            <tbody>
              {r.history.map((h, i) => (
                <tr key={i}>
                  <td className="ad-nowrap">{fmtDate(h.at.slice(0, 10))}</td>
                  <td>{h.label}</td>
                  <td className="ad-nowrap">{h.invoiceNumber || '—'}</td>
                  <td>{h.services.join(', ') || '—'}</td>
                  <td className={`num ${h.amount >= 0 ? 'ad-rw-pos' : 'ad-rw-neg'}`}>
                    {h.amount > 0 ? '+' : ''}
                    {num(h.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

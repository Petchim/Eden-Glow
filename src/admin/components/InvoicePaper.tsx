/* The printed bill (admin invoice page and the customer's private invoice page). */
import AIcon, { type AIconName } from './AIcon.tsx';
import AdminLogo, { Blossom } from './AdminLogo.tsx';
import { Avatar, Badge } from './ui.tsx';
import { BUSINESS, hasEmail, hasInstagram, hasPhone, locationLine, siteUrl } from '../../config/business.ts';
import { fmtDate, fmtTime, methodLabel, money, num } from '../lib/format.ts';
import type { PdfInvoice } from '../lib/invoicePdf.ts';

interface Props {
  inv: PdfInvoice;
  footer: string;
  /** e.g. "50" or "50 (credited when fully paid)"; hidden when null/undefined. */
  rewardCoins?: string | null;
}

export default function InvoicePaper({ inv, footer, rewardCoins }: Props) {
  const cust: { phone?: string; email?: string } = inv.customer || inv.walkIn || {};
  type ContactLine = { icon: AIconName; text: string };
  const contactLines: (ContactLine | false | 0 | '')[] = [
    (BUSINESS.address.length || locationLine()) && { icon: 'pin', text: BUSINESS.address.length ? BUSINESS.address.join(', ') : locationLine() },
    hasPhone() && { icon: 'phone', text: BUSINESS.phoneDisplay || BUSINESS.phone },
    hasEmail() && { icon: 'mail', text: BUSINESS.email },
    siteUrl() && { icon: 'search', text: siteUrl().replace(/^https:\/\//, '') },
  ];
  const contact = contactLines.filter((c): c is ContactLine => !!c);
  const methods = [...new Set(inv.payments.map((p) => methodLabel(p.method)))].join(', ');

  return (
    <article className="ad-paper" aria-label={`Invoice ${inv.number}`}>
      <Blossom className="ad-paper-blossom ad-paper-blossom--l" />
      <Blossom className="ad-paper-blossom ad-paper-blossom--r" />
      <header className="ad-paper-head">
        <AdminLogo tagline="BEAUTY · CARE · CONFIDENCE" className="ad-logo--paper" />
        {contact.length > 0 && (
          <ul className="ad-paper-contact">
            {contact.map((c) => (
              <li key={c.icon}>
                <AIcon name={c.icon} size={16} />
                {c.text}
              </li>
            ))}
          </ul>
        )}
      </header>

      <div className="ad-paper-meta">
        <div>
          <p className="ad-cap">Invoice To</p>
          <div className="ad-person">
            <Avatar name={inv.customerName} size={56} />
            <span className="ad-row-main">
              <b className="ad-paper-name">{inv.customerName}</b>
              {cust.phone && <small>{cust.phone}</small>}
              {cust.email && <small>{cust.email}</small>}
            </span>
          </div>
        </div>
        <dl className="ad-paper-facts">
          <div>
            <dt>Invoice No.</dt>
            <dd className="ad-paper-no">{inv.number}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{fmtDate(inv.date)}</dd>
          </div>
          {inv.appointment && (
            <div>
              <dt>Appointment</dt>
              <dd>{fmtTime(inv.appointment.time)}</dd>
            </div>
          )}
          <div>
            <dt>Payment Status</dt>
            <dd>
              <Badge status={inv.paymentStatus} />
            </dd>
          </div>
          <div>
            <dt>Payment Method</dt>
            <dd>{methods || '—'}</dd>
          </div>
        </dl>
      </div>

      <div className="ad-table-wrap">
        <table className="ad-table ad-paper-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Service / Treatment</th>
              <th>Duration</th>
              <th className="num">Price (₹)</th>
              <th className="ctr">Qty</th>
              <th className="num">Amount (₹)</th>
            </tr>
          </thead>
          <tbody>
            {inv.items.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  {l.name}
                  {l.discount > 0 && <small className="ad-muted ad-block">Discount {money(l.discount)}</small>}
                </td>
                <td className="ad-nowrap">{l.durationMin ? `${l.durationMin} mins` : '—'}</td>
                <td className="num">{num(l.price)}</td>
                <td className="ctr">{l.qty}</td>
                <td className="num">{num(l.price * l.qty - (l.discount || 0))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ad-paper-bottom">
        <div className="ad-paper-thanks">
          <AIcon name="heart" size={20} />
          <p className="ad-script">Thank You!</p>
          <p>{footer}</p>
          {inv.notes && <p className="ad-paper-note">Note: {inv.notes}</p>}
        </div>
        <dl className="ad-sum ad-paper-sum">
          <div>
            <dt>Subtotal</dt>
            <dd>{num(inv.subtotal)}</dd>
          </div>
          {inv.discount > 0 && (
            <div>
              <dt>Discount{inv.discountReason ? ` (${inv.discountReason})` : ''}</dt>
              <dd>-{num(inv.discount)}</dd>
            </div>
          )}
          {inv.tax > 0 && (
            <div>
              <dt>
                {inv.taxLabel} ({inv.taxRate}%)
              </dt>
              <dd>{num(inv.tax)}</dd>
            </div>
          )}
          <div className="ad-sum-total">
            <dt>Total Amount</dt>
            <dd>{money(inv.total)}</dd>
          </div>
          <div>
            <dt>Paid</dt>
            <dd>{money(inv.paid)}</dd>
          </div>
          <div className={inv.balance > 0 ? 'ad-sum-due' : ''}>
            <dt>Balance Due</dt>
            <dd>{money(inv.balance)}</dd>
          </div>
          {rewardCoins && (
            <div>
              <dt>Reward Coins</dt>
              <dd className="ad-rw-coins">{rewardCoins}</dd>
            </div>
          )}
        </dl>
      </div>

      <footer className="ad-paper-foot">
        {hasInstagram() && (
          <span>
            <AIcon name="heart" size={16} /> {BUSINESS.instagramHandle || BUSINESS.instagramUrl.replace(/^https:\/\/(www\.)?/, '')}
          </span>
        )}
        <span className="ad-paper-words">Beauty · Wellness · Self Love</span>
      </footer>
    </article>
  );
}

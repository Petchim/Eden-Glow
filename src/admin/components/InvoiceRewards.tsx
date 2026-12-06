/* =====================================================================
   INVOICE REWARDS — Eden Glow Rewards on an issued invoice.
   ---------------------------------------------------------------------
   Shows the coins this invoice earned. Once the invoice is fully paid
   (and its appointment completed) it asks the Worker to credit them;
   that is safe to repeat (one credit per invoice, ever). A walk-in bill
   can be linked to a registered customer so the coins go to them.
   ===================================================================== */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import AIcon from './AIcon.tsx';
import { Card, SearchInput } from './ui.tsx';
import { api } from '../api/index.ts';
import { loyaltyApi } from '../api/loyalty.ts';
import { asApiError, useApi, useDebounced } from '../hooks.ts';
import { num } from '../lib/format.ts';
import type { ApiError } from '../api/engine.ts';

interface Props {
  invoice: { id: string; status: string; paymentStatus: string; customerId: string | null; walkIn: { name?: string; phone?: string } | null; paid: number };
  /** Coins this bill will earn once fully paid (preview; the Worker decides). */
  expected?: number | null;
  /** After coins were credited here. */
  onCredited?: () => void;
}

export default function InvoiceRewards({ invoice, expected, onCredited }: Props) {
  const earned = useApi(() => (loyaltyApi.available ? loyaltyApi.invoices.earning(invoice.id) : Promise.resolve(null)), [invoice.id, invoice.paid]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [q, setQ] = useState(invoice.walkIn?.phone || '');
  const dq = useDebounced(q);
  const matches = useApi(() => (!invoice.customerId && dq.trim().length >= 3 ? api.customers.lookup(dq.trim()) : Promise.resolve([])), [dq, invoice.customerId]);
  const tried = useRef('');
  const paid = invoice.status === 'issued' && invoice.paymentStatus === 'paid';

  const credit = async (linkCustomerId?: string) => {
    setBusy(true);
    setErr(null);
    try {
      await loyaltyApi.invoices.process(invoice.id, linkCustomerId);
      await earned.reload();
      onCredited?.();
    } catch (e) {
      setErr(asApiError(e));
    } finally {
      setBusy(false);
    }
  };

  // credit automatically once the bill is fully paid (one attempt per payment state)
  useEffect(() => {
    const k = `${invoice.id}:${invoice.paid}`;
    if (!loyaltyApi.available || !paid || !invoice.customerId || earned.loading || earned.data || tried.current === k) return;
    tried.current = k;
    credit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paid, invoice.customerId, invoice.paid, earned.loading, earned.data]);

  if (!loyaltyApi.available) return null;
  const e = earned.data;
  return (
    <Card title="Eden Glow Rewards" icon="sparkle">
      {e ? (
        <>
          <p>
            <strong className="ad-rw-coins">{e.amount > 0 ? `+${num(e.amount)} coins` : 'No coins'}</strong> credited{' '}
            <Link to={`/admin/rewards/customers?id=${e.customerId}`}>to the customer’s account</Link>.
          </p>
          {e.lines?.filter((l) => l.coins > 0).length > 0 && (
            <ul className="ad-rw-list">
              {e.lines
                .filter((l) => l.coins > 0)
                .map((l) => (
                  <li key={l.serviceId}>
                    <span>
                      {l.name} × {l.qty}
                    </span>
                    <span>+{num(l.coins)}</span>
                  </li>
                ))}
            </ul>
          )}
        </>
      ) : !paid ? (
        <>
          {invoice.customerId && expected != null && (
            <p>
              Expected: <strong className="ad-rw-coins">{expected > 0 ? `+${num(expected)} coins` : 'No coins'}</strong>
            </p>
          )}
          <p className="ad-muted">Coins are credited when this invoice is fully paid.</p>
        </>
      ) : invoice.customerId ? (
        <>
          <p className="ad-muted">{busy ? 'Crediting coins…' : 'Coins not credited yet.'}</p>
          {err && <p className="ad-alert ad-alert--error">{err.message}</p>}
          <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" disabled={busy} onClick={() => credit()}>
            <AIcon name="sparkle" size={14} /> Credit coins
          </button>
        </>
      ) : (
        <>
          <p className="ad-muted">Walk-in bill: no coins unless you link it to a registered customer{invoice.walkIn?.phone ? ' (the mobile number must match)' : ''}.</p>
          {err && <p className="ad-alert ad-alert--error">{err.message}</p>}
          <SearchInput value={q} onChange={setQ} placeholder="Find customer by name or mobile" />
          <div className="ad-chips ad-mt-s">
            {(matches.data || []).slice(0, 6).map((c) => (
              <button key={c.id} type="button" className="ad-chip" disabled={busy} onClick={() => credit(c.id)}>
                {c.name} · {c.phone}
              </button>
            ))}
          </div>
          <p className="ad-muted ad-mt-s">
            Not registered yet? <Link to="/admin/customers">Add the customer</Link>, then link the bill here.
          </p>
        </>
      )}
    </Card>
  );
}

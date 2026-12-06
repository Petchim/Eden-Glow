/* =====================================================================
   CUSTOMER INVOICE LINK — the private page the customer opens.
   ---------------------------------------------------------------------
   The Worker makes a random token and stores only its hash, so a link
   can be copied only right after it is made. Old links stay listed so
   they can be revoked; a revoked or expired link stops working at once.
   ===================================================================== */
import { useState } from 'react';
import AIcon from './AIcon.tsx';
import { Card, Field, Modal } from './ui.tsx';
import { loyaltyApi } from '../api/loyalty.ts';
import { asApiError, useApi } from '../hooks.ts';
import { fmtDateTime } from '../lib/format.ts';
import { SHARE_DAY_CHOICES, shareState } from '../lib/loyalty.ts';
import type { ApiError } from '../api/engine.ts';

export interface CreatedLink {
  url: string;
  expiresAt: string;
}

interface Props {
  invoiceId: string;
  link: CreatedLink | null;
  /** Makes a new link (shared with the WhatsApp message). */
  create: (days: number) => Promise<CreatedLink>;
  version: number;
}

export default function InvoiceLinkCard({ invoiceId, link, create, version }: Props) {
  const shares = useApi(() => loyaltyApi.invoices.shares(invoiceId), [invoiceId, version]);
  const [days, setDays] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const now = new Date().toISOString();

  if (!loyaltyApi.available) return null;

  const make = async () => {
    setBusy(true);
    setErr(null);
    try {
      await create(days);
      await shares.reload();
    } catch (e) {
      setErr(asApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* the link stays visible to copy by hand */
    }
  };
  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    setErr(null);
    try {
      await loyaltyApi.invoices.revokeShare(revoking, reason);
      setRevoking(null);
      setReason('');
      await shares.reload();
    } catch (e) {
      setErr(asApiError(e));
    } finally {
      setBusy(false);
    }
  };

  const list = shares.data || [];
  return (
    <Card title="Customer Invoice Link" icon="link">
      <p className="ad-muted">A private page where the customer can view, print and download this bill and see their reward coins. No login needed.</p>
      {link && (
        <div className="ad-rw-panel ad-mt-s">
          <p className="ad-rw-wrap">
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              {link.url}
            </a>
          </p>
          <p className="ad-muted">Valid until {fmtDateTime(link.expiresAt)}. Copy it now — for safety it cannot be shown again.</p>
          <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" onClick={copy}>
            <AIcon name={copied ? 'check' : 'link'} size={14} /> {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
      )}
      {err && <p className="ad-alert ad-alert--error ad-mt-s">{err.message}</p>}
      <div className="ad-row-actions ad-mt-s">
        <select className="ad-select ad-select--auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Link valid for">
          {SHARE_DAY_CHOICES.map((d) => (
            <option key={d} value={d}>
              Valid {d} days
            </option>
          ))}
        </select>
        <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" onClick={make} disabled={busy}>
          <AIcon name="plus" size={14} /> {busy ? 'Working…' : 'Create link'}
        </button>
      </div>
      {shares.error && <p className="ad-alert ad-alert--info ad-mt-s">{shares.error.message}</p>}
      {list.length > 0 && (
        <ul className="ad-rw-list ad-mt-s">
          {list.map((s) => {
            const st = shareState(s, now);
            return (
              <li key={s.id}>
                <span>
                  Created {fmtDateTime(s.createdAt)} · {st === 'active' ? `expires ${fmtDateTime(s.expiresAt)}` : st === 'expired' ? 'expired' : 'revoked'}
                </span>
                {st === 'active' && (
                  <button type="button" className="ad-link" onClick={() => setRevoking(s.id)}>
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Modal
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title="Revoke invoice link"
        footer={
          <>
            <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setRevoking(null)}>
              Cancel
            </button>
            <button type="button" className="ad-btn ad-btn--primary" onClick={revoke} disabled={busy}>
              {busy ? 'Revoking…' : 'Revoke link'}
            </button>
          </>
        }
      >
        <p>The customer will no longer be able to open the bill with this link. You can create a new link at any time.</p>
        <Field label="Reason (optional)">{(p) => <input {...p} className="ad-input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />}</Field>
      </Modal>
    </Card>
  );
}

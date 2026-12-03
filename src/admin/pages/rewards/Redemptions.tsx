import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Empty, ErrorNote, Field, Loading, Modal, Segmented } from '../../components/ui.tsx';
import { api } from '../../api/index.ts';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDate, fmtDateTime, money, num } from '../../lib/format.ts';
import { rewardTagsIn, type Redemption, type RedemptionAction, type RedemptionStatus } from '../../lib/loyalty.ts';
import { RewardsHeader, StatusBadge } from './shared.tsx';

type View = 'open' | 'completed' | 'closed';
const VIEWS: Record<View, RedemptionStatus[]> = { open: ['REQUESTED', 'RESERVED', 'APPROVED'], completed: ['REDEEMED'], closed: ['REJECTED', 'CANCELLED', 'EXPIRED'] };

const ACTIONS: Record<RedemptionStatus, { action: RedemptionAction; label: string; tone: string }[]> = {
  REQUESTED: [
    { action: 'reserve', label: 'Reserve coins', tone: 'primary' },
    { action: 'reject', label: 'Reject', tone: 'ghost' },
  ],
  RESERVED: [
    { action: 'approve', label: 'Approve', tone: 'soft' },
    { action: 'redeem', label: 'Mark redeemed', tone: 'primary' },
    { action: 'cancel', label: 'Cancel', tone: 'ghost' },
  ],
  APPROVED: [
    { action: 'redeem', label: 'Mark redeemed', tone: 'primary' },
    { action: 'cancel', label: 'Cancel', tone: 'ghost' },
  ],
  REDEEMED: [],
  REJECTED: [],
  CANCELLED: [],
  EXPIRED: [],
};

function ActionModal({ target, onClose, onDone }: { target: { r: Redemption; action: RedemptionAction } | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const { busy, error, setError, run } = useAction();
  const r = target?.r;
  // the customer's issued invoices that carry this reward
  const invoices = useApi(async () => {
    if (!r || target?.action !== 'redeem') return [];
    const list = await api.invoices.list({ q: r.customerName, page: 1, pageSize: 100 });
    return list.items.filter((i) => i.status === 'issued' && i.customerId === r.customerId);
  }, [r?.id, target?.action]);
  useEffect(() => {
    setNote('');
    setInvoiceId('');
    setError(null);
  }, [target, setError]);
  if (!target || !r) return null;
  const { action } = target;
  const tagged = (invoices.data || []).filter((i) => rewardTagsIn(i.discountReason || '').includes(r.id));
  const needsNote = action === 'reject' || (action === 'redeem' && !invoiceId);
  const min = action === 'redeem' ? 5 : 3;
  const title = { reserve: 'Reserve coins for this request', approve: 'Approve redemption', redeem: 'Mark as redeemed', cancel: 'Cancel redemption', reject: 'Reject request' }[action];
  const text = {
    reserve: `${num(r.coins)} coins (the reward’s current cost) will be taken from ${r.customerName}’s balance and held for this reward.`,
    approve: 'The coins stay held until the reward is used.',
    redeem: 'Confirms the customer received the reward. Link the invoice it was applied on, or note who authorised it.',
    cancel: 'Held coins go back to the customer (coins that expired meanwhile stay expired).',
    reject: 'The request is closed. No coins were taken for it.',
  }[action];
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Back
          </button>
          <button
            type="button"
            className={`ad-btn ${action === 'reject' || action === 'cancel' ? 'ad-btn--danger' : 'ad-btn--primary'}`}
            disabled={busy || (needsNote && note.trim().length < min)}
            onClick={async () => (await run(() => loyaltyApi.redemptions.act(r.id, action, { note: note.trim(), invoiceId: invoiceId || null }))) && onDone()}
          >
            {busy ? 'Saving…' : 'Confirm'}
          </button>
        </>
      }
    >
      <div className="ad-stack">
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        <p>
          <strong>{r.reward.name}</strong> for <strong>{r.customerName}</strong> — {num(r.coins)} coins
        </p>
        <p className="ad-muted">{text}</p>
        {action === 'redeem' && (
          <Field label="Invoice the reward was applied on" hint={tagged.length ? 'Invoices that carry this reward.' : 'No issued invoice carries this reward yet — apply it on Create Bill, or write who authorised it below.'}>
            {(p) => (
              <select {...p} className="ad-select" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
                <option value="">No invoice</option>
                {tagged.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.number} · {fmtDate(i.date)} · {money(i.total)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {(action !== 'approve' && action !== 'reserve') && (
          <Field label={needsNote ? (action === 'redeem' ? 'Authorised by / note' : 'Reason') : 'Note (optional)'} required={needsNote}>
            {(p) => <input {...p} className="ad-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        )}
      </div>
    </Modal>
  );
}

export default function Redemptions() {
  const [view, setView] = useState<View>('open');
  const { data, error, loading, reload } = useApi(() => loyaltyApi.redemptions.list(VIEWS[view]), [view]);
  const [target, setTarget] = useState<{ r: Redemption; action: RedemptionAction } | null>(null);
  return (
    <div className="ad-page">
      <RewardsHeader title="Redemptions" sub="Requests from WhatsApp and reception. Reserving takes exactly the reward’s cost; cancelling or expiring a hold gives the coins back." />
      <div className="ad-toolbar">
        <Segmented
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: 'open', label: 'Pending' },
            { value: 'completed', label: 'Completed' },
            { value: 'closed', label: 'Cancelled / rejected / expired' },
          ]}
        />
      </div>
      <ErrorNote error={error} onRetry={reload} />
      <Card pad={false} className="ad-mt">
        {loading && !data ? (
          <Loading rows={5} />
        ) : !data?.length ? (
          <Empty icon="check" title={view === 'open' ? 'Nothing waiting' : 'Nothing here yet'} />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>Customer</th>
                  <th>Reward</th>
                  <th>Coins</th>
                  <th>From</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id}>
                    <td className="ad-nowrap">
                      {fmtDateTime(r.requestedAt)}
                      {view === 'open' && <div className="ad-muted">Hold until {fmtDate(r.holdUntil)}</div>}
                    </td>
                    <td>
                      <Link to={`/admin/rewards/customers?id=${r.customerId}`}>{r.customerName}</Link>
                    </td>
                    <td>
                      {r.reward.name}
                      {r.invoiceNumber && (
                        <div className="ad-muted">
                          Invoice <Link to={`/admin/invoices/${r.invoiceId}`}>{r.invoiceNumber}</Link>
                        </div>
                      )}
                      {r.note && <div className="ad-muted ad-rw-wrap">{r.note}</div>}
                    </td>
                    <td className="ad-rw-coins">{num(r.coins)}</td>
                    <td>{r.source === 'WHATSAPP' ? 'WhatsApp' : 'Reception'}</td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="ad-row-actions ad-nowrap">
                      {ACTIONS[r.status].map((a) => (
                        <button key={a.action} type="button" className={`ad-btn ad-btn--${a.tone} ad-btn--sm`} onClick={() => setTarget({ r, action: a.action })}>
                          {a.label}
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <ActionModal
        target={target}
        onClose={() => setTarget(null)}
        onDone={() => {
          setTarget(null);
          reload();
        }}
      />
    </div>
  );
}

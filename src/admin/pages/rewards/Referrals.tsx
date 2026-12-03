import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Empty, ErrorNote, Field, Loading, Modal } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDateTime, num } from '../../lib/format.ts';
import type { Referral } from '../../lib/loyalty.ts';
import { RewardsHeader, StatusBadge, useProgram } from './shared.tsx';

export default function Referrals() {
  const { data, error, loading, reload } = useApi(() => loyaltyApi.referrals.list(), []);
  const program = useProgram();
  const [rejecting, setRejecting] = useState<Referral | null>(null);
  const [reason, setReason] = useState('');
  const act = useAction();
  const bonus = program.data ? (program.data.referralEnabled ? `${num(program.data.referralBonus)} coins` : 'switched off') : '…';
  return (
    <div className="ad-page">
      <RewardsHeader
        title="Referrals"
        sub={
          <>
            Referral bonus: <strong>{bonus}</strong> — credited once to the referrer after the new customer’s first paid service. Add a referrer from Customer Coins or when registering a new customer. <Link to="/admin/rewards/settings">Change</Link>
          </>
        }
      />
      <ErrorNote error={error} onRetry={reload} />
      <Card pad={false}>
        {loading && !data ? (
          <Loading rows={4} />
        ) : !data?.length ? (
          <Empty icon="userPlus" title="No referrals yet" />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>New customer</th>
                  <th>Referred by</th>
                  <th>Bonus</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id}>
                    <td className="ad-nowrap">{fmtDateTime(r.createdAt)}</td>
                    <td>
                      <Link to={`/admin/rewards/customers?id=${r.newCustomerId}`}>{r.newCustomerName}</Link>
                    </td>
                    <td>
                      <Link to={`/admin/rewards/customers?id=${r.referrerId}`}>{r.referrerName}</Link>
                    </td>
                    <td>{r.bonusCoins ? num(r.bonusCoins) : '—'}</td>
                    <td>
                      <StatusBadge status={r.status} />
                      {r.reason && <div className="ad-muted">{r.reason}</div>}
                    </td>
                    <td>
                      {r.status === 'PENDING' && (
                        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" onClick={() => (setReason(''), setRejecting(r))}>
                          Reject
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Modal
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Reject referral"
        footer={
          <>
            <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setRejecting(null)}>
              Back
            </button>
            <button
              type="button"
              className="ad-btn ad-btn--danger"
              disabled={act.busy || reason.trim().length < 3}
              onClick={async () => {
                if (rejecting && (await act.run(() => loyaltyApi.referrals.reject(rejecting.newCustomerId, reason.trim())))) {
                  setRejecting(null);
                  reload();
                }
              }}
            >
              Reject
            </button>
          </>
        }
      >
        <div className="ad-stack">
          {act.error && <p className="ad-alert ad-alert--error">{act.error.message}</p>}
          <p className="ad-muted">No bonus will be credited for this referral.</p>
          <Field label="Reason" required>
            {(p) => <input {...p} className="ad-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </div>
      </Modal>
    </div>
  );
}

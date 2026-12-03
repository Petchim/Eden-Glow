import { useState } from 'react';
import { Link } from 'react-router-dom';
import AIcon from '../../components/AIcon.tsx';
import { Card, Empty, ErrorNote, Loading, Segmented } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDate, num } from '../../lib/format.ts';
import { LEDGER_LABEL } from '../../lib/loyalty.ts';
import { RewardsHeader, useProgram } from './shared.tsx';

export default function Expiry() {
  const [days, setDays] = useState<'30' | '60' | '90'>('30');
  const program = useProgram();
  const { data, error, loading, reload } = useApi(async () => {
    const [lots, members] = await Promise.all([loyaltyApi.expiry.lots(new Date(Date.now() + Number(days) * 86400e3).toISOString()), loyaltyApi.members.list(1000)]);
    const names = new Map(members.map((m) => [m.customerId, m.name]));
    return lots.map((l) => ({ ...l, name: names.get(l.customerId) || l.customerId }));
  }, [days]);
  const job = useAction();
  const [ran, setRan] = useState(false);
  const total = (data || []).reduce((n, l) => n + l.remaining, 0);
  return (
    <div className="ad-page">
      <RewardsHeader
        title="Coin Expiry"
        sub={
          <>
            Coins expire {program.data ? `${program.data.expiryMonths} months` : '…'} after they are earned; the oldest are always used first. Reminders go out{' '}
            {program.data ? program.data.reminderDays.join(' and ') : '…'} days before (to opted-in customers). The check runs daily. <Link to="/admin/rewards/settings">Change</Link>
          </>
        }
        actions={
          <button
            type="button"
            className="ad-btn ad-btn--ghost"
            disabled={job.busy}
            onClick={async () => {
              if (await job.run(() => loyaltyApi.expiry.runNow())) {
                setRan(true);
                reload();
              }
            }}
          >
            <AIcon name="refresh" size={16} /> {job.busy ? 'Running…' : 'Run expiry check now'}
          </button>
        }
      />
      <ErrorNote error={error || job.error} onRetry={error ? reload : undefined} />
      {ran && <p className="ad-alert ad-alert--ok">Expiry check done (large backlogs continue automatically in the background).</p>}
      <div className="ad-toolbar">
        <Segmented
          label="Expiring within"
          value={days}
          onChange={setDays}
          options={[
            { value: '30', label: '30 days' },
            { value: '60', label: '60 days' },
            { value: '90', label: '90 days' },
          ]}
        />
        {data && <span className="ad-muted">{num(total)} coins expiring</span>}
      </div>
      <Card pad={false} className="ad-mt">
        {loading && !data ? (
          <Loading rows={4} />
        ) : !data?.length ? (
          <Empty icon="hourglass" title="No coins expiring in this period" />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Expires</th>
                  <th>Customer</th>
                  <th>Coins left</th>
                  <th>From</th>
                </tr>
              </thead>
              <tbody>
                {data.map((l) => (
                  <tr key={l.id}>
                    <td className="ad-nowrap">{fmtDate(l.expiresAt)}</td>
                    <td>
                      <Link to={`/admin/rewards/customers?id=${l.customerId}`}>{l.name}</Link>
                    </td>
                    <td className="ad-rw-coins">{num(l.remaining)}</td>
                    <td className="ad-muted">
                      {LEDGER_LABEL[l.sourceType]} on {fmtDate(l.earnedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

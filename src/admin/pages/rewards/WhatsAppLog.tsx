import { useState } from 'react';
import { Link } from 'react-router-dom';
import AIcon from '../../components/AIcon.tsx';
import { Card, Empty, ErrorNote, Loading } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDateTime } from '../../lib/format.ts';
import { NOTIFICATION_LABEL, type OutboxMessage } from '../../lib/loyalty.ts';
import { RewardsHeader, StatusBadge, useProgram } from './shared.tsx';

const FILTERS: (OutboxMessage['status'] | 'ALL')[] = ['ALL', 'PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED'];
const mask = (phone: string | null) => (phone ? `+${phone.slice(0, 2)} ••••• ${phone.slice(-4)}` : '—');

export default function WhatsAppLog() {
  const [status, setStatus] = useState<OutboxMessage['status'] | 'ALL'>('ALL');
  const { data, error, loading, reload } = useApi(() => loyaltyApi.whatsapp.log(status), [status]);
  const worker = useApi(() => loyaltyApi.status(), []);
  const program = useProgram();
  const retry = useAction();
  const on = program.data?.whatsapp.enabled;
  return (
    <div className="ad-page">
      <RewardsHeader
        title="WhatsApp Log"
        sub="Every rewards message: queued, sent, delivered, read, failed or skipped (no consent, switched off or no template). Messages never affect coin balances."
        actions={
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => reload()}>
            <AIcon name="refresh" size={16} /> Refresh
          </button>
        }
      />
      <div className="ad-grid ad-grid--2">
        <Card title="Connection" icon="phone">
          <ErrorNote error={worker.error} />
          <dl className="ad-kv">
            <dt>Loyalty Bot (Worker)</dt>
            <dd>{worker.data ? (worker.data.botConfigured ? 'Configured' : 'Missing LOYALTY_BOT_EMAIL / PASSWORD') : '…'}</dd>
            <dt>WhatsApp Cloud API</dt>
            <dd>{worker.data ? (worker.data.whatsappConfigured ? 'Token and phone number ID set' : 'Not connected (no messages can be sent)') : '…'}</dd>
            <dt>Incoming messages webhook</dt>
            <dd>{worker.data ? (worker.data.webhookConfigured ? 'App secret and verify token set' : 'Not set up') : '…'}</dd>
            <dt>Sending</dt>
            <dd>
              {on ? 'On' : 'Off'} — <Link to="/admin/rewards/settings">settings &amp; templates</Link>
            </dd>
          </dl>
        </Card>
        <Card title="Filter" icon="filter">
          <div className="ad-chips">
            {FILTERS.map((f) => (
              <button key={f} type="button" className={`ad-chip ${status === f ? 'is-on' : ''}`} aria-pressed={status === f} onClick={() => setStatus(f)}>
                {f === 'ALL' ? 'All' : f.charAt(0) + f.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
        </Card>
      </div>
      <ErrorNote error={error || retry.error} onRetry={error ? reload : undefined} />
      <Card pad={false} className="ad-mt">
        {loading && !data ? (
          <Loading rows={5} />
        ) : !data?.length ? (
          <Empty icon="phone" title="No messages" />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Queued</th>
                  <th>Message</th>
                  <th>To</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((m) => (
                  <tr key={m.id}>
                    <td className="ad-nowrap">{fmtDateTime(m.createdAt)}</td>
                    <td className="ad-rw-wrap">
                      <strong>{NOTIFICATION_LABEL[m.type]}</strong>
                      {m.template && <span className="ad-rw-code"> {m.template}</span>}
                      <div className="ad-muted">{m.kind === 'text' ? m.text : m.params.join(' | ')}</div>
                    </td>
                    <td className="ad-nowrap">
                      {m.customerId ? <Link to={`/admin/rewards/customers?id=${m.customerId}`}>{mask(m.phone)}</Link> : mask(m.phone)}
                    </td>
                    <td>
                      <StatusBadge status={m.status} />
                      {m.skipReason && <div className="ad-muted">{m.skipReason}</div>}
                      {m.lastError && <div className="ad-muted ad-rw-wrap">{m.lastError}</div>}
                      {m.attempts > 0 && <div className="ad-muted">{m.attempts} attempt(s)</div>}
                    </td>
                    <td>
                      {m.status === 'FAILED' && (
                        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" disabled={retry.busy} onClick={async () => (await retry.run(() => loyaltyApi.whatsapp.retry(m.id))) && reload()}>
                          Retry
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
    </div>
  );
}

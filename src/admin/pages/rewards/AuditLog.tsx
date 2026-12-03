import { Card, Empty, ErrorNote, Loading } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useApi } from '../../hooks.ts';
import { fmtDateTime } from '../../lib/format.ts';
import { RewardsHeader } from './shared.tsx';

const ACTION_LABEL: Record<string, string> = {
  'settings.update': 'Programme settings changed',
  'reward.create': 'Reward created',
  'reward.update': 'Reward changed',
  'coins.add': 'Coins added',
  'coins.deduct': 'Coins deducted',
  'tx.reverse': 'Entry reversed',
  'consent.optIn': 'WhatsApp consent recorded',
  'consent.optOut': 'WhatsApp consent withdrawn',
  'referral.create': 'Referrer added',
  'referral.reject': 'Referral rejected',
  'earn.linkWalkIn': 'Walk-in bill linked to customer',
  'whatsapp.retry': 'WhatsApp message retried',
};
const label = (a: string) => ACTION_LABEL[a] || (a.startsWith('redemption.') ? `Redemption: ${a.slice(11)}` : a);

/** Plain-language summary of an audit record's details. */
function details(summary: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(summary || {})) {
    if (v === null || v === undefined) continue;
    if (k === 'changed' && Array.isArray(v)) parts.push(`changed: ${v.join(', ')}`);
    else if (k === 'services' && v && typeof v === 'object')
      for (const [id, x] of Object.entries(v as Record<string, { before: { coins: number; enabled: boolean } | null; after: { coins: number; enabled: boolean } | null }>))
        parts.push(`${id}: ${x.before ? `${x.before.coins}${x.before.enabled ? '' : ' (off)'}` : 'none'} → ${x.after ? `${x.after.coins}${x.after.enabled ? '' : ' (off)'}` : 'none'}`);
    else if (v && typeof v === 'object' && 'before' in (v as object) && 'after' in (v as object)) parts.push(`${k}: ${JSON.stringify((v as { before: unknown }).before)} → ${JSON.stringify((v as { after: unknown }).after)}`);
    else parts.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(' · ').slice(0, 600);
}

export default function AuditLog() {
  const { data, error, loading, reload } = useApi(() => loyaltyApi.audit.list(300), []);
  return (
    <div className="ad-page">
      <RewardsHeader title="Rewards Audit Log" sub="Every change to the rewards programme and every manual coin action: who, when, why. Records cannot be edited or deleted." />
      <ErrorNote error={error} onRetry={reload} />
      <Card pad={false}>
        {loading && !data ? (
          <Loading rows={6} />
        ) : !data?.length ? (
          <Empty icon="shield" title="Nothing recorded yet" />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What</th>
                  <th>Reason</th>
                  <th>Details</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {data.map((a) => (
                  <tr key={a.id}>
                    <td className="ad-nowrap">{fmtDateTime(a.at)}</td>
                    <td>
                      <strong>{label(a.action)}</strong>
                      <div className="ad-muted">{a.target}</div>
                    </td>
                    <td className="ad-rw-wrap">{a.reason || '—'}</td>
                    <td className="ad-rw-wrap ad-muted">{details(a.summary)}</td>
                    <td className="ad-muted">{a.actorUid === 'whatsapp' ? 'Customer (WhatsApp)' : a.actorUid === 'system' ? 'System' : 'Admin'}</td>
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

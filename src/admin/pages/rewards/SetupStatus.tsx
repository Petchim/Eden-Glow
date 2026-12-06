/* The Rewards setup checklist, shown when Rewards cannot load (or isn't fully set up). */
import AIcon from '../../components/AIcon.tsx';
import { Card, Loading } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useApi } from '../../hooks.ts';

export default function SetupStatus({ version = 0 }: { version?: number }) {
  const checks = useApi(() => loyaltyApi.diagnose(), [version]);
  if (!loyaltyApi.available) return null;
  if (checks.loading && !checks.data) return <Loading rows={2} />;
  const list = checks.data || [];
  if (!list.length || list.every((c) => c.ok)) return null;
  return (
    <Card title="Rewards setup status" icon="shield">
      <ul className="ad-rw-checks">
        {list.map((c) => (
          <li key={c.id} className={c.ok ? 'is-ok' : c.ok === false ? 'is-bad' : 'is-unknown'}>
            <AIcon name={c.ok ? 'check' : c.ok === false ? 'close' : 'info'} size={16} />
            <span>
              <b>{c.label}</b>
              <small>{c.detail}</small>
            </span>
          </li>
        ))}
      </ul>
      <p className="ad-muted ad-mt-s">The full setup steps are in docs/REWARDS_INVOICE_WHATSAPP.md.</p>
    </Card>
  );
}

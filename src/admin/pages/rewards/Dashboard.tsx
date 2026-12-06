import { Link } from 'react-router-dom';
import AIcon from '../../components/AIcon.tsx';
import { Card, ErrorNote, Loading, StatCard } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useApi } from '../../hooks.ts';
import { num } from '../../lib/format.ts';
import { OPEN_STATUSES } from '../../lib/loyalty.ts';
import { RewardsHeader } from './shared.tsx';
import SetupStatus from './SetupStatus.tsx';

const since = (days: number) => new Date(Date.now() - days * 86400e3).toISOString();

export default function RewardsDashboard() {
  const { data, error, loading, reload } = useApi(async () => {
    const [settings, members, rewards, open, recent, status] = await Promise.all([
      loyaltyApi.settings.get(),
      loyaltyApi.members.list(1000),
      loyaltyApi.rewards.list(),
      loyaltyApi.redemptions.list(OPEN_STATUSES),
      loyaltyApi.ledger.recent(since(30)),
      loyaltyApi.status().catch(() => null),
    ]);
    const sum = (types: string[], sign = 1) => recent.filter((t) => types.includes(t.type)).reduce((n, t) => n + sign * t.amount, 0);
    return {
      settings,
      status,
      members: members.length,
      outstanding: members.reduce((n, m) => n + m.balance, 0),
      reserved: members.reduce((n, m) => n + m.reserved, 0),
      optedIn: members.filter((m) => m.whatsappOptIn).length,
      activeRewards: rewards.filter((r) => r.active).length,
      configuredServices: Object.values(settings.serviceCoins).filter((r) => r.enabled && r.coins > 0).length,
      requested: open.filter((r) => r.status === 'REQUESTED').length,
      held: open.filter((r) => r.status !== 'REQUESTED').length,
      earned30: sum(['EARN', 'REFERRAL_BONUS', 'ADJUST_ADD']),
      redeemed30: recent.filter((t) => t.type === 'REDEEM').reduce((n, t) => n + (t.coinsUsed || 0), 0),
      expired30: -sum(['EXPIRE']),
    };
  }, []);

  const steps = data
    ? [
        { done: !!data.status?.botConfigured, text: 'Loyalty Bot secrets set on the Worker', to: '/admin/rewards/whatsapp' },
        { done: data.configuredServices > 0, text: 'Coins set for your services', to: '/admin/rewards/services' },
        { done: data.activeRewards > 0, text: 'At least one active reward', to: '/admin/rewards/catalogue' },
        { done: !!data.status?.whatsappConfigured && data.settings.whatsapp.enabled, text: 'WhatsApp connected and switched on (optional)', to: '/admin/rewards/settings' },
      ]
    : [];

  return (
    <div className="ad-page">
      <RewardsHeader
        title="Rewards Dashboard"
        sub="Coins customers earn on paid services, the rewards they unlock, and what needs your attention."
        actions={
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => reload()}>
            <AIcon name="refresh" size={16} /> Refresh
          </button>
        }
      />
      <ErrorNote error={error} onRetry={reload} />
      {(error || (data && !data.status?.botConfigured)) && <SetupStatus />}
      {loading && !data ? (
        <Loading rows={4} />
      ) : data ? (
        <>
          <div className="ad-stats">
            <StatCard icon="users" label="Members" value={num(data.members)} foot={`${data.optedIn} opted in to WhatsApp`} to="/admin/rewards/customers" />
            <StatCard icon="sparkle" label="Coins available" value={num(data.outstanding)} foot={`${num(data.reserved)} held for rewards`} tone="gold" />
            <StatCard icon="check" label="Need action" value={num(data.requested + data.held)} foot={`${data.requested} WhatsApp requests · ${data.held} reserved`} to="/admin/rewards/redemptions" />
            <StatCard icon="chart" label="Last 30 days" value={`+${num(data.earned30)}`} foot={`${num(data.redeemed30)} redeemed · ${num(data.expired30)} expired`} to="/admin/rewards/reports" />
          </div>
          <div className="ad-grid ad-grid--2 ad-mt">
            <Card title="Setup checklist" icon="check">
              <ul className="ad-rw-list">
                {steps.map((s) => (
                  <li key={s.text}>
                    <span>
                      <AIcon name={s.done ? 'check' : 'info'} size={15} /> {s.text}
                    </span>
                    {!s.done && <Link to={s.to}>Set up</Link>}
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Programme in force" icon="settings" actions={<Link to="/admin/rewards/settings">Change</Link>}>
              <dl className="ad-kv">
                <dt>Services earning coins</dt>
                <dd>{data.configuredServices}</dd>
                <dt>Active rewards</dt>
                <dd>{data.activeRewards}</dd>
                <dt>Coins expire after</dt>
                <dd>{data.settings.expiryMonths} months</dd>
                <dt>Referral bonus</dt>
                <dd>{data.settings.referralEnabled ? `${data.settings.referralBonus} coins` : 'Off'}</dd>
                <dt>Membership levels</dt>
                <dd>{data.settings.tiers.map((t) => `${t.name} ${num(t.minCoins)}+`).join(' · ')}</dd>
                <dt>WhatsApp messages</dt>
                <dd>{data.settings.whatsapp.enabled ? 'On' : 'Off'}</dd>
              </dl>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}

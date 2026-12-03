import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Empty, ErrorNote, Loading, Segmented, StatCard } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useApi } from '../../hooks.ts';
import { num } from '../../lib/format.ts';
import { LEDGER_LABEL, tierFor, type LedgerType } from '../../lib/loyalty.ts';
import { RewardsHeader } from './shared.tsx';

export default function RewardsReports() {
  const [days, setDays] = useState<'30' | '90' | '365'>('30');
  const { data, error, loading, reload } = useApi(async () => {
    const since = new Date(Date.now() - Number(days) * 86400e3).toISOString();
    const [ledger, members, settings, redeemed] = await Promise.all([loyaltyApi.ledger.recent(since, 5000), loyaltyApi.members.list(5000), loyaltyApi.settings.get(), loyaltyApi.redemptions.list(['REDEEMED'], 1000)]);
    const byType = new Map<LedgerType, { count: number; coins: number }>();
    for (const t of ledger) {
      const x = byType.get(t.type) || { count: 0, coins: 0 };
      x.count += 1;
      x.coins += t.type === 'REDEEM' ? t.coinsUsed || 0 : t.amount;
      byType.set(t.type, x);
    }
    const earners = new Map<string, number>();
    for (const t of ledger) if (t.type === 'EARN') earners.set(t.customerId, (earners.get(t.customerId) || 0) + t.amount);
    const names = new Map(members.map((m) => [m.customerId, m.name]));
    const rewardUse = new Map<string, number>();
    for (const r of redeemed) if (r.redeemedAt && r.redeemedAt >= since) rewardUse.set(r.reward.name, (rewardUse.get(r.reward.name) || 0) + 1);
    const tiers = new Map<string, number>();
    for (const m of members) {
      const t = tierFor(m.lifetimeEarned, settings.tiers).name;
      tiers.set(t, (tiers.get(t) || 0) + 1);
    }
    return {
      byType: [...byType.entries()],
      top: [...earners.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, c]) => ({ id, name: names.get(id) || id, coins: c })),
      rewardUse: [...rewardUse.entries()].sort((a, b) => b[1] - a[1]),
      tiers: settings.tiers.map((t) => [t.name, tiers.get(t.name) || 0] as const),
      liability: members.reduce((n, m) => n + m.balance + m.reserved, 0),
      earned: byType.get('EARN')?.coins || 0,
      redeemedCoins: byType.get('REDEEM')?.coins || 0,
      expired: -(byType.get('EXPIRE')?.coins || 0),
      capped: ledger.length >= 5000,
    };
  }, [days]);
  return (
    <div className="ad-page">
      <RewardsHeader title="Rewards Reports" sub="Coins earned, redeemed and expired, top customers and the most popular rewards." />
      <div className="ad-toolbar">
        <Segmented
          label="Period"
          value={days}
          onChange={setDays}
          options={[
            { value: '30', label: '30 days' },
            { value: '90', label: '90 days' },
            { value: '365', label: '12 months' },
          ]}
        />
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading rows={5} />
      ) : data ? (
        <>
          {data.capped && <p className="ad-alert ad-alert--info">Showing the latest 5,000 entries of this period.</p>}
          <div className="ad-stats ad-mt">
            <StatCard icon="sparkle" label="Earned from services" value={num(data.earned)} />
            <StatCard icon="check" label="Redeemed" value={num(data.redeemedCoins)} tone="gold" />
            <StatCard icon="hourglass" label="Expired" value={num(data.expired)} />
            <StatCard icon="wallet" label="Coins outstanding (now)" value={num(data.liability)} foot="available + held" />
          </div>
          <div className="ad-grid ad-grid--2 ad-mt">
            <Card title="All coin movements" icon="chart" pad={false}>
              {!data.byType.length ? (
                <Empty icon="chart" title="No activity in this period" />
              ) : (
                <table className="ad-table ad-table--tight">
                  <tbody>
                    {data.byType.map(([type, x]) => (
                      <tr key={type}>
                        <td>{LEDGER_LABEL[type]}</td>
                        <td>{x.count}×</td>
                        <td className="ad-rw-coins">{num(x.coins)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Top earners" icon="users" pad={false}>
              {!data.top.length ? (
                <Empty icon="users" title="No coins earned in this period" />
              ) : (
                <table className="ad-table ad-table--tight">
                  <tbody>
                    {data.top.map((t) => (
                      <tr key={t.id}>
                        <td>
                          <Link to={`/admin/rewards/customers?id=${t.id}`}>{t.name}</Link>
                        </td>
                        <td className="ad-rw-coins">{num(t.coins)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Rewards redeemed" icon="sparkle" pad={false}>
              {!data.rewardUse.length ? (
                <Empty icon="sparkle" title="No rewards redeemed in this period" />
              ) : (
                <table className="ad-table ad-table--tight">
                  <tbody>
                    {data.rewardUse.map(([name, n]) => (
                      <tr key={name}>
                        <td>{name}</td>
                        <td>{n}×</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title="Members by level" icon="heart" pad={false}>
              <table className="ad-table ad-table--tight">
                <tbody>
                  {data.tiers.map(([name, n]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td>{n}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}

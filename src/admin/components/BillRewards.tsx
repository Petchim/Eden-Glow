/* =====================================================================
   BILL REWARDS — Eden Glow Rewards on the Create Bill screen.
   ---------------------------------------------------------------------
   A PREVIEW only: coins per service from the live programme settings,
   the customer's balance, the balance after this bill and any reward it
   unlocks. It can apply a reward the customer has reserved as a bill
   discount (tagged in the discount reason). The Worker credits the
   real coins after the invoice is issued and fully paid, and checks
   everything again; nothing here changes a balance.
   ===================================================================== */
import { Link } from 'react-router-dom';
import AIcon from './AIcon.tsx';
import { Card } from './ui.tsx';
import { loyaltyApi } from '../api/loyalty.ts';
import { useApi } from '../hooks.ts';
import { money, num } from '../lib/format.ts';
import { newlyUnlocked, previewCoins, rewardTag, tierFor, type Redemption } from '../lib/loyalty.ts';

export interface AppliedReward {
  redemptionId: string;
  name: string;
  discount: number;
  /** FREE_SERVICE: the service whose one unit is free (earns no coins). */
  serviceId: string | null;
}

interface Props {
  customerId: string | null;
  lines: { serviceId: string; name: string; qty: number; price: number }[];
  subtotal: number;
  applied: AppliedReward | null;
  onApply: (r: AppliedReward | null) => void;
}

/** How much a reserved reward takes off this bill, or why it can't be used on it. */
export function rewardDiscount(r: Redemption, lines: Props['lines'], subtotal: number): { discount: number } | { error: string } {
  if (r.reward.type === 'FREE_SERVICE') {
    const line = lines.find((l) => l.serviceId === r.reward.serviceId && l.qty > 0);
    if (!line) return { error: `Add ${r.reward.serviceName || 'the service'} to the bill first.` };
    return { discount: line.price };
  }
  if (r.reward.minInvoiceAmount && subtotal < r.reward.minInvoiceAmount) return { error: `Needs a bill of at least ${money(r.reward.minInvoiceAmount)}.` };
  return { discount: Math.min(r.reward.discountAmount || 0, subtotal) };
}

export const withRewardTag = (reason: string, r: AppliedReward) => `${reason.replace(/\s*Reward: [^[]*\[reward:[^\]]+\]/g, '').trim()} Reward: ${r.name} ${rewardTag(r.redemptionId)}`.trim().slice(0, 200);
export const withoutRewardTag = (reason: string) => reason.replace(/\s*Reward: [^[]*\[reward:[^\]]+\]/g, '').trim();

export default function BillRewards({ customerId, lines, subtotal, applied, onApply }: Props) {
  const { data, error } = useApi(async () => {
    if (!loyaltyApi.available) return null;
    const [settings, rewards, member, open] = await Promise.all([
      loyaltyApi.settings.get(),
      loyaltyApi.rewards.list(),
      customerId ? loyaltyApi.members.get(customerId) : Promise.resolve(null),
      customerId ? loyaltyApi.redemptions.forCustomer(customerId) : Promise.resolve([]),
    ]);
    return { settings, rewards, member, held: open.filter((r) => r.status === 'RESERVED' || r.status === 'APPROVED') };
  }, [customerId]);

  if (!loyaltyApi.available) return null;
  if (error) return null; // rewards are optional on the bill screen; never block billing
  if (!data) return null;
  const free = applied?.serviceId ? { [applied.serviceId]: 1 } : {};
  const preview = previewCoins(lines, data.settings, free);
  const balance = data.member?.balance ?? 0;
  const after = balance + preview.total;
  const unlocked = newlyUnlocked(data.rewards, balance, after);
  const tiers = data.settings.tiers;

  return (
    <Card title="Eden Glow Rewards" icon="sparkle" actions={customerId ? <Link to={`/admin/rewards/customers?id=${customerId}`}>Coins</Link> : undefined}>
      {!customerId ? (
        <p className="ad-muted">Walk-in bills earn no coins unless the bill is linked to a registered customer (choose or add the customer, or link it on the invoice afterwards).</p>
      ) : (
        <>
          {preview.lines.some((l) => l.coins > 0) ? (
            <ul className="ad-rw-list">
              {preview.lines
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
          ) : (
            <p className="ad-muted">{lines.length ? 'These services earn no coins.' : 'Add services to see the coins they earn.'}</p>
          )}
          <dl className="ad-sum ad-mt">
            <div>
              <dt>Coins to earn</dt>
              <dd className="ad-rw-coins">+{num(preview.total)}</dd>
            </div>
            <div>
              <dt>Current balance{data.member && tiers.length ? ` (${tierFor(data.member.lifetimeEarned, tiers).name})` : ''}</dt>
              <dd>{num(balance)}</dd>
            </div>
            <div className="ad-sum-total">
              <dt>After this bill</dt>
              <dd>{num(after)}</dd>
            </div>
          </dl>
          {unlocked.length > 0 && (
            <p className="ad-rw-unlock ad-mt">
              <AIcon name="sparkle" size={14} /> Unlocks: {unlocked.map((r) => r.name).join(', ')}
            </p>
          )}
          <p className="ad-muted ad-mt">Credited once the invoice is issued and fully paid{data.settings.expiryMonths ? `; valid ${data.settings.expiryMonths} months` : ''}.</p>

          {(data.held.length > 0 || applied) && (
            <div className="ad-rw-panel ad-mt">
              <h3>Reserved rewards</h3>
              {applied && (
                <p>
                  Applied: <strong>{applied.name}</strong> (−{money(applied.discount)}){' '}
                  <button type="button" className="ad-link" onClick={() => onApply(null)}>
                    Remove
                  </button>
                </p>
              )}
              <ul className="ad-rw-list">
                {data.held
                  .filter((r) => r.id !== applied?.redemptionId)
                  .map((r) => {
                    const d = rewardDiscount(r, lines, subtotal);
                    return (
                      <li key={r.id}>
                        <span>
                          {r.reward.name} <span className="ad-muted">({num(r.coins)} coins)</span>
                          {'error' in d && <div className="ad-muted">{d.error}</div>}
                        </span>
                        <button
                          type="button"
                          className="ad-btn ad-btn--soft ad-btn--sm"
                          disabled={'error' in d || !!applied}
                          onClick={() => 'discount' in d && onApply({ redemptionId: r.id, name: r.reward.name, discount: d.discount, serviceId: r.reward.type === 'FREE_SERVICE' ? r.reward.serviceId : null })}
                        >
                          Apply
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import AIcon, { type AIconName } from '../../components/AIcon.tsx';
import { Badge, PageHeader } from '../../components/ui.tsx';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useApi } from '../../hooks.ts';
import { STATUS_LABEL, type RedemptionStatus } from '../../lib/loyalty.ts';

export const TABS: { to: string; label: string; icon: AIconName }[] = [
  { to: '/admin/rewards', label: 'Dashboard', icon: 'home' },
  { to: '/admin/rewards/customers', label: 'Customer Coins', icon: 'users' },
  { to: '/admin/rewards/services', label: 'Service Coins', icon: 'scissors' },
  { to: '/admin/rewards/catalogue', label: 'Reward Catalogue', icon: 'sparkle' },
  { to: '/admin/rewards/redemptions', label: 'Redemptions', icon: 'check' },
  { to: '/admin/rewards/referrals', label: 'Referrals', icon: 'userPlus' },
  { to: '/admin/rewards/expiry', label: 'Expiry', icon: 'hourglass' },
  { to: '/admin/rewards/whatsapp', label: 'WhatsApp Log', icon: 'phone' },
  { to: '/admin/rewards/reports', label: 'Reports', icon: 'chart' },
  { to: '/admin/rewards/audit', label: 'Audit Log', icon: 'shield' },
  { to: '/admin/rewards/settings', label: 'Programme Settings', icon: 'settings' },
];

export function RewardsHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <PageHeader crumbs={[{ label: 'Eden Glow Rewards', to: '/admin/rewards' }, { label: title }]} title={title} sub={sub} actions={actions} />
      <nav className="ad-tabs" aria-label="Rewards sections">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.to === '/admin/rewards'} className={({ isActive }) => `ad-tab ${isActive ? 'is-active' : ''}`}>
            <AIcon name={t.icon} size={15} />
            {t.label}
          </NavLink>
        ))}
      </nav>
    </>
  );
}

/** Badge for any rewards status (redemption, message, referral, lot). */
export function StatusBadge({ status }: { status: string }) {
  const label = STATUS_LABEL[status as RedemptionStatus] || status.charAt(0) + status.slice(1).toLowerCase();
  return <Badge status={`rw_${status}`}>{label}</Badge>;
}

/** The programme settings (live), for any rewards screen. */
export function useProgram() {
  return useApi(() => loyaltyApi.settings.get(), []);
}

export function Unavailable() {
  return (
    <div className="ad-alert ad-alert--info" role="note">
      <AIcon name="info" size={18} />
      <span>Eden Glow Rewards works only with the real Firebase backend and the Cloudflare Worker. It is not available in demo mode.</span>
    </div>
  );
}

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
export const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 12)}…` : id);

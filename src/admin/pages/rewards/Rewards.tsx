import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAdminTitle } from '../../hooks.ts';
import { RewardsHeader, Unavailable } from './shared.tsx';
import RewardsDashboard from './Dashboard.tsx';

const Customers = lazy(() => import('./Customers.tsx'));
const ServiceCoins = lazy(() => import('./ServiceCoins.tsx'));
const Reports = lazy(() => import('./Reports.tsx'));

const page = (el: ReactNode) => <Suspense fallback={<div className="ad-boot" aria-busy="true" />}>{el}</Suspense>;

/** /admin/rewards/* — Eden Glow Rewards (loyalty coins, rewards, redemptions, WhatsApp). */
export default function Rewards() {
  useAdminTitle('Eden Glow Rewards');
  if (!loyaltyApi.available)
    return (
      <div className="ad-page">
        <RewardsHeader title="Eden Glow Rewards" />
        <Unavailable />
      </div>
    );
  return (
    <Routes>
      <Route index element={<RewardsDashboard />} />
      <Route path="customers" element={page(<Customers />)} />
      <Route path="services" element={page(<ServiceCoins />)} />
      <Route path="reports" element={page(<Reports />)} />
      <Route path="*" element={<Navigate to="/admin/rewards" replace />} />
    </Routes>
  );
}

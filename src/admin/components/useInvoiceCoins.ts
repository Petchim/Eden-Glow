/* The coins an invoice earned (credited by the Worker) or will earn once fully paid.
   "Expected" uses the same rule as the Worker's credit (current service settings,
   free reward units earn nothing) and is only a preview: the Worker decides. */
import { loyaltyApi } from '../api/loyalty.ts';
import { useApi } from '../hooks.ts';
import { previewCoins, rewardTagsIn } from '../lib/loyalty.ts';

export interface InvoiceCoins {
  status: 'credited' | 'expected' | 'none';
  coins: number;
  customerId: string | null;
  /** The customer's spendable balance (null when not a member or unknown). */
  available: number | null;
}

interface Inv {
  id: string;
  customerId: string | null;
  discountReason: string;
  items: { serviceId: string; name: string; qty: number }[];
}

export async function invoiceCoins(inv: Inv): Promise<InvoiceCoins> {
  const earned = await loyaltyApi.invoices.earning(inv.id);
  const customerId = earned?.customerId ?? inv.customerId;
  const member = customerId ? await loyaltyApi.members.get(customerId).catch(() => null) : null;
  const available = member ? member.balance : null;
  if (earned) return { status: 'credited', coins: earned.amount, customerId, available };
  if (!inv.customerId) return { status: 'none', coins: 0, customerId: null, available };
  const settings = await loyaltyApi.settings.get();
  const free: Record<string, number> = {};
  for (const id of rewardTagsIn(inv.discountReason)) {
    const rd = await loyaltyApi.redemptions.get(id).catch(() => null);
    if (rd && rd.customerId === inv.customerId && rd.reward.type === 'FREE_SERVICE' && rd.reward.serviceId && !['CANCELLED', 'REJECTED', 'EXPIRED'].includes(rd.status))
      free[rd.reward.serviceId] = (free[rd.reward.serviceId] || 0) + 1;
  }
  const { total } = previewCoins(inv.items.map((i) => ({ serviceId: i.serviceId, name: i.name, qty: i.qty })), settings, free);
  return { status: total > 0 ? 'expected' : 'none', coins: total, customerId, available };
}

/** null while loading, or when rewards are unavailable (demo mode / not set up). */
export function useInvoiceCoins(inv: Inv | null, version = 0) {
  return useApi(() => (inv && loyaltyApi.available ? invoiceCoins(inv).catch(() => null) : Promise.resolve(null)), [inv?.id, version]);
}

/** Text for the bill and messages, e.g. "50" or "50 (credited when fully paid)". */
export const coinsText = (c: InvoiceCoins | null | undefined): string | null =>
  !c ? null : c.status === 'credited' ? String(c.coins) : c.status === 'expected' ? `${c.coins} (credited when fully paid)` : '0';

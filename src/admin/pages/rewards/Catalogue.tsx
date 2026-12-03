import { useEffect, useState, type FormEvent } from 'react';
import AIcon from '../../components/AIcon.tsx';
import { Card, Empty, ErrorNote, Field, Loading, Modal, Segmented } from '../../components/ui.tsx';
import { api, type FieldErrors } from '../../api/index.ts';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDate, money, num } from '../../lib/format.ts';
import { rewardOpen, type Reward, type RewardInput } from '../../lib/loyalty.ts';
import { RewardsHeader, StatusBadge } from './shared.tsx';

type Form = Omit<RewardInput, 'coins' | 'discountAmount' | 'maxPerCustomer' | 'maxTotal' | 'minInvoiceAmount'> & {
  coins: string;
  discountAmount: string;
  maxPerCustomer: string;
  maxTotal: string;
  minInvoiceAmount: string;
};
const blank = (): Form => ({ code: '', name: '', description: '', type: 'FREE_SERVICE', serviceId: '', discountAmount: '', coins: '', active: true, validFrom: '', validUntil: '', maxPerCustomer: '', maxTotal: '', minInvoiceAmount: '', terms: '' });
const toForm = (r: Reward): Form => ({
  ...r,
  serviceId: r.serviceId || '',
  coins: String(r.coins),
  discountAmount: r.discountAmount == null ? '' : String(r.discountAmount),
  maxPerCustomer: r.maxPerCustomer == null ? '' : String(r.maxPerCustomer),
  maxTotal: r.maxTotal == null ? '' : String(r.maxTotal),
  minInvoiceAmount: r.minInvoiceAmount == null ? '' : String(r.minInvoiceAmount),
  validFrom: r.validFrom || '',
  validUntil: r.validUntil || '',
});
const intOrNull = (s: string) => (s.trim() === '' ? null : Number(s));
const toInput = (f: Form): Partial<RewardInput> => ({
  ...f,
  coins: Number(f.coins),
  serviceId: f.type === 'FREE_SERVICE' ? f.serviceId || null : null,
  discountAmount: f.type === 'DISCOUNT' ? intOrNull(f.discountAmount) : null,
  maxPerCustomer: intOrNull(f.maxPerCustomer),
  maxTotal: intOrNull(f.maxTotal),
  minInvoiceAmount: intOrNull(f.minInvoiceAmount),
  validFrom: f.validFrom || null,
  validUntil: f.validUntil || null,
});
const codeFrom = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

function RewardForm({ open, reward, onClose, onSaved }: { open: boolean; reward: Reward | null; onClose: () => void; onSaved: () => void }) {
  const services = useApi(() => api.services.list({ includeInactive: true }), []);
  const [f, setF] = useState<Form>(blank());
  const { busy, error, setError, run } = useAction();
  useEffect(() => {
    if (open) {
      setF(reward ? toForm(reward) : blank());
      setError(null);
    }
  }, [open, reward, setError]);
  const fe: FieldErrors = error?.fields || {};
  const set = (k: keyof Form, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => loyaltyApi.rewards.save(reward?.id || null, toInput(f)))) onSaved();
  };
  const pickService = (id: string) => {
    const s = services.data?.find((x) => x.id === id);
    setF((x) => ({ ...x, serviceId: id, name: x.name || (s ? `Free ${s.name}` : ''), code: x.code || (s ? codeFrom(s.name) : '') }));
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={reward ? 'Edit Reward' : 'New Reward'}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ad-rw-form" className="ad-btn ad-btn--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Reward'}
          </button>
        </>
      }
    >
      <form id="ad-rw-form" className="ad-form-grid" onSubmit={submit} noValidate>
        {error && !error.fields && <p className="ad-alert ad-alert--error ad-span-2">{error.message}</p>}
        <div className="ad-span-2">
          <Segmented
            label="Reward type"
            value={f.type}
            onChange={(v) => set('type', v)}
            options={[
              { value: 'FREE_SERVICE', label: 'Free service', icon: 'spa' },
              { value: 'DISCOUNT', label: 'Discount (₹ off)', icon: 'percent' },
            ]}
          />
        </div>
        {f.type === 'FREE_SERVICE' ? (
          <Field label="Service given free" required error={fe.serviceId} className="ad-span-2">
            {(p) => (
              <select {...p} className="ad-select" value={f.serviceId || ''} onChange={(e) => pickService(e.target.value)}>
                <option value="">Choose any service…</option>
                {(services.data || []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.price != null ? ` — ${money(s.price)}` : ''}
                    {!s.active ? ' (hidden)' : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : (
          <Field label="Discount amount (₹)" required error={fe.discountAmount}>
            {(p) => <input {...p} className="ad-input" type="number" min={1} step={1} value={f.discountAmount} onChange={(e) => set('discountAmount', e.target.value)} />}
          </Field>
        )}
        <Field label="Coins needed" required error={fe.coins} hint="Exactly this many coins are taken when it is redeemed.">
          {(p) => <input {...p} className="ad-input" type="number" min={1} step={1} value={f.coins} onChange={(e) => set('coins', e.target.value)} />}
        </Field>
        <Field label="Reward name" required error={fe.name}>
          {(p) => <input {...p} className="ad-input" value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />}
        </Field>
        <Field label="Code" required error={fe.code} hint="Customers reply with this on WhatsApp, e.g. HAIRCUT.">
          {(p) => <input {...p} className="ad-input" value={f.code} maxLength={16} onChange={(e) => set('code', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />}
        </Field>
        <Field label="Minimum bill (₹)" error={fe.minInvoiceAmount} hint="Optional.">
          {(p) => <input {...p} className="ad-input" type="number" min={0} step={1} value={f.minInvoiceAmount} onChange={(e) => set('minInvoiceAmount', e.target.value)} />}
        </Field>
        <Field label="Valid from" error={fe.validFrom}>
          {(p) => <input {...p} className="ad-input" type="date" value={f.validFrom || ''} onChange={(e) => set('validFrom', e.target.value)} />}
        </Field>
        <Field label="Valid until" error={fe.validUntil}>
          {(p) => <input {...p} className="ad-input" type="date" value={f.validUntil || ''} onChange={(e) => set('validUntil', e.target.value)} />}
        </Field>
        <Field label="Limit per customer" error={fe.maxPerCustomer} hint="Leave empty for no limit.">
          {(p) => <input {...p} className="ad-input" type="number" min={1} step={1} value={f.maxPerCustomer} onChange={(e) => set('maxPerCustomer', e.target.value)} />}
        </Field>
        <Field label="Total available" error={fe.maxTotal} hint="Leave empty for no limit.">
          {(p) => <input {...p} className="ad-input" type="number" min={1} step={1} value={f.maxTotal} onChange={(e) => set('maxTotal', e.target.value)} />}
        </Field>
        <Field label="Description" className="ad-span-2">
          {(p) => <input {...p} className="ad-input" value={f.description} maxLength={300} onChange={(e) => set('description', e.target.value)} />}
        </Field>
        <Field label="Terms" className="ad-span-2">
          {(p) => <textarea {...p} className="ad-input ad-textarea" rows={2} value={f.terms} maxLength={1000} onChange={(e) => set('terms', e.target.value)} />}
        </Field>
        <label className="ad-switch-row ad-span-2">
          <input type="checkbox" className="ad-switch" checked={f.active} onChange={(e) => set('active', e.target.checked)} />
          <span>Active (customers can redeem it)</span>
        </label>
      </form>
    </Modal>
  );
}

export default function Catalogue() {
  const { data, error, loading, reload } = useApi(() => loyaltyApi.rewards.list(), []);
  const [editing, setEditing] = useState<Reward | null | undefined>(undefined);
  const toggle = useAction();
  const flip = (r: Reward) => toggle.run(async () => (await loyaltyApi.rewards.save(r.id, toInput({ ...toForm(r), active: !r.active }))) && reload());

  return (
    <div className="ad-page">
      <RewardsHeader
        title="Reward Catalogue"
        sub="Free services and discounts customers can redeem with coins. Edit costs, limits and dates at any time; redemptions already made keep their original cost."
        actions={
          <button type="button" className="ad-btn ad-btn--primary" onClick={() => setEditing(null)}>
            <AIcon name="plus" size={16} /> New reward
          </button>
        }
      />
      <ErrorNote error={error || toggle.error} onRetry={error ? reload : undefined} />
      <Card pad={false}>
        {loading && !data ? (
          <Loading rows={5} />
        ) : !data?.length ? (
          <Empty icon="sparkle" title="No rewards yet" text="Create a free-service reward for any service, or a discount." action={<button type="button" className="ad-btn ad-btn--primary" onClick={() => setEditing(null)}>New reward</button>} />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Reward</th>
                  <th>Code</th>
                  <th>Coins</th>
                  <th>Gives</th>
                  <th>Valid</th>
                  <th>Used</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{r.name}</strong>
                      {r.description && <div className="ad-muted">{r.description}</div>}
                    </td>
                    <td>
                      <span className="ad-rw-code">{r.code}</span>
                    </td>
                    <td className="ad-rw-coins">{num(r.coins)}</td>
                    <td>
                      {r.type === 'FREE_SERVICE' ? `Free ${r.serviceName || 'service'}` : `${money(r.discountAmount)} off`}
                      {r.minInvoiceAmount ? <div className="ad-muted">Bill ≥ {money(r.minInvoiceAmount)}</div> : null}
                    </td>
                    <td className="ad-nowrap">{r.validFrom || r.validUntil ? `${r.validFrom ? fmtDate(r.validFrom) : '…'} – ${r.validUntil ? fmtDate(r.validUntil) : '…'}` : 'Always'}</td>
                    <td>
                      {r.redeemedCount} redeemed
                      <div className="ad-muted">
                        {r.claimedCount - r.redeemedCount > 0 ? `${r.claimedCount - r.redeemedCount} held` : ''}
                        {r.maxTotal ? ` · limit ${r.maxTotal}` : ''}
                        {r.maxPerCustomer ? ` · ${r.maxPerCustomer}/customer` : ''}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={r.active ? (rewardOpen(r) ? 'ACTIVE' : 'EXPIRED') : 'INACTIVE'} />
                    </td>
                    <td className="ad-row-actions ad-nowrap">
                      <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" onClick={() => setEditing(r)}>
                        <AIcon name="edit" size={14} /> Edit
                      </button>
                      <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" disabled={toggle.busy} onClick={() => flip(r)}>
                        {r.active ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <RewardForm
        open={editing !== undefined}
        reward={editing || null}
        onClose={() => setEditing(undefined)}
        onSaved={() => {
          setEditing(undefined);
          reload();
        }}
      />
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import AIcon from '../../components/AIcon.tsx';
import { Badge, Card, Empty, ErrorNote, Loading, Pagination, SearchInput } from '../../components/ui.tsx';
import { api } from '../../api/index.ts';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi, usePagedList } from '../../hooks.ts';
import { fmtDateTime, money } from '../../lib/format.ts';
import type { ServiceCoinRule } from '../../lib/loyalty.ts';
import { RewardsHeader } from './shared.tsx';

/** Starting suggestions only: applied to the form when the admin asks, saved only when the admin saves. */
const SUGGESTED: [RegExp, number][] = [
  [/hair\s*spa/i, 50],
  [/face\s*massage/i, 30],
  [/head\s*massage/i, 20],
  [/beard/i, 10],
  [/clean\s*-?\s*up/i, 40],
  [/facial/i, 60],
  [/hair\s*cut|haircut/i, 20],
];

export default function ServiceCoins() {
  const { data, error, loading, reload } = useApi(async () => {
    const [services, settings] = await Promise.all([api.services.list({ includeInactive: true }), loyaltyApi.settings.get()]);
    return { services, settings };
  }, []);
  const [form, setForm] = useState<Record<string, ServiceCoinRule>>({});
  const [q, setQ] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const save = useAction();

  useEffect(() => {
    if (data) setForm(Object.fromEntries(data.services.map((s) => [s.id, data.settings.serviceCoins[s.id] || { coins: 0, enabled: true }])));
  }, [data]);

  const changed = useMemo(() => {
    if (!data) return {};
    const out: Record<string, ServiceCoinRule> = {};
    for (const [id, rule] of Object.entries(form)) {
      const before = data.settings.serviceCoins[id];
      if (!before ? rule.coins !== 0 || !rule.enabled : before.coins !== rule.coins || before.enabled !== rule.enabled) out[id] = rule;
    }
    return out;
  }, [form, data]);
  const dirty = Object.keys(changed).length;
  const invalid = Object.values(form).some((r) => !Number.isInteger(r.coins) || r.coins < 0 || r.coins > 100000);

  const rows = (data?.services || []).filter((s) => !q || `${s.name} ${s.category}`.toLowerCase().includes(q.toLowerCase()));
  // edits are kept for every service, so Save covers all pages
  const { rows: shown, pager } = usePagedList(rows, q);
  const badService = data?.services.find((s) => {
    const r = form[s.id];
    return !!r && (!Number.isInteger(r.coins) || r.coins < 0 || r.coins > 100000);
  });
  const set = (id: string, patch: Partial<ServiceCoinRule>) => setForm((f) => ({ ...f, [id]: { ...f[id], ...patch } }));
  const suggest = () =>
    setForm((f) => {
      const next = { ...f };
      for (const s of data?.services || []) {
        const hit = SUGGESTED.find(([re]) => re.test(s.name));
        if (hit && !(data?.settings.serviceCoins[s.id]?.coins)) next[s.id] = { ...data?.settings.serviceCoins[s.id], coins: hit[1], enabled: true };
      }
      return next;
    });
  const submit = async () => {
    const r = await save.run(() => loyaltyApi.settings.save({ serviceCoins: changed }));
    if (r) {
      setSaved(`Saved ${dirty} change${dirty === 1 ? '' : 's'}. New bills use these coins from now on; earlier coins are unchanged.`);
      reload();
    }
  };

  return (
    <div className="ad-page">
      <RewardsHeader
        title="Service Coin Management"
        sub="How many coins each service earns on a fully paid bill. Set 0 or switch earning off for any service. Changes apply to new bills straight away; coins already credited never change."
        actions={
          <>
            <Link className="ad-btn ad-btn--ghost" to="/admin/services">
              <AIcon name="plus" size={16} /> Add a service
            </Link>
            <button type="button" className="ad-btn ad-btn--primary" disabled={!dirty || invalid || save.busy} onClick={submit}>
              {save.busy ? 'Saving…' : `Save${dirty ? ` (${dirty})` : ''}`}
            </button>
          </>
        }
      />
      <ErrorNote error={error || save.error} onRetry={error ? reload : undefined} />
      {badService && <p className="ad-alert ad-alert--error">Coins for “{badService.name}” must be a whole number from 0 to 100,000 before you can save.</p>}
      {saved && !dirty && <p className="ad-alert ad-alert--ok">{saved}</p>}
      <Card
        pad={false}
        title="Services"
        icon="scissors"
        actions={
          <div className="ad-toolbar">
            <SearchInput value={q} onChange={setQ} placeholder="Search services" />
            <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" onClick={suggest} title="Fills empty services with suggested values; nothing is saved until you press Save">
              <AIcon name="sparkle" size={14} /> Fill suggested values
            </button>
          </div>
        }
      >
        {loading && !data ? (
          <Loading rows={6} />
        ) : !rows.length ? (
          <Empty icon="scissors" title="No services yet" text="Add your services first; they appear here with 0 coins." />
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Category</th>
                  <th>Price</th>
                  <th>Coins per service</th>
                  <th>Earning</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => {
                  const r = form[s.id] || { coins: 0, enabled: true };
                  const bad = !Number.isInteger(r.coins) || r.coins < 0 || r.coins > 100000;
                  return (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.name}</strong> {!s.active && <Badge status="inactive">Hidden</Badge>} {changed[s.id] && <Badge status="partial">Unsaved</Badge>}
                      </td>
                      <td>{s.category}</td>
                      <td>{s.price == null ? '—' : money(s.price)}</td>
                      <td>
                        <input
                          className="ad-input ad-input--sm ad-rw-input"
                          type="number"
                          min={0}
                          max={100000}
                          step={1}
                          inputMode="numeric"
                          aria-label={`Coins for ${s.name}`}
                          aria-invalid={bad}
                          value={Number.isNaN(r.coins) ? '' : r.coins}
                          onChange={(e) => set(s.id, { coins: e.target.value === '' ? Number.NaN : Number(e.target.value) })}
                        />
                      </td>
                      <td>
                        <label className="ad-switch-row">
                          <input type="checkbox" className="ad-switch" checked={r.enabled} onChange={(e) => set(s.id, { enabled: e.target.checked })} aria-label={`Earning for ${s.name}`} />
                          <span className="ad-muted">{r.enabled ? 'On' : 'Off'}</span>
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pagination {...pager} noun="services" />
      </Card>
      {data?.settings.updatedAt && <p className="ad-muted ad-mt">Last changed {fmtDateTime(data.settings.updatedAt)}. Every change is recorded in the audit log.</p>}
    </div>
  );
}

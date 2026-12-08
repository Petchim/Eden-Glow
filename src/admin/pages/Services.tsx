import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import AIcon from '../components/AIcon.tsx';
import { Badge, Card, Confirm, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Pagination, SearchInput } from '../components/ui.tsx';
import ServiceThumb from '../../components/services-menu/ServiceThumb.tsx';
import { defaultServiceImage } from '../../lib/serviceMenu.ts';
import { api, type FieldErrors, type ServiceInput, type ServiceRow } from '../api/index.ts';
import type { Service } from '../../types/models.ts';
import { loyaltyApi } from '../api/loyalty.ts';
import { asApiError, useAction, useAdminTitle, useApi, useDebounced, usePagedList } from '../hooks.ts';
import { money, num } from '../lib/format.ts';
import type { ServiceCoinRule } from '../lib/loyalty.ts';
import { websiteMenu } from '../lib/websiteMenu.ts';
import { importablePriceList, PRICE_LIST_NOTES, PRICE_LIST_SOURCES, STUDIO_CATEGORIES, STUDIO_PRICE_LIST } from '../lib/studioPriceList.ts';
import type { PriceListResult } from '../lib/priceListImport.ts';

interface ServiceFormProps {
  open: boolean;
  /** The service to edit, or null to add one. */
  service: Partial<Service> | null;
  categories: string[];
  onClose: () => void;
  onSaved: (service: Service) => void;
  /** Eden Glow Rewards coins per service (null when rewards are unavailable). */
  coinRules: Record<string, ServiceCoinRule> | null;
}

const EMPTY_REWARD = { enabled: false, coins: '', description: '' };

function ServiceForm({ open, service, categories, onClose, onSaved, coinRules }: ServiceFormProps) {
  const [form, setForm] = useState<ServiceInput>({});
  const { busy, error, setError, run } = useAction();
  // Reward coins are saved through the Rewards Worker (validated there), not in the public services record.
  const [reward, setReward] = useState(EMPTY_REWARD);
  const [rewardErr, setRewardErr] = useState<string | null>(null);
  const [savedOnly, setSavedOnly] = useState<Service | null>(null);
  const rewardsOn = loyaltyApi.available && coinRules !== null;
  useEffect(() => {
    if (open) {
      setForm(service ? { ...service } : { name: '', category: categories[0] || '', price: '', durationMin: '', image: '', active: true, published: true });
      setError(null);
      const rule = service?.id ? coinRules?.[service.id] : undefined;
      setReward(rule ? { enabled: rule.enabled, coins: String(rule.coins), description: rule.description || '' } : EMPTY_REWARD);
      setRewardErr(null);
      setSavedOnly(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, service, categories, setError]);
  const rewardChanged = () => {
    const rule = service?.id ? coinRules?.[service.id] : undefined;
    const coins = reward.coins === '' ? 0 : Number(reward.coins);
    return rule ? rule.enabled !== reward.enabled || rule.coins !== coins || (rule.description || '') !== reward.description.trim() : reward.enabled || coins > 0 || !!reward.description.trim();
  };
  const fe: FieldErrors = error?.fields || {};
  const set = (k: keyof ServiceInput) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (savedOnly) return onSaved(savedOnly);
    const coins = reward.coins === '' ? 0 : Number(reward.coins);
    if (rewardsOn && reward.enabled && (!Number.isInteger(coins) || coins < 0 || coins > 100000)) return setRewardErr('Reward coins must be a whole number from 0 to 100,000.');
    const r = await run(() => api.services.save({ ...form, price: form.price === '' ? null : form.price, durationMin: form.durationMin === '' ? null : form.durationMin }));
    if (!r) return;
    if (rewardsOn && rewardChanged()) {
      try {
        await loyaltyApi.settings.save({ serviceCoins: { [r.id]: { coins, enabled: reward.enabled, description: reward.description.trim() } } });
      } catch (err) {
        // the service is saved; only the reward setting failed — say so instead of hiding it
        setSavedOnly(r);
        return setRewardErr(`The service was saved, but its reward coins were not: ${asApiError(err).message}`);
      }
    }
    onSaved(r);
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={service ? 'Edit Service' : 'New Service'}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ad-svc-form" className="ad-btn ad-btn--primary" disabled={busy}>
            {busy ? 'Saving…' : savedOnly ? 'Continue' : 'Save Service'}
          </button>
        </>
      }
    >
      <form id="ad-svc-form" className="ad-form-grid" onSubmit={submit} noValidate>
        {error && !error.fields && <p className="ad-alert ad-alert--error ad-span-2">{error.message}</p>}
        <Field label="Service name" required error={fe.name} className="ad-span-2">
          {(p) => <input {...p} className="ad-input" value={form.name || ''} onChange={set('name')} maxLength={80} />}
        </Field>
        <Field label="Category" required error={fe.category}>
          {(p) => (
            <select {...p} className="ad-select" value={form.category || ''} onChange={set('category')}>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Duration (mins)" required error={fe.durationMin}>
          {(p) => <input {...p} className="ad-input" type="number" min="5" max="600" step="5" value={form.durationMin ?? ''} placeholder="Not set" onChange={set('durationMin')} />}
        </Field>
        <Field label="Price (₹)" required error={fe.price} hint={service ? 'Saved invoices keep the price they were billed at.' : ''}>
          {(p) => <input {...p} className="ad-input" type="number" min="1" value={form.price ?? ''} onChange={set('price')} placeholder="Not set" />}
        </Field>
        <label className="ad-check ad-span-2">
          <input type="checkbox" checked={!!form.priceFrom} onChange={(e) => setForm({ ...form, priceFrom: e.target.checked })} />
          <span>Starting price — shown as “{form.price ? money(Number(form.price)) : '₹…'}+” on the website menu</span>
        </label>
        <Field label="Status">
          {(p) => (
            <select {...p} className="ad-select" value={form.active === false ? 'off' : 'on'} onChange={(e) => setForm({ ...form, active: e.target.value === 'on', published: e.target.value === 'on' })}>
              <option value="on">Active – shown when billing</option>
              <option value="off">Hidden</option>
            </select>
          )}
        </Field>
        <Field label="Website" hint="Published services appear in the website menu (name, category, price, duration). Active services are published automatically; a hidden service is taken off the website. Customer and billing records are never public.">
          {(p) => (
            <select {...p} className="ad-select" value={form.published ? 'on' : 'off'} onChange={(e) => setForm({ ...form, published: e.target.value === 'on' })}>
              <option value="off">Not published</option>
              <option value="on">Published</option>
            </select>
          )}
        </Field>
        <Field label="Image URL (optional)" hint="A photo from the studio, e.g. /images/services/facial.jpg" className="ad-span-2">
          {(p) => <input {...p} className="ad-input" value={form.image || ''} onChange={set('image')} maxLength={500} />}
        </Field>
        {rewardsOn && (
          <fieldset className="ad-span-2 ad-rw-panel">
            <legend className="ad-label">Eden Glow Rewards</legend>
            {rewardErr && <p className="ad-alert ad-alert--error">{rewardErr}</p>}
            <label className="ad-switch-row">
              <input type="checkbox" className="ad-switch" checked={reward.enabled} onChange={(e) => setReward({ ...reward, enabled: e.target.checked })} />
              <span>Customers earn coins for this service</span>
            </label>
            <div className="ad-form-grid ad-mt-s">
              <Field label="Reward coins (per service)" hint="Multiplied by quantity. Credited only when the bill is fully paid.">
                {(p) => <input {...p} className="ad-input" type="number" min="0" max="100000" step="1" value={reward.coins} disabled={!reward.enabled} onChange={(e) => setReward({ ...reward, coins: e.target.value })} />}
              </Field>
              <Field label="Reward description (optional)">
                {(p) => <input {...p} className="ad-input" value={reward.description} onChange={(e) => setReward({ ...reward, description: e.target.value })} maxLength={120} placeholder="e.g. Festive double coins" />}
              </Field>
            </div>
          </fieldset>
        )}
        {!rewardsOn && loyaltyApi.available && coinRules === null && <p className="ad-muted ad-span-2">Reward coins could not be loaded; set them later in Eden Glow Rewards → Service Coins.</p>}
      </form>
    </Modal>
  );
}

export default function Services() {
  useAdminTitle('Services');
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [edit, setEdit] = useState<Partial<ServiceRow> | null>(params.get('new') ? {} : null);
  const dq = useDebounced(q);
  const settings = useApi(() => api.settings.get(), []);
  const { data, error, loading, reload } = useApi(() => api.services.list({ q: dq, category: cat, includeInactive: true }), [dq, cat]);
  const categories = settings.data?.serviceCategories || [];
  // The whole menu is already in memory (billing and appointments use it), so pages are cut here.
  const { rows: shown, pager } = usePagedList(data || [], `${dq}|${cat}`);
  const program = useApi(() => (loyaltyApi.available ? loyaltyApi.settings.get().catch(() => null) : Promise.resolve(null)), []);
  const coinRules = program.data ? program.data.serviceCoins : null;
  const importer = useAction();
  const remover = useAction();
  const [removing, setRemoving] = useState<ServiceRow | null>(null);
  const removeService = async () => {
    if (!removing) return;
    const r = await remover.run(() => api.services.remove(removing.id));
    if (r) {
      setRemoving(null);
      reload();
    }
  };
  const [imported, setImported] = useState<{ added: number; skipped: number } | null>(null);
  const [priceList, setPriceList] = useState(false);
  // Active (billable) services that the website cannot show because they are not published.
  const everything = useApi(() => api.services.list({ includeInactive: true }), [data]);
  const unpublished = (everything.data || []).filter((s) => s.active && !s.published && (s.price ?? 0) > 0);
  const publisher = useAction();
  const publishActive = async () => {
    const r = await publisher.run(() => api.services.publishActive());
    if (r) reload();
  };
  const importMenu = async () => {
    const r = await importer.run(() => api.services.importMenu(websiteMenu()));
    if (r) {
      setImported(r);
      reload();
    }
  };

  return (
    <div className="ad-page">
      <PageHeader
        crumbs={[{ label: 'Services' }]}
        title="Services"
        sub="The menu used for billing and appointments. Prices here apply to new bills only."
        actions={
          <>
            <button type="button" className="ad-btn ad-btn--ghost ad-btn--lg" onClick={() => setPriceList(true)}>
              Import studio price list
            </button>
            <button type="button" className="ad-btn ad-btn--primary ad-btn--lg" onClick={() => setEdit({})}>
              <AIcon name="plus" size={20} /> Add New Service
            </button>
          </>
        }
      />
      <Card>
        <div className="ad-toolbar">
          <SearchInput value={q} onChange={setQ} placeholder="Search services…" />
          <select className="ad-select ad-select--auto" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
            <option value="all">All Categories</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <ErrorNote error={error} onRetry={reload} />
        <ErrorNote error={importer.error} />
        <ErrorNote error={publisher.error} />
        {unpublished.length > 0 && (
          <div className="ad-alert ad-mt-s" role="status">
            {unpublished.length} active service{unpublished.length === 1 ? ' is' : 's are'} not on the website yet, so the website menu cannot show {unpublished.length === 1 ? 'it' : 'them'}.{' '}
            <button type="button" className="ad-btn ad-btn--primary ad-btn--sm" onClick={publishActive} disabled={publisher.busy}>
              {publisher.busy ? 'Publishing…' : `Show ${unpublished.length === 1 ? 'it' : `all ${unpublished.length}`} on the website`}
            </button>
          </div>
        )}
        {imported && (
          <p className="ad-alert ad-mt-s" role="status">
            {imported.added
              ? `Added ${imported.added} treatment${imported.added > 1 ? 's' : ''} from the website as hidden services. Set a price and duration on each, then mark it Active.`
              : 'Every treatment on the website is already in this list.'}
          </p>
        )}
        {loading && !data ? (
          <Loading rows={6} />
        ) : error && !data ? null : !data?.length ? (
          <Empty
            title="No services found"
            text={!dq && cat === 'all' ? 'Add services one by one, or start from the treatments listed on the website (names only: you enter the prices).' : undefined}
            action={
              !dq &&
              cat === 'all' && (
                <button type="button" className="ad-btn ad-btn--ghost ad-mt" onClick={importMenu} disabled={importer.busy}>
                  {importer.busy ? 'Importing…' : 'Import the website’s treatment list'}
                </button>
              )
            }
          />
        ) : (
          <>
          <div className="ad-svc-manage">
            {shown.map((s) => (
              <div key={s.id} className={`ad-svc-card ${s.active ? '' : 'is-off'}`}>
                <ServiceThumb src={s.image} fallback={defaultServiceImage(s.category, s.name)} className="ad-svc-card-img" sizes="320px" />
                <div className="ad-svc-card-body">
                  <span className="ad-cap">{s.category}</span>
                  <b>{s.name}</b>
                  <span className="ad-svc-card-meta">
                    <span className="ad-svc-price">{(s.price ?? 0) > 0 ? `${money(s.price)}${s.priceFrom ? '+' : ''}` : 'Price not set'}</span>
                    <span className="ad-muted">{s.durationMin ? `${s.durationMin} mins` : 'Duration not set'}</span>
                    {coinRules?.[s.id]?.enabled && coinRules[s.id].coins > 0 && (
                      <span className="ad-rw-coins">
                        <AIcon name="sparkle" size={13} /> {num(coinRules[s.id].coins)} coins
                      </span>
                    )}
                  </span>
                  <span className="ad-svc-card-foot">
                    {s.active ? <Badge status="active">Active</Badge> : <Badge status="draft">{s.published ? 'Not billable yet' : 'Hidden'}</Badge>}
                    {s.published ? <Badge status="paid">On website</Badge> : <Badge status="draft">Not on website</Badge>}
                    <span className="ad-muted">{s.bookings} billed</span>
                    <button type="button" className="ad-icon-btn" onClick={() => setEdit(s)} aria-label={`Edit ${s.name}`}>
                      <AIcon name="edit" size={17} />
                    </button>
                    <button type="button" className="ad-icon-btn" onClick={() => (remover.setError(null), setRemoving(s))} aria-label={`Delete ${s.name}`} title="Delete service">
                      <AIcon name="trash" size={17} />
                    </button>
                  </span>
                </div>
              </div>
            ))}
          </div>
          <Pagination {...pager} noun="services" />
          </>
        )}
      </Card>
      <Confirm
        open={!!removing}
        title="Delete service?"
        text={
          <>
            <b>{removing?.name}</b> will be removed from billing, appointments and the website. Saved bills keep it as billed. This cannot be undone. To keep it for later, set it to Hidden instead.
            {remover.error && <span className="ad-alert ad-alert--error ad-mt-s" style={{ display: 'block' }}>{remover.error.message}</span>}
          </>
        }
        confirmLabel={remover.busy ? 'Deleting…' : 'Delete'}
        danger
        busy={remover.busy}
        onClose={() => setRemoving(null)}
        onConfirm={removeService}
      />
      <PriceListDialog
        open={priceList}
        onClose={() => setPriceList(false)}
        onDone={() => {
          reload();
          settings.reload();
        }}
      />
      <ServiceForm
        open={!!edit}
        service={edit?.id ? edit : null}
        categories={categories}
        coinRules={coinRules}
        onClose={() => (setEdit(null), params.get('new') && setParams({}))}
        onSaved={() => {
          setEdit(null);
          setParams({});
          reload();
          program.reload();
        }}
      />
    </div>
  );
}

/* Adds the studio's printed price list (lib/studioPriceList.ts). Shows what will happen first:
   how many services, which already exist (left untouched) and which lines wait for the owner. */
function PriceListDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const existing = useApi(() => (open ? api.services.list({ includeInactive: true }) : Promise.resolve([])), [open]);
  const action = useAction();
  const [result, setResult] = useState<PriceListResult | null>(null);
  useEffect(() => {
    if (open) setResult(null);
  }, [open]);
  const rows = importablePriceList();
  const held = STUDIO_PRICE_LIST.filter((r) => r.review);
  const have = new Set((existing.data || []).map((s) => s.name.toLowerCase()));
  const already = rows.filter((r) => have.has(r.name.toLowerCase()));
  const perCategory = STUDIO_CATEGORIES.map((c) => ({ c, n: rows.filter((r) => r.category === c).length }));
  const run = async () => {
    const r = await action.run(() => api.services.importPriceList({ categories: STUDIO_CATEGORIES, rows: rows.map(({ name, category, price, priceFrom, durationMin }) => ({ name, category, price, priceFrom, durationMin })) }));
    if (r) {
      setResult(r);
      onDone();
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Import the studio price list"
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
          {!result && (
            <button type="button" className="ad-btn ad-btn--primary" onClick={run} disabled={action.busy || existing.loading}>
              {action.busy ? 'Importing…' : `Import ${rows.length - already.length} services`}
            </button>
          )}
        </>
      }
    >
      <ErrorNote error={action.error} />
      {result ? (
        <div className="ad-stack">
          <p className="ad-alert" role="status">
            Added {result.added} service{result.added === 1 ? '' : 's'}
            {result.categoriesAdded.length > 0 && <> and {result.categoriesAdded.length} categories ({result.categoriesAdded.join(', ')})</>}.
            {result.skipped.length > 0 && <> {result.skipped.length} already existed and were left unchanged.</>}
          </p>
          {result.fromNotSaved > 0 && (
            <p className="ad-alert ad-alert--error">
              {result.fromNotSaved} starting-price services (“₹499+”) were not saved: the published Firestore rules do not allow starting prices yet. Publish the updated rules, then run this import again (nothing is added twice).
            </p>
          )}
        </div>
      ) : (
        <div className="ad-stack">
          <p>
            {STUDIO_PRICE_LIST.length} lines from the {PRICE_LIST_SOURCES.length} menu boards ({PRICE_LIST_SOURCES.join(', ')}), with every name and price exactly as printed.
            They are added as <b>published</b> services. Services with a printed duration (3 facials) are also <b>active</b> for billing; the rest need a duration before they can be billed.
          </p>
          <ul className="ad-muted">
            {perCategory.map(({ c, n }) => (
              <li key={c}>{c}: {n}</li>
            ))}
          </ul>
          {already.length > 0 && <p className="ad-alert">{already.length} are already in your list and will be left exactly as they are: {already.map((r) => r.name).join(', ')}.</p>}
          {held.length > 0 && (
            <div className="ad-alert">
              <b>Held back until you confirm ({held.length}):</b>
              <ul>{held.map((r) => <li key={r.name}>{r.printed} — {r.review}</li>)}</ul>
            </div>
          )}
          <details>
            <summary>Printed notes (not imported)</summary>
            <ul className="ad-muted">{PRICE_LIST_NOTES.map((n) => <li key={n}>{n}</li>)}</ul>
          </details>
        </div>
      )}
    </Modal>
  );
}

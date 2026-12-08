import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AIcon from '../../components/AIcon.tsx';
import { Avatar, Card, Empty, ErrorNote, Field, Loading, Paged, Pagination, Modal, SearchInput, Segmented } from '../../components/ui.tsx';
import { api, type CustomerRow } from '../../api/index.ts';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi, useDebounced, useClampPage, useCursorPages, usePageState } from '../../hooks.ts';
import { rowCursor } from '../../lib/paging.ts';
import { fmtDate, fmtDateTime, num } from '../../lib/format.ts';
import { affordable, LEDGER_LABEL, nextTier, REVERSIBLE, tierFor, type LedgerEntry, type Redemption, type Member, type Reward } from '../../lib/loyalty.ts';
import { RewardsHeader, signed, StatusBadge, useProgram } from './shared.tsx';

function AdjustModal({ open, member, onClose, onDone }: { open: boolean; member: Member; onClose: () => void; onDone: () => void }) {
  const [dir, setDir] = useState<'add' | 'deduct'>('add');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(loyaltyApi.newKey());
  const { busy, error, setError, run } = useAction();
  useEffect(() => {
    if (open) {
      setDir('add');
      setAmount('');
      setReason('');
      setKey(loyaltyApi.newKey());
      setError(null);
    }
  }, [open, setError]);
  const n = Number(amount);
  const valid = Number.isInteger(n) && n > 0 && reason.trim().length >= 3 && (dir === 'add' || n <= member.balance);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => loyaltyApi.members.adjust(member.customerId, dir === 'add' ? n : -n, reason.trim(), key))) onDone();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Adjust coins — ${member.name}`}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ad-adj-form" className="ad-btn ad-btn--primary" disabled={!valid || busy}>
            {busy ? 'Saving…' : dir === 'add' ? `Add ${amount || 0} coins` : `Deduct ${amount || 0} coins`}
          </button>
        </>
      }
    >
      <form id="ad-adj-form" className="ad-stack" onSubmit={submit}>
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        <Segmented
          label="Direction"
          value={dir}
          onChange={setDir}
          options={[
            { value: 'add', label: 'Add coins', icon: 'plus' },
            { value: 'deduct', label: 'Deduct coins', icon: 'minus' },
          ]}
        />
        <Field label="Coins" required hint={dir === 'deduct' ? `${member.balance} available to deduct (oldest coins first).` : 'New coins expire after the programme’s expiry period.'}>
          {(p) => <input {...p} className="ad-input" type="number" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label="Reason" required hint="Required. Saved in the customer’s history and the audit log.">
          {(p) => <input {...p} className="ad-input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </form>
    </Modal>
  );
}

function ReverseModal({ entry, onClose, onDone }: { entry: LedgerEntry | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, setError, run } = useAction();
  useEffect(() => {
    setReason('');
    setError(null);
  }, [entry, setError]);
  if (!entry) return null;
  const submit = async () => {
    if (await run(() => loyaltyApi.ledger.reverse(entry.id, reason.trim()))) onDone();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Reverse this entry"
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Keep it
          </button>
          <button type="button" className="ad-btn ad-btn--danger" disabled={reason.trim().length < 3 || busy} onClick={submit}>
            {busy ? 'Reversing…' : 'Reverse'}
          </button>
        </>
      }
    >
      <div className="ad-stack">
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        <p className="ad-muted">
          {LEDGER_LABEL[entry.type]} of {signed(entry.amount)} coins on {fmtDateTime(entry.createdAt)}
          {entry.invoiceNumber ? ` (invoice ${entry.invoiceNumber})` : ''}. A reversal entry is added; the original stays in the history.
        </p>
        <Field label="Reason" required>
          {(p) => <input {...p} className="ad-input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  );
}

function RedeemModal({ open, member, rewards, onClose, onDone }: { open: boolean; member: Member; rewards: Reward[]; onClose: () => void; onDone: () => void }) {
  const [rewardId, setRewardId] = useState('');
  const [note, setNote] = useState('');
  const [key, setKey] = useState(loyaltyApi.newKey());
  const { busy, error, setError, run } = useAction();
  const options = affordable(rewards, member.balance);
  useEffect(() => {
    if (open) {
      setRewardId('');
      setNote('');
      setKey(loyaltyApi.newKey());
      setError(null);
    }
  }, [open, setError]);
  const picked = options.find((r) => r.id === rewardId);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Redeem a reward — ${member.name}`}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="ad-btn ad-btn--primary" disabled={!picked || busy} onClick={async () => (await run(() => loyaltyApi.redemptions.create(member.customerId, rewardId, key, note.trim()))) && onDone()}>
            {busy ? 'Reserving…' : picked ? `Reserve (${picked.coins} coins)` : 'Reserve'}
          </button>
        </>
      }
    >
      <div className="ad-stack">
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        {!options.length ? (
          <p className="ad-muted">No active reward is affordable with {member.balance} coins yet.</p>
        ) : (
          <div className="ad-radio-group" role="radiogroup" aria-label="Reward">
            {options.map((r) => (
              <label key={r.id} className="ad-radio-opt">
                <input type="radio" name="rw" checked={rewardId === r.id} onChange={() => setRewardId(r.id)} />
                <span>
                  <strong>{r.name}</strong> — {num(r.coins)} coins
                </span>
              </label>
            ))}
          </div>
        )}
        {picked && (
          <p className="ad-muted">
            Balance after reserving: {num(member.balance)} − {num(picked.coins)} = <strong>{num(member.balance - picked.coins)}</strong> coins. Apply it on the customer’s bill, or cancel to return the coins.
          </p>
        )}
        <Field label="Note (optional)">{(p) => <input {...p} className="ad-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

function ConsentModal({ open, member, onClose, onDone }: { open: boolean; member: Member; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const next = !member.whatsappOptIn;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={next ? 'Record WhatsApp consent' : 'Stop WhatsApp messages'}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="ad-btn ad-btn--primary" disabled={busy || (next && note.trim().length < 3)} onClick={async () => (await run(() => loyaltyApi.members.enroll(member.customerId, { whatsappOptIn: next, consentNote: note.trim() }))) && onDone()}>
            {next ? 'Customer agreed' : 'Turn off'}
          </button>
        </>
      }
    >
      <div className="ad-stack">
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        <p className="ad-muted">
          {next
            ? `Only record consent the customer has actually given (e.g. at reception). ${member.name} will then receive rewards updates on WhatsApp at ${member.phone}. They can reply STOP at any time.`
            : `${member.name} will no longer receive rewards messages on WhatsApp.`}
        </p>
        <Field label={next ? 'How consent was given' : 'Note (optional)'} required={next}>
          {(p) => <input {...p} className="ad-input" maxLength={200} placeholder={next ? 'e.g. Agreed verbally at reception' : ''} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  );
}

function ReferrerModal({ open, member, onClose, onDone }: { open: boolean; member: Member | { customerId: string; name: string }; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const list = useApi(() => (dq.trim().length >= 2 ? api.customers.lookup(dq.trim()) : Promise.resolve([])), [dq]);
  const { busy, error, run } = useAction();
  return (
    <Modal open={open} onClose={onClose} title={`Who referred ${member.name}?`}>
      <div className="ad-stack">
        {error && <p className="ad-alert ad-alert--error">{error.message}</p>}
        <p className="ad-muted">Only for a new customer (no paid bill yet). The referrer gets the referral bonus once, after this customer’s first paid service.</p>
        <SearchInput value={q} onChange={setQ} placeholder="Search the referrer by name or mobile" />
        <div className="ad-chips">
          {(list.data || [])
            .filter((c) => c.id !== member.customerId)
            .slice(0, 8)
            .map((c) => (
              <button key={c.id} type="button" className="ad-chip" disabled={busy} onClick={async () => (await run(() => loyaltyApi.members.enroll(member.customerId, { referrerId: c.id }))) && onDone()}>
                {c.name} · {c.phone}
              </button>
            ))}
        </div>
      </div>
    </Modal>
  );
}

/** Read from Firestore a page at a time; `version` changes after a coin action, back to the newest. */
function CustomerRedemptions({ customerId, version }: { customerId: string; version: number }) {
  const { rows, error, loading, reload, pager } = useCursorPages({
    resetKey: `${customerId}|${version}`,
    fetch: (request) => loyaltyApi.redemptions.pageForCustomer(customerId, request),
    cursorOf: (r: Redemption) => rowCursor(r.requestedAt, r.id),
  });
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!rows.length) return null;
  return (
    <Card title="Redemptions" icon="check" pad={false}>
      <div className={`ad-table-wrap${loading ? ' is-loading' : ''}`} aria-busy={loading}>
        <table className="ad-table ad-table--tight">
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.reward.name}</td>
                <td className="ad-rw-coins">{num(r.coins)}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td className="ad-muted">{fmtDateTime(r.requestedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination {...pager} noun="redemptions" compact />
    </Card>
  );
}

function CoinHistory({ customerId, version, onReverse }: { customerId: string; version: number; onReverse: (entry: LedgerEntry) => void }) {
  const { data, rows, error, loading, reload, pager } = useCursorPages({
    resetKey: `${customerId}|${version}`,
    fetch: (request) => loyaltyApi.members.ledgerPage(customerId, request),
    cursorOf: (t: LedgerEntry) => rowCursor(t.createdAt, t.id),
  });
  const reversed = new Set(data?.reversed || []);
  return (
    <Card title="Coin history" icon="clock" pad={false}>
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data ? (
        <Loading rows={5} />
      ) : error && !data ? null : !rows.length ? (
        <Empty icon="clock" title="No coin activity yet" />
      ) : (
        <div className={`ad-table-wrap${loading ? ' is-loading' : ''}`} aria-busy={loading}>
          <table className="ad-table ad-table--tight">
            <thead>
              <tr>
                <th>Date</th>
                <th>Activity</th>
                <th>Coins</th>
                <th>Balance</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td className="ad-nowrap">{fmtDateTime(t.createdAt)}</td>
                  <td className="ad-rw-wrap">
                    {LEDGER_LABEL[t.type]}
                    {t.invoiceNumber && (
                      <>
                        {' · '}
                        <Link to={`/admin/invoices/${t.invoiceId}`}>{t.invoiceNumber}</Link>
                      </>
                    )}
                    {t.rewardName && ` · ${t.rewardName}`}
                    {t.lines?.length > 0 && <div className="ad-muted">{t.lines.filter((l) => l.qty).map((l) => `${l.name} ×${l.qty} = ${l.coins}`).join(' · ')}</div>}
                    {t.reason && <div className="ad-muted">{t.reason}</div>}
                    {t.type === 'EARN' && t.expiresAt && <div className="ad-muted">Expires {fmtDate(t.expiresAt)}</div>}
                  </td>
                  <td className={`ad-rw-coins ${t.amount > 0 ? 'ad-rw-pos' : t.amount < 0 ? 'ad-rw-neg' : ''}`}>{t.type === 'REDEEM' ? `(${num(t.coinsUsed || 0)} used)` : signed(t.amount)}</td>
                  <td>{num(t.balanceAfter)}</td>
                  <td>
                    {REVERSIBLE.includes(t.type) && t.amount !== 0 && !reversed.has(t.id) && (
                      <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" onClick={() => onReverse(t)}>
                        Reverse
                      </button>
                    )}
                    {reversed.has(t.id) && <span className="ad-muted">Reversed</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination {...pager} noun="entries" />
    </Card>
  );
}

function MemberDetail({ customer, onChanged }: { customer: { id: string; name: string; phone: string }; onChanged: () => void }) {
  const program = useProgram();
  const { data, error, loading, reload } = useApi(async () => {
    const member = await loyaltyApi.members.get(customer.id);
    if (!member) return { member: null, lots: [], rewards: await loyaltyApi.rewards.list() };
    const [lots, rewards] = await Promise.all([loyaltyApi.members.lots(customer.id), loyaltyApi.rewards.list()]);
    return { member, lots, rewards };
  }, [customer.id]);
  const [modal, setModal] = useState<'adjust' | 'redeem' | 'consent' | 'referrer' | null>(null);
  const [reversing, setReversing] = useState<LedgerEntry | null>(null);
  const enroll = useAction();
  const [version, setVersion] = useState(0); // reloads the history after a coin action
  const done = () => {
    setVersion((v) => v + 1);
    setModal(null);
    setReversing(null);
    reload();
    onChanged();
  };
  if (loading && !data) return <Loading rows={6} />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return null;
  const m = data.member;
  if (!m)
    return (
      <Card title={customer.name} icon="user">
        <ErrorNote error={enroll.error} />
        <p className="ad-muted">{customer.name} has no rewards account yet. One is opened automatically with their first paid bill, or you can open it now (e.g. to record WhatsApp consent or a referrer).</p>
        <div className="ad-toolbar ad-mt">
          <button type="button" className="ad-btn ad-btn--primary" disabled={enroll.busy} onClick={async () => (await enroll.run(() => loyaltyApi.members.enroll(customer.id))) && done()}>
            Open rewards account
          </button>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setModal('referrer')}>
            Add referrer
          </button>
        </div>
        <ReferrerModal open={modal === 'referrer'} member={{ customerId: customer.id, name: customer.name }} onClose={() => setModal(null)} onDone={done} />
      </Card>
    );
  const tiers = program.data?.tiers || [];
  const tier = tiers.length ? tierFor(m.lifetimeEarned, tiers) : null;
  const next = tiers.length ? nextTier(m.lifetimeEarned, tiers) : null;
  const canAfford = affordable(data.rewards, m.balance);
  return (
    <div className="ad-stack">
      <Card
        title={
          <>
            {m.name} {tier && <span className="ad-rw-tier">{tier.name}</span>}
          </>
        }
        icon="user"
        actions={
          <Link className="ad-link" to={`/admin/customers?id=${m.customerId}`}>
            Customer profile
          </Link>
        }
      >
        <div className="ad-stats ad-stats--3">
          <div>
            <span className="ad-label">Available</span>
            <div className="ad-stat-value">{num(m.balance)}</div>
          </div>
          <div>
            <span className="ad-label">Held for rewards</span>
            <div className="ad-stat-value">{num(m.reserved)}</div>
          </div>
          <div>
            <span className="ad-label">Lifetime earned</span>
            <div className="ad-stat-value">{num(m.lifetimeEarned)}</div>
          </div>
        </div>
        <dl className="ad-kv ad-mt">
          <dt>Mobile</dt>
          <dd>{m.phone}</dd>
          <dt>Membership</dt>
          <dd>{tier ? `${tier.name}${tier.benefits ? ` — ${tier.benefits}` : ''}${next ? ` · ${num(next.minCoins - m.lifetimeEarned)} more to ${next.name}` : ''}` : '—'}</dd>
          <dt>WhatsApp</dt>
          <dd>{m.whatsappOptIn ? `Opted in ${m.optInAt ? fmtDate(m.optInAt) : ''}${m.optInNote ? ` (${m.optInNote})` : ''}` : 'Not opted in'}</dd>
          <dt>Referred by</dt>
          <dd>{m.referredBy ? <Link to={`/admin/rewards/customers?id=${m.referredBy}`}>View referrer</Link> : '—'}</dd>
          <dt>Redeemed / expired</dt>
          <dd>
            {num(m.lifetimeRedeemed)} / {num(m.lifetimeExpired)}
          </dd>
          <dt>Can redeem now</dt>
          <dd>{canAfford.length ? canAfford.map((r) => r.name).join(', ') : 'Nothing yet'}</dd>
        </dl>
        <div className="ad-toolbar ad-mt">
          <button type="button" className="ad-btn ad-btn--primary" onClick={() => setModal('redeem')} disabled={!canAfford.length}>
            <AIcon name="sparkle" size={16} /> Redeem reward
          </button>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setModal('adjust')}>
            <AIcon name="edit" size={16} /> Add / deduct coins
          </button>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setModal('consent')}>
            <AIcon name="phone" size={16} /> {m.whatsappOptIn ? 'Stop WhatsApp' : 'Record WhatsApp consent'}
          </button>
          {!m.referredBy && !m.firstEarnAt && (
            <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setModal('referrer')}>
              <AIcon name="userPlus" size={16} /> Add referrer
            </button>
          )}
        </div>
      </Card>

      <CustomerRedemptions customerId={m.customerId} version={version} />
      <CoinHistory customerId={m.customerId} version={version} onReverse={setReversing} />

      {data.lots.some((l) => l.remaining > 0) && (
        <Card title="Coins by expiry date (used oldest first)" icon="hourglass">
          <Paged items={data.lots.filter((l) => l.remaining > 0)} resetKey={customer.id} noun="batches">
            {(rows) => (
              <ul className="ad-rw-list">
                {rows.map((l) => (
                  <li key={l.id}>
                    <span>
                      {num(l.remaining)} of {num(l.earned)} ({LEDGER_LABEL[l.sourceType]}, {fmtDate(l.earnedAt)})
                    </span>
                    <span>expires {fmtDate(l.expiresAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Paged>
        </Card>
      )}

      <AdjustModal open={modal === 'adjust'} member={m} onClose={() => setModal(null)} onDone={done} />
      <RedeemModal open={modal === 'redeem'} member={m} rewards={data.rewards} onClose={() => setModal(null)} onDone={done} />
      <ConsentModal open={modal === 'consent'} member={m} onClose={() => setModal(null)} onDone={done} />
      <ReferrerModal open={modal === 'referrer'} member={m} onClose={() => setModal(null)} onDone={done} />
      <ReverseModal entry={reversing} onClose={() => setReversing(null)} onDone={done} />
    </div>
  );
}

export default function RewardsCustomers() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const { page, pageSize, setPage, setPageSize } = usePageState(dq.trim());
  const list = useApi(() => api.customers.list({ q: dq.trim(), page, pageSize, sort: 'recent' }), [dq, page, pageSize]);
  useClampPage(list.data?.total, page, pageSize, setPage);
  // coin balances for the customers on this page only
  const pageIds = (list.data?.items || []).map((c) => c.id).join(',');
  const coins = useApi(() => (pageIds ? loyaltyApi.members.balances(pageIds.split(',')) : Promise.resolve({} as Record<string, number>)), [pageIds]);
  const selectedId = params.get('id');
  // keep the open customer while paging or searching away from their row
  const [chosen, setChosen] = useState<{ id: string; name: string; phone: string } | null>(null);
  const onPage: { id: string; name: string; phone: string } | null = (list.data?.items as CustomerRow[] | undefined)?.find((c) => c.id === selectedId) || null;
  const known = onPage || (chosen?.id === selectedId ? chosen : null);
  const fetched = useApi(() => (selectedId && !known ? api.customers.get(selectedId).then((c) => ({ id: selectedId, name: c.name, phone: c.phone })) : Promise.resolve(null)), [selectedId, !!known]);
  const current = known || (fetched.data?.id === selectedId ? fetched.data : null);

  return (
    <div className="ad-page">
      <RewardsHeader title="Customer Coins" sub="Search a customer by name or mobile number to see their coins, full history, rewards and WhatsApp consent." />
      <div className="ad-rw-split">
        <Card pad={false} title="Customers" icon="users" actions={<SearchInput value={q} onChange={setQ} placeholder="Name or mobile" />}>
          <ErrorNote error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? (
            <Loading rows={6} />
          ) : !list.data?.items.length ? (
            <Empty icon="users" title="No customers found" />
          ) : (
            <div className={`ad-table-wrap${list.loading ? ' is-loading' : ''}`} aria-busy={list.loading}>
              <table className="ad-table ad-table--tight">
                <tbody>
                  {(list.data.items as CustomerRow[]).map((c) => (
                    <tr key={c.id} className={`ad-row--link ${c.id === selectedId ? 'is-active' : ''}`} onClick={() => (setChosen({ id: c.id, name: c.name, phone: c.phone }), setParams({ id: c.id }))}>
                      <td>
                        <span className="ad-person">
                          <Avatar name={c.name} size={30} />
                          <span>
                            <strong>{c.name}</strong>
                            <div className="ad-muted">{c.phone}</div>
                          </span>
                        </span>
                      </td>
                      <td className="ad-rw-coins">{coins.data && c.id in coins.data ? num(coins.data[c.id]) : <span className="ad-muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.data && <Pagination page={list.data.page} pageSize={pageSize} total={list.data.total} onPage={setPage} onPageSize={setPageSize} busy={list.loading} noun="customers" />}
        </Card>
        <div>{current ? <MemberDetail key={current.id} customer={current} onChanged={coins.reload} /> : <Empty icon="user" title="Choose a customer" text="Their coin balance and history appear here." />}</div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import AIcon from '../../components/AIcon.tsx';
import { Card, ErrorNote, Field, Loading } from '../../components/ui.tsx';
import type { FieldErrors } from '../../api/index.ts';
import { loyaltyApi } from '../../api/loyalty.ts';
import { useAction, useApi } from '../../hooks.ts';
import { fmtDateTime } from '../../lib/format.ts';
import { NOTIFICATION_LABEL, NOTIFICATION_TYPES, TEMPLATE_PARAMS, type LoyaltySettings, type Tier } from '../../lib/loyalty.ts';
import { RewardsHeader } from './shared.tsx';

export default function ProgramSettings() {
  const { data, error, loading, reload } = useApi(async () => {
    const [settings, status] = await Promise.all([loyaltyApi.settings.get(), loyaltyApi.status().catch(() => null)]);
    return { settings, status };
  }, []);
  const [f, setF] = useState<LoyaltySettings | null>(null);
  const [reminders, setReminders] = useState('');
  const [ok, setOk] = useState(false);
  const save = useAction();
  useEffect(() => {
    if (data) {
      setF(structuredClone(data.settings));
      setReminders(data.settings.reminderDays.join(', '));
    }
  }, [data]);
  if (loading && !data) return <div className="ad-page"><RewardsHeader title="Programme Settings" /><Loading rows={6} /></div>;
  if (!f || !data) return <div className="ad-page"><RewardsHeader title="Programme Settings" /><ErrorNote error={error} onRetry={reload} /></div>;
  const fe: FieldErrors = save.error?.fields || {};
  const set = <K extends keyof LoyaltySettings>(k: K, v: LoyaltySettings[K]) => (setOk(false), setF({ ...f, [k]: v }));
  const setTier = (i: number, patch: Partial<Tier>) => set('tiers', f.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const waReady = !!data.status?.whatsappConfigured;
  const submit = async () => {
    const reminderDays = reminders.split(/[,\s]+/).filter(Boolean).map(Number);
    const { serviceCoins: _ignored, updatedAt: _u, updatedBy: _b, ...rest } = f;
    if (await save.run(() => loyaltyApi.settings.save({ ...rest, reminderDays }))) {
      setOk(true);
      reload();
    }
  };
  return (
    <div className="ad-page">
      <RewardsHeader
        title="Programme Settings"
        sub="Expiry, holds, referral bonus, membership levels and WhatsApp messages. Changes apply from now on; coins and redemptions already recorded keep their values."
        actions={
          <button type="button" className="ad-btn ad-btn--primary" onClick={submit} disabled={save.busy}>
            {save.busy ? 'Saving…' : 'Save settings'}
          </button>
        }
      />
      {save.error && <p className="ad-alert ad-alert--error">{save.error.message}</p>}
      {ok && <p className="ad-alert ad-alert--ok">Saved. The change is recorded in the audit log.</p>}
      <div className="ad-grid ad-grid--2">
        <Card title="Coins" icon="sparkle">
          <div className="ad-form-grid">
            <Field label="Coins expire after (months)" error={fe.expiryMonths} hint="For coins earned from now on.">
              {(p) => <input {...p} className="ad-input" type="number" min={1} max={120} value={f.expiryMonths} onChange={(e) => set('expiryMonths', Number(e.target.value))} />}
            </Field>
            <Field label="Expiry reminders (days before)" error={fe.reminderDays} hint="e.g. 30, 7">
              {(p) => <input {...p} className="ad-input" value={reminders} onChange={(e) => (setOk(false), setReminders(e.target.value))} />}
            </Field>
            <Field label="Hold a reserved reward for (days)" error={fe.holdDays} hint="Unused holds expire and the coins go back.">
              {(p) => <input {...p} className="ad-input" type="number" min={1} max={365} value={f.holdDays} onChange={(e) => set('holdDays', Number(e.target.value))} />}
            </Field>
            <label className="ad-switch-row ad-span-2">
              <input type="checkbox" className="ad-switch" checked={f.notifyEveryCredit} onChange={(e) => set('notifyEveryCredit', e.target.checked)} />
              <span>Message the customer after every credit (otherwise only when a new reward is unlocked)</span>
            </label>
          </div>
        </Card>
        <Card title="Referral bonus" icon="userPlus">
          <div className="ad-form-grid">
            <label className="ad-switch-row ad-span-2">
              <input type="checkbox" className="ad-switch" checked={f.referralEnabled} onChange={(e) => set('referralEnabled', e.target.checked)} />
              <span>Referral rewards on</span>
            </label>
            <Field label="Bonus coins for the referrer" error={fe.referralBonus} hint="Credited once, after the new customer’s first paid service.">
              {(p) => <input {...p} className="ad-input" type="number" min={0} value={f.referralBonus} onChange={(e) => set('referralBonus', Number(e.target.value))} />}
            </Field>
          </div>
        </Card>
      </div>

      <Card
        title="Membership levels"
        icon="heart"
        className="ad-mt"
        actions={
          <button
            type="button"
            className="ad-btn ad-btn--soft ad-btn--sm"
            disabled={f.tiers.length >= 8}
            onClick={() => set('tiers', [...f.tiers, { id: `level-${Date.now().toString(36)}`, name: '', minCoins: (f.tiers[f.tiers.length - 1]?.minCoins || 0) + 1000, benefits: '' }])}
          >
            <AIcon name="plus" size={14} /> Add level
          </button>
        }
      >
        <p className="ad-muted">Based on lifetime coins earned from paid services. Spending or expiry never lowers a customer’s level.</p>
        {fe.tiers && <p className="ad-alert ad-alert--error">{fe.tiers}</p>}
        <div className="ad-table-wrap">
          <table className="ad-table ad-table--tight">
            <thead>
              <tr>
                <th>Level</th>
                <th>From (coins)</th>
                <th>Benefits</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {f.tiers.map((t, i) => (
                <tr key={t.id}>
                  <td>
                    <input className="ad-input ad-input--sm" aria-label="Level name" value={t.name} maxLength={40} onChange={(e) => setTier(i, { name: e.target.value })} />
                  </td>
                  <td>
                    <input className="ad-input ad-input--sm ad-rw-input" aria-label="From coins" type="number" min={0} value={t.minCoins} onChange={(e) => setTier(i, { minCoins: Number(e.target.value) })} />
                  </td>
                  <td>
                    <input className="ad-input ad-input--sm" aria-label="Benefits" value={t.benefits} maxLength={300} onChange={(e) => setTier(i, { benefits: e.target.value })} />
                  </td>
                  <td>
                    {f.tiers.length > 1 && (
                      <button type="button" className="ad-icon-btn ad-icon-btn--danger" aria-label={`Remove ${t.name}`} onClick={() => set('tiers', f.tiers.filter((_, j) => j !== i))}>
                        <AIcon name="trash" size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="WhatsApp messages (official WhatsApp Cloud API)" icon="phone" className="ad-mt">
        {!waReady && (
          <p className="ad-alert ad-alert--info">
            WhatsApp is not connected on the Worker yet (WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID secrets). You can prepare the templates now; nothing is sent until it is connected and switched on.
          </p>
        )}
        <label className="ad-switch-row">
          <input type="checkbox" className="ad-switch" checked={f.whatsapp.enabled} disabled={!waReady && !f.whatsapp.enabled} onChange={(e) => set('whatsapp', { ...f.whatsapp, enabled: e.target.checked })} />
          <span>
            <strong>Send rewards messages</strong> — only to customers who opted in, using your approved templates.
          </span>
        </label>
        <Field label="How to redeem (sent in reward-unlocked messages)" className="ad-mt">
          {(p) => <input {...p} className="ad-input" maxLength={300} value={f.whatsapp.redeemInstructions} onChange={(e) => set('whatsapp', { ...f.whatsapp, redeemInstructions: e.target.value })} />}
        </Field>
        <p className="ad-muted ad-mt">Template names exactly as approved in Meta WhatsApp Manager. Each template’s body must have these variables, in order:</p>
        <div className="ad-table-wrap">
          <table className="ad-table ad-table--tight">
            <thead>
              <tr>
                <th>Message</th>
                <th>Template name</th>
                <th>Language</th>
                <th>Body variables</th>
              </tr>
            </thead>
            <tbody>
              {NOTIFICATION_TYPES.map((type) => {
                const t = f.whatsapp.templates[type];
                const upd = (patch: Partial<typeof t>) => set('whatsapp', { ...f.whatsapp, templates: { ...f.whatsapp.templates, [type]: { ...t, ...patch } } });
                return (
                  <tr key={type}>
                    <td>{NOTIFICATION_LABEL[type]}</td>
                    <td>
                      <input className="ad-input ad-input--sm" aria-label={`${NOTIFICATION_LABEL[type]} template`} placeholder="e.g. eden_reward_unlocked" value={t.name} onChange={(e) => upd({ name: e.target.value.trim().toLowerCase() })} />
                      {fe[type] && <div className="ad-field-error">{fe[type]}</div>}
                    </td>
                    <td>
                      <input className="ad-input ad-input--sm ad-rw-input" aria-label="Language" value={t.language} onChange={(e) => upd({ language: e.target.value.trim() })} />
                    </td>
                    <td className="ad-muted ad-rw-wrap">{TEMPLATE_PARAMS[type].map((p, i) => `{{${i + 1}}} ${p}`).join(' · ')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="ad-muted ad-mt">
          Customers can also message your WhatsApp number: <strong>BALANCE</strong> for their coins and rewards, a reward <strong>code</strong> to request it, <strong>STOP</strong>/<strong>START</strong> for messages. Unknown numbers get no account details.
        </p>
      </Card>
      {data.settings.updatedAt && <p className="ad-muted ad-mt">Last changed {fmtDateTime(data.settings.updatedAt)}.</p>}
    </div>
  );
}

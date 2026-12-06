/* Settings → WhatsApp Messages: the wording of the four click-to-chat messages. */
import { useEffect, useState } from 'react';
import { Card, Field } from './ui.tsx';
import { notificationsApi } from '../api/notifications.ts';
import { asApiError, useApi } from '../hooks.ts';
import { DEFAULT_WA_TEMPLATES, WA_TEMPLATE_MAX, WA_TYPES, WA_TYPE_LABEL, WA_VARS, unknownPlaceholders, type WaType } from '../lib/whatsappLink.ts';

export default function WhatsAppTemplates() {
  const saved = useApi(() => notificationsApi.templates.get(), []);
  const [type, setType] = useState<WaType>('INVOICE');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (saved.data) setBody(saved.data[type]);
    setMsg(null);
  }, [saved.data, type]);

  const unknown = unknownPlaceholders(type, body);
  const save = async (text: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await notificationsApi.templates.save(type, text);
      await saved.reload();
      setMsg({ ok: true, text: 'Message saved.' });
    } catch (e) {
      setMsg({ ok: false, text: asApiError(e).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="WhatsApp Messages" icon="phone">
      <p className="ad-muted">
        Used by “Send WhatsApp” on invoices, customers and appointments. You check each message, then press Send in WhatsApp yourself. A line whose placeholder has no value (for example no invoice link) is left out.
      </p>
      {saved.error && <p className="ad-alert ad-alert--error ad-mt-s">{saved.error.message}</p>}
      <Field label="Message" className="ad-mt">
        {(p) => (
          <select {...p} className="ad-select" value={type} onChange={(e) => setType(e.target.value as WaType)}>
            {WA_TYPES.map((t) => (
              <option key={t} value={t}>
                {WA_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Wording" className="ad-mt-s" hint={`Placeholders: ${WA_VARS[type].map((v) => `{{${v}}}`).join(' ')}`} error={unknown.length ? `Unknown placeholder: ${unknown.map((v) => `{{${v}}}`).join(', ')}` : undefined}>
        {(p) => <textarea {...p} className="ad-textarea" rows={12} value={body} onChange={(e) => setBody(e.target.value)} maxLength={WA_TEMPLATE_MAX} disabled={!saved.data} />}
      </Field>
      {msg && <p className={`ad-alert ${msg.ok ? 'ad-alert--ok' : 'ad-alert--error'} ad-mt-s`}>{msg.text}</p>}
      <div className="ad-row-actions ad-mt-s">
        <button type="button" className="ad-btn ad-btn--primary ad-btn--sm" disabled={busy || !saved.data || !body.trim() || body === saved.data?.[type]} onClick={() => save(body)}>
          {busy ? 'Saving…' : 'Save Message'}
        </button>
        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" disabled={busy || body === DEFAULT_WA_TEMPLATES[type]} onClick={() => setBody(DEFAULT_WA_TEMPLATES[type])}>
          Use default wording
        </button>
      </div>
    </Card>
  );
}

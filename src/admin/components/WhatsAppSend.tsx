/* =====================================================================
   SEND WHATSAPP — two clicks, the admin stays in control.
   ---------------------------------------------------------------------
   Click 1 "Send WhatsApp": a preview with the customer, their WhatsApp
   number, the message type and the full message (editable).
   Click 2 "Open WhatsApp": opens wa.me with the message pre-filled. The
   admin presses Send in WhatsApp. We record only "WhatsApp opened"; we
   can never know whether the message was actually sent.
   ===================================================================== */
import { useEffect, useState } from 'react';
import AIcon from './AIcon.tsx';
import { Field, Modal } from './ui.tsx';
import { notificationsApi, type RelatedType } from '../api/notifications.ts';
import { asApiError } from '../hooks.ts';
import { WA_MESSAGE_MAX, WA_TYPE_LABEL, renderTemplate, waPhone, waUrl, type WaType, type WaVars } from '../lib/whatsappLink.ts';

export interface WhatsAppSendProps {
  customer: { id: string | null; name: string; phone: string };
  /** Message types offered here; the first is preselected. */
  types: WaType[];
  relatedType: RelatedType;
  relatedId: string;
  /** Overrides the logged record for a message type (e.g. an appointment confirmation sent from a customer page). */
  relatedFor?: (type: WaType) => { relatedType: RelatedType; relatedId: string } | null;
  /** Values for the placeholders; may be async (e.g. creating a private invoice link). */
  vars: (type: WaType) => WaVars | Promise<WaVars>;
  /** Shown under the message, e.g. "A private invoice link valid for 30 days is included." */
  note?: (type: WaType) => string | null;
  label?: string;
  className?: string;
  /** Called after WhatsApp was opened (and the log attempt finished). */
  onOpened?: () => void;
}

export default function WhatsAppSend({ customer, types, relatedType, relatedId, relatedFor, vars, note, label = 'Send WhatsApp', className = 'ad-qa', onOpened }: WhatsAppSendProps) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<WaType>(types[0]);
  const [message, setMessage] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [opened, setOpened] = useState<null | { logged: boolean; logError?: string }>(null);
  const phone = waPhone(customer.phone);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setPreparing(true);
    setPrepError(null);
    setOpened(null);
    (async () => {
      let values: WaVars = {};
      try {
        values = await vars(type);
      } catch (e) {
        if (live) setPrepError(asApiError(e).message);
      }
      let templates;
      try {
        templates = await notificationsApi.templates.get();
      } catch (e) {
        if (live) setPrepError(asApiError(e).message);
        return;
      }
      if (live) setMessage(renderTemplate(templates[type], values));
    })().finally(() => live && setPreparing(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, type]);

  const tooLong = message.length > WA_MESSAGE_MAX;
  const href = phone && message && !tooLong ? waUrl(phone, message) : undefined;

  const logOpen = () => {
    // the link itself opens WhatsApp (no popup blocker); the log is written alongside
    notificationsApi
      .log({ customerId: customer.id, phone: phone!, type, ...(relatedFor?.(type) ?? { relatedType, relatedId }), message })
      .then((r) => setOpened({ logged: !!r }))
      .catch((e) => setOpened({ logged: false, logError: asApiError(e).message }))
      .finally(() => onOpened?.());
  };

  return (
    <>
      <button type="button" className={className} onClick={() => (setType(types[0]), setOpen(true))}>
        <AIcon name="phone" size={className === 'ad-qa' ? 20 : 16} /> {label}
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Send WhatsApp"
        footer={
          <>
            <button type="button" className="ad-btn ad-btn--ghost" onClick={() => setOpen(false)}>
              {opened ? 'Done' : 'Cancel'}
            </button>
            {href ? (
              <a className="ad-btn ad-btn--primary" href={href} target="_blank" rel="noopener noreferrer" onClick={logOpen} aria-disabled={preparing}>
                <AIcon name="phone" size={18} /> Open WhatsApp
              </a>
            ) : (
              <button type="button" className="ad-btn ad-btn--primary" disabled>
                <AIcon name="phone" size={18} /> Open WhatsApp
              </button>
            )}
          </>
        }
      >
        <div className="ad-form-grid">
          <dl className="ad-kv ad-span-2">
            <div>
              <dt>Customer</dt>
              <dd>{customer.name || '—'}</dd>
            </div>
            <div>
              <dt>WhatsApp number</dt>
              <dd>{phone ? `+${phone}` : <span className="ad-rw-neg">No valid mobile number ({customer.phone || 'empty'})</span>}</dd>
            </div>
            {types.length === 1 && (
              <div>
                <dt>Message type</dt>
                <dd>{WA_TYPE_LABEL[type]}</dd>
              </div>
            )}
          </dl>
          {types.length > 1 && (
            <Field label="Message type" className="ad-span-2">
              {(p) => (
                <select {...p} className="ad-select" value={type} onChange={(e) => setType(e.target.value as WaType)}>
                  {types.map((t) => (
                    <option key={t} value={t}>
                      {WA_TYPE_LABEL[t]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {prepError && <p className="ad-alert ad-alert--info ad-span-2">{prepError}</p>}
          <Field label="Message" className="ad-span-2" hint={tooLong ? `Too long for WhatsApp (${message.length}/${WA_MESSAGE_MAX}).` : 'You can change the wording for this customer before opening WhatsApp.'} error={tooLong ? 'Shorten the message.' : undefined}>
            {(p) => <textarea {...p} className="ad-textarea" rows={12} value={preparing ? 'Preparing message…' : message} onChange={(e) => setMessage(e.target.value)} disabled={preparing} />}
          </Field>
          {note?.(type) && <p className="ad-muted ad-span-2">{note(type)}</p>}
          {opened ? (
            <p className="ad-alert ad-alert--ok ad-span-2">
              WhatsApp was opened with this message. Press Send in WhatsApp — this is not confirmed as sent.
              {opened.logError ? ` (Not recorded in the history: ${opened.logError})` : ''}
            </p>
          ) : (
            <p className="ad-muted ad-span-2">“Open WhatsApp” opens WhatsApp Web or the app with this message ready. Nothing is sent until you press Send there.</p>
          )}
        </div>
      </Modal>
    </>
  );
}

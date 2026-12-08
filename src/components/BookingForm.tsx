import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { BUSINESS, hasEmail, hasWhatsApp } from '../config/business.ts';
import { BOOKING_SERVICES } from '../data/content.ts';
import { SERVICE_PAGES, MAKEUP_PAGE } from '../data/services.ts';
import { ACADEMY } from '../data/academy.ts';
import type { ServicePageContent } from '../types/content.ts';
import { checkEmail, checkName, checkPhone, enquiryChannel, type EnquiryChannel, nowHHMM, prettyDate, prettyTime, sendEnquiry, todayISO } from '../utils/enquiry.ts';
import { BookingError, bookingsEnabled, newBookingRequestId, submitWebsiteBooking } from '../lib/publicBooking.ts';
import { phoneKey } from '../lib/phoneKey.ts';
import Field, { ariaFor, type FormErrors } from './forms/Field.tsx';
import EnquiryResult from './forms/EnquiryResult.tsx';
import Icon from './ui/Icon.tsx';
import type { PublishedService } from '../lib/publicServices.ts';
import { formatDuration, isServiceId, priceLabel } from '../lib/serviceMenu.ts';

/* Treatment options for each service, taken from the service pages. */
const titles = (page: ServicePageContent) => page.offerings.items.map((i) => i.title);
export const TREATMENTS: Record<string, string[]> = {
  Hair: titles(SERVICE_PAGES.hair),
  Skin: titles(SERVICE_PAGES.skin),
  Nails: titles(SERVICE_PAGES.nails),
  Lashes: titles(SERVICE_PAGES.lashes),
  Makeup: MAKEUP_PAGE.occasion.points,
  'Bridal makeup': MAKEUP_PAGE.bridal.points,
  'Academy enquiry': ACADEMY.interests.filter((i) => i !== 'Not sure yet'),
};

interface BookingFields {
  name: string;
  phone: string;
  email: string;
  service: string;
  treatment: string;
  date: string;
  time: string;
  message: string;
}
type BookingKey = keyof BookingFields;

const EMPTY: BookingFields = { name: '', phone: '', email: '', service: '', treatment: '', date: '', time: '', message: '' };
const ORDER: BookingKey[] = ['name', 'phone', 'email', 'service', 'date', 'time'];
const hasContact = () => hasWhatsApp() || hasEmail();
const SUBJECT = `Appointment enquiry — ${BUSINESS.name}`;

function validate(f: BookingFields, online: boolean): FormErrors<BookingKey> {
  const phoneError = f.phone.trim().length > 20 ? 'Please enter a shorter phone number (20 characters at most).' : checkPhone(f.phone);
  const e: FormErrors<BookingKey> = {
    name: f.name.trim().length > 80 ? 'Please keep your name under 80 characters.' : checkName(f.name),
    // online bookings are matched to a customer by mobile number, so it must be a clear mobile number
    phone: phoneError || (online && !phoneKey(f.phone) ? 'Please enter a valid mobile number (10 digits, or with your country code).' : undefined),
    email: f.email.trim().length > 120 ? 'Please keep the email under 120 characters.' : checkEmail(f.email),
    service: f.service ? undefined : 'Please choose a service.',
  };
  if (!f.date) e.date = 'Please choose a preferred date.';
  else if (f.date < todayISO()) e.date = 'Please choose today or a later date.';
  if (!f.time) e.time = 'Please choose a preferred time.';
  else if (f.date === todayISO() && f.time <= nowHHMM()) e.time = 'That time has already passed today — please choose a later time.';
  return e;
}

function buildMessage(f: BookingFields, picked: PublishedService | null): string {
  const listed = picked && f.treatment === picked.name ? [picked.price ? priceLabel(picked.price, picked.priceFrom) : '', formatDuration(picked.durationMin)].filter(Boolean).join(' · ') : '';
  return [
    `Hello ${BUSINESS.name}, I'd like to request an appointment.`,
    '',
    `Name: ${f.name.trim() || '—'}`,
    `Phone: ${f.phone.trim() || '—'}`,
    ...(f.email.trim() ? [`Email: ${f.email.trim()}`] : []),
    `Service: ${f.service || '—'}${f.treatment ? ` — ${f.treatment}` : ''}`,
    ...(listed ? [`As listed on the website: ${listed}`] : []),
    `Preferred date: ${prettyDate(f.date) || '—'}`,
    `Preferred time: ${prettyTime(f.time) || '—'}`,
    ...(f.message.trim() ? [`Message: ${f.message.trim()}`] : []),
    '',
    'Please let me know if this slot is available. Thank you!',
  ].join('\n');
}

/** Appointment enquiry form. `initialService`/`initialTreatment` come from the URL. */
export default function BookingForm({ initialService = '', initialTreatment = '', initialItem = '' }: { initialService?: string; initialTreatment?: string; initialItem?: string }) {
  const service = BOOKING_SERVICES.includes(initialService) ? initialService : '';
  const treatment = service && TREATMENTS[service]?.includes(initialTreatment) ? initialTreatment : '';
  const itemId = service && isServiceId(initialItem) ? initialItem : '';
  const [form, setForm] = useState<BookingFields>({ ...EMPTY, service, treatment });
  const [errors, setErrors] = useState<FormErrors<BookingKey>>({});
  const [sent, setSent] = useState<{ channel: EnquiryChannel; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [booked, setBooked] = useState<{ name: string; when: string } | null>(null);
  // With Firebase connected the request is saved straight to the studio's appointments (no message to send).
  const direct = bookingsEnabled();
  const submitting = useRef(false); // blocks a second submit (Enter key / double tap) while one is saving
  // one id per booking: a retry after a network error reuses it, so the booking is saved only once
  const requestId = useRef(newBookingRequestId());
  // The treatment chosen in the home page menu: name, price and duration as published in the admin.
  const [picked, setPicked] = useState<{ status: 'none' | 'loading' | 'missing' } | { status: 'ok'; svc: PublishedService }>({ status: itemId ? 'loading' : 'none' });
  const formRef = useRef<HTMLFormElement>(null);
  const pickedSvc = picked.status === 'ok' ? picked.svc : null;
  const message = useMemo(() => buildMessage(form, pickedSvc), [form, pickedSvc]);
  const options = [...new Set([...(TREATMENTS[form.service] || []), ...(pickedSvc && form.service === service ? [pickedSvc.name] : [])])];

  useEffect(() => {
    if (!itemId) return;
    let live = true;
    import('../lib/publicServices.ts')
      .then((m) => m.listPublishedServices())
      .then((list) => {
        if (!live) return;
        const svc = list.find((s) => s.id === itemId);
        if (!svc) return setPicked({ status: 'missing' });
        setPicked({ status: 'ok', svc });
        setForm((f) => (f.service === service && !f.treatment ? { ...f, treatment: svc.name } : f));
      })
      .catch(() => live && setPicked({ status: 'missing' }));
    return () => {
      live = false;
    };
  }, [itemId, service]);
  const channel = enquiryChannel();

  const set = (k: BookingKey) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v, ...(k === 'service' ? { treatment: '' } : null) }));
    if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    setSent(null);
    setSaveError('');
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting.current) return;
    const er = validate(form, direct);
    setErrors(er);
    const first = ORDER.find((k) => er[k]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`#bk-${first}`)?.focus();
      return;
    }
    if (!direct) {
      setSent({ channel: sendEnquiry(message, SUBJECT), msg: message });
      return;
    }
    submitting.current = true;
    setSaving(true);
    setSaveError('');
    try {
      await submitWebsiteBooking(
        {
          name: form.name.trim(),
          phone: form.phone.trim(),
          email: form.email.trim(),
          service: form.service,
          treatment: form.treatment,
          date: form.date,
          time: form.time,
          message: form.message,
        },
        requestId.current,
      );
      setBooked({ name: form.name.trim(), when: `${prettyDate(form.date)} at ${prettyTime(form.time)}` });
      setForm({ ...EMPTY });
      requestId.current = newBookingRequestId(); // the next booking is a new one
    } catch (err) {
      console.error('[booking] could not save', err);
      if (err instanceof BookingError) {
        const k = err.field as BookingKey | undefined;
        if (k && k in EMPTY) {
          setErrors((er) => ({ ...er, [k]: err.message }));
          formRef.current?.querySelector<HTMLElement>(`#bk-${k}`)?.focus();
        } else setSaveError(err.message);
        return;
      }
      setSaveError(`Sorry, we couldn't send your request just now. Please try again in a moment${hasContact() ? ' or contact the studio directly' : ''}.`);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const aria = (k: BookingKey) => ariaFor(errors, 'bk', k);

  return (
    <div className={direct ? 'booking-grid booking-grid--solo' : 'booking-grid'}>
      <form className="bk-form" ref={formRef} onSubmit={onSubmit} noValidate aria-labelledby="bk-form-title">
        <h2 className="bk-form-title" id="bk-form-title">Your details</h2>
        <div className="field-row">
          <Field id="bk-name" label="Full name" error={errors.name}>
            <input id="bk-name" type="text" autoComplete="name" value={form.name} onChange={set('name')} {...aria('name')} />
          </Field>
          <Field id="bk-phone" label={direct ? 'Mobile number' : 'Phone number'} error={errors.phone}>
            <input id="bk-phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} {...aria('phone')} />
          </Field>
        </div>
        <Field id="bk-email" label="Email" optional error={errors.email}>
          <input id="bk-email" type="email" inputMode="email" autoComplete="email" maxLength={120} value={form.email} onChange={set('email')} {...aria('email')} />
        </Field>
        {picked.status === 'loading' && <p className="bk-picked bk-picked--loading" role="status">Loading your selected treatment…</p>}
        {pickedSvc && form.treatment === pickedSvc.name && (
          <div className="bk-picked" role="status">
            <span className="mini-label">Selected treatment</span>
            <b className="bk-picked-name">{pickedSvc.name}</b>
            <span className="bk-picked-meta">
              {[pickedSvc.price ? priceLabel(pickedSvc.price, pickedSvc.priceFrom) : 'Price on consultation', formatDuration(pickedSvc.durationMin)].filter(Boolean).join(' · ')}
            </span>
          </div>
        )}
        {picked.status === 'missing' && (
          <p className="bk-picked bk-picked--missing" role="status">The treatment you chose is no longer listed online. Please pick a service below, or tell us in the message.</p>
        )}
        <div className="field-row">
          <Field id="bk-service" label="Service category" error={errors.service}>
            <div className="select">
              <select id="bk-service" value={form.service} onChange={set('service')} {...aria('service')}>
                <option value="">Select a service</option>
                {BOOKING_SERVICES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <Icon name="chevron" size={16} />
            </div>
          </Field>
          <Field id="bk-treatment" label="Treatment" optional>
            <div className="select">
              <select id="bk-treatment" value={form.treatment} onChange={set('treatment')} disabled={!options.length}>
                <option value="">{options.length ? 'Not sure — please advise' : 'Choose a service first'}</option>
                {options.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <Icon name="chevron" size={16} />
            </div>
          </Field>
        </div>
        <div className="field-row">
          <Field id="bk-date" label="Preferred date" error={errors.date}>
            <input id="bk-date" type="date" min={todayISO()} value={form.date} onChange={set('date')} {...aria('date')} />
          </Field>
          <Field id="bk-time" label="Preferred time" error={errors.time}>
            <input id="bk-time" type="time" value={form.time} onChange={set('time')} {...aria('time')} />
          </Field>
        </div>
        <Field id="bk-message" label="Additional message" optional>
          <textarea id="bk-message" rows={4} value={form.message} onChange={set('message')} placeholder="Anything we should know — hair length, skin concerns, the occasion…" />
        </Field>

        <div className="bk-submit">
          <button className="btn btn--gold" type="submit" disabled={saving}>
            <Icon name={direct ? 'arrow' : channel === 'whatsapp' ? 'whatsapp' : 'arrow'} size={20} />
            {direct
              ? saving ? 'Sending…' : 'Request Appointment'
              : channel === 'whatsapp' ? 'Send Enquiry on WhatsApp' : channel === 'email' ? 'Send Enquiry by Email' : 'Prepare My Enquiry'}
          </button>
          <p className="fine">This is a request, not a confirmed booking. The studio will reply to confirm your appointment.</p>
        </div>

        {saveError && <p className="bk-error" role="alert">{saveError}</p>}
        {booked && (
          <div className="bk-sent" role="status">
            <p className="mini-label">Request received</p>
            <p className="fine">Thank you{booked.name ? `, ${booked.name}` : ''}! We&rsquo;ve received your request for {booked.when}. The studio will contact you to confirm your appointment.</p>
          </div>
        )}
        {!direct && sent && <EnquiryResult channel={sent.channel} message={sent.msg} subject={SUBJECT} />}
      </form>

      {!direct && (
        <aside className="preview" aria-label="Message preview">
          <p className="mini-label">Your message preview</p>
          <pre>{message}</pre>
        </aside>
      )}
    </div>
  );
}

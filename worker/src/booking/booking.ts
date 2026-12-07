/* =====================================================================
   WEBSITE BOOKINGS — find or create the customer, save the appointment.
   ---------------------------------------------------------------------
   POST /booking (public, site origins only; see routes in index.ts).
   Runs as the Booking Bot (bookingBots/{uid}); firestore.rules let it
   only get customerPhones/{key}, create a brand-new customer for a
   number without one, and create a linked website appointment.

   One customer per mobile number: customerPhones/{phoneKey} (the
   normalised number, src/lib/phoneKey.ts) points at the customer.
     • entry exists  → reuse that customer; nothing about it is changed
     • no entry      → create customer + entry + appointment in ONE
                       atomic commit, the entry with "must not exist"
   Two bookings for the same new number at the same moment: only one
   commit can create the entry; the other fails, re-reads, and links
   the customer that won. The visitor never sends a customer id.

   Each submit carries a requestId; the appointment id is derived from
   it and created with "must not exist", so a retried request (double
   tap, network retry) never makes a second appointment.
   ===================================================================== */
import { formatPhoneKey, phoneKey } from '../../../src/lib/phoneKey.ts';
import { FirestoreError, type FirestoreRest, type WriteOp } from '../firestore/rest.js';
import { HttpError } from '../http.js';

export interface BookingInput {
  requestId: string;
  name: string;
  phone: string;
  email: string;
  service: string;
  treatment: string;
  date: string;
  time: string;
  message: string;
}

export interface BookingDeps {
  fs: FirestoreRest;
  /** The Booking Bot's ID token. */
  bot: () => Promise<string>;
  /** ISO time (tests pass a fixed clock). */
  now?: () => string;
  /** A new document id (tests pass a predictable one). */
  newId?: () => string;
}

export interface BookingResult {
  ok: true;
  appointmentId: string;
  /** For the Worker's own logs/tests only: never sent to the visitor (it would reveal who is a customer). */
  linked: 'existing' | 'new';
  duplicate: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REQUEST_ID_RE = /^[A-Za-z0-9-]{16,64}$/;
const MAX_ATTEMPTS = 6;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const bad = (message: string, field?: string): never => {
  throw new HttpError(400, field ? `invalid-${field}` : 'invalid-argument', message);
};
/** India's calendar day for an instant (the studio's day). */
const istDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

/** Checks the visitor's input on the server (the browser's checks are only a convenience). */
export function parseBooking(body: Record<string, unknown>, nowIso: string): BookingInput & { phoneKey: string } {
  const requestId = typeof body.requestId === 'string' && REQUEST_ID_RE.test(body.requestId) ? body.requestId : bad('Please refresh the page and try again.');
  const name = str(body.name, 200);
  if (name.length < 2 || name.length > 80) bad('Please enter your name (2–80 characters).', 'name');
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const key = phone.length <= 25 ? phoneKey(phone) : null;
  if (!key) bad('Please enter a valid mobile number.', 'phone');
  const email = str(body.email, 200);
  if (email && (email.length > 120 || !EMAIL_RE.test(email))) bad('Please enter a valid email address or leave it empty.', 'email');
  const service = str(body.service, 100);
  if (!service || service.length > 60) bad('Please choose a service.', 'service');
  const treatment = str(body.treatment, 300);
  if (treatment.length > 200) bad('Please choose a treatment from the list.', 'treatment');
  const date = typeof body.date === 'string' && DATE_RE.test(body.date) && !Number.isNaN(Date.parse(`${body.date}T00:00:00Z`)) ? body.date : bad('Please choose a preferred date.', 'date');
  const today = istDay(nowIso);
  if (date < today) bad('Please choose today or a later date.', 'date');
  if (date > addDays(today, 366)) bad('Please choose a date within the next year.', 'date');
  const time = typeof body.time === 'string' && TIME_RE.test(body.time) ? body.time : bad('Please choose a preferred time.', 'time');
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
  return { requestId, name, phone, email, service, treatment, date, time, message, phoneKey: key! };
}

const randomId = () => {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (b) => abc[b % abc.length]).join('');
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const appointmentIdFor = (requestId: string) => `web_${requestId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 48)}`;

/** Saves one website booking (see the comment at the top). */
export async function saveBooking(d: BookingDeps, input: BookingInput & { phoneKey: string }): Promise<BookingResult> {
  const token = await d.bot();
  const now = d.now?.() ?? new Date().toISOString();
  const apptId = appointmentIdFor(input.requestId);
  const apptPath = `appointments/${apptId}`;
  const indexPath = `customerPhones/${input.phoneKey}`;

  for (let attempt = 0; ; attempt += 1) {
    const got = await d.fs.batchGet([indexPath, apptPath], token);
    const existingAppt = got.get(apptPath);
    if (existingAppt) {
      // this request was already saved (a retry): report the same booking, save nothing new
      const linked = (existingAppt.data.request as { linked?: string } | undefined)?.linked === 'new' ? 'new' : 'existing';
      return { ok: true, appointmentId: apptId, linked, duplicate: true };
    }
    const index = got.get(indexPath);
    const linked: 'existing' | 'new' = index ? 'existing' : 'new';
    const customerId = index ? String(index.data.customerId || '') : (d.newId?.() ?? randomId());
    if (!customerId) throw new HttpError(500, 'internal', 'Something went wrong. Please try again.');

    const writes: WriteOp[] = [];
    if (index) {
      // the number already belongs to a customer: link it, and make sure the entry is unchanged at commit
      writes.push({ path: indexPath, verify: true, ...(index.updateTime ? { updateTime: index.updateTime } : { mustExist: true }) });
    } else {
      writes.push(
        {
          path: `customers/${customerId}`,
          mustNotExist: true,
          data: {
            name: input.name,
            phone: formatPhoneKey(input.phoneKey),
            email: input.email,
            area: '',
            notes: '',
            status: 'active',
            createdAt: istDay(now),
            phoneKey: input.phoneKey,
            source: 'website',
          },
        },
        // the lock: only one customer can ever create this number's entry
        { path: indexPath, mustNotExist: true, data: { customerId }, serverTime: ['createdAt'] },
      );
    }
    writes.push({
      path: apptPath,
      mustNotExist: true,
      data: {
        customerId,
        serviceIds: [],
        date: input.date,
        time: input.time,
        staff: '',
        status: 'upcoming',
        notes: input.message,
        invoiceId: null,
        createdAt: now,
        source: 'website',
        request: {
          name: input.name,
          phone: input.phone.slice(0, 20),
          service: input.service,
          treatment: input.treatment,
          ...(input.email ? { email: input.email } : {}),
          phoneKey: input.phoneKey,
          linked,
        },
      },
    });

    try {
      await d.fs.commit(writes, token);
      return { ok: true, appointmentId: apptId, linked, duplicate: false };
    } catch (e) {
      // Someone else created the entry (or this appointment) between our read and commit. Firestore checks
      // rules before preconditions, so that can also come back as PERMISSION_DENIED: re-read and decide again.
      const retry = e instanceof FirestoreError && (e.isPrecondition || e.isDenied || e.reason === 'ABORTED' || e.status === 409);
      if (!retry || attempt >= MAX_ATTEMPTS - 1) throw e;
      await sleep(30 + Math.floor(Math.random() * 90) * (attempt + 1));
    }
  }
}

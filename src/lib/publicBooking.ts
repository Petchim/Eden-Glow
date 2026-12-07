/* =====================================================================
   PUBLIC BOOKING — saves a visitor's appointment request to Firestore
   ---------------------------------------------------------------------
   Normal path (VITE_WORKER_URL set): POST to the Cloudflare Worker's
   /booking. The Worker finds the customer with this mobile number, or
   creates one, and saves the appointment linked to them (see
   worker/src/booking/booking.ts). The browser never sees customer data.

   Fallback while the Worker isn't set up: one Firestore Lite write of an
   UNLINKED booking (no customer); the owner links it in the admin.
   firestore.rules let a visitor ONLY create such a document. They can
   never read, change or delete appointments or customers.
   ===================================================================== */
import { getApp, getApps, initializeApp } from 'firebase/app';
import { addDoc, collection, connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore/lite';
import type { WebsiteBookingRequest } from '../types/models.ts';
import { appConfig, emulatorHost, firebaseConfigured, usingEmulators, workerUrl } from './firebaseConfig.ts';

export interface WebsiteBooking extends Omit<WebsiteBookingRequest, 'phoneKey' | 'linked'> {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24-hour */
  time: string;
  message: string;
}

let db: Firestore | null = null;
function lite(): Firestore {
  if (db) return db;
  const app = getApps().length ? getApp() : initializeApp(appConfig());
  db = getFirestore(app);
  if (usingEmulators) connectFirestoreEmulator(db, emulatorHost, 8080);
  return db;
}

/** Whether bookings can be saved online (the booking Worker, or at least Firebase, is configured). */
export const bookingsEnabled = (): boolean => !!workerUrl || firebaseConfigured();

/** A refusal the visitor can act on (e.g. "Please enter a valid mobile number."). */
export class BookingError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
    this.name = 'BookingError';
  }
}

/** A fresh id for one booking attempt; reuse it when retrying the same booking so it is saved once. */
export const newBookingRequestId = (): string => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

/** Saves the booking. Throws if it can't be saved, so the form can say so. */
export async function submitWebsiteBooking(b: WebsiteBooking, requestId: string): Promise<void> {
  if (workerUrl) {
    const res = await fetch(`${workerUrl}/booking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, ...b }),
    });
    if (res.ok) return;
    // 404: this Worker doesn't have /booking yet; 503: its Booking Bot isn't set up.
    // Either way nothing was saved, so save the unlinked booking instead (once).
    if (res.status === 404 || res.status === 503) return saveUnlinked(b);
    const err = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    const code = err?.error?.code || '';
    // input problems and the hourly limit come with a message meant for the visitor
    if ((res.status === 400 || res.status === 429) && err?.error?.message) throw new BookingError(err.error.message, code.startsWith('invalid-') ? code.slice(8) : undefined);
    throw new Error(`Booking failed (${res.status})`);
  }
  await saveUnlinked(b);
}

/** Fallback: an unlinked booking written straight to Firestore (the owner links the customer). */
async function saveUnlinked(b: WebsiteBooking): Promise<void> {
  await addDoc(collection(lite(), 'appointments'), {
    customerId: '',
    serviceIds: [],
    date: b.date,
    time: b.time,
    staff: '',
    status: 'upcoming',
    notes: b.message.trim().slice(0, 500),
    invoiceId: null,
    createdAt: new Date().toISOString(),
    source: 'website',
    request: { name: b.name.trim(), phone: b.phone.trim(), service: b.service, treatment: b.treatment },
  });
}

/* =====================================================================
   WHATSAPP CLICK-TO-CHAT — editable templates and the activity log.
   ---------------------------------------------------------------------
   notificationTemplates/{type}: the owner's wording (defaults until edited).
   notificationLog/{id}: append-only; status is always
     "WHATSAPP_OPENED_NOT_CONFIRMED" — the admin opened WhatsApp with the
     message, which says nothing about whether it was sent or delivered.
   Owner only (firestore.rules). In demo mode the defaults are used and
   nothing is logged.
   ===================================================================== */
import { addDoc, collection, doc, getDocs, limit, query, serverTimestamp, setDoc, Timestamp, where, type DocumentData } from 'firebase/firestore';
import { firebase } from '../../lib/firebase.ts';
import { ApiError } from './engine.ts';
import { USING_MOCK } from './index.ts';
import { adminGuard } from './firestoreApi.ts';
import { DEFAULT_WA_TEMPLATES, WA_MESSAGE_MAX, WA_TEMPLATE_MAX, WA_TYPES, type WaType } from '../lib/whatsappLink.ts';

export type RelatedType = 'invoice' | 'appointment' | 'customer';
export const LOG_STATUS = 'WHATSAPP_OPENED_NOT_CONFIRMED' as const;

export interface NotificationLogEntry {
  id: string;
  customerId: string | null;
  phone: string;
  type: WaType;
  relatedType: RelatedType;
  relatedId: string;
  message: string;
  status: typeof LOG_STATUS;
  channel: 'wa.me';
  adminUid: string;
  createdAt: string;
}
export interface LogInput {
  customerId: string | null;
  phone: string;
  type: WaType;
  relatedType: RelatedType;
  relatedId: string;
  message: string;
}

const db = () => firebase().db;
const iso = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : typeof v === 'string' ? v : '');

/** Checks a log entry before it is written (firestore.rules checks the same). */
export function validLogInput(e: LogInput): string | null {
  if (!WA_TYPES.includes(e.type)) return 'Unknown message type.';
  if (!/^[0-9]{10,15}$/.test(e.phone)) return 'Invalid WhatsApp number.';
  if (!['invoice', 'appointment', 'customer'].includes(e.relatedType)) return 'Unknown record type.';
  if (!e.relatedId || e.relatedId.length > 100) return 'Missing record.';
  if (e.message.length > WA_MESSAGE_MAX) return 'The message is too long.';
  return null;
}

export const notificationsApi = {
  templates: {
    /** The owner's templates, with the defaults for any not edited yet. */
    get: async (): Promise<Record<WaType, string>> => {
      if (USING_MOCK) return { ...DEFAULT_WA_TEMPLATES };
      return adminGuard(async () => {
        const snap = await getDocs(collection(db(), 'notificationTemplates'));
        const out = { ...DEFAULT_WA_TEMPLATES };
        snap.docs.forEach((d) => {
          const body = (d.data() as DocumentData).body;
          if ((WA_TYPES as readonly string[]).includes(d.id) && typeof body === 'string' && body.trim()) out[d.id as WaType] = body;
        });
        return out;
      })();
    },
    save: adminGuard(async (type: WaType, body: string) => {
      if (USING_MOCK) throw new ApiError(503, 'Templates can be saved only with the real Firebase backend.');
      const text = body.replace(/\r\n?/g, '\n').trim();
      if (!WA_TYPES.includes(type)) throw new ApiError(422, 'Unknown message type.');
      if (!text) throw new ApiError(422, 'The message cannot be empty.', { body: 'Write the message.' });
      if (text.length > WA_TEMPLATE_MAX) throw new ApiError(422, `Keep the message under ${WA_TEMPLATE_MAX} characters.`, { body: 'Too long.' });
      const uid = firebase().auth.currentUser?.uid;
      if (!uid) throw new ApiError(401, 'Your session has expired. Please sign in again.');
      await setDoc(doc(db(), 'notificationTemplates', type), { body: text, updatedBy: uid, updatedAt: serverTimestamp() });
      return text;
    }),
  },

  /** Records that WhatsApp was opened with this message (never that it was sent). */
  log: adminGuard(async (e: LogInput): Promise<{ id: string } | null> => {
    if (USING_MOCK) return null;
    const problem = validLogInput(e);
    if (problem) throw new ApiError(422, problem);
    const uid = firebase().auth.currentUser?.uid;
    if (!uid) throw new ApiError(401, 'Your session has expired. Please sign in again.');
    const ref = await addDoc(collection(db(), 'notificationLog'), {
      customerId: e.customerId,
      phone: e.phone,
      type: e.type,
      relatedType: e.relatedType,
      relatedId: e.relatedId,
      message: e.message,
      status: LOG_STATUS,
      channel: 'wa.me',
      adminUid: uid,
      createdAt: serverTimestamp(),
    });
    return { id: ref.id };
  }),

  /** History for one record (invoice / appointment) or one customer, newest first. */
  history: async (by: { relatedId: string } | { customerId: string }, max = 50): Promise<NotificationLogEntry[]> => {
    if (USING_MOCK) return [];
    return adminGuard(async () => {
      const c = 'relatedId' in by ? where('relatedId', '==', by.relatedId) : where('customerId', '==', by.customerId);
      const snap = await getDocs(query(collection(db(), 'notificationLog'), c, limit(max)));
      return snap.docs
        .map((d) => {
          const x = d.data() as DocumentData;
          return { id: d.id, ...x, createdAt: iso(x.createdAt) } as NotificationLogEntry;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    })();
  },
};

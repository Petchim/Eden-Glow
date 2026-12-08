/* =====================================================================
   PUBLISHED SERVICES — for the public menu and the booking form
   ---------------------------------------------------------------------
   Services the owner has marked "Published" in the admin. firestore.rules
   lets anyone read these and nothing else, so the query must ask for
   published services only (an unfiltered read is refused).

   Firestore Lite (one-off REST reads, no Auth SDK), loaded on demand.
   Cost: one query per visit; the answer is kept for 10 minutes in this
   tab (sessionStorage), so moving between the home page and the booking
   form does not read again. Price changes in the admin show on the
   website within 10 minutes (or at once in a new tab).
   ===================================================================== */
import { getApp, getApps, initializeApp } from 'firebase/app';
import { collection, connectFirestoreEmulator, getDocs, getFirestore, query, where, type Firestore } from 'firebase/firestore/lite';
import { appConfig, emulatorHost, firebaseConfigured, usingEmulators } from './firebaseConfig.ts';
import type { MenuService } from './serviceMenu.ts';

export type PublishedService = MenuService;

let db: Firestore | null = null;
function lite(): Firestore {
  if (db) return db;
  const app = getApps().length ? getApp() : initializeApp(appConfig());
  db = getFirestore(app);
  if (usingEmulators) connectFirestoreEmulator(db, emulatorHost, 8080);
  return db;
}

const CACHE_KEY = 'eg.publishedServices.v2'; // v2: adds priceFrom
const TTL_MS = 10 * 60 * 1000;
let pending: Promise<PublishedService[]> | null = null;

function fromSession(): PublishedService[] | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { at, items } = JSON.parse(raw) as { at: number; items: PublishedService[] };
    return Date.now() - at < TTL_MS && Array.isArray(items) ? items : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function load(): Promise<PublishedService[]> {
  if (!firebaseConfigured()) throw new Error('not-configured');
  const snap = await getDocs(query(collection(lite(), 'services'), where('published', '==', true)));
  const items = snap.docs.map((d) => {
    const s = d.data();
    return { id: d.id, name: str(s.name, 80), category: str(s.category, 40), price: num(s.price), priceFrom: s.priceFrom === true, durationMin: num(s.durationMin), image: str(s.image, 500) };
  });
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), items }));
  } catch {
    /* private mode or full storage: just don't cache */
  }
  return items;
}

/** Published services (cached). A failed read is not cached, so "Try again" reads again. */
export function listPublishedServices(): Promise<PublishedService[]> {
  const cached = fromSession();
  if (cached) return Promise.resolve(cached);
  if (!pending) {
    pending = load().finally(() => {
      pending = null;
    });
  }
  return pending;
}

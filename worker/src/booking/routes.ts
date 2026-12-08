/* =====================================================================
   WEBSITE BOOKINGS — the public endpoint.
   ---------------------------------------------------------------------
   POST /booking  { requestId, name, phone, email?, service, treatment?,
                    date, time, message? }  →  { ok: true }
   Browsers on ADMIN_ORIGINS only (the website's own addresses). At most
   RATE_MAX bookings per address per hour. The answer never says whether
   the number already belonged to a customer.
   ===================================================================== */
import { createBudget } from '../budget.js';
import { BOOKING_CONFIG, emulatorHosts, missingConfig, type Env } from '../env.js';
import { errorResponse, HttpError, json, readJson } from '../http.js';
import { createFirestoreRest, FirestoreError } from '../firestore/rest.js';
import { bookingBot, botSession, BotSignInError } from '../firestore/botSession.js';
import { importKey } from '../instagram/tokenCrypto.js';
import { K } from '../store/kv.js';
import { parseBooking, saveBooking, type BookingDeps } from './booking.js';

export const RATE_MAX = 6;
const UNAVAILABLE = 'Online booking is not available right now. Please try again later or contact the studio.';

export function bookingDeps(env: Env): BookingDeps {
  const budget = createBudget();
  const fs = createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, emulatorHost: emulatorHosts(env).firestore, fetch: budget.fetch });
  let session: Promise<string> | null = null;
  const bot = () =>
    (session ??= importKey(env.TOKEN_KEY)
      .then((key) => botSession(env, key, budget.fetch, Date.now(), bookingBot(env)))
      .then((b) => b.token)
      .catch((e) => {
        session = null;
        throw e;
      }));
  return { fs, bot };
}

/** A short, non-reversible label for the caller's address (the address itself is never stored). */
async function caller(request: Request): Promise<string> {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`eden-booking:${ip}`));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function rateLimit(env: Env, request: Request) {
  const key = K.bookingRate(await caller(request), new Date().toISOString().slice(0, 13));
  const count = Number((await env.IG_KV.get(key)) || 0);
  if (count >= RATE_MAX) throw new HttpError(429, 'too-many', 'Too many booking requests from this connection. Please try again in an hour or contact the studio.');
  await env.IG_KV.put(key, String(count + 1), { expirationTtl: 3700 });
}

export async function bookingRoute(request: Request, env: Env, cors: Record<string, string>, deps: BookingDeps = bookingDeps(env)): Promise<Response> {
  try {
    if (missingConfig(env, BOOKING_CONFIG).length) throw new HttpError(503, 'unavailable', UNAVAILABLE);
    const body = await readJson<Record<string, unknown>>(request, 4096);
    const input = parseBooking(body, deps.now?.() ?? new Date().toISOString());
    await rateLimit(env, request);
    await saveBooking(deps, input);
    return json({ ok: true }, 200, cors);
  } catch (e) {
    // visitors only ever see a short message: never configuration details or whether they are a customer
    if (e instanceof HttpError && e.status < 500) return errorResponse(e, cors);
    if (e instanceof BotSignInError) console.error('Booking Bot sign-in failed');
    else if (e instanceof FirestoreError) console.error('Booking failed', e.reason || e.status);
    else if (!(e instanceof HttpError)) console.error('Booking failed', e instanceof Error ? e.name : 'unknown');
    return errorResponse(new HttpError(503, 'unavailable', UNAVAILABLE), cors);
  }
}

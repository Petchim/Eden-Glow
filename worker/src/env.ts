/* =====================================================================
   WORKER ENVIRONMENT — bindings, settings and secrets.
   ---------------------------------------------------------------------
   Settings (wrangler.toml [vars], not secret):
     FIREBASE_PROJECT_ID, FIREBASE_API_KEY (public web key),
     INSTAGRAM_APP_ID, INSTAGRAM_REDIRECT_URI, ADMIN_ORIGINS
   Secrets (`wrangler secret put …`, never in files or Git):
     INSTAGRAM_APP_SECRET, TOKEN_KEY, SYNC_BOT_EMAIL, SYNC_BOT_PASSWORD
   Rewards secrets: LOYALTY_BOT_EMAIL, LOYALTY_BOT_PASSWORD,
     WHATSAPP_ACCESS_TOKEN, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN
   Rewards vars: WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_GRAPH_VERSION
   Website bookings secrets: BOOKING_BOT_EMAIL, BOOKING_BOT_PASSWORD
   Gallery uploads: var CLOUDINARY_CLOUD_NAME; secrets CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
   Local development only (.dev.vars):
     FIRESTORE_EMULATOR_HOST, AUTH_EMULATOR_HOST
   ===================================================================== */

/** The subset of Workers KV the Worker uses (lets tests count every operation). */
export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Env {
  IG_KV: KVLike;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  INSTAGRAM_APP_ID: string;
  INSTAGRAM_REDIRECT_URI: string;
  ADMIN_ORIGINS: string;
  /** "on" = also ask for instagram_business_manage_insights (Reel views). Needs a reconnect. */
  INSTAGRAM_INSIGHTS?: string;
  INSTAGRAM_APP_SECRET: string;
  TOKEN_KEY: string;
  SYNC_BOT_EMAIL: string;
  SYNC_BOT_PASSWORD: string;
  FIRESTORE_EMULATOR_HOST?: string;
  AUTH_EMULATOR_HOST?: string;
  /* Eden Glow Rewards (optional until the rewards programme is switched on) */
  LOYALTY_BOT_EMAIL?: string;
  LOYALTY_BOT_PASSWORD?: string;
  /* WhatsApp Cloud API: token, app secret and verify token are SECRETS; the rest are vars */
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_GRAPH_VERSION?: string;
  /* Website bookings (optional until set): the Booking Bot's sign-in, both SECRETS */
  BOOKING_BOT_EMAIL?: string;
  BOOKING_BOT_PASSWORD?: string;
  /* Gallery uploads (Cloudinary): the cloud name is a var; the API key and secret are SECRETS */
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
}

/** Names of required settings/secrets that are empty (never their values). */
export function missingConfig(env: Env, keys: (keyof Env)[]): string[] {
  return keys.filter((k) => typeof env[k] !== 'string' || !(env[k] as string).trim());
}

/** The local emulator addresses, honoured ONLY for a Firebase "demo-" project on this machine.
    In production (a real project id) they are ignored even if set by mistake, so unsigned
    emulator tokens and plain-HTTP sign-ins can never be accepted there. */
export function emulatorHosts(env: Env): { firestore?: string; auth?: string } {
  const local = /^demo-[a-z0-9-]+$/.test(env.FIREBASE_PROJECT_ID || '');
  const ok = (h?: string) => (local && h && /^(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}$/.test(h.trim()) ? h.trim() : undefined);
  return { firestore: ok(env.FIRESTORE_EMULATOR_HOST), auth: ok(env.AUTH_EMULATOR_HOST) };
}

export const MEDIA_CONFIG: (keyof Env)[] = ['FIREBASE_PROJECT_ID', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];
export const BOOKING_CONFIG: (keyof Env)[] = ['FIREBASE_PROJECT_ID', 'FIREBASE_API_KEY', 'TOKEN_KEY', 'BOOKING_BOT_EMAIL', 'BOOKING_BOT_PASSWORD'];
export const LOYALTY_CONFIG: (keyof Env)[] = ['FIREBASE_PROJECT_ID', 'FIREBASE_API_KEY', 'TOKEN_KEY', 'LOYALTY_BOT_EMAIL', 'LOYALTY_BOT_PASSWORD'];
export const WHATSAPP_CONFIG: (keyof Env)[] = ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'];
export const WHATSAPP_WEBHOOK_CONFIG: (keyof Env)[] = ['WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'];

export const SYNC_CONFIG: (keyof Env)[] = ['FIREBASE_PROJECT_ID', 'FIREBASE_API_KEY', 'TOKEN_KEY', 'SYNC_BOT_EMAIL', 'SYNC_BOT_PASSWORD'];
export const OAUTH_CONFIG: (keyof Env)[] = [...SYNC_CONFIG, 'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_REDIRECT_URI', 'ADMIN_ORIGINS'];

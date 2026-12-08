/* =====================================================================
   CLOUDINARY — signed uploads and deletes for the admin gallery.
   ---------------------------------------------------------------------
   The API secret lives only in this Worker (wrangler secret). The browser
   gets a one-file, one-hour signature for a public_id this Worker chose,
   uploads the file straight to Cloudinary (real progress, nothing big
   passes through the Worker), then saves the Firestore record itself.
   Deletes are done here, for a record the owner can read, never for an
   arbitrary file name.
   ===================================================================== */

export type CloudMediaType = 'IMAGE' | 'VIDEO';

/** Everything uploaded by the admin lives under this folder in the Cloudinary account. */
export const CLOUD_ROOT = 'eden-glow/gallery';

export const ALLOWED_FORMATS: Record<CloudMediaType, string> = {
  IMAGE: 'jpg,jpeg,png,webp,svg',
  VIDEO: 'mp4,webm,mov',
};

export const resourceType = (t: CloudMediaType) => (t === 'VIDEO' ? 'video' : 'image');

/** The ids the Worker hands out: med_<base36 time>_<6 random chars>. */
export const MEDIA_ID = /^med_[a-z0-9]{6,12}_[a-z0-9]{6}$/;
const PUBLIC_ID = new RegExp(`^${CLOUD_ROOT}/(images|videos)/med_[a-z0-9]{6,12}_[a-z0-9]{6}$`);

export const isOurPublicId = (id: string) => PUBLIC_ID.test(id);

export function newMediaId(now = Date.now(), rand: () => number = Math.random): string {
  let r = '';
  while (r.length < 6) r += Math.floor(rand() * 36).toString(36);
  return `med_${now.toString(36)}_${r}`;
}

export function publicIdFor(mediaType: CloudMediaType, mediaId: string): string {
  return `${CLOUD_ROOT}/${mediaType === 'VIDEO' ? 'videos' : 'images'}/${mediaId}`;
}

/** Cloudinary's signature: SHA-1 of the sorted "k=v&k=v" parameters followed by the API secret. */
export async function signParams(params: Record<string, string | number>, apiSecret: string): Promise<string> {
  const base = Object.keys(params)
    .filter((k) => params[k] !== '' && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(base + apiSecret));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export interface UploadTicket {
  mediaId: string;
  uploadUrl: string;
  /** The exact fields the browser must send with the file (the signature covers them). */
  fields: Record<string, string>;
}

export async function uploadTicket(cfg: CloudinaryConfig, mediaType: CloudMediaType, now = Date.now(), rand: () => number = Math.random): Promise<UploadTicket> {
  const mediaId = newMediaId(now, rand);
  const signed = {
    allowed_formats: ALLOWED_FORMATS[mediaType],
    overwrite: 'false',
    public_id: publicIdFor(mediaType, mediaId),
    timestamp: String(Math.floor(now / 1000)),
  };
  const signature = await signParams(signed, cfg.apiSecret);
  return {
    mediaId,
    uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${resourceType(mediaType)}/upload`,
    fields: { ...signed, api_key: cfg.apiKey, signature },
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Removes one uploaded file. "not found" counts as done (already gone). */
export async function destroyAsset(cfg: CloudinaryConfig, publicId: string, mediaType: CloudMediaType, fetch: Fetch, now = Date.now()): Promise<'ok' | 'not found'> {
  if (!isOurPublicId(publicId)) throw new Error('Refusing to delete a file outside the gallery folder.');
  const signed = { invalidate: 'true', public_id: publicId, timestamp: String(Math.floor(now / 1000)) };
  const body = new URLSearchParams({ ...signed, api_key: cfg.apiKey, signature: await signParams(signed, cfg.apiSecret) });
  const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${resourceType(mediaType)}/destroy`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const out = (await res.json().catch(() => ({}))) as { result?: string };
  if (!res.ok) throw new CloudinaryError(res.status);
  if (out.result === 'ok' || out.result === 'not found') return out.result;
  throw new CloudinaryError(502);
}

export class CloudinaryError extends Error {
  constructor(readonly status: number) {
    super(`Cloudinary answered HTTP ${status}.`);
    this.name = 'CloudinaryError';
  }
}

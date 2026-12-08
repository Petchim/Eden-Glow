/* =====================================================================
   GALLERY UPLOADS (Cloudinary) — owner-only endpoints.
   ---------------------------------------------------------------------
   POST /api/media/sign    { mediaType: IMAGE|VIDEO }
        → { mediaId, uploadUrl, fields }  (one file, valid for an hour)
   POST /api/media/delete  { id, mediaType? }  → { ok, storage: deleted|not-found|skipped }
        Reads galleryMedia/{id} with the owner's own token and removes the
        Cloudinary file it names. Old Cloudflare R2 records: no storage
        action (their files are left exactly as they are). The browser
        deletes the Firestore record afterwards.
        With no record (an upload whose record could not be saved) and a
        mediaType, it removes that id's file in the gallery folder, so a
        failed save leaves nothing behind.
   Own config (MEDIA_CONFIG): it never needs the Instagram settings.
   ===================================================================== */
import { createBudget } from '../budget.js';
import { emulatorHosts, MEDIA_CONFIG, missingConfig, type Env } from '../env.js';
import { HttpError, json, readJson } from '../http.js';
import { localDiag, requireOwner } from '../auth/ownerAuth.js';
import { createFirestoreRest, type FirestoreRest } from '../firestore/rest.js';
import { CloudinaryError, destroyAsset, isOurPublicId, MEDIA_ID, publicIdFor, uploadTicket, type CloudinaryConfig, type CloudMediaType } from './cloudinary.js';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface MediaDeps {
  fs: FirestoreRest;
  fetch: Fetch;
  /** Checks the Firebase ID token and admins/{uid}; returns the uid. */
  owner: (request: Request) => Promise<string>;
  now?: () => number;
  rand?: () => number;
}

export function mediaDeps(env: Env): MediaDeps {
  const budget = createBudget();
  const fs = createFirestoreRest({ projectId: env.FIREBASE_PROJECT_ID, emulatorHost: emulatorHosts(env).firestore, fetch: budget.fetch });
  const emulator = !!emulatorHosts(env).auth; // never true for the real project
  return {
    fs,
    fetch: budget.fetch,
    owner: (request) => requireOwner(request, fs, { projectId: env.FIREBASE_PROJECT_ID, emulator, diag: localDiag(request) }),
  };
}

const bearer = (request: Request) => (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');

function config(env: Env): CloudinaryConfig {
  const missing = missingConfig(env, MEDIA_CONFIG);
  if (missing.length) throw new HttpError(503, 'not-configured', `Gallery uploads are not configured yet (missing: ${missing.join(', ')}).`);
  return { cloudName: env.CLOUDINARY_CLOUD_NAME!.trim(), apiKey: env.CLOUDINARY_API_KEY!.trim(), apiSecret: env.CLOUDINARY_API_SECRET!.trim() };
}

export async function mediaRoute(request: Request, env: Env, path: string, cors: Record<string, string>, deps: MediaDeps = mediaDeps(env)): Promise<Response> {
  const cfg = config(env);
  await deps.owner(request);
  const now = deps.now?.() ?? Date.now();

  if (path === '/api/media/sign') {
    const body = await readJson<{ mediaType?: unknown }>(request, 1024);
    if (body.mediaType !== 'IMAGE' && body.mediaType !== 'VIDEO') throw new HttpError(400, 'invalid-argument', 'mediaType must be IMAGE or VIDEO.');
    return json(await uploadTicket(cfg, body.mediaType, now, deps.rand), 200, cors);
  }

  if (path === '/api/media/delete') {
    const body = await readJson<{ id?: unknown; mediaType?: unknown }>(request, 1024);
    const id = typeof body.id === 'string' ? body.id : '';
    if (!MEDIA_ID.test(id)) throw new HttpError(400, 'invalid-argument', 'Invalid media id.');
    const record = await deps.fs.get(`galleryMedia/${id}`, bearer(request));
    let publicId: string;
    let type: CloudMediaType;
    if (!record) {
      if (body.mediaType !== 'IMAGE' && body.mediaType !== 'VIDEO') return json({ ok: true, storage: 'not-found' }, 200, cors);
      type = body.mediaType;
      publicId = publicIdFor(type, id);
    } else {
      const d = record.data as { storageProvider?: unknown; storageKey?: unknown; mediaType?: unknown };
      if (d.storageProvider !== 'CLOUDINARY') return json({ ok: true, storage: 'skipped' }, 200, cors);
      publicId = typeof d.storageKey === 'string' ? d.storageKey : '';
      type = d.mediaType === 'VIDEO' ? 'VIDEO' : 'IMAGE';
    }
    if (!isOurPublicId(publicId)) throw new HttpError(400, 'invalid-argument', 'This record does not name a gallery file.');
    try {
      const result = await destroyAsset(cfg, publicId, type, deps.fetch, now);
      return json({ ok: true, storage: result === 'ok' ? 'deleted' : 'not-found' }, 200, cors);
    } catch (e) {
      if (e instanceof CloudinaryError) throw new HttpError(502, 'storage-failed', 'Cloudinary could not delete the file. Please try again.');
      throw e;
    }
  }

  throw new HttpError(404, 'not-found', 'Not found.');
}

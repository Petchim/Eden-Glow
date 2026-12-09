/* =====================================================================
   FIRESTORE + CLOUDINARY GALLERY MEDIA API (Production Mode)
   ---------------------------------------------------------------------
   New photos and videos are stored in Cloudinary; their metadata lives in
   Firestore `galleryMedia/{mediaId}` (same document shape as before, with
   storageProvider CLOUDINARY). Older CLOUDFLARE_R2 records are listed and
   managed as before, and their files are never touched.
   Upload: the Worker signs one file (the API secret never reaches the
   browser), the browser sends it straight to Cloudinary with real 0–100%
   progress, then saves the record. If the Worker is not set up, the upload
   fails with a clear message: nothing is pretended or saved.
   ===================================================================== */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { firebase } from '../../lib/firebase.ts';
import { CLOUDINARY_CLOUD_NAME } from '../../lib/cloudinary.ts';
import type {
  MediaPublishStatus,
  MediaStorageProvider,
  MediaType,
  R2MediaAdminApi,
  R2MediaItem,
} from '../../types/media.ts';
import { R2_CONFIG, validateMediaFile } from '../../config/media.ts';
import { ApiError } from './engine.ts';

export type Guard = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A) => Promise<Awaited<R>>;

const PROVIDERS: MediaStorageProvider[] = ['CLOUDFLARE_R2', 'CLOUDINARY'];
const isUpload = (d: { storageProvider?: unknown }) => PROVIDERS.includes(d.storageProvider as MediaStorageProvider);

function db(): Firestore {
  return firebase().db;
}

function mediaCol() {
  return collection(db(), 'galleryMedia');
}

const NOT_SET_UP =
  'Gallery uploads are not set up yet: the Worker address (VITE_WORKER_URL or VITE_MEDIA_API_URL) is missing. Nothing was uploaded.';

async function ownerToken(): Promise<string> {
  const user = firebase().auth.currentUser;
  if (!user) throw new ApiError(401, 'Your session has expired. Please sign in again.');
  return user.getIdToken();
}

/** POST to an owner-only Worker media endpoint; turns its error answers into readable ApiErrors. */
async function workerPost<T>(path: string, body: unknown): Promise<T> {
  if (!R2_CONFIG.apiBaseUrl) throw new ApiError(503, NOT_SET_UP);
  const token = await ownerToken();
  let res: Response;
  try {
    res = await fetch(`${R2_CONFIG.apiBaseUrl.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(503, 'Unable to reach the gallery upload service. Check your connection and try again.');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new ApiError(res.status, data.error?.message || `The gallery upload service answered HTTP ${res.status}.`);
  return data;
}

interface UploadTicket {
  mediaId: string;
  uploadUrl: string;
  fields: Record<string, string>;
}

/** What Cloudinary answers after an upload (the fields we use). */
export interface CloudinaryUpload {
  public_id: string;
  secure_url: string;
  asset_id?: string;
  bytes?: number;
  width?: number;
  height?: number;
  format?: string;
  duration?: number;
}

/** Send the file to Cloudinary with the Worker's signature, reporting real upload progress. */
export function sendToCloudinary(file: File, ticket: UploadTicket, onProgress?: (percent: number) => void): Promise<CloudinaryUpload> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(ticket.fields)) form.append(k, v);
    form.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onload = () => {
      let data: (CloudinaryUpload & { error?: { message?: string } }) | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.secure_url && data.public_id) {
        onProgress?.(100);
        resolve(data);
      } else {
        reject(new ApiError(xhr.status || 502, data?.error?.message ? `Cloudinary: ${data.error.message}` : `Cloudinary upload failed (HTTP ${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new ApiError(503, 'Unable to reach Cloudinary. Check your connection and try again.'));
    xhr.open('POST', ticket.uploadUrl);
    xhr.send(form);
  });
}

/** The record saved for a finished Cloudinary upload (same shape as the older R2 records). */
export function cloudinaryRecord(
  file: File,
  mediaType: MediaType,
  ticket: UploadTicket,
  up: CloudinaryUpload,
  meta: { title?: string; caption?: string; category?: string; status?: MediaPublishStatus },
  uid: string,
  now = new Date().toISOString(),
): Omit<R2MediaItem, 'id'> {
  const expected = ticket.fields.public_id;
  if (up.public_id !== expected || !up.secure_url.startsWith(`https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/`)) {
    throw new ApiError(502, 'Cloudinary returned an unexpected file address. Nothing was saved.');
  }
  const category = meta.category || (mediaType === 'IMAGE' ? 'Hair' : undefined);
  const ext = up.format || (file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase() : '');
  return {
    fileName: ext ? `${ticket.mediaId}.${ext}` : ticket.mediaId,
    originalFileName: file.name,
    mediaType,
    storageProvider: 'CLOUDINARY',
    storageKey: up.public_id,
    publicUrl: up.secure_url,
    mimeType: file.type || (mediaType === 'VIDEO' ? 'video/mp4' : 'image/jpeg'),
    sizeBytes: typeof up.bytes === 'number' ? up.bytes : file.size,
    status: meta.status || 'PUBLISHED',
    sortOrder: Date.now(),
    createdAt: now,
    updatedAt: now,
    createdBy: uid,
    title: meta.title?.trim() || file.name.replace(/\.[^/.]+$/, ''),
    caption: meta.caption?.trim() || '',
    ...(category ? { category } : {}),
    ...(typeof up.width === 'number' ? { width: up.width } : {}),
    ...(typeof up.height === 'number' ? { height: up.height } : {}),
    ...(up.format ? { format: up.format } : {}),
    ...(typeof up.asset_id === 'string' && /^[a-f0-9]{32}$/.test(up.asset_id) ? { assetId: up.asset_id } : {}),
    ...(mediaType === 'VIDEO' && typeof up.duration === 'number' ? { durationSeconds: Math.round(up.duration) } : {}),
  };
}

export function createR2MediaApi(guard: Guard): R2MediaAdminApi {
  const read = async (id: string): Promise<R2MediaItem> => {
    const snap = await getDoc(doc(mediaCol(), id));
    if (!snap.exists() || !isUpload(snap.data())) throw new ApiError(404, 'Media item not found.');
    return { id: snap.id, ...(snap.data() as Omit<R2MediaItem, 'id'>) };
  };

  return {
    list: guard(async (
      filter: 'ALL' | MediaPublishStatus = 'ALL',
      typeFilter: 'ALL' | MediaType = 'ALL',
    ): Promise<R2MediaItem[]> => {
      // Order by sortOrder desc and filter in memory to avoid composite index dependencies
      const snap = await getDocs(query(mediaCol(), orderBy('sortOrder', 'desc'), limit(200)));
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<R2MediaItem, 'id'>) }))
        .filter(isUpload)
        .filter((item) => (filter === 'ALL' ? true : item.status === filter))
        .filter((item) => (typeFilter === 'ALL' ? true : item.mediaType === typeFilter));
    }),

    get: guard(async (id: string): Promise<R2MediaItem | null> => {
      const snap = await getDoc(doc(mediaCol(), id));
      if (!snap.exists()) return null;
      return { id: snap.id, ...(snap.data() as Omit<R2MediaItem, 'id'>) };
    }),

    upload: guard(async (
      file: File,
      meta: {
        title?: string;
        caption?: string;
        category?: string;
        status?: MediaPublishStatus;
      },
      onProgress?: (percent: number) => void,
    ): Promise<R2MediaItem> => {
      // 1. Client-side file validation (same limits as before)
      const validation = validateMediaFile(file);
      if (!validation.valid || !validation.mediaType) {
        throw new ApiError(400, validation.error || 'Invalid file format or size limit exceeded.');
      }
      const user = firebase().auth.currentUser;
      if (!user) throw new ApiError(401, 'Your session has expired. Please sign in again.');
      const mediaType = validation.mediaType;

      // 2. A one-file signature from the Worker (it chooses the id and Cloudinary file name)
      const ticket = await workerPost<UploadTicket>('/api/media/sign', { mediaType });

      // 3. Straight to Cloudinary, with real progress
      const uploaded = await sendToCloudinary(file, ticket, onProgress);

      // 4. Save the record. If that fails, remove the file again so nothing is left orphaned.
      const record = cloudinaryRecord(file, mediaType, ticket, uploaded, meta, user.uid);
      try {
        await setDoc(doc(mediaCol(), ticket.mediaId), record);
      } catch (e) {
        await workerPost('/api/media/delete', { id: ticket.mediaId, mediaType }).catch(() => undefined);
        throw e;
      }
      return { id: ticket.mediaId, ...record };
    }),

    setStatus: guard(async (id: string, status: MediaPublishStatus): Promise<R2MediaItem> => {
      const item = await read(id);
      const updatedAt = new Date().toISOString();
      await updateDoc(doc(mediaCol(), id), { status, updatedAt });
      return { ...item, status, updatedAt };
    }),

    update: guard(async (id: string, patch: { title?: string; category?: string }): Promise<R2MediaItem> => {
      const item = await read(id);
      const title = (patch.title ?? item.title ?? '').trim();
      if (!title) throw new ApiError(400, 'Please enter a title.');
      if (title.length > 120) throw new ApiError(400, 'The title can be at most 120 characters.');
      const updatedAt = new Date().toISOString();
      const changes: Partial<R2MediaItem> = { title, updatedAt };
      if (item.mediaType === 'IMAGE' && patch.category) changes.category = patch.category;
      await updateDoc(doc(mediaCol(), id), changes);
      return { ...item, ...changes };
    }),

    reorder: guard(async (id: string, direction: 'UP' | 'DOWN'): Promise<boolean> => {
      const snap = await getDocs(query(mediaCol(), orderBy('sortOrder', 'desc'), limit(200)));
      const docs = snap.docs.filter((d) => isUpload(d.data()));
      const idx = docs.findIndex((d) => d.id === id);
      if (idx === -1) throw new ApiError(404, 'Media item not found.');

      const targetIdx = direction === 'UP' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= docs.length) return false;

      const currentDoc = docs[idx];
      const targetDoc = docs[targetIdx];

      const currentOrder = currentDoc.data().sortOrder;
      const targetOrder = targetDoc.data().sortOrder;

      const now = new Date().toISOString();
      await Promise.all([
        updateDoc(doc(mediaCol(), currentDoc.id), { sortOrder: targetOrder, updatedAt: now }),
        updateDoc(doc(mediaCol(), targetDoc.id), { sortOrder: currentOrder, updatedAt: now }),
      ]);

      return true;
    }),

    delete: guard(async (id: string): Promise<boolean> => {
      const item = await read(id);
      // Cloudinary file first: if that fails the record stays, so the file is never orphaned.
      // Older Cloudflare R2 records: only the record is removed; their storage is left untouched.
      if (item.storageProvider === 'CLOUDINARY') await workerPost('/api/media/delete', { id });
      await deleteDoc(doc(mediaCol(), id));
      return true;
    }),
  };
}

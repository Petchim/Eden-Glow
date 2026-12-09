import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Guard } from '../src/admin/api/r2MediaApi.ts';

/* The admin upload flow against fakes for Firebase, the Worker and Cloudinary. The real-account
   upload is checked separately (see the migration report); these tests pin the order of steps,
   the record that is saved, and that nothing is pretended or left behind on failure. */

const store = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  failSet: false as boolean,
  ops: [] as string[],
}));

vi.mock('../src/lib/firebase.ts', () => ({
  firebase: () => ({ db: {}, auth: { currentUser: { uid: 'owner-uid', getIdToken: async () => 'id-token' } } }),
}));

vi.mock('firebase/firestore', () => ({
  collection: () => ({}),
  doc: (_c: unknown, id: string) => ({ id }),
  query: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  getDoc: async (ref: { id: string }) => {
    const d = store.docs.get(ref.id);
    return { id: ref.id, exists: () => !!d, data: () => d };
  },
  // like the real query: orderBy('sortOrder', 'desc')
  getDocs: async () => ({
    docs: [...store.docs]
      .sort(([, a], [, b]) => Number(b.sortOrder ?? 0) - Number(a.sortOrder ?? 0))
      .map(([id, d]) => ({ id, data: () => d })),
  }),
  setDoc: async (ref: { id: string }, data: Record<string, unknown>) => {
    store.ops.push(`setDoc ${ref.id}`);
    if (store.failSet) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    store.docs.set(ref.id, data);
  },
  updateDoc: async (ref: { id: string }, patch: Record<string, unknown>) => {
    store.ops.push(`updateDoc ${ref.id} ${Object.keys(patch).sort().join(',')}`);
    store.docs.set(ref.id, { ...store.docs.get(ref.id), ...patch });
  },
  deleteDoc: async (ref: { id: string }) => {
    store.ops.push(`deleteDoc ${ref.id}`);
    store.docs.delete(ref.id);
  },
}));

const MEDIA_ID = 'med_mj3k2a1b_abc123';
const ticket = (type: 'IMAGE' | 'VIDEO' = 'IMAGE') => ({
  mediaId: MEDIA_ID,
  uploadUrl: `https://api.cloudinary.com/v1_1/vhu4lc1h/${type === 'VIDEO' ? 'video' : 'image'}/upload`,
  fields: { public_id: `eden-glow/gallery/${type === 'VIDEO' ? 'videos' : 'images'}/${MEDIA_ID}`, timestamp: '1765190000', allowed_formats: 'jpg', overwrite: 'false', api_key: '123', signature: 'sig' },
});

/** A fake XMLHttpRequest that plays Cloudinary: progress events, then the JSON answer. */
let cloudAnswer: { status: number; body: unknown } = { status: 200, body: {} };
let sentForms: FormData[] = [];
class FakeXHR {
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  responseText = '';
  url = '';
  open(_m: string, url: string) {
    this.url = url;
  }
  send(form: FormData) {
    sentForms.push(form);
    store.ops.push(`cloudinary ${this.url}`);
    setTimeout(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
      this.status = cloudAnswer.status;
      this.responseText = JSON.stringify(cloudAnswer.body);
      this.onload?.();
    }, 0);
  }
}

const file = (name = 'bridal.jpg', type = 'image/jpeg', size = 2048) => new File([new Uint8Array(size)], name, { type });

let workerCalls: { path: string; body: Record<string, unknown>; auth: string | null }[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_MEDIA_API_URL', 'https://worker.example');
  store.docs.clear();
  store.ops = [];
  store.failSet = false;
  sentForms = [];
  workerCalls = [];
  cloudAnswer = { status: 200, body: { public_id: ticket().fields.public_id, secure_url: `https://res.cloudinary.com/vhu4lc1h/image/upload/v1765190000/eden-glow/gallery/images/${MEDIA_ID}.jpg`, bytes: 2048, width: 1600, height: 2000, format: 'jpg' } };
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(String(init.body));
      workerCalls.push({ path, body, auth: new Headers(init.headers).get('Authorization') });
      store.ops.push(`worker ${path}`);
      if (path === '/api/media/sign') return new Response(JSON.stringify(ticket(body.mediaType)), { status: 200 });
      return new Response(JSON.stringify({ ok: true, storage: 'deleted' }), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const api = async () => {
  const { createR2MediaApi } = await import('../src/admin/api/r2MediaApi.ts');
  const guard: Guard = <A extends unknown[], R>(fn: (...args: A) => R) => async (...args: A): Promise<Awaited<R>> => await fn(...args);
  return createR2MediaApi(guard);
};

describe('Cloudinary uploads (admin gallery)', () => {
  it('signs with the Worker, uploads straight to Cloudinary with real progress, then saves the record', async () => {
    const media = await api();
    const progress: number[] = [];
    const item = await media.upload(file(), { title: 'Bridal look', category: 'Hair', status: 'PUBLISHED' }, (p) => progress.push(p));

    expect(store.ops).toEqual(['worker /api/media/sign', 'cloudinary https://api.cloudinary.com/v1_1/vhu4lc1h/image/upload', `setDoc ${MEDIA_ID}`]);
    expect(workerCalls[0]).toMatchObject({ body: { mediaType: 'IMAGE' }, auth: 'Bearer id-token' });
    expect(progress).toEqual([50, 99, 100]);
    // the browser sends exactly the signed fields plus the file, never a secret
    const form = sentForms[0];
    expect(form.get('signature')).toBe('sig');
    expect(form.get('public_id')).toBe(`eden-glow/gallery/images/${MEDIA_ID}`);
    expect(form.get('file')).toBeInstanceOf(File);
    const keys: string[] = [];
    form.forEach((_v, k) => keys.push(k));
    expect(keys.some((k) => /secret/i.test(k))).toBe(false);

    expect(item).toMatchObject({
      id: MEDIA_ID,
      storageProvider: 'CLOUDINARY',
      storageKey: `eden-glow/gallery/images/${MEDIA_ID}`,
      publicUrl: `https://res.cloudinary.com/vhu4lc1h/image/upload/v1765190000/eden-glow/gallery/images/${MEDIA_ID}.jpg`,
      fileName: `${MEDIA_ID}.jpg`,
      originalFileName: 'bridal.jpg',
      mediaType: 'IMAGE',
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      status: 'PUBLISHED',
      createdBy: 'owner-uid',
      title: 'Bridal look',
      category: 'Hair',
      width: 1600,
      height: 2000,
      format: 'jpg',
    });
    expect(store.docs.get(MEDIA_ID)).toMatchObject({ storageProvider: 'CLOUDINARY' });
  });

  it("keeps Cloudinary's asset id, and ignores one that does not look like an asset id", async () => {
    cloudAnswer = { status: 200, body: { ...(cloudAnswer.body as object), asset_id: '3515c6000a548515f1134043f9785c2f' } };
    expect(await (await api()).upload(file(), {})).toMatchObject({ assetId: '3515c6000a548515f1134043f9785c2f' });
    store.docs.clear();
    cloudAnswer = { status: 200, body: { ...(cloudAnswer.body as object), asset_id: '<b>nope</b>' } };
    expect((await (await api()).upload(file(), {})).assetId).toBeUndefined();
  });

  it('several images upload one after another, each with its own signature', async () => {
    const media = await api();
    for (const name of ['a.jpg', 'b.png', 'c.webp']) await media.upload(file(name, name.endsWith('png') ? 'image/png' : name.endsWith('webp') ? 'image/webp' : 'image/jpeg'), { status: 'PUBLISHED' });
    expect(workerCalls.map((c) => c.path)).toEqual(['/api/media/sign', '/api/media/sign', '/api/media/sign']);
    expect(sentForms).toHaveLength(3);
    expect(store.ops.filter((o) => o.startsWith('setDoc'))).toHaveLength(3);
  });

  it('a failed upload can be retried: the retry asks for a fresh signature and saves once', async () => {
    cloudAnswer = { status: 500, body: { error: { message: 'Server error' } } };
    const media = await api();
    await expect(media.upload(file(), {})).rejects.toMatchObject({ message: 'Cloudinary: Server error' });
    expect(store.docs.size).toBe(0);
    cloudAnswer = { status: 200, body: { public_id: ticket().fields.public_id, secure_url: `https://res.cloudinary.com/vhu4lc1h/image/upload/v1/eden-glow/gallery/images/${MEDIA_ID}.jpg`, bytes: 2048 } };
    await media.upload(file(), {});
    expect(workerCalls.filter((c) => c.path === '/api/media/sign')).toHaveLength(2);
    expect(store.docs.size).toBe(1);
  });

  it('a network failure reaching Cloudinary is reported clearly and saves nothing', async () => {
    class DeadXHR extends FakeXHR {
      send() {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('XMLHttpRequest', DeadXHR);
    await expect((await api()).upload(file(), {})).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/reach Cloudinary/) });
    expect(store.docs.size).toBe(0);
  });

  it('when the upload service cannot be reached (e.g. Worker not deployed), says so and uploads nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect((await api()).upload(file(), {})).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/Unable to reach the gallery upload service/) });
    expect(sentForms).toHaveLength(0);
  });

  it('an admin the Worker rejects (not the owner) cannot upload', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Only the studio owner can do this.' } }), { status: 403 })));
    await expect((await api()).upload(file(), {})).rejects.toMatchObject({ status: 403 });
    expect(sentForms).toHaveLength(0);
    expect(store.docs.size).toBe(0);
  });

  it('videos go to the video endpoint and keep their duration', async () => {
    cloudAnswer = { status: 200, body: { public_id: ticket('VIDEO').fields.public_id, secure_url: `https://res.cloudinary.com/vhu4lc1h/video/upload/v1/eden-glow/gallery/videos/${MEDIA_ID}.mp4`, bytes: 9_000_000, format: 'mp4', duration: 14.6, width: 1080, height: 1920 } };
    const item = await (await api()).upload(file('salon.mp4', 'video/mp4', 4096), { status: 'HIDDEN' });
    expect(store.ops[1]).toBe('cloudinary https://api.cloudinary.com/v1_1/vhu4lc1h/video/upload');
    expect(item).toMatchObject({ mediaType: 'VIDEO', status: 'HIDDEN', durationSeconds: 15, storageKey: `eden-glow/gallery/videos/${MEDIA_ID}` });
    expect(item.category).toBeUndefined();
  });

  it('without a Worker address it fails clearly and saves nothing (no pretend upload)', async () => {
    vi.stubEnv('VITE_MEDIA_API_URL', '');
    vi.stubEnv('VITE_INSTAGRAM_API_URL', '');
    vi.stubEnv('VITE_WORKER_URL', '');
    const progress: number[] = [];
    await expect((await api()).upload(file(), {}, (p) => progress.push(p))).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/not set up/) });
    expect(store.ops).toEqual([]);
    expect(progress).toEqual([]);
  });

  it('a Cloudinary refusal is reported and nothing is saved', async () => {
    cloudAnswer = { status: 400, body: { error: { message: 'Invalid image file' } } };
    await expect((await api()).upload(file(), {})).rejects.toMatchObject({ message: 'Cloudinary: Invalid image file' });
    expect(store.ops.some((o) => o.startsWith('setDoc'))).toBe(false);
  });

  it('a file address that is not the signed one is never saved', async () => {
    cloudAnswer = { status: 200, body: { public_id: 'samples/other', secure_url: 'https://res.cloudinary.com/vhu4lc1h/image/upload/samples/other.jpg' } };
    await expect((await api()).upload(file(), {})).rejects.toMatchObject({ status: 502 });
    expect(store.ops.some((o) => o.startsWith('setDoc'))).toBe(false);
  });

  it('if the record cannot be saved (e.g. rules not published yet), the uploaded file is removed again', async () => {
    store.failSet = true;
    await expect((await api()).upload(file(), {})).rejects.toThrow(/permissions/);
    expect(store.ops).toEqual(['worker /api/media/sign', 'cloudinary https://api.cloudinary.com/v1_1/vhu4lc1h/image/upload', `setDoc ${MEDIA_ID}`, 'worker /api/media/delete']);
    expect(workerCalls[1].body).toEqual({ id: MEDIA_ID, mediaType: 'IMAGE' });
  });
});

describe('managing uploaded media', () => {
  const cloudRecord = { storageProvider: 'CLOUDINARY', mediaType: 'IMAGE', storageKey: `eden-glow/gallery/images/${MEDIA_ID}`, publicUrl: 'https://res.cloudinary.com/vhu4lc1h/image/upload/v1/x.jpg', status: 'PUBLISHED', sortOrder: 2, title: 'Old title', category: 'Hair', originalFileName: 'a.jpg' };
  const r2Record = { storageProvider: 'CLOUDFLARE_R2', mediaType: 'IMAGE', storageKey: 'gallery/images/med_r2.jpg', publicUrl: 'https://media.edenglowstudio.com/gallery/images/med_r2.jpg', status: 'PUBLISHED', sortOrder: 1, originalFileName: 'b.jpg' };

  it('delete: Cloudinary file first (via the Worker), then the record; old R2 records lose only the record', async () => {
    store.docs.set(MEDIA_ID, { ...cloudRecord });
    store.docs.set('med_r2', { ...r2Record });
    const media = await api();
    await media.delete(MEDIA_ID);
    expect(store.ops).toEqual(['worker /api/media/delete', `deleteDoc ${MEDIA_ID}`]);
    expect(workerCalls[0].body).toEqual({ id: MEDIA_ID });
    store.ops = [];
    await media.delete('med_r2');
    expect(store.ops).toEqual(['deleteDoc med_r2']);
  });

  it('delete: if Cloudinary cannot delete the file, the record stays (nothing orphaned)', async () => {
    store.docs.set(MEDIA_ID, { ...cloudRecord });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Cloudinary could not delete the file. Please try again.' } }), { status: 502 })));
    await expect((await api()).delete(MEDIA_ID)).rejects.toMatchObject({ status: 502 });
    expect(store.docs.has(MEDIA_ID)).toBe(true);
  });

  it('edit title and category; publish/hide; both old and new records are listed', async () => {
    store.docs.set(MEDIA_ID, { ...cloudRecord });
    store.docs.set('med_r2', { ...r2Record });
    store.docs.set('ig_1', { source: 'instagram', status: 'published', sortOrder: 9 });
    const media = await api();
    const edited = await media.update(MEDIA_ID, { title: '  Soft glam  ', category: 'Makeup' });
    expect(edited).toMatchObject({ title: 'Soft glam', category: 'Makeup' });
    expect(store.ops).toEqual([`updateDoc ${MEDIA_ID} category,title,updatedAt`]);
    await expect(media.update(MEDIA_ID, { title: '   ' })).rejects.toMatchObject({ status: 400 });
    expect((await media.setStatus(MEDIA_ID, 'HIDDEN')).status).toBe('HIDDEN');
    expect((await media.list()).map((m) => m.id).sort()).toEqual(['med_r2', MEDIA_ID].sort());
  });

  it('reorder swaps places with the neighbour (old and new records together)', async () => {
    store.docs.set(MEDIA_ID, { ...cloudRecord, sortOrder: 2 });
    store.docs.set('med_r2', { ...r2Record, sortOrder: 1 });
    const media = await api();
    expect(await media.reorder(MEDIA_ID, 'DOWN')).toBe(true);
    expect(store.docs.get(MEDIA_ID)?.sortOrder).toBe(1);
    expect(store.docs.get('med_r2')?.sortOrder).toBe(2);
    expect(await media.reorder('med_r2', 'UP')).toBe(false); // already first
  });
});

describe('optimised delivery URLs', () => {
  it('adds automatic format/quality and a width limit to Cloudinary URLs only', async () => {
    const { cldImage, cldPoster, cldSrcSet, cldVideo } = await import('../src/lib/cloudinary.ts');
    const img = 'https://res.cloudinary.com/vhu4lc1h/image/upload/v1765190000/eden-glow/gallery/images/med_a.jpg';
    expect(cldImage(img, 960)).toBe('https://res.cloudinary.com/vhu4lc1h/image/upload/f_auto,q_auto,c_limit,w_960/v1765190000/eden-glow/gallery/images/med_a.jpg');
    expect(cldSrcSet(img, [480, 960])).toBe(`${cldImage(img, 480)} 480w, ${cldImage(img, 960)} 960w`);
    const vid = 'https://res.cloudinary.com/vhu4lc1h/video/upload/v1/eden-glow/gallery/videos/med_b.mov';
    expect(cldVideo(vid)).toBe(vid); // the original always plays (no on-the-fly video transformation)
    expect(cldPoster(vid, 640)).toBe('https://res.cloudinary.com/vhu4lc1h/video/upload/so_0,f_auto,q_auto,c_limit,w_640/v1/eden-glow/gallery/videos/med_b.jpg');
    // old R2 records, site images and other accounts pass through untouched
    for (const u of ['https://media.edenglowstudio.com/gallery/images/x.jpg', '/images/home/hero.jpg', 'https://res.cloudinary.com/other/image/upload/x.jpg']) {
      expect(cldImage(u, 960)).toBe(u);
      expect(cldVideo(u)).toBe(u);
      expect(cldPoster(u)).toBeUndefined();
      expect(cldSrcSet(u)).toBeUndefined();
    }
  });
});

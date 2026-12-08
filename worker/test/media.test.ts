import { describe, expect, it, vi } from 'vitest';
import { destroyAsset, isOurPublicId, newMediaId, publicIdFor, signParams, uploadTicket } from '../src/media/cloudinary.ts';
import { mediaRoute, type MediaDeps } from '../src/media/routes.ts';
import { handle } from '../src/index.ts';
import { HttpError } from '../src/http.ts';
import type { Doc, FirestoreRest } from '../src/firestore/rest.ts';
import type { Env } from '../src/env.ts';
import { memoryKV } from './helpers.ts';

const SECRET = 'test-secret-not-real';
const cfg = { cloudName: 'vhu4lc1h', apiKey: '123456789012345', apiSecret: SECRET };
const env = (over: Partial<Env> = {}) =>
  ({ IG_KV: memoryKV(), FIREBASE_PROJECT_ID: 'eden-glow-studio', FIREBASE_API_KEY: 'k', ADMIN_ORIGINS: 'http://localhost:5173', CLOUDINARY_CLOUD_NAME: 'vhu4lc1h', CLOUDINARY_API_KEY: cfg.apiKey, CLOUDINARY_API_SECRET: SECRET, ...over }) as Env;

function deps(records: Record<string, Record<string, unknown>> = {}, cloud: { status: number; body: unknown } = { status: 200, body: { result: 'ok' } }) {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const reads: { path: string; token?: string }[] = [];
  const fs = {
    async get(path: string, token?: string): Promise<Doc | null> {
      reads.push({ path, token });
      const d = records[path];
      return d ? { id: path.split('/').pop()!, data: d, updateTime: 't' } : null;
    },
  } as unknown as FirestoreRest;
  const d: MediaDeps = {
    fs,
    fetch: vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: new URLSearchParams(String(init?.body)) });
      return new Response(JSON.stringify(cloud.body), { status: cloud.status });
    }),
    owner: vi.fn(async () => 'owner-uid'),
    now: () => Date.UTC(2026, 11, 8, 10, 0, 0),
    rand: () => 0.5,
  };
  return { d, calls, reads };
}

const post = (path: string, body: unknown, token = 'id-token') =>
  new Request(`https://w.example${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: 'http://localhost:5173' }, body: JSON.stringify(body) });

describe('Cloudinary signing', () => {
  it("matches Cloudinary's documented signature example (sorted params + secret, SHA-1)", async () => {
    // https://cloudinary.com/documentation/authentication_signatures
    const sig = await signParams({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 }, 'abcd');
    expect(sig).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('an upload ticket names one file in the gallery folder and signs exactly what the browser sends', async () => {
    const now = Date.UTC(2026, 11, 8);
    const t = await uploadTicket(cfg, 'IMAGE', now, () => 0.5);
    expect(t.mediaId).toMatch(/^med_[a-z0-9]+_[a-z0-9]{6}$/);
    expect(t.uploadUrl).toBe('https://api.cloudinary.com/v1_1/vhu4lc1h/image/upload');
    expect(t.fields.public_id).toBe(`eden-glow/gallery/images/${t.mediaId}`);
    expect(t.fields).toMatchObject({ api_key: cfg.apiKey, allowed_formats: 'jpg,jpeg,png,webp,svg', overwrite: 'false', timestamp: String(Math.floor(now / 1000)) });
    const { api_key: _k, signature, ...signed } = t.fields;
    expect(signature).toBe(await signParams(signed, SECRET));
    // the secret itself is never part of the ticket
    expect(JSON.stringify(t)).not.toContain(SECRET);
    const v = await uploadTicket(cfg, 'VIDEO', now);
    expect(v.uploadUrl).toBe('https://api.cloudinary.com/v1_1/vhu4lc1h/video/upload');
    expect(v.fields.public_id).toMatch(/^eden-glow\/gallery\/videos\/med_/);
    expect(v.fields.allowed_formats).toBe('mp4,webm,mov');
  });

  it('only ids in the gallery folder can ever be deleted', async () => {
    const id = newMediaId(Date.now());
    expect(isOurPublicId(publicIdFor('IMAGE', id))).toBe(true);
    expect(isOurPublicId('eden-glow/gallery/images/../../other')).toBe(false);
    expect(isOurPublicId('samples/landscape')).toBe(false);
    await expect(destroyAsset(cfg, 'samples/landscape', 'IMAGE', vi.fn())).rejects.toThrow(/outside the gallery folder/);
  });
});

describe('POST /api/media/sign and /api/media/delete', () => {
  it('needs the Cloudinary settings: says what is missing (names only) and does nothing', async () => {
    const { d } = deps();
    const err = await mediaRoute(post('/api/media/sign', { mediaType: 'IMAGE' }), env({ CLOUDINARY_API_SECRET: '' }), '/api/media/sign', {}, d).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 503, code: 'not-configured' });
    expect(err.message).toContain('CLOUDINARY_API_SECRET');
    expect(d.owner).not.toHaveBeenCalled();
  });

  it('checks the owner before signing, and refuses unknown media types', async () => {
    const { d } = deps();
    const res = await mediaRoute(post('/api/media/sign', { mediaType: 'IMAGE' }), env(), '/api/media/sign', {}, d);
    expect(d.owner).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as { mediaId: string; fields: Record<string, string> };
    expect(body.fields.public_id).toBe(`eden-glow/gallery/images/${body.mediaId}`);
    expect(JSON.stringify(body)).not.toContain(SECRET);
    await expect(mediaRoute(post('/api/media/sign', { mediaType: 'PDF' }), env(), '/api/media/sign', {}, d)).rejects.toMatchObject({ status: 400 });

    const notOwner = deps().d;
    notOwner.owner = vi.fn(async () => {
      throw new HttpError(403, 'permission-denied', 'no');
    });
    await expect(mediaRoute(post('/api/media/sign', { mediaType: 'IMAGE' }), env(), '/api/media/sign', {}, notOwner)).rejects.toMatchObject({ status: 403 });
  });

  it("deletes a Cloudinary record's own file (read with the owner's token), signed, with CDN invalidation", async () => {
    const id = 'med_mj3k2a1b_abc123';
    const { d, calls, reads } = deps({ [`galleryMedia/${id}`]: { storageProvider: 'CLOUDINARY', storageKey: `eden-glow/gallery/videos/${id}`, mediaType: 'VIDEO' } });
    const res = await mediaRoute(post('/api/media/delete', { id }, 'owner-token'), env(), '/api/media/delete', {}, d);
    expect(await res.json()).toEqual({ ok: true, storage: 'deleted' });
    expect(reads).toEqual([{ path: `galleryMedia/${id}`, token: 'owner-token' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.cloudinary.com/v1_1/vhu4lc1h/video/destroy');
    const sent = Object.fromEntries(calls[0].body);
    expect(sent).toMatchObject({ public_id: `eden-glow/gallery/videos/${id}`, invalidate: 'true', api_key: cfg.apiKey });
    const { api_key: _k, signature, ...signed } = sent;
    expect(signature).toBe(await signParams(signed, SECRET));
    expect(calls[0].body.toString()).not.toContain(SECRET);
  });

  it('never touches storage for old Cloudflare R2 records', async () => {
    const id = 'med_mj3k2a1b_r2r2r2';
    const { d, calls } = deps({ [`galleryMedia/${id}`]: { storageProvider: 'CLOUDFLARE_R2', storageKey: 'gallery/images/x.jpg', mediaType: 'IMAGE' } });
    const res = await mediaRoute(post('/api/media/delete', { id }), env(), '/api/media/delete', {}, d);
    expect(await res.json()).toEqual({ ok: true, storage: 'skipped' });
    expect(calls).toHaveLength(0);
  });

  it('cleans up an upload whose record was never saved, but only inside the gallery folder', async () => {
    const id = 'med_mj3k2a1b_zzzzzz';
    const { d, calls } = deps({}, { status: 200, body: { result: 'not found' } });
    expect(await (await mediaRoute(post('/api/media/delete', { id, mediaType: 'IMAGE' }), env(), '/api/media/delete', {}, d)).json()).toEqual({ ok: true, storage: 'not-found' });
    expect(Object.fromEntries(calls[0].body).public_id).toBe(`eden-glow/gallery/images/${id}`);
    // no record and no type: nothing to do
    expect(await (await mediaRoute(post('/api/media/delete', { id }), env(), '/api/media/delete', {}, d)).json()).toEqual({ ok: true, storage: 'not-found' });
    expect(calls).toHaveLength(1);
    // ids that are not ours are refused before anything is read
    await expect(mediaRoute(post('/api/media/delete', { id: '../admins/x' }), env(), '/api/media/delete', {}, d)).rejects.toMatchObject({ status: 400 });
  });

  it("refuses a record whose storageKey isn't a gallery file, and reports Cloudinary failures", async () => {
    const id = 'med_mj3k2a1b_badbad';
    const bad = deps({ [`galleryMedia/${id}`]: { storageProvider: 'CLOUDINARY', storageKey: 'samples/other', mediaType: 'IMAGE' } });
    await expect(mediaRoute(post('/api/media/delete', { id }), env(), '/api/media/delete', {}, bad.d)).rejects.toMatchObject({ status: 400 });
    expect(bad.calls).toHaveLength(0);
    const down = deps({ [`galleryMedia/${id}`]: { storageProvider: 'CLOUDINARY', storageKey: `eden-glow/gallery/images/${id}`, mediaType: 'IMAGE' } }, { status: 500, body: {} });
    await expect(mediaRoute(post('/api/media/delete', { id }), env(), '/api/media/delete', {}, down.d)).rejects.toMatchObject({ status: 502, code: 'storage-failed' });
  });

  it('the router answers CORS preflight and refuses other websites and GET', async () => {
    const pre = await handle(new Request('https://w.example/api/media/sign', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' } }), env());
    expect(pre.status).toBe(204);
    const other = await handle(new Request('https://w.example/api/media/sign', { method: 'POST', headers: { Origin: 'https://evil.example' } }), env());
    expect(other.status).toBe(403);
    const get = await handle(new Request('https://w.example/api/media/delete', { method: 'GET', headers: { Origin: 'http://localhost:5173' } }), env());
    expect(get.status).toBe(405);
    // the old R2 upload route is gone
    const old = await handle(new Request('https://w.example/api/media/upload', { method: 'POST', headers: { Origin: 'http://localhost:5173' } }), env());
    expect(old.status).toBe(404);
  });
});

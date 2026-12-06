import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReelPreview from '../src/components/ReelPreview.tsx';
import { byShortcode, compactCount, embedSrc, isEmbedRendered, metricText, NOT_AVAILABLE, permalinkVariants, reelMetrics, shortcodeOf, captionSnippet } from '../src/lib/reelPreview.ts';
import { toGalleryItem } from '../src/lib/galleryItems.ts';
import { toReelDetails } from '../src/lib/reelLookup.ts';
import { filterR2, filterReels, mergeRefreshes, metricsNotice, r2Stats, reelStats } from '../src/admin/lib/galleryView.ts';
import type { R2MediaItem } from '../src/types/media.ts';
import type { GalleryVideo } from '../src/types/video.ts';
import type { GalleryMediaRow } from '../src/admin/api/galleryTypes.ts';

const REEL = 'https://www.instagram.com/reel/C8k1234abcd/';

describe('Reel preview helpers', () => {
  it('reads the shortcode and builds Instagram’s own embed address', () => {
    expect(shortcodeOf(REEL)).toBe('C8k1234abcd');
    expect(shortcodeOf('https://instagram.com/p/AbC_12-x/?igsh=1')).toBe('AbC_12-x');
    expect(shortcodeOf('https://example.com/reel/C8k1234abcd/')).toBeNull();
    expect(shortcodeOf('')).toBeNull();
    expect(embedSrc('C8k1234abcd')).toBe('https://www.instagram.com/reel/C8k1234abcd/embed/');
    expect(embedSrc('C8k1234abcd', 'VIDEO')).toBe('https://www.instagram.com/p/C8k1234abcd/embed/');
    expect(() => embedSrc('"><script>')).toThrow();
  });
  it('matches synced posts by permalink', () => {
    expect(permalinkVariants('ABC')).toEqual(['https://www.instagram.com/reel/ABC/', 'https://www.instagram.com/p/ABC/', 'https://www.instagram.com/tv/ABC/']);
    const m = byShortcode([{ permalink: 'https://www.instagram.com/reel/ABC/', n: 1 }, { permalink: 'https://www.instagram.com/p/XYZ/', n: 2 }, { permalink: null, n: 3 }]);
    expect(m.get('ABC')?.n).toBe(1);
    expect(m.get('XYZ')?.n).toBe(2);
    expect(m.size).toBe(2);
  });
  it('never invents a number: missing, negative or non-numeric counts are "Not available"', () => {
    expect(metricText(1520)).toBe('1,520');
    expect(metricText(0)).toBe('0');
    expect(metricText(null)).toBe(NOT_AVAILABLE);
    expect(metricText(undefined)).toBe(NOT_AVAILABLE);
    expect(metricText(-1)).toBe(NOT_AVAILABLE);
    expect(metricText(Number.NaN)).toBe(NOT_AVAILABLE);
    expect(compactCount(950)).toBe('950');
    expect(compactCount(1520)).toBe('1.5K');
    expect(compactCount(12400)).toBe('12K');
    expect(compactCount(1_250_000)).toBe('1.3M');
    expect(compactCount(null)).toBe(NOT_AVAILABLE);
    expect(reelMetrics({ viewCount: 10, likeCount: null })).toEqual([
      { key: 'views', label: 'Views', value: 10 },
      { key: 'likes', label: 'Likes', value: null },
      { key: 'comments', label: 'Comments', value: null },
    ]);
  });
  it('accepts only Instagram’s own "rendered" message', () => {
    const ok = JSON.stringify({ type: 'MEASURE', details: { height: 640 } });
    expect(isEmbedRendered('https://www.instagram.com', ok)).toBe(true);
    expect(isEmbedRendered('https://www.instagram.com', { type: 'MEASURE', details: { height: 500 } })).toBe(true);
    expect(isEmbedRendered('https://evil.example', ok)).toBe(false);
    expect(isEmbedRendered('https://www.instagram.com.evil.example', ok)).toBe(false);
    expect(isEmbedRendered('https://www.instagram.com', JSON.stringify({ type: 'MEASURE', details: { height: 0 } }))).toBe(false);
    expect(isEmbedRendered('https://www.instagram.com', '{not json')).toBe(false);
    expect(isEmbedRendered('https://www.instagram.com', JSON.stringify({ type: 'LOADING' }))).toBe(false);
  });
  it('shortens captions for cards', () => {
    expect(captionSnippet('Glass skin facial ✨\n#skin #glow')).toBe('Glass skin facial ✨');
    expect(captionSnippet('x'.repeat(300), 20)).toHaveLength(20);
    expect(captionSnippet(null)).toBe('');
  });
});

describe('Reel preview card (rendered)', () => {
  const html = (props: Parameters<typeof ReelPreview>[0]) => renderToStaticMarkup(createElement(ReelPreview, props));

  it('a synced Reel: thumbnail, account, date, caption and real counts; the player is not loaded until asked', () => {
    const out = html({ url: REEL, details: { thumbnailUrl: 'https://cdn.example/t.jpg', username: 'edenglow', takenAt: '2026-11-20T10:00:00Z', caption: 'Bridal glow', viewCount: 4321, likeCount: 210, commentsCount: null } });
    expect(out).toContain('src="https://cdn.example/t.jpg"');
    expect(out).toContain('@edenglow');
    expect(out).toContain('20 Nov 2026');
    expect(out).toContain('Bridal glow');
    expect(out).toContain('4,321');
    expect(out).toContain('210');
    expect(out).toContain(NOT_AVAILABLE); // comments
    expect(out).toContain('Play here');
    expect(out).toContain(`href="${REEL}"`);
    expect(out).not.toContain('<iframe'); // no Instagram request until the visitor presses Play
  });
  it('an unsynced Reel: a branded placeholder, never a blank box, and every count "Not available"', () => {
    const out = html({ url: REEL, variant: 'admin' });
    expect(out).toContain('rp-placeholder');
    expect(out.match(/Not available/g)).toHaveLength(3);
    expect(out).not.toContain('<iframe');
  });
  it('loading: the frame stays hidden behind the preview with a loading message', () => {
    const out = html({ url: REEL, autoPlay: true, showMetrics: false });
    expect(out).toContain('src="https://www.instagram.com/reel/C8k1234abcd/embed/"');
    expect(out).toContain('aria-hidden="true"');
    expect(out).not.toContain('rp-frame is-ready');
    expect(out).toContain('Loading Instagram player');
    expect(out).not.toContain('Views');
  });
  it('an unusable link: no frame, a clear message and "Open on Instagram"', () => {
    const out = html({ url: 'https://example.com/not-instagram' });
    expect(out).not.toContain('<iframe');
    expect(out).toContain('This isn’t an Instagram Reel link');
    expect(out).toContain('Open on Instagram');
    expect(out).not.toContain('Play here');
  });
});

describe('synced details on the public gallery', () => {
  it('carries Instagram’s counts through and leaves missing ones empty', () => {
    const g = toGalleryItem('ig_1', { kind: 'video', isReel: true, mediaUrl: null, thumbnailUrl: 'https://cdn.example/t.jpg', permalink: REEL, caption: 'Hi', takenAt: '2026-11-01T00:00:00Z', category: null, featured: false, sortOrder: 1, likeCount: 5, commentsCount: 2, viewCount: null })!;
    expect(g).toMatchObject({ likeCount: 5, commentsCount: 2, viewCount: undefined });
    expect(toReelDetails(g, 'edenglow')).toMatchObject({ thumbnailUrl: 'https://cdn.example/t.jpg', username: 'edenglow', likeCount: 5, commentsCount: 2, viewCount: null });
  });
});

/* ---------------- admin Gallery: counts and filters ---------------- */
const r2 = (i: number, over: Partial<R2MediaItem> = {}): R2MediaItem =>
  ({ id: `m${i}`, fileName: `f${i}`, originalFileName: `photo-${i}.jpg`, mediaType: i % 4 === 0 ? 'VIDEO' : 'IMAGE', storageProvider: 'CLOUDFLARE_R2', storageKey: `k${i}`, publicUrl: `https://r2.example/${i}`, mimeType: 'image/jpeg', sizeBytes: 1000, status: i % 3 === 0 ? 'HIDDEN' : 'PUBLISHED', sortOrder: i, createdAt: '2026-12-01', updatedAt: '2026-12-01', createdBy: 'o', title: i === 7 ? 'Bridal look' : undefined, category: i % 2 ? 'Hair' : 'Nails', ...over }) as R2MediaItem;
const vid = (i: number, over: Partial<GalleryVideo> = {}): GalleryVideo => ({ id: `vid_C${i}xx`, shortcode: `C${i}xx`, instagramUrl: `https://www.instagram.com/reel/C${i}xx/`, postType: i % 5 === 0 ? 'VIDEO' : 'REEL', status: i % 2 ? 'HIDDEN' : 'PUBLISHED', sortOrder: i, createdAt: '2026-12-01', updatedAt: '2026-12-01', createdBy: 'o', ...over });

describe('Gallery Management: Cloudflare R2 tab', () => {
  it('zero items', () => {
    expect(r2Stats([])).toEqual({ total: 0, images: 0, videos: 0, published: 0, hidden: 0 });
    expect(filterR2([], { type: 'ALL', status: 'ALL', q: '' })).toEqual([]);
  });
  it('many items: the cards add up and the filters combine', () => {
    const items = Array.from({ length: 600 }, (_, i) => r2(i));
    const s = r2Stats(items);
    expect(s.total).toBe(600);
    expect(s.images + s.videos).toBe(600);
    expect(s.published + s.hidden).toBe(600);
    expect(s.videos).toBe(150);
    expect(s.hidden).toBe(200);
    const vids = filterR2(items, { type: 'VIDEO', status: 'HIDDEN', q: '' });
    expect(vids.every((m) => m.mediaType === 'VIDEO' && m.status === 'HIDDEN')).toBe(true);
    expect(vids).toHaveLength(50); // multiples of 12
    expect(filterR2(items, { type: 'ALL', status: 'ALL', q: 'bridal' }).map((m) => m.id)).toEqual(['m7']);
    expect(filterR2(items, { type: 'ALL', status: 'ALL', q: '  NAILS ' })).toHaveLength(300);
  });
});

describe('Gallery Management: Instagram Reels tab', () => {
  const row = (code: string, caption: string): GalleryMediaRow => ({ id: `ig_${code}`, kind: 'video', isReel: true, productType: 'REELS', caption, permalink: `https://www.instagram.com/reel/${code}/`, mediaUrl: null, thumbnailUrl: null, children: [], takenAt: '', available: true, syncedAt: null, likeCount: 3, commentsCount: 1, viewCount: null, metricsAt: null, status: 'published', category: null, featured: false, altText: '', sortOrder: 0 });
  it('zero Reels', () => {
    expect(reelStats([], {})).toEqual({ total: 0, published: 0, hidden: 0, synced: 0 });
  });
  it('many Reels: totals, synced count, search in synced captions', () => {
    const videos = Array.from({ length: 120 }, (_, i) => vid(i));
    const synced = { C4xx: row('C4xx', 'Keratin smoothing reveal'), C8xx: row('C8xx', 'Nail art') };
    expect(reelStats(videos, synced)).toEqual({ total: 120, published: 60, hidden: 60, synced: 2 });
    expect(filterReels(videos, synced, { type: 'ALL', status: 'ALL', q: 'keratin' }).map((v) => v.id)).toEqual(['vid_C4xx']);
    expect(filterReels(videos, synced, { type: 'VIDEO', status: 'ALL', q: '' })).toHaveLength(24);
    expect(filterReels(videos, synced, { type: 'REEL', status: 'HIDDEN', q: '' }).every((v) => v.postType === 'REEL' && v.status === 'HIDDEN')).toBe(true);
  });
  it('explains exactly why views are missing after "Refresh stats"', () => {
    const base = { results: [{ id: 'ig_1', found: true, likeCount: 1, commentsCount: 0, viewCount: null }], metricsAt: 'now' };
    expect(metricsNotice({ ...base, viewsStatus: 'ok' }).tone).toBe('ok');
    expect(metricsNotice({ ...base, viewsStatus: 'not-enabled' }).text).toContain('INSTAGRAM_INSIGHTS');
    expect(metricsNotice({ ...base, viewsStatus: 'not-permitted' }).text).toContain('instagram_business_manage_insights');
    expect(mergeRefreshes([{ ...base, viewsStatus: 'ok' }, { ...base, viewsStatus: 'not-permitted' }])).toMatchObject({ viewsStatus: 'not-permitted', results: [{}, {}] });
  });
});

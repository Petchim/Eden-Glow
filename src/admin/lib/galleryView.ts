/* Gallery Management: counts and filters for the two tabs (pure, tested in tests/galleryView.test.ts). */
import type { R2MediaItem } from '../../types/media.ts';
import type { GalleryVideo } from '../../types/video.ts';
import type { GalleryMediaRow, MetricsRefresh } from '../api/galleryTypes.ts';

export type TypeFilter = 'ALL' | 'IMAGE' | 'VIDEO';
export type StatusFilter = 'ALL' | 'PUBLISHED' | 'HIDDEN';
export type ReelTypeFilter = 'ALL' | 'REEL' | 'VIDEO';

export interface R2Stats {
  total: number;
  images: number;
  videos: number;
  published: number;
  hidden: number;
}

export function r2Stats(items: R2MediaItem[]): R2Stats {
  const images = items.filter((m) => m.mediaType === 'IMAGE').length;
  const published = items.filter((m) => m.status === 'PUBLISHED').length;
  return { total: items.length, images, videos: items.length - images, published, hidden: items.length - published };
}

const norm = (s: string | null | undefined) => String(s || '').toLowerCase();

export function filterR2(items: R2MediaItem[], f: { type: TypeFilter; status: StatusFilter; q: string }): R2MediaItem[] {
  const q = f.q.trim().toLowerCase();
  return items.filter(
    (m) =>
      (f.type === 'ALL' || m.mediaType === f.type) &&
      (f.status === 'ALL' || m.status === f.status) &&
      (!q || norm(m.title).includes(q) || norm(m.originalFileName).includes(q) || norm(m.category).includes(q)),
  );
}

export interface ReelStats {
  total: number;
  published: number;
  hidden: number;
  /** Reels the Instagram API has synced (these have real counts). */
  synced: number;
}

export function reelStats(videos: GalleryVideo[], synced: Record<string, GalleryMediaRow>): ReelStats {
  const published = videos.filter((v) => v.status === 'PUBLISHED').length;
  return { total: videos.length, published, hidden: videos.length - published, synced: videos.filter((v) => !!synced[v.shortcode]).length };
}

export function filterReels(videos: GalleryVideo[], synced: Record<string, GalleryMediaRow>, f: { type: ReelTypeFilter; status: StatusFilter; q: string }): GalleryVideo[] {
  const q = f.q.trim().toLowerCase();
  return videos.filter(
    (v) =>
      (f.type === 'ALL' || v.postType === f.type) &&
      (f.status === 'ALL' || v.status === f.status) &&
      (!q || norm(v.shortcode).includes(q) || norm(v.instagramUrl).includes(q) || norm(synced[v.shortcode]?.caption).includes(q)),
  );
}

/** What "Refresh stats" achieved, in words the owner can act on. */
export function metricsNotice(r: MetricsRefresh): { tone: 'ok' | 'info'; text: string } {
  const found = r.results.filter((x) => x.found).length;
  const base = `Statistics refreshed from Instagram for ${found} Reel${found === 1 ? '' : 's'}.`;
  switch (r.viewsStatus) {
    case 'ok':
      return { tone: 'ok', text: `${base} Views, likes and comments are Instagram’s own numbers.` };
    case 'not-enabled':
      return { tone: 'info', text: `${base} Likes and comments are updated. Views are “Not available”: the Worker is not set to ask Instagram for insights (INSTAGRAM_INSIGHTS = "on", then reconnect Instagram).` };
    case 'not-permitted':
      return { tone: 'info', text: `${base} Likes and comments are updated. Instagram refused to share views: reconnect Instagram and allow the “insights” permission (instagram_business_manage_insights) in the Meta app.` };
    default:
      return { tone: 'info', text: `${base} Likes and comments are updated. Instagram did not return views this time; try again later.` };
  }
}

/** Several "Refresh stats" calls (8 Reels each) as one answer; the least complete views status wins. */
export function mergeRefreshes(parts: MetricsRefresh[]): MetricsRefresh {
  const order: MetricsRefresh['viewsStatus'][] = ['not-permitted', 'not-enabled', 'unavailable', 'ok'];
  const viewsStatus = order.find((st) => parts.some((p) => p.viewsStatus === st)) ?? 'ok';
  return { results: parts.flatMap((p) => p.results), viewsStatus, metricsAt: parts[parts.length - 1]?.metricsAt ?? '' };
}

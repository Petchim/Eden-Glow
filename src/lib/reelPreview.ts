/* =====================================================================
   INSTAGRAM REEL PREVIEW — shared helpers (no React, no Firebase)
   ---------------------------------------------------------------------
   Used by the admin Gallery and the public Gallery. Nothing here
   downloads or re-hosts a video: playback is Instagram's own embed
   player (https://www.instagram.com/<reel|p>/<code>/embed/), and the
   statistics are only ever what Instagram's API returned and the
   Worker stored. A number Instagram did not give us is "Not available",
   never 0 and never an estimate.
   ===================================================================== */
import { parseInstagramUrl } from '../utils/instagram.ts';

export const NOT_AVAILABLE = 'Not available';

/** Instagram details for one Reel, when the Instagram API has synced it. */
export interface ReelDetails {
  thumbnailUrl?: string | null;
  caption?: string | null;
  /** Instagram account, without "@". */
  username?: string | null;
  /** When it was posted (ISO). */
  takenAt?: string | null;
  likeCount?: number | null;
  commentsCount?: number | null;
  viewCount?: number | null;
  /** When the counts were last read from Instagram (ISO). */
  metricsAt?: string | null;
}

/** The shortcode in a Reel / post link, or null when the link is not an Instagram post. */
export function shortcodeOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const p = parseInstagramUrl(url);
  return p.valid ? p.shortcode : null;
}

/** Instagram's official embed player for a post (no script, no download, Instagram serves the video). */
export function embedSrc(shortcode: string, postType: 'REEL' | 'VIDEO' = 'REEL'): string {
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(shortcode)) throw new Error('Invalid Instagram shortcode');
  return `https://www.instagram.com/${postType === 'REEL' ? 'reel' : 'p'}/${shortcode}/embed/`;
}

/** The permalinks Instagram's API may store for a shortcode (used to find a synced post). */
export function permalinkVariants(shortcode: string): string[] {
  return ['reel', 'p', 'tv'].map((k) => `https://www.instagram.com/${k}/${shortcode}/`);
}

/** Index synced posts by shortcode, from their Instagram permalinks. */
export function byShortcode<T extends { permalink?: string | null }>(posts: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const p of posts) {
    const code = shortcodeOf(p.permalink);
    if (code && !out.has(code)) out.set(code, p);
  }
  return out;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** A count for display: "1,520" (or "Not available" when Instagram did not provide it). */
export function metricText(n: number | null | undefined): string {
  return isCount(n) ? Math.floor(n).toLocaleString('en-IN') : NOT_AVAILABLE;
}

/** A short count for tight spaces: 950, 1.5K, 12K, 1.2M (or "Not available"). */
export function compactCount(n: number | null | undefined): string {
  if (!isCount(n)) return NOT_AVAILABLE;
  const v = Math.floor(n);
  if (v < 1000) return String(v);
  const fmt = (x: number, unit: string) => `${x >= 10 ? Math.round(x) : Math.round(x * 10) / 10}${unit}`;
  return v < 1e6 ? fmt(v / 1e3, 'K') : fmt(v / 1e6, 'M');
}

/** The metrics row of a Reel, in display order. */
export function reelMetrics(d: ReelDetails | null | undefined): { key: 'views' | 'likes' | 'comments'; label: string; value: number | null }[] {
  return [
    { key: 'views', label: 'Views', value: isCount(d?.viewCount) ? d!.viewCount! : null },
    { key: 'likes', label: 'Likes', value: isCount(d?.likeCount) ? d!.likeCount! : null },
    { key: 'comments', label: 'Comments', value: isCount(d?.commentsCount) ? d!.commentsCount! : null },
  ];
}

/** "5 Dec 2026" for an ISO date, or '' when missing/invalid. */
export function postedDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

/** First caption line without trailing hashtags, shortened for a card. */
export function captionSnippet(caption: string | null | undefined, max = 140): string {
  const line = String(caption || '').split(/\r?\n/).find((l) => l.replace(/[#@]\S+/g, '').trim()) || '';
  const text = line.replace(/(\s*[#@]\S+)+\s*$/g, '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Instagram's embed page tells its parent when it has rendered, with a postMessage
 * {"type":"MEASURE","details":{"height":N}} from https://www.instagram.com. Until that arrives
 * the frame is kept hidden behind the preview, so a visitor never sees a blank white box.
 */
export function isEmbedRendered(origin: string, data: unknown): boolean {
  if (!/^https:\/\/(www\.)?instagram\.com$/.test(origin)) return false;
  let msg: unknown = data;
  if (typeof data === 'string') {
    try {
      msg = JSON.parse(data);
    } catch {
      return false;
    }
  }
  const m = msg as { type?: unknown; details?: { height?: unknown } } | null;
  return !!m && m.type === 'MEASURE' && typeof m.details?.height === 'number' && m.details.height > 0;
}

/** How long to wait for Instagram's player before offering "Open on Instagram" instead. */
export const EMBED_TIMEOUT_MS = 9000;

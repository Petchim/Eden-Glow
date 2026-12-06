/* =====================================================================
   CURATED REELS → SYNCED INSTAGRAM DETAILS (public site)
   ---------------------------------------------------------------------
   The owner adds Reels to the Videos tab by link. When the Instagram
   API has also synced that Reel, its thumbnail, caption, date and real
   counts are shown with it. Looked up in the Worker's public cache
   (no Firestore reads); otherwise one Firestore query per 10 Reels.
   Nothing found → the Reel still shows, just without those details.
   ===================================================================== */
import type { GalleryImage } from '../types/content.ts';
import { cacheConfigured } from './galleryCache.ts';
import { firebaseConfigured } from './firebaseConfig.ts';
import { byShortcode, permalinkVariants, type ReelDetails } from './reelPreview.ts';

export const toReelDetails = (g: GalleryImage, username?: string | null): ReelDetails => ({
  thumbnailUrl: g.src || null,
  caption: g.fullCaption || g.caption || null,
  username: username || null,
  takenAt: g.takenAt || null,
  likeCount: g.likeCount ?? null,
  commentsCount: g.commentsCount ?? null,
  viewCount: g.viewCount ?? null,
});

/** Synced details by shortcode, for the shortcodes given. Never throws: a failed lookup = no details. */
export async function findSyncedReels(codes: string[]): Promise<Map<string, GalleryImage>> {
  const wanted = new Set(codes.filter((c) => /^[A-Za-z0-9_-]{3,64}$/.test(c)));
  if (!wanted.size) return new Map();
  if (cacheConfigured()) {
    try {
      const cache = await import('./galleryCache.ts');
      const front = await cache.loadFront();
      const found = byShortcode(front.featured);
      for (const pid of front.pages.slice(0, 5)) {
        if ([...wanted].every((c) => found.has(c))) break;
        for (const [k, v] of byShortcode(await cache.loadPage(pid))) if (!found.has(k)) found.set(k, v);
      }
      return new Map([...found].filter(([k]) => wanted.has(k)));
    } catch (e) {
      console.warn('[gallery] Instagram details unavailable from the cache', e);
    }
  }
  if (!firebaseConfigured()) return new Map();
  try {
    const fs = await import('./publicGallery.ts');
    const items = await fs.findPublishedByPermalinks([...wanted].flatMap(permalinkVariants));
    return new Map([...byShortcode(items)].filter(([k]) => wanted.has(k)));
  } catch (e) {
    console.warn('[gallery] Instagram details unavailable', e);
    return new Map();
  }
}

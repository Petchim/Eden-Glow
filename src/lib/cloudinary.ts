/* =====================================================================
   CLOUDINARY DELIVERY — optimised URLs for uploaded gallery media.
   ---------------------------------------------------------------------
   The stored publicUrl is always the untouched original. For display we
   add Cloudinary transformations in the URL:
     f_auto   best format the browser supports (AVIF/WebP/…)
     q_auto   visually lossless automatic quality
     c_limit  shrink to the width asked for, never enlarge
   Videos play from the original file (see cldVideo). Non-Cloudinary URLs
   (old R2 records, site images) pass through as-is.
   ===================================================================== */

export const CLOUDINARY_CLOUD_NAME = 'vhu4lc1h';

const BASE = `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/`;

export const isCloudinaryUrl = (url: string | undefined | null): url is string => !!url && url.startsWith(BASE);

function withTransform(url: string, kind: 'image' | 'video', t: string): string {
  const marker = `/${kind}/upload/`;
  const i = url.indexOf(marker);
  if (!isCloudinaryUrl(url) || i < 0) return url;
  return url.slice(0, i + marker.length) + t + '/' + url.slice(i + marker.length);
}

/** A photo at most `width` px wide, in the best format and quality for the browser. */
export function cldImage(url: string, width: number): string {
  return withTransform(url, 'image', `f_auto,q_auto,c_limit,w_${Math.round(width)}`);
}

/** srcset for responsive photos (widths in px). */
export function cldSrcSet(url: string, widths: number[] = [480, 960, 1600]): string | undefined {
  if (!isCloudinaryUrl(url)) return undefined;
  return widths.map((w) => `${cldImage(url, w)} ${w}w`).join(', ');
}

/** A video is played from its original file: on the Free plan Cloudinary refuses on-the-fly
    transformations of large videos, and the original always plays. Only the poster is transformed. */
export function cldVideo(url: string): string {
  return url;
}

/** A poster frame (first frame) for an uploaded video, or undefined for non-Cloudinary videos. */
export function cldPoster(url: string, width = 960): string | undefined {
  if (!isCloudinaryUrl(url) || !url.includes('/video/upload/')) return undefined;
  return withTransform(url, 'video', `so_0,f_auto,q_auto,c_limit,w_${Math.round(width)}`).replace(/\.[a-z0-9]+$/i, '.jpg');
}

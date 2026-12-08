import { useEffect, useState } from 'react';
import type { Photo } from '../../types/content.ts';
import Img from '../ui/Img.tsx';

/* A service's photo: the one uploaded in the admin when there is one; otherwise — or if it fails
   to load — the photo of its studio category; and if that fails too, the branded panel that
   <Img> shows. Used on the website menu and on the admin service cards. */
export default function ServiceThumb({ src, fallback, className = '', sizes }: { src: string; fallback: Photo; className?: string; sizes?: string }) {
  const [ownFailed, setOwnFailed] = useState(false);
  useEffect(() => setOwnFailed(false), [src]);
  if (src && !ownFailed) return <Img key={src} src={src} alt="" className={className} sizes={sizes} onFail={() => setOwnFailed(true)} />;
  return <Img key="category" src={fallback.src} srcSet={fallback.srcSet} position={fallback.position} alt="" className={className} sizes={sizes} />;
}

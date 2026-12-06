/* =====================================================================
   REEL PREVIEW — one Instagram Reel, admin and public alike.
   ---------------------------------------------------------------------
   1. A preview card first: the Reel's thumbnail (when the Instagram API
      has synced it) or a branded placeholder, plus account, date,
      caption and the real counts ("Not available" when Instagram
      didn't provide one).
   2. "Play here" loads Instagram's own embed player in a frame. The
      frame stays hidden behind the preview until Instagram reports it
      has rendered (MEASURE message), so there is never a blank white
      box. If Instagram doesn't render it (private, deleted, blocked or
      slow), the card says so and offers "Open on Instagram".
   No video is downloaded or re-hosted; Instagram serves the player.
   ===================================================================== */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Icon from './ui/Icon.tsx';
import { captionSnippet, EMBED_TIMEOUT_MS, embedSrc, isEmbedRendered, metricText, postedDate, reelMetrics, shortcodeOf, type ReelDetails } from '../lib/reelPreview.ts';
import './ReelPreview.css';

export type ReelPlayState = 'idle' | 'loading' | 'ready' | 'failed';

export interface ReelPreviewProps {
  /** The Reel / video post link on Instagram. */
  url: string;
  postType?: 'REEL' | 'VIDEO';
  /** Synced Instagram details, when known. */
  details?: ReelDetails | null;
  /** Show the views / likes / comments row. */
  showMetrics?: boolean;
  /** Admin cards are denser; public cards are roomier. */
  variant?: 'admin' | 'public';
  /** Extra content under the details (e.g. admin buttons). */
  children?: ReactNode;
  /** Small labels over the preview (e.g. status). */
  badges?: ReactNode;
  className?: string;
  /** Load the player straight away (e.g. a preview inside a dialog). */
  autoPlay?: boolean;
}

export default function ReelPreview({ url, postType = 'REEL', details, showMetrics = true, variant = 'public', children, badges, className = '', autoPlay = false }: ReelPreviewProps) {
  const code = shortcodeOf(url);
  const [state, setState] = useState<ReelPlayState>(autoPlay && code ? 'loading' : 'idle');
  const [height, setHeight] = useState<number | null>(null);
  const [thumbBroken, setThumbBroken] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    setState(autoPlay && code ? 'loading' : 'idle');
    setHeight(null);
    setThumbBroken(false);
  }, [url, code, autoPlay]);

  useEffect(() => {
    if (state !== 'loading' && state !== 'ready') return undefined;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      if (!isEmbedRendered(e.origin, e.data)) return;
      try {
        const h = (typeof e.data === 'string' ? JSON.parse(e.data) : e.data).details.height as number;
        setHeight(Math.min(Math.max(Math.round(h), 240), 1400));
      } catch {
        /* keep the default height */
      }
      setState('ready');
    };
    window.addEventListener('message', onMessage);
    const timer = state === 'loading' ? window.setTimeout(() => setState((s) => (s === 'loading' ? 'failed' : s)), EMBED_TIMEOUT_MS) : undefined;
    return () => {
      window.removeEventListener('message', onMessage);
      if (timer) window.clearTimeout(timer);
    };
  }, [state]);

  const thumb = !thumbBroken && details?.thumbnailUrl ? details.thumbnailUrl : null;
  const caption = captionSnippet(details?.caption, variant === 'admin' ? 110 : 150);
  const date = postedDate(details?.takenAt);
  const kindLabel = postType === 'REEL' ? 'Instagram Reel' : 'Instagram video';
  const showFrame = !!code && (state === 'loading' || state === 'ready');

  return (
    <article className={`rp rp--${variant} ${className}`.trim()} data-state={state}>
      <div className={`rp-media ${state === 'ready' ? 'is-playing' : ''}`} style={state === 'ready' && height ? { height } : undefined}>
        {state !== 'ready' && (
          <div className="rp-poster">
            {thumb ? (
              <img src={thumb} alt={caption ? `${kindLabel}: ${caption}` : kindLabel} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setThumbBroken(true)} />
            ) : (
              <div className="rp-placeholder" aria-hidden="true">
                <Icon name="instagram" size={34} />
                <span>{kindLabel}</span>
              </div>
            )}
            {badges && <div className="rp-badges">{badges}</div>}

            {state === 'idle' && code && (
              <button type="button" className="rp-play" onClick={() => setState('loading')} aria-label={`Play this ${kindLabel} here`}>
                <span className="rp-play-ico">
                  <Icon name="play" size={22} />
                </span>
                <span className="rp-play-text">Play here</span>
              </button>
            )}
            {state === 'loading' && (
              <div className="rp-overlay" role="status" aria-live="polite">
                <span className="rp-spinner" aria-hidden="true" />
                <span>Loading Instagram player…</span>
              </div>
            )}
            {(state === 'failed' || !code) && (
              <div className="rp-overlay rp-overlay--fail" role="status" aria-live="polite">
                <strong>{code ? 'Instagram didn’t show the player here' : 'This isn’t an Instagram Reel link'}</strong>
                <span>{code ? 'The Reel may be private, removed or blocked from embedding. You can still watch it on Instagram.' : 'Check the link that was saved.'}</span>
                <span className="rp-overlay-actions">
                  {code && (
                    <button type="button" className="rp-btn rp-btn--ghost" onClick={() => setState('loading')}>
                      Try again
                    </button>
                  )}
                  <a className="rp-btn" href={url} target="_blank" rel="noopener noreferrer">
                    Open on Instagram
                  </a>
                </span>
              </div>
            )}
          </div>
        )}
        {showFrame && (
          <iframe
            ref={frame}
            className={`rp-frame ${state === 'ready' ? 'is-ready' : ''}`}
            src={embedSrc(code!, postType)}
            title={`${kindLabel} player`}
            loading="lazy"
            allow="autoplay; encrypted-media; picture-in-picture; clipboard-write; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            scrolling="no"
            aria-hidden={state !== 'ready'}
            tabIndex={state === 'ready' ? 0 : -1}
          />
        )}
      </div>

      <div className="rp-body">
        <div className="rp-meta">
          <span className="rp-kind">
            <Icon name="instagram" size={13} /> {details?.username ? `@${details.username}` : kindLabel}
          </span>
          {date && <time dateTime={details?.takenAt || undefined}>{date}</time>}
        </div>
        {caption && <p className="rp-caption">{caption}</p>}
        {showMetrics && (
          <dl className="rp-metrics">
            {reelMetrics(details).map((m) => (
              <div key={m.key} className={m.value === null ? 'is-na' : ''}>
                <dt>{m.label}</dt>
                <dd>{metricText(m.value)}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="rp-links">
          <a href={url} target="_blank" rel="noopener noreferrer" className="rp-open">
            Open on Instagram <Icon name="arrow" size={12} />
            <span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          {state === 'ready' && (
            <button type="button" className="rp-link-btn" onClick={() => setState('idle')}>
              Close player
            </button>
          )}
        </div>
        {children}
      </div>
    </article>
  );
}

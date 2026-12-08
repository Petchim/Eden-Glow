/* =====================================================================
   GALLERY MANAGEMENT
   ---------------------------------------------------------------------
   Two tabs:
   • Uploaded Media — photos and videos the studio uploads, stored in
     Cloudinary (upload, preview, publish/hide, edit title/category,
     order, delete). Older Cloudflare R2 records are listed as before.
   • Instagram Reels — Reels added by link. Each shows Instagram's own
     player on demand, plus the thumbnail, caption, date and real
     views / likes / comments when the Instagram API has synced that
     Reel ("Not available" otherwise — nothing is ever estimated).
   ===================================================================== */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import AIcon, { type AIconName } from '../components/AIcon.tsx';
import { Badge, Confirm, Empty, ErrorNote, Field, Loading, Modal, PageHeader, Segmented, StatCard, Pagination } from '../components/ui.tsx';
import ReelPreview from '../../components/ReelPreview.tsx';
import { api, type ApiError } from '../api/index.ts';
import type { GalleryMediaRow, InstagramStatus, MetricsRefresh } from '../api/galleryTypes.ts';
import type { MediaPublishStatus, MediaType, R2MediaItem } from '../../types/media.ts';
import type { GalleryVideo, VideoStatus } from '../../types/video.ts';
import { parseInstagramUrl } from '../../utils/instagram.ts';
import { validateMediaFile } from '../../config/media.ts';
import { cldImage, cldPoster, cldVideo } from '../../lib/cloudinary.ts';
import { asApiError, useAction, useAdminTitle, usePagedList } from '../hooks.ts';
import { useAuth } from '../auth.tsx';
import { fmtDateTime } from '../lib/format.ts';
import { filterR2, filterReels, mergeRefreshes, metricsNotice, r2Stats, reelStats, type ReelTypeFilter, type StatusFilter, type TypeFilter } from '../lib/galleryView.ts';
import type { ReelDetails } from '../../lib/reelPreview.ts';

type Tab = 'R2_MEDIA' | 'INSTAGRAM';
type Notice = { tone: 'ok' | 'info' | 'error'; text: string };

/** Messages for /admin/gallery?instagram=<result>, where the Worker sends the owner back after Instagram. */
const CONNECT_RESULT: Record<string, Notice> = {
  connected: { tone: 'ok', text: 'Instagram is connected. The first import has started; Reels you added here get their statistics once they are synced.' },
  denied: { tone: 'info', text: 'Instagram was not connected: access was not allowed on Instagram’s page.' },
  expired: { tone: 'info', text: 'The Instagram sign-in took too long. Please press Connect Instagram again.' },
  'not-business': { tone: 'error', text: 'Only Instagram Business or Creator accounts can be connected. Switch the account to a professional account in the Instagram app, then connect again.' },
  error: { tone: 'error', text: 'Instagram could not be connected. Check the Meta app ID, secret and redirect URI on the Worker, then try again.' },
};

const CATEGORIES = ['Hair', 'Skin', 'Nails', 'Lashes', 'Makeup', 'Salon Interior', 'Transformations'];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

const reelDetails = (row: GalleryMediaRow | undefined, username: string | null): ReelDetails | null =>
  row
    ? {
        thumbnailUrl: row.thumbnailUrl,
        caption: row.caption,
        username,
        takenAt: row.takenAt,
        likeCount: row.likeCount,
        commentsCount: row.commentsCount,
        viewCount: row.viewCount,
        metricsAt: row.metricsAt,
      }
    : username
      ? { username }
      : null;

export default function GalleryAdmin() {
  useAdminTitle('Gallery Management');
  const { expired } = useAuth();
  const action = useAction();
  const [params, setParams] = useSearchParams();
  const connectResult = params.get('instagram');
  const [tab, setTab] = useState<Tab>(connectResult ? 'INSTAGRAM' : 'R2_MEDIA');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(connectResult ? (CONNECT_RESULT[connectResult] ?? CONNECT_RESULT.error) : null);
  useEffect(() => {
    if (connectResult) setParams({}, { replace: true }); // don't show it again on reload
  }, [connectResult, setParams]);

  /* ---------- Cloudflare R2 media ---------- */
  const [mediaItems, setMediaItems] = useState<R2MediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);
  const [mediaError, setMediaError] = useState<ApiError | null>(null);
  const [mType, setMType] = useState<TypeFilter>('ALL');
  const [mStatus, setMStatus] = useState<StatusFilter>('ALL');
  const [mQuery, setMQuery] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [viewingMedia, setViewingMedia] = useState<R2MediaItem | null>(null);
  const [deletingMedia, setDeletingMedia] = useState<R2MediaItem | null>(null);
  const [editingMedia, setEditingMedia] = useState<R2MediaItem | null>(null);

  /* ---------- Instagram Reels ---------- */
  const [videos, setVideos] = useState<GalleryVideo[]>([]);
  const [videoLoading, setVideoLoading] = useState(true);
  const [videoError, setVideoError] = useState<ApiError | null>(null);
  const [synced, setSynced] = useState<Record<string, GalleryMediaRow>>({});
  const [syncedError, setSyncedError] = useState<string | null>(null);
  const [igStatus, setIgStatus] = useState<InstagramStatus | null>(null);
  const [vType, setVType] = useState<ReelTypeFilter>('ALL');
  const [vStatus, setVStatus] = useState<StatusFilter>('ALL');
  const [vQuery, setVQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [deletingVideo, setDeletingVideo] = useState<GalleryVideo | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fail = useCallback(
    (e: unknown) => {
      const err = asApiError(e);
      if (err.status === 401) expired();
      return err;
    },
    [expired],
  );

  const loadMedia = useCallback(async () => {
    setMediaLoading(true);
    setMediaError(null);
    try {
      setMediaItems(await api.media.list('ALL'));
    } catch (e) {
      setMediaError(fail(e));
    } finally {
      setMediaLoading(false);
    }
  }, [fail]);

  /** Synced Instagram details for the curated Reels (thumbnail, caption, real counts). */
  const loadSynced = useCallback(async (list: GalleryVideo[]) => {
    setSyncedError(null);
    if (!list.length) return setSynced({});
    try {
      setSynced(await api.gallery.byShortcodes(list.map((v) => v.shortcode)));
    } catch (e) {
      setSyncedError(asApiError(e).message);
    }
  }, []);

  const loadVideos = useCallback(async () => {
    setVideoLoading(true);
    setVideoError(null);
    try {
      const list = await api.videos.list('ALL');
      setVideos(list);
      void loadSynced(list);
    } catch (e) {
      setVideoError(fail(e));
    } finally {
      setVideoLoading(false);
    }
  }, [fail, loadSynced]);

  const loadIgStatus = useCallback(async () => {
    try {
      setIgStatus(await api.gallery.status());
    } catch {
      setIgStatus(null);
    }
  }, []);

  useEffect(() => {
    void loadMedia();
    void loadVideos();
    void loadIgStatus();
  }, [loadMedia, loadVideos, loadIgStatus]);

  /* ---------- R2 actions ---------- */
  const mStats = useMemo(() => r2Stats(mediaItems), [mediaItems]);
  const shownMedia = useMemo(() => filterR2(mediaItems, { type: mType, status: mStatus, q: mQuery }), [mediaItems, mType, mStatus, mQuery]);
  const mFiltered = mType !== 'ALL' || mStatus !== 'ALL' || !!mQuery.trim();
  const mediaPages = usePagedList(shownMedia, `${mType}|${mStatus}|${mQuery.trim()}`);

  const toggleMedia = async (item: R2MediaItem) => {
    const next: MediaPublishStatus = item.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED';
    setBusyId(item.id);
    const updated = await action.run(() => api.media.setStatus(item.id, next));
    setBusyId(null);
    if (updated) {
      setMediaItems((list) => list.map((m) => (m.id === updated.id ? updated : m)));
      setNotice({ tone: 'ok', text: next === 'PUBLISHED' ? 'Published: it now shows in the website gallery.' : 'Hidden: visitors no longer see it.' });
    }
  };
  const moveMedia = async (item: R2MediaItem, dir: 'UP' | 'DOWN') => {
    setBusyId(item.id);
    const ok = await action.run(() => api.media.reorder(item.id, dir));
    setBusyId(null);
    if (ok) void loadMedia();
  };
  const deleteMedia = async () => {
    if (!deletingMedia) return;
    const item = deletingMedia;
    setBusyId(item.id);
    const ok = await action.run(() => api.media.delete(item.id));
    setBusyId(null);
    setDeletingMedia(null);
    if (ok) {
      setNotice({ tone: 'ok', text: `Deleted “${item.title || item.originalFileName}” from the gallery${item.storageProvider === 'CLOUDINARY' ? ' and Cloudinary' : ''}.` });
      void loadMedia();
    }
  };

  /* ---------- Reel actions ---------- */
  const vStats = useMemo(() => reelStats(videos, synced), [videos, synced]);
  const shownReels = useMemo(() => filterReels(videos, synced, { type: vType, status: vStatus, q: vQuery }), [videos, synced, vType, vStatus, vQuery]);
  const vFiltered = vType !== 'ALL' || vStatus !== 'ALL' || !!vQuery.trim();
  const reelPages = usePagedList(shownReels, `${vType}|${vStatus}|${vQuery.trim()}`);
  const igUser = igStatus?.connected && igStatus.username ? igStatus.username : null;

  const toggleVideo = async (item: GalleryVideo) => {
    const next: VideoStatus = item.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED';
    setBusyId(item.id);
    const updated = await action.run(() => api.videos.setStatus(item.id, next));
    setBusyId(null);
    if (updated) {
      setVideos((list) => list.map((v) => (v.id === updated.id ? updated : v)));
      setNotice({ tone: 'ok', text: next === 'PUBLISHED' ? 'Reel published to the website gallery.' : 'Reel hidden from visitors.' });
    }
  };
  const moveVideo = async (item: GalleryVideo, dir: 'UP' | 'DOWN') => {
    setBusyId(item.id);
    const ok = await action.run(() => api.videos.reorder(item.id, dir));
    setBusyId(null);
    if (ok) void loadVideos();
  };
  const deleteVideo = async () => {
    if (!deletingVideo) return;
    const item = deletingVideo;
    setBusyId(item.id);
    const ok = await action.run(() => api.videos.delete(item.id));
    setBusyId(null);
    setDeletingVideo(null);
    if (ok) {
      setNotice({ tone: 'ok', text: 'Reel removed from the gallery (it stays on Instagram).' });
      void loadVideos();
    }
  };

  /** Fresh counts from Instagram for the synced Reels on screen (8 per Worker call). */
  const refreshStats = async () => {
    const ids = shownReels.map((v) => synced[v.shortcode]?.id).filter((x): x is string => !!x);
    if (!ids.length) {
      setNotice({ tone: 'info', text: 'None of these Reels has been synced from Instagram yet, so there are no statistics to refresh. Connect Instagram and run a sync first.' });
      return;
    }
    setRefreshing(true);
    setNotice(null);
    try {
      const parts: MetricsRefresh[] = [];
      for (let i = 0; i < ids.length && i < 40; i += 8) parts.push(await api.gallery.refreshMetrics(ids.slice(i, i + 8)));
      setNotice(metricsNotice(mergeRefreshes(parts)));
      await loadSynced(videos);
    } catch (e) {
      setNotice({ tone: 'error', text: fail(e).message });
    } finally {
      setRefreshing(false);
    }
  };

  const [igBusy, setIgBusy] = useState(false);
  const connectInstagram = async () => {
    setIgBusy(true);
    try {
      const { url } = await api.gallery.connect();
      window.location.assign(url); // Instagram's own page; the Worker brings the owner back here
    } catch (e) {
      setNotice({ tone: 'error', text: fail(e).message });
      setIgBusy(false);
    }
  };
  const syncInstagram = async () => {
    setIgBusy(true);
    try {
      const run = await api.gallery.syncNow();
      setNotice({ tone: run.status === 'failed' ? 'error' : 'ok', text: run.status === 'failed' ? run.error?.message || 'The sync failed.' : `Instagram checked: ${run.created} new, ${run.updated} updated.` });
      await Promise.all([loadIgStatus(), loadSynced(videos)]);
    } catch (e) {
      setNotice({ tone: 'error', text: fail(e).message });
    } finally {
      setIgBusy(false);
    }
  };

  const headerAction =
    tab === 'R2_MEDIA' ? (
      <button type="button" className="ad-btn ad-btn--primary" onClick={() => setUploadOpen(true)}>
        <AIcon name="plus" /> Upload Media
      </button>
    ) : (
      <button type="button" className="ad-btn ad-btn--primary" onClick={() => setAddOpen(true)}>
        <AIcon name="plus" /> Add Instagram Reel
      </button>
    );

  return (
    <div className="ad-page ad-gm">
      <PageHeader title="Gallery Management" sub="Photos and videos for the website gallery: your own uploads (stored in Cloudinary), and Reels from Instagram." actions={headerAction} />

      <div className="ad-gm-tabs" role="tablist" aria-label="Gallery source">
        <GmTab id="R2_MEDIA" active={tab} onSelect={setTab} icon="images" label="Uploaded Media" count={mStats.total} />
        <GmTab id="INSTAGRAM" active={tab} onSelect={setTab} icon="instagram" label="Instagram Reels" count={vStats.total} />
      </div>

      {notice && (
        <div className={`ad-alert ad-alert--${notice.tone} ad-gm-notice`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button type="button" className="ad-gm-notice-x" onClick={() => setNotice(null)} aria-label="Dismiss">
            <AIcon name="close" size={14} />
          </button>
        </div>
      )}
      {!addOpen && !uploadOpen && <ErrorNote error={action.error} />}

      {/* ===================== CLOUDFLARE R2 MEDIA ===================== */}
      {tab === 'R2_MEDIA' && (
        <section id="gm-panel-R2_MEDIA" role="tabpanel" aria-labelledby="gm-tab-R2_MEDIA" className="ad-gm-panel">
          <div className="ad-stats ad-stats--3">
            <StatCard icon="images" label="Total images & videos" value={mediaLoading ? '—' : mStats.total} foot={`${mStats.images} images · ${mStats.videos} videos`} />
            <StatCard icon="eye" tone="gold" label="Published" value={mediaLoading ? '—' : mStats.published} foot="Shown in the website gallery" />
            <StatCard icon="eyeOff" label="Hidden" value={mediaLoading ? '—' : mStats.hidden} foot="Not shown to visitors" />
          </div>

          <div className="ad-gm-toolbar">
            <label className="ad-search">
              <AIcon name="search" size={18} />
              <input type="search" placeholder="Search by title, file name or category" value={mQuery} onChange={(e) => setMQuery(e.target.value)} aria-label="Search media" />
            </label>
            <Segmented label="Media type" value={mType} onChange={setMType} options={[{ value: 'ALL', label: 'All types' }, { value: 'IMAGE', label: `Images (${mStats.images})` }, { value: 'VIDEO', label: `Videos (${mStats.videos})` }]} />
            <Segmented label="Visibility" value={mStatus} onChange={setMStatus} options={[{ value: 'ALL', label: 'Any status' }, { value: 'PUBLISHED', label: `Published (${mStats.published})` }, { value: 'HIDDEN', label: `Hidden (${mStats.hidden})` }]} />
          </div>

          {mediaLoading ? (
            <Loading rows={4} />
          ) : mediaError ? (
            <ErrorNote error={mediaError} onRetry={loadMedia} />
          ) : !mediaItems.length ? (
            <div className="ad-card">
              <Empty icon="images" title="No media uploaded yet" text="Upload photos or videos (stored in Cloudinary). Each one can be published to the website gallery or kept hidden." action={<button type="button" className="ad-btn ad-btn--primary ad-mt-s" onClick={() => setUploadOpen(true)}><AIcon name="plus" /> Upload Media</button>} />
            </div>
          ) : !shownMedia.length ? (
            <div className="ad-card">
              <Empty icon="search" title="Nothing matches these filters" text="Try another search or show all media." action={<ClearFilters onClick={() => (setMQuery(''), setMType('ALL'), setMStatus('ALL'))} />} />
            </div>
          ) : (
            <>
              {mFiltered && <p className="ad-muted ad-gm-count">{shownMedia.length} of {mStats.total} match these filters</p>}
              <div className="ad-gm-grid">
                {mediaPages.rows.map((item) => {
                  const isBusy = busyId === item.id;
                  const isPublished = item.status === 'PUBLISHED';
                  const name = item.title || item.originalFileName;
                  const pos = mediaItems.findIndex((m) => m.id === item.id);
                  return (
                    <article key={item.id} className="ad-gm-card">
                      <button type="button" className="ad-gm-thumb" onClick={() => setViewingMedia(item)} aria-label={`Preview ${name}`}>
                        {item.mediaType === 'IMAGE' ? (
                          <img src={cldImage(item.publicUrl, 640)} alt="" loading="lazy" decoding="async" />
                        ) : (
                          <>
                            <video src={cldVideo(item.publicUrl)} poster={item.thumbnailUrl || cldPoster(item.publicUrl, 640)} preload="metadata" muted playsInline />
                            <span className="ad-gm-play" aria-hidden="true">
                              <AIcon name="play" size={22} />
                            </span>
                          </>
                        )}
                        <span className="ad-gm-badges">
                          <Badge status={isPublished ? 'completed' : 'draft'}>{isPublished ? 'Published' : 'Hidden'}</Badge>
                          <Badge status="upcoming">{item.mediaType === 'IMAGE' ? 'Image' : 'Video'}</Badge>
                        </span>
                      </button>
                      <div className="ad-gm-body">
                        <h3 className="ad-gm-title" title={name}>{name}</h3>
                        <p className="ad-gm-meta">
                          {item.category && <span className="ad-gm-chip">{item.category}</span>}
                          <span>{formatBytes(item.sizeBytes)}</span>
                          <span>Added {fmtDateTime(item.createdAt)}</span>
                        </p>
                        <CardActions
                          busy={isBusy}
                          published={isPublished}
                          onToggle={() => toggleMedia(item)}
                          onUp={pos > 0 ? () => moveMedia(item, 'UP') : undefined}
                          onDown={pos < mediaItems.length - 1 ? () => moveMedia(item, 'DOWN') : undefined}
                          onDelete={() => setDeletingMedia(item)}
                          onEdit={() => setEditingMedia(item)}
                          name={name}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
              <Pagination {...mediaPages.pager} noun="items" />
            </>
          )}
        </section>
      )}

      {/* ===================== INSTAGRAM REELS ===================== */}
      {tab === 'INSTAGRAM' && (
        <section id="gm-panel-INSTAGRAM" role="tabpanel" aria-labelledby="gm-tab-INSTAGRAM" className="ad-gm-panel">
          <div className="ad-stats ad-stats--3">
            <StatCard icon="instagram" label="Total Reels" value={videoLoading ? '—' : vStats.total} foot={`${vStats.synced} with Instagram statistics`} />
            <StatCard icon="eye" tone="gold" label="Published Reels" value={videoLoading ? '—' : vStats.published} foot="Shown in the website gallery" />
            <StatCard icon="eyeOff" label="Hidden Reels" value={videoLoading ? '—' : vStats.hidden} foot="Not shown to visitors" />
          </div>

          <InstagramPanel status={igStatus} workerConfigured={api.gallery.workerConfigured()} refreshing={refreshing} onRefresh={refreshStats} canRefresh={vStats.synced > 0} syncedError={syncedError} busy={igBusy} onConnect={connectInstagram} onSync={syncInstagram} />

          <div className="ad-gm-toolbar">
            <label className="ad-search">
              <AIcon name="search" size={18} />
              <input type="search" placeholder="Search by caption, link or code" value={vQuery} onChange={(e) => setVQuery(e.target.value)} aria-label="Search Reels" />
            </label>
            <Segmented label="Post type" value={vType} onChange={setVType} options={[{ value: 'ALL', label: 'All posts' }, { value: 'REEL', label: 'Reels' }, { value: 'VIDEO', label: 'Video posts' }]} />
            <Segmented label="Visibility" value={vStatus} onChange={setVStatus} options={[{ value: 'ALL', label: 'Any status' }, { value: 'PUBLISHED', label: `Published (${vStats.published})` }, { value: 'HIDDEN', label: `Hidden (${vStats.hidden})` }]} />
          </div>

          {videoLoading ? (
            <Loading rows={3} />
          ) : videoError ? (
            <ErrorNote error={videoError} onRetry={loadVideos} />
          ) : !videos.length ? (
            <div className="ad-card">
              <Empty icon="instagram" title="No Instagram Reels added yet" text="Paste the link of a public Reel from your Instagram. Visitors play it with Instagram’s own player; nothing is downloaded." action={<button type="button" className="ad-btn ad-btn--primary ad-mt-s" onClick={() => setAddOpen(true)}><AIcon name="plus" /> Add Instagram Reel</button>} />
            </div>
          ) : !shownReels.length ? (
            <div className="ad-card">
              <Empty icon="search" title="No Reels match these filters" text="Try another search or show all Reels." action={<ClearFilters onClick={() => (setVQuery(''), setVType('ALL'), setVStatus('ALL'))} />} />
            </div>
          ) : (
            <>
              {vFiltered && <p className="ad-muted ad-gm-count">{shownReels.length} of {vStats.total} match these filters</p>}
              <div className="ad-gm-grid ad-gm-grid--reels">
                {reelPages.rows.map((item) => {
                  const isBusy = busyId === item.id;
                  const isPublished = item.status === 'PUBLISHED';
                  const row = synced[item.shortcode];
                  const pos = videos.findIndex((v) => v.id === item.id);
                  return (
                    <ReelPreview
                      key={item.id}
                      variant="admin"
                      url={item.instagramUrl}
                      postType={item.postType}
                      details={reelDetails(row, igUser)}
                      badges={
                        <>
                          <Badge status={isPublished ? 'completed' : 'draft'}>{isPublished ? 'Published' : 'Hidden'}</Badge>
                          <Badge status="upcoming">{item.postType === 'REEL' ? 'Reel' : 'Video post'}</Badge>
                        </>
                      }
                    >
                      <p className="ad-gm-reel-note">
                        {row ? (row.metricsAt || row.syncedAt ? `Statistics from Instagram, ${fmtDateTime(row.metricsAt || row.syncedAt)}` : 'Synced from Instagram') : 'Not synced from Instagram: statistics are not available for this Reel.'}
                        {row && !row.available && ' · No longer available on Instagram'}
                      </p>
                      <p className="ad-gm-meta">
                        <span>Added {fmtDateTime(item.createdAt)}</span>
                      </p>
                      <CardActions
                        busy={isBusy}
                        published={isPublished}
                        onToggle={() => toggleVideo(item)}
                        onUp={pos > 0 ? () => moveVideo(item, 'UP') : undefined}
                        onDown={pos < videos.length - 1 ? () => moveVideo(item, 'DOWN') : undefined}
                        onDelete={() => setDeletingVideo(item)}
                        name="this Reel"
                      />
                    </ReelPreview>
                  );
                })}
              </div>
              <Pagination {...reelPages.pager} noun="posts" />
            </>
          )}
        </section>
      )}

      {uploadOpen && (
        <UploadDialog
          onClose={() => setUploadOpen(false)}
          onDone={(n, status) => {
            setUploadOpen(false);
            setNotice({ tone: 'ok', text: `Uploaded ${n} file${n === 1 ? '' : 's'} to Cloudinary (${status === 'PUBLISHED' ? 'published' : 'hidden'}).` });
            void loadMedia();
          }}
          onSaved={() => void loadMedia()}
        />
      )}

      {editingMedia && (
        <EditMediaDialog
          item={editingMedia}
          onClose={() => setEditingMedia(null)}
          onDone={(updated) => {
            setEditingMedia(null);
            setMediaItems((list) => list.map((m) => (m.id === updated.id ? updated : m)));
            setNotice({ tone: 'ok', text: `Saved “${updated.title || updated.originalFileName}”.` });
          }}
        />
      )}

      {addOpen && (
        <AddReelDialog
          videos={videos}
          onClose={() => setAddOpen(false)}
          onDone={(v) => {
            setAddOpen(false);
            setNotice({ tone: 'ok', text: v.status === 'PUBLISHED' ? 'Reel added and published to the website gallery.' : 'Reel added as hidden.' });
            void loadVideos();
          }}
        />
      )}

      {viewingMedia && (
        <Modal open title={viewingMedia.title || viewingMedia.originalFileName} onClose={() => setViewingMedia(null)} wide>
          <div className="ad-gm-viewer">
            {viewingMedia.mediaType === 'IMAGE' ? (
              <img src={cldImage(viewingMedia.publicUrl, 1600)} alt={viewingMedia.title || viewingMedia.originalFileName} />
            ) : (
              <video src={cldVideo(viewingMedia.publicUrl)} poster={viewingMedia.thumbnailUrl || cldPoster(viewingMedia.publicUrl, 1280)} controls autoPlay playsInline />
            )}
          </div>
          <dl className="ad-kv ad-mt">
            <div>
              <dt>File</dt>
              <dd>{viewingMedia.originalFileName} · {formatBytes(viewingMedia.sizeBytes)} · {viewingMedia.mimeType}</dd>
            </div>
            <div>
              <dt>Public address</dt>
              <dd className="ad-gm-break">
                <a href={viewingMedia.publicUrl} target="_blank" rel="noopener noreferrer">{viewingMedia.publicUrl}</a>
              </dd>
            </div>
            <div>
              <dt>Storage</dt>
              <dd>{viewingMedia.storageProvider === 'CLOUDINARY' ? 'Cloudinary' : 'Cloudflare R2'}{viewingMedia.width && viewingMedia.height ? ` · ${viewingMedia.width} × ${viewingMedia.height} px` : ''}</dd>
            </div>
            <div>
              <dt>Storage key</dt>
              <dd className="ad-gm-break">{viewingMedia.storageKey}</dd>
            </div>
          </dl>
        </Modal>
      )}

      {deletingMedia && (
        <Confirm
          open
          title="Delete this media?"
          text={`“${deletingMedia.title || deletingMedia.originalFileName}” will be ${deletingMedia.storageProvider === 'CLOUDINARY' ? 'deleted from Cloudinary and ' : ''}removed from the gallery. This can’t be undone.`}
          confirmLabel="Delete"
          danger
          busy={busyId === deletingMedia.id}
          onConfirm={deleteMedia}
          onClose={() => setDeletingMedia(null)}
        />
      )}
      {deletingVideo && (
        <Confirm
          open
          title="Remove this Reel from the gallery?"
          text="It is only removed from the website gallery; the Reel stays on Instagram."
          confirmLabel="Remove"
          danger
          busy={busyId === deletingVideo.id}
          onConfirm={deleteVideo}
          onClose={() => setDeletingVideo(null)}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */

function GmTab({ id, active, onSelect, icon, label, count }: { id: Tab; active: Tab; onSelect: (t: Tab) => void; icon: AIconName; label: string; count: number }) {
  const on = active === id;
  return (
    <button type="button" role="tab" id={`gm-tab-${id}`} aria-selected={on} aria-controls={`gm-panel-${id}`} className={`ad-gm-tab ${on ? 'is-active' : ''}`} onClick={() => onSelect(id)}>
      <AIcon name={icon} size={18} />
      <span>{label}</span>
      <span className="ad-gm-tab-count">{count}</span>
    </button>
  );
}

function ClearFilters({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ad-btn ad-btn--soft ad-btn--sm ad-mt-s" onClick={onClick}>
      Clear filters
    </button>
  );
}

function CardActions({ busy, published, onToggle, onUp, onDown, onDelete, onEdit, name }: { busy: boolean; published: boolean; onToggle: () => void; onUp?: () => void; onDown?: () => void; onDelete: () => void; onEdit?: () => void; name: string }) {
  return (
    <div className="ad-gm-actions">
      <button type="button" className={`ad-btn ad-btn--sm ${published ? 'ad-btn--ghost' : 'ad-btn--primary'}`} disabled={busy} onClick={onToggle}>
        <AIcon name={published ? 'eyeOff' : 'check'} size={15} /> {published ? 'Hide' : 'Publish'}
      </button>
      <span className="ad-gm-actions-end">
        {onEdit && (
          <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm ad-gm-icon" disabled={busy} onClick={onEdit} aria-label={`Edit ${name}`} title="Edit title and category">
            <AIcon name="edit" size={15} />
          </button>
        )}
        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm ad-gm-icon" disabled={busy || !onUp} onClick={onUp} aria-label={`Move ${name} earlier`} title="Move earlier">
          <AIcon name="arrowUp" size={15} />
        </button>
        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm ad-gm-icon" disabled={busy || !onDown} onClick={onDown} aria-label={`Move ${name} later`} title="Move later">
          <AIcon name="arrowDown" size={15} />
        </button>
        <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm ad-gm-icon ad-gm-del" disabled={busy} onClick={onDelete} aria-label={`Delete ${name}`} title="Delete">
          <AIcon name="trash" size={15} />
        </button>
      </span>
    </div>
  );
}

/** Where Reel statistics come from, and what is missing for them. */
function InstagramPanel({ status, workerConfigured, refreshing, onRefresh, canRefresh, syncedError, busy, onConnect, onSync }: { status: InstagramStatus | null; workerConfigured: boolean; refreshing: boolean; onRefresh: () => void; canRefresh: boolean; syncedError: string | null; busy: boolean; onConnect: () => void; onSync: () => void }) {
  let tone: 'ok' | 'info' = 'info';
  let text: ReactNode;
  if (!workerConfigured) {
    text = <>Statistics (views, likes, comments) come from the Instagram API through the Instagram Worker, which this site build doesn’t know yet (<code>VITE_INSTAGRAM_API_URL</code> is empty). Reels still play with Instagram’s own player; their statistics show as “Not available”.</>;
  } else if (!status?.connected) {
    text = <>Instagram is not connected, so Reel statistics are “Not available”. Connect a Business or Creator Instagram account to the Worker, then sync, to show real views, likes and comments.</>;
  } else if (status.needsReconnect) {
    text = <>Instagram (@{status.username}) needs to be reconnected before statistics can be refreshed.</>;
  } else {
    tone = 'ok';
    text = <>Connected to Instagram as <strong>@{status.username}</strong>{status.accountType ? ` (${status.accountType.toLowerCase()} account)` : ''}. Statistics are Instagram’s own numbers{status.lastSyncAt ? `; last sync ${fmtDateTime(status.lastSyncAt)}` : ''}.</>;
  }
  return (
    <div className={`ad-gm-ig ad-gm-ig--${tone}`}>
      <span className="ad-gm-ig-ico" aria-hidden="true">
        <AIcon name="instagram" size={20} />
      </span>
      <p className="ad-gm-ig-text">
        {text}
        {syncedError && <span className="ad-gm-ig-err"> Couldn’t read the synced Instagram details: {syncedError}</span>}
      </p>
      {workerConfigured && (
        <span className="ad-gm-ig-actions">
          {(!status?.connected || status.needsReconnect) && (
            <button type="button" className="ad-btn ad-btn--primary ad-btn--sm" onClick={onConnect} disabled={busy}>
              <AIcon name="instagram" size={15} /> {status?.needsReconnect ? 'Reconnect Instagram' : 'Connect Instagram'}
            </button>
          )}
          {status?.connected && !status.needsReconnect && (
            <>
              <button type="button" className="ad-btn ad-btn--ghost ad-btn--sm" onClick={onSync} disabled={busy || status.syncing}>
                <AIcon name="repeat" size={15} /> {busy || status.syncing ? 'Syncing…' : 'Sync now'}
              </button>
              <button type="button" className="ad-btn ad-btn--soft ad-btn--sm" onClick={onRefresh} disabled={refreshing || !canRefresh} title={canRefresh ? 'Ask Instagram for the latest views, likes and comments' : 'No synced Reels to refresh'}>
                <AIcon name="refresh" size={15} /> {refreshing ? 'Refreshing…' : 'Refresh stats'}
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/* ---------------- edit title / category of an upload ---------------- */
function EditMediaDialog({ item, onClose, onDone }: { item: R2MediaItem; onClose: () => void; onDone: (m: R2MediaItem) => void }) {
  const action = useAction();
  const [title, setTitle] = useState(item.title || item.originalFileName.replace(/\.[^/.]+$/, ''));
  const [category, setCategory] = useState(item.category && CATEGORIES.includes(item.category) ? item.category : CATEGORIES[0]);
  const isImage = item.mediaType === 'IMAGE';
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const updated = await action.run(() => api.media.update(item.id, { title, ...(isImage ? { category } : {}) }));
    if (updated) onDone(updated);
  };
  return (
    <Modal
      open
      title="Edit media"
      onClose={() => !action.busy && onClose()}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose} disabled={action.busy}>
            Cancel
          </button>
          <button type="submit" form="gm-edit" className="ad-btn ad-btn--primary" disabled={action.busy || !title.trim()}>
            {action.busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form id="gm-edit" onSubmit={save} className="ad-form-grid">
        <Field label="Title" hint="Shown on the gallery card.">
          {(p) => <input {...p} className="ad-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} required />}
        </Field>
        {isImage ? (
          <Field label="Category">
            {(p) => (
              <select {...p} className="ad-select" value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            )}
          </Field>
        ) : (
          <span />
        )}
        {action.error && <p className="ad-alert ad-alert--error ad-span-2">{action.error.message}</p>}
      </form>
    </Modal>
  );
}

/* ---------------- upload to Cloudinary (signed by the Worker) ---------------- */
function UploadDialog({ onClose, onDone, onSaved }: { onClose: () => void; onDone: (n: number, status: MediaPublishStatus) => void; onSaved?: () => void }) {
  const [type, setType] = useState<MediaType>('IMAGE');
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [status, setStatus] = useState<MediaPublishStatus>('PUBLISHED');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const previewsRef = useRef<string[]>([]);

  const setPreviewUrls = (urls: string[]) => {
    previewsRef.current.forEach((u) => URL.revokeObjectURL(u));
    previewsRef.current = urls;
    setPreviews(urls);
  };
  useEffect(() => () => previewsRef.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const reset = () => {
    setFiles([]);
    setPreviewUrls([]);
    if (input.current) input.current.value = '';
  };
  const pick = (list: File[]) => {
    setError(null);
    for (const f of list) {
      const v = validateMediaFile(f);
      if (!v.valid) {
        setError(v.error || 'This file type or size is not supported.');
        return reset();
      }
    }
    setFiles(list);
    setPreviewUrls(list.map((f) => URL.createObjectURL(f)));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!files.length) return setError('Choose at least one file to upload.');
    setError(null);
    setProgress(0);
    let done = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        await api.media.upload(f, { title: title.trim() || f.name.replace(/\.[^/.]+$/, ''), category: type === 'IMAGE' ? category : undefined, status }, (pct) =>
          setProgress(Math.round(((i + pct / 100) / files.length) * 100)),
        );
        done = i + 1;
      }
      onDone(files.length, status);
    } catch (err) {
      const msg = asApiError(err).message || 'The upload failed. Please try again.';
      if (done > 0) {
        // Keep only the files not uploaded yet, so trying again never adds a second copy.
        setFiles(files.slice(done));
        previewsRef.current.slice(0, done).forEach((u) => URL.revokeObjectURL(u));
        previewsRef.current = previewsRef.current.slice(done);
        setPreviews(previewsRef.current);
        onSaved?.();
        setError(`${done} of ${files.length} uploaded. ${msg} Press Upload to try the remaining ${files.length - done}.`);
      } else setError(msg);
      setProgress(null);
    }
  };
  const uploading = progress !== null;

  return (
    <Modal
      open
      title="Upload Media"
      onClose={() => !uploading && onClose()}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose} disabled={uploading}>
            Cancel
          </button>
          <button type="submit" form="gm-upload" className="ad-btn ad-btn--primary" disabled={!files.length || uploading}>
            <AIcon name="plus" /> {uploading ? 'Uploading…' : `Upload${files.length > 1 ? ` ${files.length} files` : ''}`}
          </button>
        </>
      }
    >
      <form id="gm-upload" onSubmit={submit} className="ad-form-grid">
        <Segmented
          className="ad-span-2 ad-seg--full"
          label="What are you uploading?"
          value={type}
          onChange={(v) => {
            setType(v);
            reset();
          }}
          options={[
            { value: 'IMAGE', label: 'Images (JPG, PNG, WEBP)', icon: 'images' },
            { value: 'VIDEO', label: 'Video (MP4, WebM)', icon: 'play' },
          ]}
        />
        <Field label={type === 'IMAGE' ? 'Images' : 'Video file'} className="ad-span-2" hint={type === 'IMAGE' ? 'Up to 10 MB each; you can choose several.' : 'One video, up to 100 MB.'}>
          {(p) => (
            <input
              {...p}
              ref={input}
              type="file"
              className="ad-input"
              multiple={type === 'IMAGE'}
              accept={type === 'IMAGE' ? 'image/jpeg,image/png,image/webp,image/svg+xml' : 'video/mp4,video/webm,video/quicktime'}
              onChange={(e) => pick(Array.from(e.target.files || []))}
              disabled={uploading}
            />
          )}
        </Field>
        {previews.length > 0 && (
          <div className="ad-span-2 ad-gm-previews">
            {type === 'IMAGE' ? previews.map((u, i) => <img key={u} src={u} alt={files[i]?.name || ''} />) : <video src={previews[0]} controls playsInline />}
            <p className="ad-muted">{files.map((f) => `${f.name} (${formatBytes(f.size)})`).join(', ')}</p>
          </div>
        )}
        <Field label="Title (optional)" hint="Shown on the gallery card; the file name is used if empty.">
          {(p) => <input {...p} className="ad-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} placeholder="e.g. Bridal half-up styling" disabled={uploading} />}
        </Field>
        {type === 'IMAGE' ? (
          <Field label="Category">
            {(p) => (
              <select {...p} className="ad-select" value={category} onChange={(e) => setCategory(e.target.value)} disabled={uploading}>
                {CATEGORIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            )}
          </Field>
        ) : (
          <span />
        )}
        <Segmented className="ad-span-2" label="Visibility" value={status} onChange={setStatus} options={[{ value: 'PUBLISHED', label: 'Publish now' }, { value: 'HIDDEN', label: 'Keep hidden' }]} />
        {uploading && (
          <div className="ad-span-2 ad-gm-progress" role="progressbar" aria-valuenow={progress ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress">
            <span style={{ width: `${progress}%` }} />
            <em>Uploading to Cloudinary… {progress}%</em>
          </div>
        )}
        {error && <p className="ad-alert ad-alert--error ad-span-2">{error}</p>}
      </form>
    </Modal>
  );
}

/* ---------------- add an Instagram Reel by link ---------------- */
function AddReelDialog({ videos, onClose, onDone }: { videos: GalleryVideo[]; onClose: () => void; onDone: (v: GalleryVideo) => void }) {
  const action = useAction();
  const [url, setUrl] = useState('');
  const parsed = useMemo(() => {
    if (!url.trim()) return null;
    const r = parseInstagramUrl(url);
    if (r.valid && videos.some((v) => v.id === r.docId || v.shortcode === r.shortcode)) return { valid: false as const, error: 'This Reel is already in your gallery.' };
    return r;
  }, [url, videos]);

  const save = async (status: VideoStatus) => {
    if (!parsed?.valid) return;
    const v = await action.run(() => api.videos.create({ url: parsed.canonicalUrl, status }));
    if (v) onDone(v);
  };

  return (
    <Modal
      open
      title="Add Instagram Reel"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose} disabled={action.busy}>
            Cancel
          </button>
          <button type="button" className="ad-btn ad-btn--soft" disabled={!parsed?.valid || action.busy} onClick={() => save('HIDDEN')}>
            Save as hidden
          </button>
          <button type="button" className="ad-btn ad-btn--primary" disabled={!parsed?.valid || action.busy} onClick={() => save('PUBLISHED')}>
            <AIcon name="plus" /> {action.busy ? 'Saving…' : 'Add & publish'}
          </button>
        </>
      }
    >
      <form
        className="ad-form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void save('PUBLISHED');
        }}
      >
        <Field label="Instagram Reel link" className="ad-span-2" hint="A public Reel or video post, e.g. https://www.instagram.com/reel/ABC123xyz/" error={parsed && !parsed.valid ? parsed.error : undefined}>
          {(p) => <input {...p} type="url" className="ad-input" placeholder="https://www.instagram.com/reel/…" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />}
        </Field>
        {parsed?.valid && (
          <div className="ad-span-2 ad-gm-add-preview">
            <ReelPreview variant="admin" url={parsed.canonicalUrl} postType={parsed.postType} showMetrics={false} />
            <p className="ad-muted">Press “Play here” to check it is the right Reel. If Instagram doesn’t show it, the Reel may be private or not allow embedding.</p>
          </div>
        )}
        {action.error && <p className="ad-alert ad-alert--error ad-span-2">{action.error.message}</p>}
      </form>
    </Modal>
  );
}

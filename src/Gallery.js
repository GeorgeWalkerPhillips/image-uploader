import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { FaChevronLeft, FaChevronRight, FaTimes, FaDownload, FaCheckSquare, FaThLarge, FaUserFriends } from 'react-icons/fa';
import { supabase } from './supabaseClient';
import { getPublicPhotoUrl, backfillThumbnail } from './services/uploadService';
import { tierHasLiveSlideshow } from './services/pricingTiers';
import { downloadPhotosAsZip } from './utils/downloadPhotos';
import { BottomNav } from './components/BottomNav';
import { UserBadge } from './components/UserBadge';
import { useAuth } from './context/AuthContext';
import { PageSpinner } from './components/Spinner';
import './Gallery.css';

const UNNAMED_ALBUM = 'Guest';

function Gallery() {
  const [searchParams] = useSearchParams();
  const eventId = searchParams.get('event');
  const { user } = useAuth();

  const [eventName, setEventName] = useState('');
  const [eventOwnerId, setEventOwnerId] = useState(null);
  const [photos, setPhotos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [offset, setOffset] = useState(0);
  const [showViewer, setShowViewer] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [touchStart, setTouchStart] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [downloading, setDownloading] = useState(false);
  const [viewMode, setViewMode] = useState('albums'); // 'albums' | 'all'
  // Live slideshow moderation (owner only, eligible events only; see below).
  const [slideshowEligible, setSlideshowEligible] = useState(false);
  const [holdNew, setHoldNew] = useState(false);
  const [hiddenIds, setHiddenIds] = useState(() => new Set());
  const [dismissedIds, setDismissedIds] = useState(() => new Set());
  const [showPending, setShowPending] = useState(false);

  const PHOTOS_PER_PAGE = 20;

  useEffect(() => {
    if (!eventId) return;

    const fetchEventName = async () => {
      // Reads through the SECURITY DEFINER get_public_event_info() rather
      // than the events table directly, since RLS now scopes events to
      // the owner or an existing event_access holder — see
      // fix-events-rls-leak.sql.
      const { data } = await supabase
        .rpc('get_public_event_info', { p_event_id: eventId })
        .single();
      if (data) {
        setEventName(data.name);
        setEventOwnerId(data.created_by);
      }
    };

    fetchEventName();
  }, [eventId]);

  const fetchPhotosCallback = React.useCallback(async (newOffset) => {
    if (!eventId) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('photos')
        .select('id, storage_path, thumb_path, uploaded_at, width, height, uploader_name')
        .eq('event_id', eventId)
        .order('uploaded_at', { ascending: false })
        .range(newOffset, newOffset + PHOTOS_PER_PAGE - 1);

      if (error) throw error;

      const photosWithUrls = data.map((photo) => ({
        id: photo.id,
        url: getPublicPhotoUrl(photo.storage_path),
        // The grid shows this small thumbnail; the full-size `url` is only
        // loaded in the viewer. Photos without one fall back to the original.
        thumbPath: photo.thumb_path || null,
        thumbUrl: photo.thumb_path ? getPublicPhotoUrl(photo.thumb_path) : null,
        storagePath: photo.storage_path,
        uploadedAt: photo.uploaded_at,
        width: photo.width,
        height: photo.height,
        uploaderName: photo.uploader_name || UNNAMED_ALBUM,
      }));

      if (newOffset === 0) {
        setPhotos(photosWithUrls);
      } else {
        setPhotos((prev) => [...prev, ...photosWithUrls]);
      }

      setOffset(newOffset + PHOTOS_PER_PAGE);
      setHasMore(photosWithUrls.length === PHOTOS_PER_PAGE);
    } catch (err) {
      console.error('Error fetching photos:', err);
      toast.error('Failed to load photos');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    fetchPhotosCallback(0);
  }, [eventId, fetchPhotosCallback]);

  const loadMore = () => {
    fetchPhotosCallback(offset);
  };

  const handleTouchStart = (e) => {
    setTouchStart(e.touches[0].clientX);
  };

  const handleTouchEnd = (e) => {
    if (!touchStart) return;
    const delta = e.changedTouches[0].clientX - touchStart;
    if (delta > 50) prevImage();
    if (delta < -50) nextImage();
    setTouchStart(null);
  };

  const prevImage = () => {
    setCurrentIndex((i) => Math.max(0, i - 1));
  };

  const nextImage = () => {
    setCurrentIndex((i) => Math.min(photos.length - 1, i + 1));
  };

  const deletePhoto = async (photoId, storagePath, thumbPath = null) => {
    if (!window.confirm('Delete this photo? This cannot be undone.')) return;

    try {
      // The slideshow variant's path is not part of the grid query (the column
      // only exists after the live-slideshow migration), so for events that
      // can have one, look it up now: leaving it behind would leak storage.
      let displayPath = null;
      if (slideshowEligible) {
        const { data: row } = await supabase
          .from('photos')
          .select('display_path')
          .eq('id', photoId)
          .maybeSingle();
        displayPath = row?.display_path || null;
      }

      const { error: storageError } = await supabase.storage
        .from('event-photos')
        .remove([storagePath, thumbPath, displayPath].filter(Boolean));

      if (storageError) throw storageError;

      const { error: dbError } = await supabase
        .from('photos')
        .delete()
        .eq('id', photoId);

      if (dbError) throw dbError;

      setPhotos((prev) => prev.filter((p) => p.id !== photoId));
      setHiddenIds((prev) => {
        if (!prev.has(photoId)) return prev;
        const next = new Set(prev);
        next.delete(photoId);
        return next;
      });
      toast.success('Photo deleted');
    } catch (error) {
      toast.error('Failed to delete photo');
      console.error('Error:', error);
    }
  };

  const toggleSelectMode = () => {
    setSelectMode((prev) => !prev);
    setSelectedIds(new Set());
  };

  const toggleSelected = (photoId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(photoId)) {
        next.delete(photoId);
      } else {
        next.add(photoId);
      }
      return next;
    });
  };

  const downloadPhotos = async (photosToDownload) => {
    if (photosToDownload.length === 0) {
      toast.error('No photos to download');
      return;
    }

    setDownloading(true);
    try {
      toast.info(`Preparing ${photosToDownload.length} photo(s)...`);
      await downloadPhotosAsZip(eventName, photosToDownload);
      toast.success('Download started!');
    } catch (error) {
      toast.error('Download failed: ' + error.message);
      console.error('Download error:', error);
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadAll = () => downloadPhotos(photos);

  const handleDownloadSelected = () => {
    const selected = photos.filter((p) => selectedIds.has(p.id));
    downloadPhotos(selected).then(() => {
      setSelectMode(false);
      setSelectedIds(new Set());
    });
  };

  const albums = useMemo(() => {
    const byName = new Map();
    for (const photo of photos) {
      const name = photo.uploaderName;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(photo);
    }

    return [...byName.entries()]
      .map(([name, albumPhotos]) => ({ name, photos: albumPhotos }))
      .sort((a, b) => {
        if (a.name === UNNAMED_ALBUM) return 1;
        if (b.name === UNNAMED_ALBUM) return -1;
        return a.name.localeCompare(b.name);
      });
  }, [photos]);

  const isOwner = Boolean(user && eventOwnerId && user.id === eventOwnerId);

  // ---- Live slideshow moderation (owner only) -----------------------------
  // The grid query above never selects the new slideshow columns, so this
  // gallery keeps working for every event even before the migration is
  // applied. Only an owner of an eligible (paid Whole Reel) event reads them,
  // through the separate queries below. UX only: RLS decides who may update.
  useEffect(() => {
    if (!isOwner || !eventId) {
      setSlideshowEligible(false);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data: ev, error } = await supabase
          .from('events')
          .select('tier, is_paid')
          .eq('id', eventId)
          .single();
        if (cancelled || error || !ev) return;
        const eligible = ev.is_paid === true && tierHasLiveSlideshow(ev.tier);
        setSlideshowEligible(eligible);
        if (!eligible) return;
        const { data: settings } = await supabase
          .rpc('get_slideshow_settings', { p_event_id: eventId })
          .single();
        if (!cancelled && settings) setHoldNew(settings.hold_new === true);
      } catch (err) {
        console.error('Slideshow eligibility check failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOwner, eventId]);

  // Which photos are currently off the slideshow (hidden, or waiting for
  // approval). Refreshed when more photos load. Capped by the server's row limit.
  useEffect(() => {
    if (!slideshowEligible || !eventId) return undefined;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('photos')
        .select('id')
        .eq('event_id', eventId)
        .eq('slideshow_approved', false);
      if (cancelled || error || !data) return;
      setHiddenIds(new Set(data.map((r) => r.id)));
    })();
    return () => {
      cancelled = true;
    };
  }, [slideshowEligible, eventId, photos.length]);

  const setSlideshowApproved = async (photoId, approved) => {
    const { error } = await supabase
      .from('photos')
      .update({ slideshow_approved: approved })
      .eq('id', photoId)
      .eq('event_id', eventId);
    if (error) {
      toast.error('Could not update the slideshow. Please try again.');
      console.error('Error:', error);
      return;
    }
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (approved) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
    toast.success(approved ? 'Shown in slideshow' : 'Hidden from slideshow');
  };

  const pendingPhotos = photos.filter((p) => hiddenIds.has(p.id) && !dismissedIds.has(p.id));
  const showQueue = slideshowEligible && holdNew && showPending;

  // Photos uploaded before thumbnails existed have none. When the event owner
  // opens the gallery, make them one at a time (each downloads its original
  // once, then every later view of the grid is small). Only the owner can write
  // thumb_path (photos RLS), and a failure is simply retried on the next visit.
  const mountedRef = useRef(true);
  const backfillRunning = useRef(false);
  const backfillAttempted = useRef(new Set());
  const [backfillTick, setBackfillTick] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOwner || backfillRunning.current) return;
    const todo = photos.filter((p) => !p.thumbPath && !backfillAttempted.current.has(p.id));
    if (todo.length === 0) return;

    backfillRunning.current = true;
    (async () => {
      try {
        for (const p of todo) {
          if (!mountedRef.current) break;
          backfillAttempted.current.add(p.id);
          const thumbPath = await backfillThumbnail(p.id, p.storagePath);
          if (thumbPath && mountedRef.current) {
            setPhotos((prev) =>
              prev.map((x) =>
                x.id === p.id ? { ...x, thumbPath, thumbUrl: getPublicPhotoUrl(thumbPath) } : x
              )
            );
          }
        }
      } finally {
        backfillRunning.current = false;
        // Re-check in case another page of photos loaded while this ran.
        if (mountedRef.current) setBackfillTick((t) => t + 1);
      }
    })();
  }, [isOwner, photos, backfillTick]);

  const renderPhotoTile = (photo, index) => (
    <div key={photo.id} className="gallery-item-wrapper">
      <div
        className="gallery-item"
        onClick={() => {
          if (selectMode) {
            toggleSelected(photo.id);
          } else {
            setCurrentIndex(index);
            setShowViewer(true);
          }
        }}
        style={{ cursor: 'pointer' }}
      >
        <img
          src={photo.thumbUrl || photo.url}
          alt={`photo-${photo.id}`}
          loading="lazy"
          decoding="async"
        />
        {selectMode && (
          <div className={`select-checkbox ${selectedIds.has(photo.id) ? 'checked' : ''}`}>
            {selectedIds.has(photo.id) && <FaCheckSquare />}
          </div>
        )}
      </div>
      {!selectMode && isOwner && (
        <button
          className="delete-photo-btn"
          onClick={(e) => {
            e.stopPropagation();
            deletePhoto(photo.id, photo.storagePath, photo.thumbPath);
          }}
          title="Delete photo"
        >
          🗑️
        </button>
      )}
      {!selectMode && isOwner && slideshowEligible && (
        <div className="slideshow-tile-actions">
          {showQueue ? (
            <>
              <button
                type="button"
                className="slideshow-tile-btn slideshow-tile-btn-approve"
                onClick={() => setSlideshowApproved(photo.id, true)}
              >
                Approve
              </button>
              <button
                type="button"
                className="slideshow-tile-btn"
                onClick={() => setDismissedIds((prev) => new Set(prev).add(photo.id))}
                title="Keep this photo off the slideshow (clears it from this list for now)"
              >
                Keep off
              </button>
            </>
          ) : (
            <button
              type="button"
              className="slideshow-tile-btn"
              onClick={() => setSlideshowApproved(photo.id, hiddenIds.has(photo.id))}
            >
              {hiddenIds.has(photo.id) ? 'Show in slideshow' : 'Hide from slideshow'}
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (!eventId) {
    return (
      <div className="gallery-container">
        <div className="gallery-header">
          <h2>Photo Gallery</h2>
        </div>
        <div className="gallery-notice">
          <p>No event selected.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="gallery-container">
      <div className="gallery-header">
        <h2>Photo Gallery</h2>
        <div className="gallery-stats">
          <span>{photos.length} photos</span>
          {photos.length > 0 && (
            <>
              <button
                className="view-toggle-btn"
                onClick={() => setViewMode((m) => (m === 'albums' ? 'all' : 'albums'))}
                title={viewMode === 'albums' ? 'Show all photos in one grid' : 'Group by guest'}
              >
                {viewMode === 'albums' ? <FaThLarge /> : <FaUserFriends />}
                {viewMode === 'albums' ? 'All' : 'Albums'}
              </button>
              {slideshowEligible && holdNew && (
                <button
                  className="view-toggle-btn"
                  onClick={() => setShowPending((v) => !v)}
                  aria-pressed={showPending}
                  title="Photos that are held for approval or hidden, so not on the slideshow"
                >
                  {showPending ? 'All photos' : `Not on slideshow (${pendingPhotos.length})`}
                </button>
              )}
              <button
                className="select-toggle-btn"
                onClick={toggleSelectMode}
                title={selectMode ? 'Cancel selection' : 'Select photos'}
              >
                <FaCheckSquare /> {selectMode ? 'Cancel' : 'Select'}
              </button>
              <button
                className="download-all-btn"
                onClick={handleDownloadAll}
                disabled={downloading}
                title="Download all photos"
              >
                <FaDownload /> All
              </button>
            </>
          )}
          <UserBadge />
        </div>
      </div>

      <div className="gallery-scroll">
        {loading && photos.length === 0 ? (
          <PageSpinner />
        ) : photos.length === 0 ? (
          <p className="empty-text">No photos uploaded yet.</p>
        ) : showQueue ? (
          pendingPhotos.length === 0 ? (
            <p className="empty-text">No photos are waiting for approval.</p>
          ) : (
            <div className="gallery-grid">
              {pendingPhotos.map((photo) =>
                renderPhotoTile(photo, photos.findIndex((p) => p.id === photo.id))
              )}
            </div>
          )
        ) : viewMode === 'albums' ? (
          <>
            {albums.map((album) => (
              <div key={album.name} className="album-section">
                <div className="album-header">
                  <h3>{album.name} <span className="album-count">· {album.photos.length}</span></h3>
                  <button
                    className="album-download-btn"
                    onClick={() => downloadPhotos(album.photos)}
                    disabled={downloading}
                    title={`Download ${album.name}'s photos`}
                  >
                    <FaDownload />
                  </button>
                </div>
                <div className="gallery-grid">
                  {album.photos.map((photo) =>
                    renderPhotoTile(photo, photos.findIndex((p) => p.id === photo.id))
                  )}
                </div>
              </div>
            ))}

            {hasMore && (
              <div className="load-more-container">
                <button className="load-more-btn" onClick={loadMore}>
                  Load More Photos
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="gallery-grid">
              {photos.map((photo, index) => renderPhotoTile(photo, index))}
            </div>

            {hasMore && (
              <div className="load-more-container">
                <button className="load-more-btn" onClick={loadMore}>
                  Load More Photos
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {selectMode && (
        <div className="selection-bar">
          <span>{selectedIds.size} selected</span>
          <button
            className="download-selected-btn"
            onClick={handleDownloadSelected}
            disabled={downloading || selectedIds.size === 0}
          >
            <FaDownload /> Download Selected
          </button>
        </div>
      )}

      {showViewer && photos.length > 0 && (
        <div
          className="viewer-overlay"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            className="viewer-close"
            onClick={() => setShowViewer(false)}
            title="Close"
          >
            <FaTimes />
          </button>

          <div className="viewer-image-container">
            <img
              src={photos[currentIndex].url}
              alt="full-view"
              className="viewer-image"
            />
          </div>

          <div className="viewer-controls">
            <button
              className="viewer-btn"
              onClick={prevImage}
              disabled={currentIndex === 0}
              title="Previous"
            >
              <FaChevronLeft />
            </button>
            <span className="viewer-counter">
              {currentIndex + 1} / {photos.length}
            </span>
            <button
              className="viewer-btn"
              onClick={nextImage}
              disabled={currentIndex === photos.length - 1}
              title="Next"
            >
              <FaChevronRight />
            </button>
          </div>
        </div>
      )}

      <BottomNav eventId={eventId} active="gallery" />
    </div>
  );
}

export default Gallery;

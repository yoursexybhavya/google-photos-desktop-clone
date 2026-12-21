import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaDetail } from '../../../shared/platform-bridge';
import { PhotoEditor } from '../editor/PhotoEditor';
import { InfoPanel } from './InfoPanel';
import { Icon } from '../../icons';
import { WindowTrafficLights } from '../../components/WindowTrafficLights';

interface LightboxModalProps {
  mediaId: string;
  initialShowInfo?: boolean;
  onClose: () => void;
  onNavigate: (delta: -1 | 1) => void;
  onMutated: () => void;
  onOpenOnMap?: (target: { lat: number; lon: number; zoom?: number; mediaId?: string }) => void;
}

export function LightboxModal({
  mediaId,
  initialShowInfo = false,
  onClose,
  onNavigate,
  onMutated,
  onOpenOnMap,
}: LightboxModalProps): React.ReactElement {
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [copyingImage, setCopyingImage] = useState(false);
  const [savingOriginal, setSavingOriginal] = useState(false);
  const [showInfo, setShowInfo] = useState(initialShowInfo);
  const [isEditing, setIsEditing] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [hoverLive, setHoverLive] = useState(false);
  const [pinnedLive, setPinnedLive] = useState(false);
  const playLive = pinnedLive || hoverLive;
  const [videoLoading, setVideoLoading] = useState(false);
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [activeMemberId, setActiveMemberId] = useState<string>(mediaId);

  useEffect(() => {
    let cancelled = false;
    setActiveMemberId(mediaId);
    setIsEditing(false);
    setHoverLive(false);
    setPinnedLive(false);
    setDetail(null);
    setLoading(true);
    setLoadError(null);
    setMediaError(null);
    setActionError(null);
    setActionNotice(null);

    if (!window.gphotos) {
      setLoading(false);
      setLoadError('Desktop API unavailable.');
      return;
    }

    window.gphotos
      .getMediaDetail(mediaId)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setLoadError('Media item not found.');
        } else {
          setDetail(res);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load media details.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  const handleToggleFavorite = useCallback(async () => {
    if (!detail || !window.gphotos) return;
    const next = !detail.isFavorite;
    setActionError(null);
    try {
      await window.gphotos.setFavorite([detail.mediaId], next);
      setDetail((prev) => (prev ? { ...prev, isFavorite: next } : prev));
      onMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update favorite status.');
    }
  }, [detail, onMutated]);

  const handleArchive = useCallback(async () => {
    if (!detail || !window.gphotos) return;
    setActionError(null);
    try {
      await window.gphotos.setArchived([detail.mediaId], !detail.isArchived);
      onMutated();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update archive status.');
    }
  }, [detail, onMutated, onClose]);

  const handleTrash = useCallback(async () => {
    if (!detail || !window.gphotos) return;
    setActionError(null);
    try {
      await window.gphotos.setTrashed([detail.mediaId], !detail.isTrashed);
      onMutated();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to move item to Trash.');
    }
  }, [detail, onMutated, onClose]);

  const activeMember = detail?.stackMembers.find((m) => m.mediaId === activeMemberId) ?? detail?.stackMembers[0];
  const targetMediaId = activeMember?.mediaId ?? detail?.mediaId ?? mediaId;

  const handleCopyImage = useCallback(async () => {
    if (!detail || !window.gphotos || copyingImage) return;
    setActionError(null);
    setCopyingImage(true);
    try {
      const res = await window.gphotos.copyMediaImage(targetMediaId);
      if (!res.ok) {
        setActionError(res.message ?? 'Failed to copy original image.');
      } else {
        setActionNotice(
          res.source === 'original'
            ? 'Copied original full-resolution image to clipboard'
            : 'Drive offline · Copied cached preview to clipboard'
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to copy image.');
    } finally {
      setCopyingImage(false);
    }
  }, [detail, targetMediaId, copyingImage]);

  const handleSaveToDevice = useCallback(async () => {
    if (!detail || !window.gphotos || savingOriginal) return;
    setActionError(null);
    setSavingOriginal(true);
    try {
      const res = await window.gphotos.downloadMediaItem(targetMediaId);
      if (res.canceled) return;
      if (!res.ok) {
        setActionError(res.message ?? 'Failed to save file to device.');
      } else {
        setActionNotice(
          res.source === 'original'
            ? `Saved original file to ${res.savedPath ? res.savedPath.split('/').pop() : 'device'}`
            : `Saved cached file to ${res.savedPath ? res.savedPath.split('/').pop() : 'device'}`
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save file to device.');
    } finally {
      setSavingOriginal(false);
    }
  }, [detail, targetMediaId, savingOriginal]);

  useEffect(() => {
    if (!actionNotice) return;
    const t = window.setTimeout(() => setActionNotice(null), 2600);
    return () => window.clearTimeout(t);
  }, [actionNotice]);

  const actionsRef = useRef({
    showHelp,
    isEditing,
    displayMimeType: 'photo' as string,
    hasDetail: false,
    onClose,
    onNavigate,
    handleToggleFavorite,
    handleArchive,
    handleTrash,
    handleCopyImage,
    handleSaveToDevice,
  });
  actionsRef.current = {
    showHelp,
    isEditing,
    displayMimeType: activeMember?.mediaType ?? detail?.mediaType ?? 'photo',
    hasDetail: Boolean(detail),
    onClose,
    onNavigate,
    handleToggleFavorite,
    handleArchive,
    handleTrash,
    handleCopyImage,
    handleSaveToDevice,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.loc-modal-backdrop, .modal-backdrop')) {
        return;
      }
      const cur = actionsRef.current;
      if (cur.isEditing) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setIsEditing(false);
        }
        return;
      }
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t instanceof HTMLInputElement ||
          t instanceof HTMLTextAreaElement ||
          t instanceof HTMLSelectElement ||
          t.isContentEditable)
      ) {
        if (e.key === 'Escape') {
          e.preventDefault();
          t.blur();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (cur.showHelp) setShowHelp(false);
        else cur.onClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        const selection = window.getSelection()?.toString() ?? '';
        if (lower === 'i') {
          e.preventDefault();
          setShowInfo((v) => !v);
          return;
        }
        if (lower === 'c' && !selection) {
          e.preventDefault();
          void cur.handleCopyImage();
          return;
        }
        if (lower === 's' || (e.shiftKey && lower === 'e')) {
          e.preventDefault();
          void cur.handleSaveToDevice();
          return;
        }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === ' ' || e.code === 'Space') {
        if (
          t &&
          (t instanceof HTMLVideoElement ||
            t instanceof HTMLButtonElement ||
            t instanceof HTMLAnchorElement ||
            Boolean(t.closest('video, button, a, [role="button"]')))
        ) {
          return;
        }
        e.preventDefault();
        cur.onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        cur.onNavigate(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        cur.onNavigate(1);
      } else if (e.key.toLowerCase() === 'i') {
        setShowInfo((v) => !v);
      } else if (e.key.toLowerCase() === 'e' && cur.hasDetail && cur.displayMimeType !== 'video') {
        e.preventDefault();
        setIsEditing(true);
      } else if (e.key.toLowerCase() === 'f') {
        void cur.handleToggleFavorite();
      } else if (e.shiftKey && e.key.toUpperCase() === 'A') {
        void cur.handleArchive();
      } else if (e.key === 'Delete' || e.key === 'Backspace' || e.key === '#') {
        e.preventDefault();
        void cur.handleTrash();
      } else if (e.key === '?') {
        setShowHelp((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const displayMimeType = activeMember?.mediaType ?? detail?.mediaType ?? 'photo';
  const displayPreviewUrl = activeMember?.previewUrl ?? detail?.previewUrl ?? '';
  const displayThumbUrl = displayPreviewUrl ? displayPreviewUrl.replace('tier=preview', 'tier=grid') : '';
  const displayOriginalUrl = activeMember?.originalUrl ?? detail?.originalUrl ?? '';
  const isOffline = Boolean(detail && detail.presenceState !== 'online');
  const activeUrl = !detail
    ? ''
    : displayMimeType === 'video'
      ? isOffline
        ? displayPreviewUrl
        : displayOriginalUrl
      : !isOffline && playLive && detail.liveVideoUrl
        ? detail.liveVideoUrl
        : displayPreviewUrl;

  useEffect(() => {
    setMediaError(null);
    setPreviewLoaded(false);
    setVideoLoading(displayMimeType === 'video' && !isOffline);
  }, [mediaId, activeMemberId, playLive, activeUrl, displayMimeType, isOffline]);

  return (
    <div
      data-testid="lightbox-modal"
      role="dialog"
      aria-modal="true"
      className="lightbox"
    >
      <header className="lightbox-header">
        <WindowTrafficLights className="ap-traffic-lightbox" />
        <div className="lb-group">
          <button
            type="button"
            data-testid="lightbox-close"
            className="lb-btn"
            onClick={onClose}
          >
            <Icon name="chevronLeft" size={15} />
            Back<span className="lb-back-hint" style={{ opacity: 0.6 }}> (Esc)</span>
          </button>
          <span className="lb-filename">{detail?.filename ?? (loading ? 'Loading…' : 'Unavailable')}</span>
          {detail && isOffline && (
            <span data-testid="lightbox-offline-badge" className="info-pill offline">
              <Icon name="cloud" size={12} />
              {detail.presenceState === 'missing' ? 'File Missing · Cached Preview' : 'Drive Offline · Cached Preview'}
            </span>
          )}
          {detail?.liveVideoUrl && activeMemberId === detail.mediaId && (
            <button
              type="button"
              data-testid="lightbox-live-toggle"
              disabled={isOffline}
              title={isOffline ? 'Live video unavailable while offline' : undefined}
              className={`lb-live-toggle${playLive && !isOffline ? ' is-on' : ''}`}
              onMouseEnter={() => {
                if (!isOffline) setHoverLive(true);
              }}
              onMouseLeave={() => setHoverLive(false)}
              onClick={() => {
                if (!isOffline) setPinnedLive((v) => !v);
              }}
            >
              <Icon name="live" size={11} />
              {isOffline ? 'LIVE · Offline' : playLive ? 'LIVE · Playing' : 'LIVE'}
            </button>
          )}
        </div>

        <div className="lb-toolbar">
          {detail && detail.stackMembers.length > 1 && (
            <div data-testid="lightbox-stack-switcher" className="stack-switcher">
              {detail.stackMembers.map((m) => {
                const active = m.mediaId === (activeMember?.mediaId ?? detail.mediaId);
                const chipLabel =
                  m.mediaType === 'raw'
                    ? `${m.extension.replace(/^\./, '').toUpperCase()} RAW`
                    : m.isTopPick
                      ? 'Edited / Top'
                      : m.filename;
                return (
                  <button
                    key={m.mediaId}
                    type="button"
                    data-testid={`stack-chip-${m.mediaId}`}
                    className={`stack-chip${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setActiveMemberId(m.mediaId);
                      setHoverLive(false);
                      setPinnedLive(false);
                    }}
                  >
                    {chipLabel}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            data-testid="lightbox-copy-btn"
            disabled={!detail || copyingImage || displayMimeType === 'video'}
            title={
              displayMimeType === 'video'
                ? 'Use Save to Device to export the original video file'
                : isOffline
                  ? 'Copy cached preview image (drive offline) — Cmd+C'
                  : 'Copy full-resolution original image from drive — Cmd+C'
            }
            className="lb-btn"
            onClick={() => void handleCopyImage()}
          >
            <Icon name="copy" size={14} />
            {copyingImage ? 'Copying…' : 'Copy'}
          </button>
          <button
            type="button"
            data-testid="lightbox-download-btn"
            disabled={!detail || savingOriginal}
            title={
              isOffline
                ? `Save cached copy to this ${window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'} (original drive offline) — Cmd+S`
                : `Save original full-quality file from drive to this ${window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'} — Cmd+S`
            }
            className="lb-btn"
            onClick={() => void handleSaveToDevice()}
          >
            <Icon name="download" size={14} />
            {savingOriginal ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            data-testid="lightbox-favorite-btn"
            disabled={!detail}
            className={`lb-btn fav${detail?.isFavorite ? ' is-on' : ''}`}
            onClick={() => void handleToggleFavorite()}
          >
            <Icon name="star" size={14} />
            {detail?.isFavorite ? 'Favorited' : 'Favorite'}
          </button>
          <button
            type="button"
            data-testid="lightbox-edit-btn"
            disabled={!detail || displayMimeType === 'video'}
            className={`lb-btn${detail?.hasEdits ? ' is-on' : ''}`}
            onClick={() => setIsEditing(true)}
            title={displayMimeType === 'video' ? 'Photo adjustments unavailable for video' : 'Edit photo (E)'}
          >
            <Icon name="edit" size={14} />
            {detail?.hasEdits ? 'Edited' : 'Edit'}
          </button>
          <button
            type="button"
            data-testid="lightbox-info-btn"
            className={`lb-btn${showInfo ? ' is-on' : ''}`}
            onClick={() => setShowInfo((v) => !v)}
          >
            <Icon name="info" size={14} />
            Info
          </button>
          <button
            type="button"
            data-testid="lightbox-location-btn"
            disabled={!detail}
            className="lb-btn"
            onClick={() => setShowInfo(true)}
            title="View, extract, or edit photo coordinates"
          >
            <Icon name="pin" size={14} />
            Location
          </button>
          <button
            type="button"
            data-testid="lightbox-archive-btn"
            disabled={!detail}
            className="lb-btn"
            onClick={() => void handleArchive()}
          >
            {detail?.isArchived ? 'Unarchive' : 'Archive'}
          </button>
          <button
            type="button"
            data-testid="lightbox-trash-btn"
            disabled={!detail}
            className="lb-btn danger"
            onClick={() => void handleTrash()}
          >
            <Icon name="trash" size={14} />
            Trash
          </button>
        </div>
      </header>

      <div className="lb-stage">
        <div className="lb-viewport">
          {actionError && (
            <div className="note error lb-action-error" role="alert">
              {actionError}
            </div>
          )}
          {actionNotice && !actionError && (
            <div className="lb-action-toast" data-testid="lightbox-action-toast" role="status">
              <Icon name="check" size={13} />
              <span>{actionNotice}</span>
            </div>
          )}

          <button
            type="button"
            data-testid="lightbox-prev-btn"
            aria-label="Previous photo"
            className="lb-nav prev"
            onClick={() => onNavigate(-1)}
          >
            <Icon name="chevronLeft" size={22} />
          </button>

          {loading && !detail ? (
            <div className="muted" style={{ fontSize: 13 }}>Loading media…</div>
          ) : loadError || !detail || mediaError || !activeUrl ? (
            <div data-testid="lightbox-media-fallback" className="lb-fallback">
              <Icon name={isOffline ? 'cloud' : 'info'} size={28} />
              {detail?.filename && <div style={{ fontWeight: 700, fontSize: 14 }}>{detail.filename}</div>}
              <div className="muted" style={{ fontSize: 13 }}>
                {loadError ??
                  mediaError ??
                  (isOffline
                    ? 'Original drive is offline and no cached preview exists.'
                    : 'Media preview unavailable.')}
              </div>
            </div>
          ) : displayMimeType === 'video' && isOffline ? (
            <>
              <img
                data-testid="lightbox-image"
                key={displayPreviewUrl}
                src={displayPreviewUrl}
                alt={activeMember?.filename ?? detail.filename}
                className="lb-media"
                onError={() => setMediaError('Cached preview unavailable while drive is offline.')}
              />
              <div data-testid="lightbox-offline-video-notice" className="lb-offline-notice">
                <Icon name="cloud" size={14} />
                <span>
                  {detail.presenceState === 'missing'
                    ? 'Video file missing · Showing cached preview'
                    : 'Video playback unavailable while offline · Showing cached preview'}
                </span>
              </div>
            </>
          ) : displayMimeType === 'video' ? (
            <>
              <video
                data-testid="lightbox-video"
                key={displayOriginalUrl}
                src={displayOriginalUrl}
                poster={displayPreviewUrl}
                controls
                autoPlay
                playsInline
                className="lb-media"
                onCanPlay={() => setVideoLoading(false)}
                onPlaying={() => setVideoLoading(false)}
                onWaiting={() => setVideoLoading(true)}
                onError={() => {
                  setVideoLoading(false);
                  setMediaError('Unable to play video file.');
                }}
              />
              {videoLoading && (
                <div className="lb-offline-notice" data-testid="lightbox-video-loading">
                  <span className="loading-spin" />
                  <span>Preparing video playback…</span>
                </div>
              )}
            </>
          ) : !isOffline && playLive && detail.liveVideoUrl ? (
            <video
              data-testid="lightbox-live-video"
              src={detail.liveVideoUrl}
              poster={displayPreviewUrl}
              autoPlay
              loop
              muted
              playsInline
              className="lb-media"
              onError={() => {
                setActionError('Live Photo video unavailable.');
              }}
            />
          ) : (
            <>
              {!previewLoaded && displayThumbUrl && (
                <img
                  src={displayThumbUrl}
                  alt=""
                  aria-hidden
                  className="lb-media"
                  style={{ position: 'absolute', inset: 0, margin: 'auto', opacity: 0.72, filter: 'blur(3px)', pointerEvents: 'none' }}
                />
              )}
              <img
                data-testid="lightbox-image"
                src={displayPreviewUrl}
                alt={activeMember?.filename ?? detail.filename}
                className="lb-media"
                key={displayPreviewUrl}
                onLoad={() => setPreviewLoaded(true)}
                onError={() => setMediaError('Failed to load preview image.')}
              />
            </>
          )}

          <button
            type="button"
            data-testid="lightbox-next-btn"
            aria-label="Next photo"
            className="lb-nav next"
            onClick={() => onNavigate(1)}
          >
            <Icon name="chevronRight" size={22} />
          </button>
        </div>

        {showInfo && detail && (
          <InfoPanel
            detail={detail}
            onClose={() => setShowInfo(false)}
            onDetailUpdated={(updated) => {
              setDetail(updated);
              onMutated();
            }}
            onOpenOnMap={(target) => {
              onClose();
              onOpenOnMap?.(target);
              window.dispatchEvent(new CustomEvent('fotosk:jump-to-map', { detail: target }));
            }}
          />
        )}

        {showHelp && (
          <div className="kb-help" onClick={() => setShowHelp(false)}>
            <div className="kb-card" onClick={(e) => e.stopPropagation()}>
              <h4>Keyboard Shortcuts</h4>
              <div><code>← / →</code> Previous / Next photo</div>
              <div><code>I / Cmd + I</code> Toggle Inspector</div>
              <div><code>E</code> Edit Photo</div>
              <div><code>Cmd + C</code> Copy Original Image</div>
              <div><code>Cmd + Shift + E / Cmd + S</code> Save Original File</div>
              <div><code>F</code> Favorite / Unfavorite</div>
              <div><code>Shift + A</code> Archive</div>
              <div><code>Delete / Backspace / #</code> Move to Trash</div>
              <div><code>Space / Esc</code> Close Lightbox</div>
              <div><code>?</code> This help</div>
            </div>
          </div>
        )}
      </div>
      {isEditing && detail && displayMimeType !== 'video' && (
        <PhotoEditor
          mediaId={detail.mediaId}
          initialDetail={detail}
          onClose={() => setIsEditing(false)}
          onSaved={(updated) => {
            if (updated) setDetail(updated);
            setIsEditing(false);
            onMutated();
          }}
        />
      )}
    </div>
  );
}

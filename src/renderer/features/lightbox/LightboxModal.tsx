import React, { useEffect, useState } from 'react';
import type { MediaDetail } from '../../../shared/platform-bridge';
import { InfoPanel } from './InfoPanel';
import { Icon } from '../../icons';

interface LightboxModalProps {
  mediaId: string;
  onClose: () => void;
  onNavigate: (delta: -1 | 1) => void;
  onMutated: () => void;
}

export function LightboxModal({ mediaId, onClose, onNavigate, onMutated }: LightboxModalProps): React.ReactElement {
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [playLive, setPlayLive] = useState(false);
  const [activeMemberId, setActiveMemberId] = useState<string>(mediaId);

  useEffect(() => {
    setActiveMemberId(mediaId);
    setPlayLive(false);
    void window.gphotos?.getMediaDetail(mediaId).then(setDetail);
  }, [mediaId]);

  const handleToggleFavorite = async () => {
    if (!detail || !window.gphotos) return;
    const next = !detail.isFavorite;
    await window.gphotos.setFavorite([detail.mediaId], next);
    setDetail({ ...detail, isFavorite: next });
    onMutated();
  };

  const handleArchive = async () => {
    if (!detail || !window.gphotos) return;
    await window.gphotos.setArchived([detail.mediaId], !detail.isArchived);
    onMutated();
    onClose();
  };

  const handleTrash = async () => {
    if (!detail || !window.gphotos) return;
    await window.gphotos.setTrashed([detail.mediaId], !detail.isTrashed);
    onMutated();
    onClose();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        if (showHelp) setShowHelp(false);
        else onClose();
      } else if (e.key === 'ArrowLeft') {
        onNavigate(-1);
      } else if (e.key === 'ArrowRight') {
        onNavigate(1);
      } else if (e.key.toLowerCase() === 'i') {
        setShowInfo((v) => !v);
      } else if (e.key.toLowerCase() === 'f') {
        void handleToggleFavorite();
      } else if (e.shiftKey && e.key.toUpperCase() === 'A') {
        void handleArchive();
      } else if (e.key === '#') {
        void handleTrash();
      } else if (e.key === '?') {
        setShowHelp((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const activeMember = detail?.stackMembers.find((m) => m.mediaId === activeMemberId) ?? detail?.stackMembers[0];
  const displayMimeType = activeMember?.mediaType ?? detail?.mediaType ?? 'photo';
  const displayPreviewUrl = activeMember?.previewUrl ?? detail?.previewUrl ?? '';
  const displayOriginalUrl = activeMember?.originalUrl ?? detail?.originalUrl ?? '';

  return (
    <div
      data-testid="lightbox-modal"
      role="dialog"
      aria-modal="true"
      className="lightbox"
    >
      <header className="lightbox-header">
        <div className="lb-group">
          <button
            type="button"
            data-testid="lightbox-close"
            className="lb-btn"
            onClick={onClose}
          >
            <Icon name="chevronLeft" size={15} />
            Back <span style={{ opacity: 0.6 }}>(Esc)</span>
          </button>
          <span className="lb-filename">{detail?.filename ?? 'Loading…'}</span>
          {detail && detail.presenceState !== 'online' && (
            <span data-testid="lightbox-offline-badge" className="info-pill offline">
              <Icon name="cloud" size={12} />
              Drive Offline · Cached Preview
            </span>
          )}
          {detail?.liveVideoUrl && activeMemberId === detail.mediaId && (
            <button
              type="button"
              data-testid="lightbox-live-toggle"
              className={`lb-live-toggle${playLive ? ' is-on' : ''}`}
              onMouseEnter={() => setPlayLive(true)}
              onMouseLeave={() => setPlayLive(false)}
              onClick={() => setPlayLive((v) => !v)}
            >
              <Icon name="live" size={11} />
              {playLive ? 'LIVE · Playing' : 'LIVE'}
            </button>
          )}
        </div>

        <div className="lb-toolbar">
          {detail && detail.stackMembers.length > 1 && (
            <div data-testid="lightbox-stack-switcher" className="stack-switcher">
              {detail.stackMembers.map((m) => {
                const active = m.mediaId === (activeMember?.mediaId ?? detail.mediaId);
                const chipLabel = m.mediaType === 'raw' ? `${m.extension.slice(1).toUpperCase()} RAW` : m.isTopPick ? 'Edited / Top' : m.filename;
                return (
                  <button
                    key={m.mediaId}
                    type="button"
                    data-testid={`stack-chip-${m.mediaId}`}
                    className={`stack-chip${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setActiveMemberId(m.mediaId);
                      setPlayLive(false);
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
            className={`lb-btn fav${detail?.isFavorite ? ' is-on' : ''}`}
            onClick={() => void handleToggleFavorite()}
          >
            <Icon name="star" size={14} />
            {detail?.isFavorite ? 'Favorited' : 'Favorite'}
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
            className="lb-btn"
            onClick={() => void handleArchive()}
          >
            {detail?.isArchived ? 'Unarchive' : 'Archive'}
          </button>
          <button
            type="button"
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
          <button
            type="button"
            aria-label="Previous photo"
            className="lb-nav prev"
            onClick={() => onNavigate(-1)}
          >
            <Icon name="chevronLeft" size={22} />
          </button>

          {detail && displayMimeType === 'video' ? (
            <video
              key={displayOriginalUrl}
              src={displayOriginalUrl}
              poster={displayPreviewUrl}
              controls
              autoPlay
              playsInline
              className="lb-media"
            />
          ) : playLive && detail?.liveVideoUrl ? (
            <video
              data-testid="lightbox-live-video"
              src={detail.liveVideoUrl}
              poster={displayPreviewUrl}
              autoPlay
              loop
              muted
              playsInline
              className="lb-media"
            />
          ) : (
            displayPreviewUrl && (
              <img
                data-testid="lightbox-image"
                src={displayPreviewUrl}
                alt={activeMember?.filename ?? detail?.filename ?? ''}
                className="lb-media"
                key={displayPreviewUrl}
              />
            )
          )}

          <button
            type="button"
            aria-label="Next photo"
            className="lb-nav next"
            onClick={() => onNavigate(1)}
          >
            <Icon name="chevronRight" size={22} />
          </button>
        </div>

        {showInfo && detail && <InfoPanel detail={detail} />}

        {showHelp && (
          <div className="kb-help" onClick={() => setShowHelp(false)}>
            <div className="kb-card" onClick={(e) => e.stopPropagation()}>
              <h4>Keyboard Shortcuts</h4>
              <div><code>← / →</code> Previous / Next photo</div>
              <div><code>I</code> Toggle EXIF &amp; Location Info</div>
              <div><code>F</code> Favorite / Unfavorite</div>
              <div><code>Shift + A</code> Archive</div>
              <div><code>#</code> Move to Trash</div>
              <div><code>Esc</code> Close Lightbox</div>
              <div><code>?</code> This help</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

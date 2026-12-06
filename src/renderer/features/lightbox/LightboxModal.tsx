import React, { useEffect, useState } from 'react';
import type { MediaDetail } from '../../../shared/platform-bridge';
import { InfoPanel } from './InfoPanel';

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
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        background: 'rgba(6, 6, 8, 0.96)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <header
        style={{
          height: 56,
          padding: '0 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          color: '#f2f2f6',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            data-testid="lightbox-close"
            onClick={onClose}
            style={{
              background: 'rgba(255,255,255,0.08)',
              color: '#fff',
              border: 'none',
              borderRadius: 8,
              padding: '6px 12px',
              cursor: 'pointer',
            }}
          >
            Back (Esc)
          </button>
          <span style={{ fontSize: 13, color: '#b4b4bf' }}>{detail?.filename ?? 'Loading...'}</span>
          {detail && detail.presenceState !== 'online' && (
            <span
              data-testid="lightbox-offline-badge"
              style={{
                fontSize: 11,
                padding: '3px 8px',
                borderRadius: 99,
                background: 'rgba(244, 162, 140, 0.16)',
                color: '#f4a28c',
              }}
            >
              Drive Offline · Cached Preview
            </span>
          )}
          {detail?.liveVideoUrl && activeMemberId === detail.mediaId && (
            <button
              type="button"
              data-testid="lightbox-live-toggle"
              onMouseEnter={() => setPlayLive(true)}
              onMouseLeave={() => setPlayLive(false)}
              onClick={() => setPlayLive((v) => !v)}
              style={{
                padding: '4px 10px',
                borderRadius: 99,
                border: '1px solid rgba(255,255,255,0.28)',
                background: playLive ? '#3b82f6' : 'rgba(255,255,255,0.1)',
                color: '#fff',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {playLive ? 'LIVE · Playing' : 'LIVE'}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {detail && detail.stackMembers.length > 1 && (
            <div data-testid="lightbox-stack-switcher" style={{ display: 'flex', gap: 4, marginRight: 8 }}>
              {detail.stackMembers.map((m) => {
                const active = m.mediaId === (activeMember?.mediaId ?? detail.mediaId);
                const chipLabel = m.mediaType === 'raw' ? `${m.extension.slice(1).toUpperCase()} RAW` : m.isTopPick ? 'Edited / Top' : m.filename;
                return (
                  <button
                    key={m.mediaId}
                    type="button"
                    data-testid={`stack-chip-${m.mediaId}`}
                    onClick={() => {
                      setActiveMemberId(m.mediaId);
                      setPlayLive(false);
                    }}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 6,
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: active ? '#e2e8f0' : 'transparent',
                      color: active ? '#111' : '#e2e8f0',
                      fontSize: 11,
                      fontWeight: active ? 600 : 400,
                      cursor: 'pointer',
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
            onClick={() => void handleToggleFavorite()}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.16)',
              background: detail?.isFavorite ? '#78350f' : 'transparent',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            {detail?.isFavorite ? '★ Favorited (F)' : '☆ Favorite (F)'}
          </button>
          <button
            type="button"
            data-testid="lightbox-info-btn"
            onClick={() => setShowInfo((v) => !v)}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.16)',
              background: showInfo ? '#334155' : 'transparent',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Info (I)
          </button>
          <button
            type="button"
            onClick={() => void handleArchive()}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.16)',
              background: 'transparent',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            {detail?.isArchived ? 'Unarchive' : 'Archive'}
          </button>
          <button
            type="button"
            onClick={() => void handleTrash()}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.16)',
              background: 'transparent',
              color: '#f4a28c',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Trash (#)
          </button>
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            padding: 20,
          }}
        >
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => onNavigate(-1)}
            style={{
              position: 'absolute',
              left: 16,
              padding: '12px 14px',
              borderRadius: 99,
              border: 'none',
              background: 'rgba(255,255,255,0.12)',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 16,
            }}
          >
            ‹
          </button>

          {detail && displayMimeType === 'video' ? (
            <video
              key={displayOriginalUrl}
              src={displayOriginalUrl}
              poster={displayPreviewUrl}
              controls
              autoPlay
              playsInline
              style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 6 }}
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
              style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 6 }}
            />
          ) : (
            displayPreviewUrl && (
              <img
                data-testid="lightbox-image"
                src={displayPreviewUrl}
                alt={activeMember?.filename ?? detail?.filename ?? ''}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }}
              />
            )
          )}

          <button
            type="button"
            aria-label="Next photo"
            onClick={() => onNavigate(1)}
            style={{
              position: 'absolute',
              right: 16,
              padding: '12px 14px',
              borderRadius: 99,
              border: 'none',
              background: 'rgba(255,255,255,0.12)',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 16,
            }}
          >
            ›
          </button>
        </div>

        {showInfo && detail && <InfoPanel detail={detail} />}

        {showHelp && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(0,0,0,0.75)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            onClick={() => setShowHelp(false)}
          >
            <div
              style={{
                background: 'var(--surface)',
                color: 'var(--ink)',
                padding: 22,
                borderRadius: 12,
                border: '1px solid var(--border)',
                width: 340,
                fontSize: 13,
                lineHeight: 1.8,
              }}
            >
              <div style={{ fontWeight: 700, marginBottom: 8 }}>Keyboard Shortcuts</div>
              <div><code>← / →</code> Previous / Next photo</div>
              <div><code>I</code> Toggle EXIF &amp; Location Info</div>
              <div><code>F</code> Favorite / Unfavorite</div>
              <div><code>Shift + A</code> Archive</div>
              <div><code>#</code> Move to Trash</div>
              <div><code>Esc</code> Close Lightbox</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

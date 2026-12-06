import React, { useEffect, useState } from 'react';
import type { AlbumRecord } from '../../../shared/platform-bridge';

interface AddToAlbumModalProps {
  mediaIds: string[];
  onClose: () => void;
  onAdded: (albumId: string) => void;
}

export function AddToAlbumModal({ mediaIds, onClose, onAdded }: AddToAlbumModalProps): React.ReactElement {
  const [albums, setAlbums] = useState<AlbumRecord[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.gphotos?.listAlbums().then(setAlbums);
  }, []);

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || !newTitle.trim()) return;
    setBusy(true);
    try {
      const albumId = await window.gphotos.createAlbum(newTitle.trim(), undefined, mediaIds);
      onAdded(albumId);
    } finally {
      setBusy(false);
    }
  };

  const handleAddExisting = async (albumId: string) => {
    if (!window.gphotos) return;
    setBusy(true);
    try {
      await window.gphotos.addItemsToAlbum(albumId, mediaIds);
      onAdded(albumId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="add-to-album-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 380,
          maxHeight: '75vh',
          overflowY: 'auto',
          borderRadius: 14,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--ink)',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 16 }}>Add {mediaIds.length} item(s) to Album</strong>
          <button type="button" onClick={onClose} style={{ background: 'transparent', border: 'none', color: 'var(--ink-3)', cursor: 'pointer' }}>
            ✕
          </button>
        </div>

        <form onSubmit={(e) => void handleCreateAndAdd(e)} style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            data-testid="new-album-title-input"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="New album title..."
            style={{
              flex: 1,
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              color: 'var(--ink)',
              fontSize: 13,
            }}
          />
          <button
            type="submit"
            data-testid="create-album-submit"
            disabled={busy || !newTitle.trim()}
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: 'none',
              background: 'var(--accent)',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Create
          </button>
        </form>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {albums.map((a) => (
            <button
              key={a.albumId}
              type="button"
              disabled={busy}
              data-testid={`pick-album-${a.albumId}`}
              onClick={() => void handleAddExisting(a.albumId)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: 8,
                borderRadius: 8,
                border: '1px solid var(--hair)',
                background: 'var(--paper)',
                color: 'var(--ink)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ width: 42, height: 42, borderRadius: 6, overflow: 'hidden', background: 'var(--hover)', flexShrink: 0 }}>
                {a.coverThumbUrl && <img src={a.coverThumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{a.title}</div>
                <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{a.itemCount} items</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

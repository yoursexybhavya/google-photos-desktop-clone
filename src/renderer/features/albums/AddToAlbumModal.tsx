import React, { useEffect, useState } from 'react';
import type { AlbumRecord } from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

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
      className="modal-backdrop"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="modal"
        style={{ width: 380, maxHeight: '75vh', overflowY: 'auto' }}
      >
        <div className="modal-head">
          <strong style={{ fontSize: 16 }}>Add {mediaIds.length} item(s) to Album</strong>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
            <Icon name="x" size={14} />
          </button>
        </div>

        <form onSubmit={(e) => void handleCreateAndAdd(e)} style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            data-testid="new-album-title-input"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="New album title…"
            className="input"
          />
          <button
            type="submit"
            data-testid="create-album-submit"
            disabled={busy || !newTitle.trim()}
            className="btn btn-primary"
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
              className="provider-row"
              style={{ padding: 8 }}
            >
              <span className="pr-label" style={{ gap: 10 }}>
                <span style={{ width: 42, height: 42, borderRadius: 8, overflow: 'hidden', background: 'var(--hover)', flexShrink: 0, display: 'block' }}>
                  {a.coverThumbUrl && <img src={a.coverThumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </span>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: 13 }}>{a.title}</span>
                  <span className="muted tnum" style={{ fontSize: 11 }}>{a.itemCount} items</span>
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

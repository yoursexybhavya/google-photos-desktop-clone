import React, { useCallback, useEffect, useState } from 'react';
import type { AlbumRecord } from '../../../shared/platform-bridge';
import { AlbumDetailView } from './AlbumDetailView';
import { Icon } from '../../icons';

export function AlbumsView(): React.ReactElement {
  const [albums, setAlbums] = useState<AlbumRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeAlbumId, setActiveAlbumId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');

  const refresh = useCallback(async () => {
    if (!window.gphotos) {
      setLoading(false);
      return;
    }
    try {
      const list = await window.gphotos.listAlbums();
      setAlbums(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeAlbum = albums.find((a) => a.albumId === activeAlbumId);
  if (activeAlbum) {
    return (
      <AlbumDetailView
        album={activeAlbum}
        onBack={() => setActiveAlbumId(null)}
        onChanged={() => void refresh()}
      />
    );
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || !newTitle.trim()) return;
    await window.gphotos.createAlbum(newTitle.trim());
    setNewTitle('');
    await refresh();
  };

  return (
    <div data-testid="albums-view" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <form onSubmit={(e) => void handleCreate(e)} className="grid-cards" style={{ maxWidth: 560, gridTemplateColumns: '1fr auto' }}>
        <input
          type="text"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder="Create virtual album…"
          className="input"
        />
        <button
          type="submit"
          disabled={!newTitle.trim()}
          className="btn btn-primary"
        >
          <Icon name="plus" size={15} />
          New Album
        </button>
      </form>

      {loading && albums.length === 0 ? (
        <div className="empty-state" data-testid="albums-loading" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="loading-spin" />
          <span>Loading albums…</span>
        </div>
      ) : albums.length === 0 ? (
        <div className="empty-state">
          No virtual albums yet. Select photos in your Timeline or create one above—zero files are duplicated on disk.
        </div>
      ) : (
        <div className="grid-cards">
          {albums.map((a) => (
            <button
              key={a.albumId}
              type="button"
              data-testid={`album-card-${a.albumId}`}
              onClick={() => setActiveAlbumId(a.albumId)}
              className="album-card"
            >
              <div className="album-cover">
                {a.coverThumbUrl && <img src={a.coverThumbUrl} alt={a.title} />}
              </div>
              <div className="album-meta">
                <div className="am-title truncate">{a.title}</div>
                <div className="am-sub tnum">{a.itemCount} items</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

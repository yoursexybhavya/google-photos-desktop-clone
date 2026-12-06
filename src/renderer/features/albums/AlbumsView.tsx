import React, { useCallback, useEffect, useState } from 'react';
import type { AlbumRecord } from '../../../shared/platform-bridge';
import { AlbumDetailView } from './AlbumDetailView';

export function AlbumsView(): React.ReactElement {
  const [albums, setAlbums] = useState<AlbumRecord[]>([]);
  const [activeAlbumId, setActiveAlbumId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const list = await window.gphotos.listAlbums();
    setAlbums(list);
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
      <form onSubmit={(e) => void handleCreate(e)} style={{ display: 'flex', gap: 8, maxWidth: 420 }}>
        <input
          type="text"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder="Create virtual album..."
          style={{
            flex: 1,
            padding: '8px 12px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontSize: 13,
          }}
        />
        <button
          type="submit"
          disabled={!newTitle.trim()}
          style={{
            padding: '8px 14px',
            borderRadius: 8,
            border: 'none',
            background: 'var(--accent)',
            color: '#fff',
            fontWeight: 600,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          + New Album
        </button>
      </form>

      {albums.length === 0 ? (
        <div
          style={{
            padding: 20,
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink-3)',
            fontSize: 13,
            maxWidth: 520,
          }}
        >
          No virtual albums yet. Select photos in your Timeline or create one above—zero files are duplicated on disk.
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
            gap: 16,
          }}
        >
          {albums.map((a) => (
            <button
              key={a.albumId}
              type="button"
              data-testid={`album-card-${a.albumId}`}
              onClick={() => setActiveAlbumId(a.albumId)}
              style={{
                padding: 0,
                border: '1px solid var(--border)',
                borderRadius: 12,
                background: 'var(--surface)',
                color: 'var(--ink)',
                textAlign: 'left',
                overflow: 'hidden',
                cursor: 'pointer',
              }}
            >
              <div style={{ width: '100%', aspectRatio: '1 / 1', background: 'var(--hover)' }}>
                {a.coverThumbUrl && (
                  <img src={a.coverThumbUrl} alt={a.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                )}
              </div>
              <div style={{ padding: '10px 12px' }}>
                <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 2 }}>{a.title}</div>
                <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{a.itemCount} items</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

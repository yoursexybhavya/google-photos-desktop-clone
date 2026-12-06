import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AlbumRecord, AlbumSortMode, ExportResult, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { packJustifiedRows } from '../timeline/justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';

interface AlbumDetailViewProps {
  album: AlbumRecord;
  onBack: () => void;
  onChanged: () => void;
}

export function AlbumDetailView({ album, onBack, onChanged }: AlbumDetailViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [items, setItems] = useState<TimelineItemDescriptor[]>([]);
  const [title, setTitle] = useState(album.title);
  const [sortMode, setSortMode] = useState<AlbumSortMode>(album.sortMode);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [exportSummary, setExportSummary] = useState<ExportResult | null>(null);

  const loadItems = useCallback(async () => {
    if (!window.gphotos) return;
    const list = await window.gphotos.getAlbumItems(album.albumId);
    setItems(list);
  }, [album.albumId]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(300, el.clientWidth - 8));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const packed = useMemo(() => packJustifiedRows(items, width, 210, 4), [items, width]);

  const handleRename = async () => {
    if (!window.gphotos || !title.trim()) return;
    await window.gphotos.renameAlbum(album.albumId, title.trim());
    onChanged();
  };

  const handleSortChange = async (next: AlbumSortMode) => {
    if (!window.gphotos) return;
    setSortMode(next);
    await window.gphotos.setAlbumSort(album.albumId, next);
    await loadItems();
  };

  const handleSetCover = async (mediaId: string) => {
    if (!window.gphotos) return;
    await window.gphotos.setAlbumCover(album.albumId, mediaId);
    onChanged();
  };

  const handleRemoveSelected = async () => {
    if (!window.gphotos || selectedIds.size === 0) return;
    await window.gphotos.removeItemsFromAlbum(album.albumId, Array.from(selectedIds));
    setSelectedIds(new Set());
    await loadItems();
    onChanged();
  };

  const handleExport = async () => {
    if (!window.gphotos) return;
    const dest = await window.gphotos.pickExportDestination();
    if (!dest) return;
    const res = await window.gphotos.exportAlbum(album.albumId, dest);
    setExportSummary(res);
  };

  const handleDeleteAlbum = async () => {
    if (!window.gphotos) return;
    await window.gphotos.deleteAlbum(album.albumId);
    onChanged();
    onBack();
  };

  return (
    <div data-testid="album-detail-view" style={{ display: 'flex', flexDirection: 'column', gap: 14, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={onBack}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer' }}
          >
            ← Albums
          </button>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void handleRename()}
            style={{
              fontSize: 18,
              fontWeight: 700,
              background: 'transparent',
              border: '1px solid transparent',
              color: 'var(--ink)',
              padding: '4px 6px',
            }}
          />
          <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{items.length} items</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <select
            value={sortMode}
            onChange={(e) => void handleSortChange(e.target.value as AlbumSortMode)}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12 }}
          >
            <option value="date_asc">Oldest first</option>
            <option value="date_desc">Newest first</option>
            <option value="custom">Custom order</option>
          </select>
          <button
            type="button"
            data-testid="album-export-btn"
            onClick={() => void handleExport()}
            style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--accent-tint)', color: 'var(--ink)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
          >
            Export to Folder
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteAlbum()}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: '#f4a28c', fontSize: 12, cursor: 'pointer' }}
          >
            Delete Album
          </button>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 8, background: 'var(--surface)', fontSize: 12 }}>
          <strong>{selectedIds.size} selected</strong>
          {selectedIds.size === 1 && (
            <button
              type="button"
              data-testid="album-set-cover-btn"
              onClick={() => void handleSetCover(Array.from(selectedIds)[0])}
            >
              Set as Album Cover
            </button>
          )}
          <button type="button" onClick={() => void handleRemoveSelected()}>Remove from Album</button>
          <button type="button" onClick={() => setSelectedIds(new Set())}>Clear</button>
        </div>
      )}

      {exportSummary && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--green-tint)', fontSize: 12 }}>
          Exported <strong>{exportSummary.exportedCount}</strong> item(s) to <code>{exportSummary.destDir}</code> ·{' '}
          {exportSummary.apfsClonedCount} zero-byte APFS clones · {exportSummary.copiedCount} copies
        </div>
      )}

      <div ref={containerRef} style={{ flex: 1, overflowY: 'auto' }}>
        <div style={{ position: 'relative', height: packed.totalHeight, width: '100%' }}>
          {packed.rows.map((row, idx) => (
            <React.Fragment key={idx}>
              {row.boxes.map((box) => {
                const selected = selectedIds.has(box.item.id);
                return (
                  <div
                    key={box.item.id}
                    data-testid={`album-tile-${box.item.id}`}
                    onClick={() => {
                      if (selectedIds.size > 0) {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(box.item.id)) next.delete(box.item.id);
                          else next.add(box.item.id);
                          return next;
                        });
                      } else {
                        setLightboxId(box.item.id);
                      }
                    }}
                    style={{
                      position: 'absolute',
                      left: box.x,
                      top: box.y,
                      width: box.width,
                      height: box.height,
                      overflow: 'hidden',
                      borderRadius: selected ? 8 : 2,
                      outline: selected ? '3px solid #60a5fa' : 'none',
                      cursor: 'pointer',
                    }}
                  >
                    <img src={box.item.thumbUrl} loading="lazy" alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <button
                      type="button"
                      aria-label="Select album photo"
                      data-testid={`album-select-${box.item.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(box.item.id)) next.delete(box.item.id);
                          else next.add(box.item.id);
                          return next;
                        });
                      }}
                      style={{
                        position: 'absolute',
                        top: 6,
                        left: 6,
                        width: 20,
                        height: 20,
                        borderRadius: 99,
                        border: '1.5px solid rgba(255,255,255,0.85)',
                        background: selected ? '#3b82f6' : 'rgba(0,0,0,0.35)',
                        color: '#fff',
                        fontSize: 11,
                        cursor: 'pointer',
                      }}
                    >
                      {selected ? '✓' : ''}
                    </button>
                  </div>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>

      {lightboxId && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = items.findIndex((i) => i.id === lightboxId);
            if (idx >= 0 && items[idx + delta]) setLightboxId(items[idx + delta].id);
          }}
          onMutated={() => {
            void loadItems();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

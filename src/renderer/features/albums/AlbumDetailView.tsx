import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AlbumRecord, AlbumSortMode, ExportResult, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { packJustifiedRows } from '../timeline/justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

interface AlbumDetailViewProps {
  album: AlbumRecord;
  onBack: () => void;
  onChanged: () => void;
}

export function AlbumDetailView({ album, onBack, onChanged }: AlbumDetailViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [items, setItems] = useState<TimelineItemDescriptor[]>([]);
  const [itemsLoaded, setItemsLoaded] = useState(false);
  const [title, setTitle] = useState(album.title);
  const [sortMode, setSortMode] = useState<AlbumSortMode>(album.sortMode);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [exportSummary, setExportSummary] = useState<ExportResult | null>(null);

  const loadItems = useCallback(async () => {
    if (!window.gphotos) {
      setItemsLoaded(true);
      return;
    }
    const list = await window.gphotos.getAlbumItems(album.albumId);
    setItems(list);
    setItemsLoaded(true);
  }, [album.albumId]);

  useEffect(() => {
    setTitle(album.title);
  }, [album.albumId, album.title]);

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
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(album.title);
      return;
    }
    if (!window.gphotos) return;
    if (trimmed !== title) setTitle(trimmed);
    if (trimmed === album.title) return;
    await window.gphotos.renameAlbum(album.albumId, trimmed);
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
    <div data-testid="album-detail-view" ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={15} />
            Albums
          </button>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void handleRename()}
            className="input"
            style={{ fontSize: 18, fontWeight: 700, maxWidth: 280 }}
          />
          <span className="muted tnum" style={{ fontSize: 12 }}>{itemsLoaded ? items.length : album.itemCount} items</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <select
            value={sortMode}
            onChange={(e) => void handleSortChange(e.target.value as AlbumSortMode)}
            className="input"
            style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
          >
            <option value="date_asc">Oldest first</option>
            <option value="date_desc">Newest first</option>
            <option value="custom">Custom order</option>
          </select>
          <button
            type="button"
            data-testid="album-export-btn"
            className="btn btn-accent-ghost btn-sm"
            onClick={() => void handleExport()}
          >
            <Icon name="download" size={14} />
            Export to Folder
          </button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => void handleDeleteAlbum()}
          >
            <Icon name="trash" size={14} />
            Delete
          </button>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div className="selection-bar is-inline show">
          <span className="sb-count tnum">{selectedIds.size} selected</span>
          {selectedIds.size === 1 && (
            <button type="button" data-testid="album-set-cover-btn" onClick={() => void handleSetCover(Array.from(selectedIds)[0])}>
              Set as Album Cover
            </button>
          )}
          <span className="sb-sep" />
          <button type="button" onClick={() => void handleRemoveSelected()}>Remove from Album</button>
          <button type="button" onClick={() => setSelectedIds(new Set())}>Clear</button>
        </div>
      )}

      {exportSummary && (
        <div className="note good">
          Exported <b>{exportSummary.exportedCount}</b> item(s) to <code className="code">{exportSummary.destDir}</code> ·{' '}
          {exportSummary.apfsClonedCount} zero-byte APFS clones · {exportSummary.copiedCount} copies
        </div>
      )}

      <div className="justified-canvas" style={{ position: 'relative', height: packed.totalHeight, width: '100%' }}>
        {packed.rows.map((row, idx) => (
          <React.Fragment key={idx}>
            {row.boxes.map((box) => {
              const selected = selectedIds.has(box.item.id);
              return (
                <div
                  key={box.item.id}
                  data-testid={`album-tile-${box.item.id}`}
                  className={`photo-tile${selected ? ' is-selected' : ''}`}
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
                    left: box.x,
                    top: box.y,
                    width: box.width,
                    height: box.height,
                  }}
                >
                  <img src={box.item.thumbUrl} loading="lazy" alt="" />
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
                    className={`tile-select${selected ? ' is-on' : ''}`}
                  />
                </div>
              );
            })}
          </React.Fragment>
        ))}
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

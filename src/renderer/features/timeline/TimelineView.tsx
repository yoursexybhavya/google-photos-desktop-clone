import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineBucket, TimelineFilter, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { DateScrubber } from './DateScrubber';
import {
  applyHeightDeltaScrollAdjustment,
  DayGroup,
  estimateBucketHeight,
  packDayGroups,
} from './justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';
import { AddToAlbumModal } from '../albums/AddToAlbumModal';

interface TimelineViewProps {
  filter?: TimelineFilter;
  onGoToDrives?: () => void;
}

const ZOOM_HEIGHTS = [140, 200, 270];
const OVERSCAN_PX = 900;

function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function TimelineView({ filter = 'library', onGoToDrives }: TimelineViewProps): React.ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(960);
  const [viewportHeight, setViewportHeight] = useState(720);
  const [scrollTop, setScrollTop] = useState(0);
  const [zoomIdx, setZoomIdx] = useState(1);

  const [buckets, setBuckets] = useState<TimelineBucket[]>([]);
  const [loadedBuckets, setLoadedBuckets] = useState<Record<string, TimelineItemDescriptor[]>>({});
  const loadingKeysRef = useRef<Set<string>>(new Set());

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeLightboxId, setActiveLightboxId] = useState<string | null>(null);
  const [showAddToAlbum, setShowAddToAlbum] = useState(false);

  const targetRowHeight = ZOOM_HEIGHTS[zoomIdx] ?? 200;

  const reloadBuckets = useCallback(async () => {
    if (!window.gphotos) return;
    const list = await window.gphotos.getTimelineBuckets(filter);
    setBuckets(list);
    setLoadedBuckets({});
    loadingKeysRef.current.clear();
  }, [filter]);

  useEffect(() => {
    void reloadBuckets();
    return window.gphotos?.onDrivesUpdated(() => {
      void reloadBuckets();
    });
  }, [reloadBuckets]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      setViewportWidth(Math.max(240, el.clientWidth - 32));
      setViewportHeight(Math.max(300, el.clientHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bucketLayouts = useMemo(() => {
    let cursorTop = 0;
    return buckets.map((bucket) => {
      const items = loadedBuckets[bucket.bucketKey];
      let groups: DayGroup[] | null = null;
      let height: number;
      if (items) {
        const packed = packDayGroups(items, viewportWidth, targetRowHeight, 4);
        groups = packed.groups;
        height = Math.max(48, packed.totalHeight);
      } else {
        height = estimateBucketHeight(bucket.count, viewportWidth, targetRowHeight);
      }
      const layout = { bucket, top: cursorTop, height, groups, items };
      cursorTop += height;
      return layout;
    });
  }, [buckets, loadedBuckets, viewportWidth, targetRowHeight]);

  const totalHeight = bucketLayouts.length > 0 ? bucketLayouts[bucketLayouts.length - 1].top + bucketLayouts[bucketLayouts.length - 1].height : 0;

  // Fetch buckets inside visible window + overscan
  useEffect(() => {
    if (!window.gphotos || bucketLayouts.length === 0) return;
    const minY = Math.max(0, scrollTop - OVERSCAN_PX);
    const maxY = scrollTop + viewportHeight + OVERSCAN_PX;

    for (const entry of bucketLayouts) {
      const overlaps = entry.top + entry.height >= minY && entry.top <= maxY;
      if (!overlaps) continue;
      const key = entry.bucket.bucketKey;
      if (loadedBuckets[key] || loadingKeysRef.current.has(key)) continue;

      loadingKeysRef.current.add(key);
      const prevEstHeight = entry.height;
      const bucketTop = entry.top;

      void (async () => {
        const allItems: TimelineItemDescriptor[] = [];
        const pageSize = 1000;
        for (let off = 0; off < entry.bucket.count; off += pageSize) {
          const chunk = await window.gphotos!.getTimelineRange(
            entry.bucket.startOffset + off,
            Math.min(pageSize, entry.bucket.count - off),
            filter
          );
          allItems.push(...chunk);
        }
        const packed = packDayGroups(allItems, viewportWidth, targetRowHeight, 4);
        const measuredHeight = Math.max(48, packed.totalHeight);

        setLoadedBuckets((prev) => ({ ...prev, [key]: allItems }));
        loadingKeysRef.current.delete(key);

        if (scrollRef.current) {
          const adjusted = applyHeightDeltaScrollAdjustment(
            scrollRef.current.scrollTop,
            bucketTop,
            prevEstHeight,
            measuredHeight
          );
          if (adjusted !== scrollRef.current.scrollTop) {
            requestAnimationFrame(() => {
              if (scrollRef.current) scrollRef.current.scrollTop = adjusted;
            });
          }
        }
      })();
    }
  }, [bucketLayouts, scrollTop, viewportHeight, viewportWidth, targetRowHeight, filter, loadedBuckets]);

  const visibleLayouts = useMemo(() => {
    const minY = Math.max(0, scrollTop - 450);
    const maxY = scrollTop + viewportHeight + 450;
    return bucketLayouts.filter((b) => b.top + b.height >= minY && b.top <= maxY);
  }, [bucketLayouts, scrollTop, viewportHeight]);

  const activeBucketKey = useMemo(() => {
    const first = bucketLayouts.find((b) => b.top + b.height >= scrollTop + 20);
    return first?.bucket.bucketKey ?? buckets[0]?.bucketKey ?? null;
  }, [bucketLayouts, scrollTop, buckets]);

  const flatLoadedItems = useMemo(() => {
    const arr: TimelineItemDescriptor[] = [];
    for (const b of buckets) {
      const items = loadedBuckets[b.bucketKey];
      if (items) arr.push(...items);
    }
    return arr;
  }, [buckets, loadedBuckets]);

  const handleJumpToBucket = (bucketKey: string) => {
    const target = bucketLayouts.find((b) => b.bucket.bucketKey === bucketKey);
    if (target && scrollRef.current) {
      scrollRef.current.scrollTop = target.top;
      setScrollTop(target.top);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchAction = async (action: 'favorite' | 'archive' | 'trash') => {
    if (!window.gphotos || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    if (action === 'favorite') await window.gphotos.setFavorite(ids, true);
    if (action === 'archive') await window.gphotos.setArchived(ids, filter !== 'archive');
    if (action === 'trash') await window.gphotos.setTrashed(ids, filter !== 'trash');
    setSelectedIds(new Set());
    await reloadBuckets();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeLightboxId) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key.toLowerCase() === 'z') {
        setZoomIdx((z) => (z + 1) % ZOOM_HEIGHTS.length);
      } else if (e.key === '+' || e.key === '=') {
        setZoomIdx((z) => Math.min(ZOOM_HEIGHTS.length - 1, z + 1));
      } else if (e.key === '-') {
        setZoomIdx((z) => Math.max(0, z - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeLightboxId]);

  if (buckets.length === 0) {
    return (
      <div
        style={{
          padding: 28,
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          maxWidth: 560,
          fontSize: 13,
          lineHeight: 1.6,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 6 }}>No photos in this view yet</div>
        <div style={{ color: 'var(--ink-3)', marginBottom: 14 }}>
          Add a photo folder or external drive in the Drives tab to index your collection in-place.
        </div>
        {onGoToDrives && (
          <button
            type="button"
            onClick={onGoToDrives}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--accent-tint)',
              color: 'var(--ink)',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Go to Drives
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 12,
          gap: 12,
        }}
      >
        {selectedIds.size > 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <strong>{selectedIds.size} selected</strong>
            <button type="button" data-testid="batch-add-album-btn" onClick={() => setShowAddToAlbum(true)}>
              + Add to Album
            </button>
            <button type="button" data-testid="batch-favorite-btn" onClick={() => void handleBatchAction('favorite')}>
              Favorite
            </button>
            <button type="button" data-testid="batch-archive-btn" onClick={() => void handleBatchAction('archive')}>
              {filter === 'archive' ? 'Unarchive' : 'Archive'}
            </button>
            <button type="button" data-testid="batch-trash-btn" onClick={() => void handleBatchAction('trash')}>
              {filter === 'trash' ? 'Restore' : 'Trash'}
            </button>
            <button type="button" onClick={() => setSelectedIds(new Set())}>Clear</button>
          </div>
        ) : (
          <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
            {buckets.reduce((s, b) => s + b.count, 0).toLocaleString()} items · {buckets.length} months
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            title="Zoom out (-)"
            onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
            style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer' }}
          >
            −
          </button>
          <button
            type="button"
            title="Cycle zoom (Z)"
            onClick={() => setZoomIdx((z) => (z + 1) % ZOOM_HEIGHTS.length)}
            style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
          >
            Zoom ({targetRowHeight}px)
          </button>
          <button
            type="button"
            title="Zoom in (+)"
            onClick={() => setZoomIdx((z) => Math.min(ZOOM_HEIGHTS.length - 1, z + 1))}
            style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer' }}
          >
            +
          </button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div
          ref={scrollRef}
          data-testid="timeline-scroll"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 12, position: 'relative' }}
        >
          <div style={{ height: totalHeight, position: 'relative', width: '100%' }}>
            {visibleLayouts.map((entry) => (
              <div
                key={entry.bucket.bucketKey}
                data-bucket={entry.bucket.bucketKey}
                style={{
                  position: 'absolute',
                  top: entry.top,
                  left: 0,
                  right: 0,
                  height: entry.height,
                }}
              >
                {entry.groups ? (
                  entry.groups.map((day, dIdx) => {
                    const dayTop = entry.groups!.slice(0, dIdx).reduce((sum, g) => sum + g.totalHeight, 0);
                    return (
                      <div key={day.dayKey} style={{ position: 'absolute', top: dayTop, left: 0, right: 0 }}>
                        <div
                          style={{
                            height: 38,
                            display: 'flex',
                            alignItems: 'center',
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--ink)',
                          }}
                        >
                          {day.label}
                        </div>
                        <div style={{ position: 'relative' }}>
                          {day.rows.map((row, rIdx) => (
                            <React.Fragment key={rIdx}>
                              {row.boxes.map((box) => {
                                const selected = selectedIds.has(box.item.id);
                                return (
                                  <div
                                    key={box.item.id}
                                    data-testid={`timeline-tile-${box.item.id}`}
                                    onClick={(e) => {
                                      if (e.metaKey || e.shiftKey || selectedIds.size > 0) {
                                        toggleSelect(box.item.id);
                                      } else {
                                        setActiveLightboxId(box.item.id);
                                      }
                                    }}
                                    style={{
                                      position: 'absolute',
                                      left: box.x,
                                      top: box.y,
                                      width: box.width,
                                      height: box.height,
                                      background: 'var(--surface)',
                                      overflow: 'hidden',
                                      borderRadius: selected ? 8 : 2,
                                      outline: selected ? '3px solid #60a5fa' : 'none',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    <img
                                      src={box.item.thumbUrl}
                                      loading="lazy"
                                      alt=""
                                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                    />

                                    <button
                                      type="button"
                                      aria-label="Select item"
                                      data-testid={`timeline-select-${box.item.id}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleSelect(box.item.id);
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

                                    <div
                                      style={{
                                        position: 'absolute',
                                        top: 6,
                                        right: 6,
                                        display: 'flex',
                                        gap: 4,
                                        pointerEvents: 'none',
                                      }}
                                    >
                                      {box.item.liveCompanionId && (
                                        <span style={{ background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: 10, padding: '2px 5px', borderRadius: 4 }}>
                                          LIVE
                                        </span>
                                      )}
                                      {box.item.stackCount > 1 && (
                                        <span style={{ background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: 10, padding: '2px 5px', borderRadius: 4 }}>
                                          ⧉ {box.item.stackCount}
                                        </span>
                                      )}
                                      {box.item.mediaType === 'raw' && (
                                        <span style={{ background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: 10, padding: '2px 5px', borderRadius: 4 }}>
                                          RAW
                                        </span>
                                      )}
                                      {box.item.mediaType === 'video' && (
                                        <span style={{ background: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: 10, padding: '2px 5px', borderRadius: 4 }}>
                                          {formatDuration(box.item.durationMs)}
                                        </span>
                                      )}
                                    </div>

                                    {box.item.isOffline && (
                                      <span
                                        data-testid="tile-offline-badge"
                                        style={{
                                          position: 'absolute',
                                          bottom: 6,
                                          right: 6,
                                          background: 'rgba(18, 18, 22, 0.85)',
                                          color: '#f4a28c',
                                          fontSize: 10,
                                          padding: '2px 6px',
                                          borderRadius: 99,
                                        }}
                                      >
                                        Offline
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </React.Fragment>
                          ))}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div style={{ paddingTop: 12, color: 'var(--ink-3)', fontSize: 13 }}>
                    Loading {entry.bucket.label} ({entry.bucket.count} items)...
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <DateScrubber
          buckets={buckets}
          activeBucketKey={activeBucketKey}
          onJumpToBucket={handleJumpToBucket}
        />
      </div>

      {activeLightboxId && (
        <LightboxModal
          mediaId={activeLightboxId}
          onClose={() => setActiveLightboxId(null)}
          onNavigate={(delta) => {
            const idx = flatLoadedItems.findIndex((i) => i.id === activeLightboxId);
            if (idx >= 0) {
              const next = flatLoadedItems[idx + delta];
              if (next) setActiveLightboxId(next.id);
            }
          }}
          onMutated={() => void reloadBuckets()}
        />
      )}

      {showAddToAlbum && selectedIds.size > 0 && (
        <AddToAlbumModal
          mediaIds={Array.from(selectedIds)}
          onClose={() => setShowAddToAlbum(false)}
          onAdded={() => {
            setShowAddToAlbum(false);
            setSelectedIds(new Set());
          }}
        />
      )}
    </div>
  );
}

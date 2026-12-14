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
import { Icon } from '../../icons';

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadingKeysRef = useRef<Set<string>>(new Set());
  const reloadSeqRef = useRef(0);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeLightboxId, setActiveLightboxId] = useState<string | null>(null);
  const [showAddToAlbum, setShowAddToAlbum] = useState(false);

  const targetRowHeight = ZOOM_HEIGHTS[zoomIdx] ?? 200;

  const reloadBuckets = useCallback(
    async (showSpinner = false) => {
      if (!window.gphotos) {
        setLoading(false);
        return;
      }
      const seq = ++reloadSeqRef.current;
      if (showSpinner) setLoading(true);
      setError(null);
      try {
        const list = await window.gphotos.getTimelineBuckets(filter);
        if (reloadSeqRef.current !== seq) return;
        setBuckets(list);
        setLoadedBuckets({});
        loadingKeysRef.current.clear();
      } catch (err) {
        if (reloadSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : 'Failed to load timeline');
      } finally {
        if (reloadSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [filter]
  );

  useEffect(() => {
    setBuckets([]);
    setLoadedBuckets({});
    loadingKeysRef.current.clear();
    setSelectedIds(new Set());
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    void reloadBuckets(true);
    return window.gphotos?.onDrivesUpdated(() => {
      void reloadBuckets(false);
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
      const seq = reloadSeqRef.current;

      void (async () => {
        try {
          const allItems: TimelineItemDescriptor[] = [];
          const pageSize = 1000;
          for (let off = 0; off < entry.bucket.count; off += pageSize) {
            if (reloadSeqRef.current !== seq) return;
            const chunk = await window.gphotos!.getTimelineRange(
              entry.bucket.startOffset + off,
              Math.min(pageSize, entry.bucket.count - off),
              filter
            );
            allItems.push(...chunk);
          }
          if (reloadSeqRef.current !== seq) return;
          const packed = packDayGroups(allItems, viewportWidth, targetRowHeight, 4);
          const measuredHeight = Math.max(48, packed.totalHeight);

          setLoadedBuckets((prev) => ({ ...prev, [key]: allItems }));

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
        } catch (err) {
          if (reloadSeqRef.current === seq) {
            setError(err instanceof Error ? err.message : `Failed to load ${entry.bucket.label}`);
          }
        } finally {
          if (reloadSeqRef.current === seq) {
            loadingKeysRef.current.delete(key);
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

  const navigateLightbox = useCallback(
    async (delta: number) => {
      if (!activeLightboxId || !window.gphotos) return;
      let currentGlobalIdx = -1;
      for (const b of buckets) {
        const items = loadedBuckets[b.bucketKey];
        if (!items) continue;
        const localIdx = items.findIndex((i) => i.id === activeLightboxId);
        if (localIdx >= 0) {
          currentGlobalIdx = b.startOffset + localIdx;
          break;
        }
      }
      if (currentGlobalIdx < 0) {
        const fallbackIdx = flatLoadedItems.findIndex((i) => i.id === activeLightboxId);
        const next = fallbackIdx >= 0 ? flatLoadedItems[fallbackIdx + delta] : undefined;
        if (next) setActiveLightboxId(next.id);
        return;
      }

      const targetGlobalIdx = currentGlobalIdx + delta;
      if (targetGlobalIdx < 0) return;

      const targetBucket = buckets.find(
        (b) => targetGlobalIdx >= b.startOffset && targetGlobalIdx < b.startOffset + b.count
      );
      if (!targetBucket) return;

      const loadedTarget = loadedBuckets[targetBucket.bucketKey];
      const localTargetIdx = targetGlobalIdx - targetBucket.startOffset;
      if (loadedTarget && loadedTarget[localTargetIdx]) {
        setActiveLightboxId(loadedTarget[localTargetIdx].id);
        return;
      }

      const fetched = await window.gphotos.getTimelineRange(targetGlobalIdx, 1, filter);
      if (fetched[0]) {
        setActiveLightboxId(fetched[0].id);
      }
      if (!loadedBuckets[targetBucket.bucketKey] && !loadingKeysRef.current.has(targetBucket.bucketKey)) {
        loadingKeysRef.current.add(targetBucket.bucketKey);
        try {
          const allItems = await window.gphotos.getTimelineRange(
            targetBucket.startOffset,
            Math.min(1000, targetBucket.count),
            filter
          );
          setLoadedBuckets((prev) => ({ ...prev, [targetBucket.bucketKey]: allItems }));
        } finally {
          loadingKeysRef.current.delete(targetBucket.bucketKey);
        }
      }
    },
    [activeLightboxId, buckets, loadedBuckets, flatLoadedItems, filter]
  );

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
    setError(null);
    try {
      if (action === 'favorite') await window.gphotos.setFavorite(ids, true);
      if (action === 'archive') await window.gphotos.setArchived(ids, filter !== 'archive');
      if (action === 'trash') await window.gphotos.setTrashed(ids, filter !== 'trash');
      setSelectedIds(new Set());
      await reloadBuckets(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch action failed');
    }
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

  if (loading && buckets.length === 0) {
    return (
      <div className="timeline-root">
        <div className="empty-state" data-testid="timeline-loading" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="loading-spin" />
          <span>Loading timeline…</span>
        </div>
      </div>
    );
  }

  if (error && buckets.length === 0) {
    return (
      <div className="timeline-root">
        <div className="empty-state" role="alert">
          <div className="es-title">Unable to load timeline</div>
          <div className="note error" style={{ marginBottom: 12 }}>{error}</div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void reloadBuckets(true)}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (buckets.length === 0) {
    return (
      <div className="timeline-root">
        <div className="empty-state">
          <div className="es-title">No photos in this view yet</div>
          <div style={{ marginBottom: 14 }}>
            Add a photo folder or external drive in the Drives tab to index your collection in-place.
          </div>
          {onGoToDrives && (
            <button type="button" className="btn btn-accent-ghost" onClick={onGoToDrives}>
              <Icon name="usb" size={15} />
              Go to Drives
            </button>
          )}
        </div>
      </div>
    );
  }

  const totalItems = buckets.reduce((s, b) => s + b.count, 0);

  return (
    <div className="timeline-root">
      <div className="timeline-toolbar">
        {selectedIds.size === 0 ? (
          <div className="timeline-meta">
            <b className="tnum">{totalItems.toLocaleString()}</b> items ·{' '}
            <b className="tnum">{buckets.length}</b> months
          </div>
        ) : (
          <div className="timeline-meta">
            <b className="tnum">{selectedIds.size}</b> selected
          </div>
        )}

        <div className="zoom-controls" role="group" aria-label="Zoom">
          <button type="button" title="Zoom out (-)" onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}>
            −
          </button>
          <button
            type="button"
            title="Cycle zoom (Z)"
            onClick={() => setZoomIdx((z) => (z + 1) % ZOOM_HEIGHTS.length)}
            className="zoom-label"
          >
            <Icon name="layers" size={14} />
            {targetRowHeight}px
          </button>
          <button type="button" title="Zoom in (+)" onClick={() => setZoomIdx((z) => Math.min(ZOOM_HEIGHTS.length - 1, z + 1))}>
            +
          </button>
        </div>
      </div>

      {error && (
        <div className="note error" role="alert" style={{ marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span>{error}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-xs" onClick={() => void reloadBuckets(false)}>
              Retry
            </button>
            <button type="button" className="btn btn-xs" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div
          ref={scrollRef}
          data-testid="timeline-scroll"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="timeline-scroll"
        >
          <div className="timeline-canvas" style={{ height: totalHeight, position: 'relative' }}>
            {visibleLayouts.map((entry) => (
              <div
                key={entry.bucket.bucketKey}
                data-bucket={entry.bucket.bucketKey}
                className="day-group"
                style={{ top: entry.top, height: entry.height }}
              >
                {entry.groups ? (
                  (() => {
                    const minY = scrollTop - 450;
                    const maxY = scrollTop + viewportHeight + 450;
                    let runningTop = 0;
                    return entry.groups.map((day) => {
                      const dayTop = runningTop;
                      runningTop += day.totalHeight;
                      const absTop = entry.top + dayTop;
                      if (absTop + day.totalHeight < minY || absTop > maxY) return null;
                      const dayCount = day.rows.reduce((n, r) => n + r.boxes.length, 0);
                      return (
                      <div key={day.dayKey} style={{ position: 'absolute', top: dayTop, left: 0, right: 0 }}>
                        <div className="day-header">
                          <span>{day.label}</span>
                          <span className="dh-count tnum">{dayCount} items</span>
                        </div>
                        <div style={{ position: 'relative' }}>
                          {day.rows.map((row, rIdx) => {
                            const rowAbsTop = absTop + 38 + row.y;
                            if (rowAbsTop + row.height < minY || rowAbsTop > maxY) return null;
                            return (
                              <React.Fragment key={rIdx}>
                                {row.boxes.map((box) => {
                                  const selected = selectedIds.has(box.item.id);
                                  return (
                                    <div
                                      key={box.item.id}
                                      data-testid={`timeline-tile-${box.item.id}`}
                                      className={`photo-tile${selected ? ' is-selected' : ''}${box.item.stackCount > 1 ? ' is-stacked' : ''}`}
                                      onClick={(e) => {
                                        if (e.metaKey || e.shiftKey || selectedIds.size > 0) {
                                          toggleSelect(box.item.id);
                                        } else {
                                          setActiveLightboxId(box.item.id);
                                        }
                                      }}
                                      style={{
                                        left: box.x,
                                        top: box.y,
                                        width: box.width,
                                        height: box.height,
                                      }}
                                    >
                                      <img
                                        src={box.item.thumbUrl}
                                        loading="lazy"
                                        alt=""
                                      />

                                      <button
                                        type="button"
                                        aria-label="Select item"
                                        data-testid={`timeline-select-${box.item.id}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleSelect(box.item.id);
                                        }}
                                        className={`tile-select${selected ? ' is-on' : ''}`}
                                      />

                                      <div className="tile-badges">
                                        {box.item.liveCompanionId && (
                                          <span className="tile-badge live">LIVE</span>
                                        )}
                                        {box.item.stackCount > 1 && (
                                          <span className="tile-badge stack">⧉ {box.item.stackCount}</span>
                                        )}
                                        {box.item.mediaType === 'raw' && (
                                          <span className="tile-badge raw">RAW</span>
                                        )}
                                        {box.item.mediaType === 'video' && (
                                          <span className="tile-badge video">
                                            <Icon name="play" size={9} className="play" />
                                            {formatDuration(box.item.durationMs)}
                                          </span>
                                        )}
                                      </div>

                                      {box.item.isOffline && (
                                        <span data-testid="tile-offline-badge" className="offline-badge">
                                          <Icon name="cloud" size={10} />
                                          Offline
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                              </React.Fragment>
                            );
                          })}
                        </div>
                      </div>
                    );
                  });
                  })()
                ) : (
                  <div className="muted" style={{ paddingTop: 12, fontSize: 13 }}>
                    Loading {entry.bucket.label} ({entry.bucket.count} items)…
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

      {selectedIds.size > 0 && (
        <div className="selection-bar show">
          <span className="sb-count tnum">{selectedIds.size} selected</span>
          <button type="button" data-testid="batch-add-album-btn" onClick={() => setShowAddToAlbum(true)}>
            <Icon name="plus" size={14} />
            Add to Album
          </button>
          <span className="sb-sep" />
          <button type="button" data-testid="batch-favorite-btn" onClick={() => void handleBatchAction('favorite')}>
            <Icon name="heart" size={14} />
            Favorite
          </button>
          <button type="button" data-testid="batch-archive-btn" onClick={() => void handleBatchAction('archive')}>
            <Icon name="archive" size={14} />
            {filter === 'archive' ? 'Unarchive' : 'Archive'}
          </button>
          <button type="button" className="danger" data-testid="batch-trash-btn" onClick={() => void handleBatchAction('trash')}>
            <Icon name="trash" size={14} />
            {filter === 'trash' ? 'Restore' : 'Trash'}
          </button>
          <span className="sb-sep" />
          <button type="button" onClick={() => setSelectedIds(new Set())}>
            Clear
          </button>
        </div>
      )}

      {activeLightboxId && (
        <LightboxModal
          mediaId={activeLightboxId}
          onClose={() => setActiveLightboxId(null)}
          onNavigate={(delta) => {
            void navigateLightbox(delta);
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

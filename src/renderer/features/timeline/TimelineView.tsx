import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  MediaDetail,
  TimelineBrowseLevel,
  TimelineBucket,
  TimelineFilter,
  TimelineGridMode,
  TimelineItemDescriptor,
  TimelineLevelSummary,
} from '../../../shared/platform-bridge';
import { DateScrubber } from './DateScrubber';
import {
  applyHeightDeltaScrollAdjustment,
  DayGroup,
  estimateBucketHeight,
  getEffectiveRowHeight,
  packDayGroups,
} from './justified-layout';
import { InfoPanel } from '../lightbox/InfoPanel';
import { LightboxModal } from '../lightbox/LightboxModal';
import { AddToAlbumModal } from '../albums/AddToAlbumModal';
import { HairlineLensFigure } from '../../components/HairlineLensFigure';
import { Icon } from '../../icons';

interface TimelineViewProps {
  filter?: TimelineFilter;
  onGoToDrives?: () => void;
  onOpenSetup?: (step?: 1 | 2 | 3) => void;
  /** Header DOM slots the floating glass chrome portals into (owned by App). */
  metaSlot?: HTMLElement | null;
  toolsSlot?: HTMLElement | null;
  /** App-level header title block content (Library + date range + counts). */
  onChromeReady?: (chrome: {
    totalItems: number;
    dateRange: string;
  }) => void;
}

const ZOOM_HEIGHTS = [140, 200, 270];
const OVERSCAN_PX = 900;
/** Edge-to-edge tight studio gutter matching Quiet Studio Darkroom concept. */
const GRID_GAP = 3;
const MONTH_HEADER_H = 38;

const LEVEL_OPTIONS: Array<{ value: TimelineBrowseLevel; label: string }> = [
  { value: 'years', label: 'Years' },
  { value: 'months', label: 'Months' },
  { value: 'all', label: 'All Photos' },
];

const FILTER_OPTIONS: Array<{ value: TimelineFilter; label: string }> = [
  { value: 'library', label: 'All Items' },
  { value: 'favorites', label: 'Favorites' },
  { value: 'photos', label: 'Photos' },
  { value: 'videos', label: 'Videos' },
  { value: 'portrait', label: 'Portrait' },
  { value: 'screenshots', label: 'Screenshots' },
  { value: 'documents', label: 'Documents' },
  { value: 'raw', label: 'RAW' },
  { value: 'captured_by_me', label: 'Captured by Me' },
  { value: 'recently_added', label: 'Recently Saved' },
  { value: 'recently_viewed', label: 'Recently Viewed' },
  { value: 'recently_edited', label: 'Recently Edited' },
  { value: 'trash', label: 'Recently Deleted' },
];

function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function TimelineView({
  filter = 'library',
  onGoToDrives,
  onOpenSetup,
  metaSlot = null,
  toolsSlot = null,
  onChromeReady,
}: TimelineViewProps): React.ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(960);
  const [viewportHeight, setViewportHeight] = useState(720);
  const [scrollTop, setScrollTop] = useState(0);
  const [zoomIdx, setZoomIdx] = useState(1);

  const [level, setLevel] = useState<TimelineBrowseLevel>('all');
  const [gridMode, setGridMode] = useState<TimelineGridMode>('ar');
  const [activeFilter, setActiveFilter] = useState<TimelineFilter>(filter);
  const [selectedYearKey, setSelectedYearKey] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<TimelineLevelSummary[]>([]);
  const [summariesLoading, setSummariesLoading] = useState(false);
  const pendingJumpBucketKeyRef = useRef<string | null>(null);

  const [buckets, setBuckets] = useState<TimelineBucket[]>([]);
  const [loadedBuckets, setLoadedBuckets] = useState<Record<string, TimelineItemDescriptor[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadingKeysRef = useRef<Set<string>>(new Set());
  const reloadSeqRef = useRef(0);
  const summarySeqRef = useRef(0);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [activeLightboxId, setActiveLightboxId] = useState<string | null>(null);
  const [showAddToAlbum, setShowAddToAlbum] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMoreMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen]);

  const [showHudInspector, setShowHudInspector] = useState(false);
  const [inspectorDetail, setInspectorDetail] = useState<MediaDetail | null>(null);

  /** Visible subtitle range for the floating header, e.g. "Jan 28, 2008 – Sep 1, 2026". */
  const [dateRange, setDateRange] = useState('');
  const [onlineDrivesCount, setOnlineDrivesCount] = useState<number | null>(null);
  const totalItems = useMemo(() => buckets.reduce((s, b) => s + b.count, 0), [buckets]);

  useEffect(() => {
    const loadAppDrives = () => {
      void window.gphotos
        ?.getAppStatus()
        .then((s) => setOnlineDrivesCount(s.onlineVolumesCount))
        .catch(() => undefined);
    };
    loadAppDrives();
    return window.gphotos?.onDrivesUpdated(loadAppDrives);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fmt = (ts: number) =>
      new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    if (!window.gphotos || totalItems <= 0) {
      setDateRange('');
      return;
    }
    void (async () => {
      try {
        const [first, last] = await Promise.all([
          window.gphotos!.getTimelineRange(0, 1, activeFilter),
          window.gphotos!.getTimelineRange(totalItems - 1, 1, activeFilter),
        ]);
        if (cancelled) return;
        const a = first[0]?.ts;
        const b = last[0]?.ts;
        if (a != null && b != null) {
          const sa = fmt(a);
          const sb = fmt(b);
          setDateRange(sa === sb ? sa : `${sb} – ${sa}`);
        } else if (a != null) {
          setDateRange(fmt(a));
        } else if (b != null) {
          setDateRange(fmt(b));
        } else {
          setDateRange('');
        }
      } catch {
        if (!cancelled) setDateRange('');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [totalItems, activeFilter]);

  // Report header chrome state (counts + range) up to the App shell.
  useEffect(() => {
    onChromeReady?.({ totalItems, dateRange });
  }, [onChromeReady, totalItems, dateRange]);

  useEffect(() => {
    setActiveFilter(filter);
    setSelectedYearKey(null);
  }, [filter]);

  const targetRowHeight = ZOOM_HEIGHTS[zoomIdx] ?? 200;
  const effectiveRowHeight = getEffectiveRowHeight(level, targetRowHeight);

  const reloadSummaries = useCallback(
    async (targetLevel: 'years' | 'months', targetFilter: TimelineFilter) => {
      if (!window.gphotos) return;
      const seq = ++summarySeqRef.current;
      setSummariesLoading(true);
      try {
        const list = await window.gphotos.getTimelineLevelSummaries(targetLevel, targetFilter);
        if (summarySeqRef.current === seq) {
          setSummaries(list);
        }
      } catch (err) {
        if (summarySeqRef.current === seq) {
          setError(err instanceof Error ? err.message : 'Failed to load timeline summaries');
        }
      } finally {
        if (summarySeqRef.current === seq) {
          setSummariesLoading(false);
        }
      }
    },
    []
  );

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
        const list = await window.gphotos.getTimelineBuckets(activeFilter);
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
    [activeFilter]
  );

  const levelRef = useRef<TimelineBrowseLevel>(level);
  levelRef.current = level;

  useEffect(() => {
    setBuckets([]);
    setLoadedBuckets({});
    loadingKeysRef.current.clear();
    setSelectedIds(new Set());
    setFocusedId(null);
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    void reloadBuckets(true);
    return window.gphotos?.onDrivesUpdated(() => {
      void reloadBuckets(false);
      const curLevel = levelRef.current;
      if (curLevel === 'years' || curLevel === 'months') {
        void reloadSummaries(curLevel, activeFilter);
      }
    });
  }, [reloadBuckets, reloadSummaries, activeFilter]);

  useEffect(() => {
    if (level === 'years' || level === 'months') {
      void reloadSummaries(level, activeFilter);
    }
  }, [level, activeFilter, reloadSummaries]);

  const isGridLevel = level === 'days' || level === 'all';
  /** Apple Photos "All Photos": continuous rows, no day date headings. */
  const headerless = level === 'all';
  const hasBuckets = buckets.length > 0;

  useLayoutEffect(() => {
    if (!isGridLevel || !hasBuckets) return;
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      setViewportWidth(Math.max(240, el.clientWidth - padX));
      setViewportHeight(Math.max(300, el.clientHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isGridLevel, hasBuckets]);

  const bucketLayouts = useMemo(() => {
    let cursorTop = 0;
    const extraMonthH = headerless ? MONTH_HEADER_H : 0;
    return buckets.map((bucket) => {
      const items = loadedBuckets[bucket.bucketKey];
      let groups: DayGroup[] | null = null;
      let height: number;
      if (items) {
        const packed = packDayGroups(items, viewportWidth, effectiveRowHeight, GRID_GAP, gridMode, headerless);
        groups = packed.groups;
        height = Math.max(48, packed.totalHeight + extraMonthH);
      } else {
        height =
          estimateBucketHeight(
            bucket.count,
            viewportWidth,
            effectiveRowHeight,
            1.25,
            GRID_GAP,
            gridMode,
            headerless
          ) + extraMonthH;
      }
      const layout = { bucket, top: cursorTop, height, groups, items };
      cursorTop += height;
      return layout;
    });
  }, [buckets, loadedBuckets, viewportWidth, effectiveRowHeight, gridMode, headerless]);

  useEffect(() => {
    if (!isGridLevel || pendingJumpBucketKeyRef.current) return;
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [isGridLevel]);

  useEffect(() => {
    if (!isGridLevel || !pendingJumpBucketKeyRef.current) return;
    const el = scrollRef.current;
    if (!el || bucketLayouts.length === 0) return;
    const targetKey = pendingJumpBucketKeyRef.current;
    const target = bucketLayouts.find((b) => b.bucket.bucketKey === targetKey);
    if (target) {
      pendingJumpBucketKeyRef.current = null;
      el.scrollTop = target.top;
      setScrollTop(target.top);
    }
  }, [isGridLevel, bucketLayouts]);

  const totalHeight =
    bucketLayouts.length > 0
      ? bucketLayouts[bucketLayouts.length - 1].top + bucketLayouts[bucketLayouts.length - 1].height
      : 0;

  // Fetch buckets inside visible window + overscan
  useEffect(() => {
    if (!window.gphotos || !isGridLevel || bucketLayouts.length === 0) return;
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
              activeFilter
            );
            allItems.push(...chunk);
          }
          if (reloadSeqRef.current !== seq) return;
          const packed = packDayGroups(allItems, viewportWidth, effectiveRowHeight, GRID_GAP, gridMode, headerless);
          const measuredHeight = Math.max(48, packed.totalHeight + (headerless ? MONTH_HEADER_H : 0));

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
  }, [
    isGridLevel,
    headerless,
    bucketLayouts,
    scrollTop,
    viewportHeight,
    viewportWidth,
    effectiveRowHeight,
    gridMode,
    activeFilter,
    loadedBuckets,
  ]);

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

  const inspectorTargetId = useMemo(() => {
    if (selectedIds.size > 0) return Array.from(selectedIds)[0] ?? null;
    return focusedId;
  }, [selectedIds, focusedId]);

  useEffect(() => {
    if (!showHudInspector || !inspectorTargetId || !window.gphotos) {
      if (!showHudInspector || !inspectorTargetId) setInspectorDetail(null);
      return;
    }
    let cancelled = false;
    void window.gphotos
      .getMediaDetail(inspectorTargetId)
      .then((res) => {
        if (!cancelled) setInspectorDetail(res);
      })
      .catch(() => {
        if (!cancelled) setInspectorDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showHudInspector, inspectorTargetId]);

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

      const fetched = await window.gphotos.getTimelineRange(targetGlobalIdx, 1, activeFilter);
      if (fetched[0]) {
        setActiveLightboxId(fetched[0].id);
      }
      if (!loadedBuckets[targetBucket.bucketKey] && !loadingKeysRef.current.has(targetBucket.bucketKey)) {
        loadingKeysRef.current.add(targetBucket.bucketKey);
        try {
          const allItems = await window.gphotos.getTimelineRange(
            targetBucket.startOffset,
            Math.min(1000, targetBucket.count),
            activeFilter
          );
          setLoadedBuckets((prev) => ({ ...prev, [targetBucket.bucketKey]: allItems }));
        } finally {
          loadingKeysRef.current.delete(targetBucket.bucketKey);
        }
      }
    },
    [activeLightboxId, buckets, loadedBuckets, flatLoadedItems, activeFilter]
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
      if (action === 'archive') await window.gphotos.setArchived(ids, activeFilter !== 'archive');
      if (action === 'trash') await window.gphotos.setTrashed(ids, activeFilter !== 'trash');
      setSelectedIds(new Set());
      await reloadBuckets(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch action failed');
    }
  };

  const shortcutStateRef = useRef({
    level,
    activeFilter,
    activeLightboxId,
    showAddToAlbum,
    showHudInspector,
    selectedIds,
    focusedId,
    flatLoadedItems,
    reloadBuckets,
  });
  shortcutStateRef.current = {
    level,
    activeFilter,
    activeLightboxId,
    showAddToAlbum,
    showHudInspector,
    selectedIds,
    focusedId,
    flatLoadedItems,
    reloadBuckets,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t instanceof HTMLInputElement ||
          t instanceof HTMLTextAreaElement ||
          t instanceof HTMLSelectElement ||
          t.isContentEditable)
      ) {
        return;
      }
      const s = shortcutStateRef.current;
      if (
        s.activeLightboxId ||
        s.showAddToAlbum ||
        document.querySelector('.modal-backdrop, .loc-modal-backdrop, .lightbox')
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (s.showHudInspector) {
          setShowHudInspector(false);
        } else if (s.selectedIds.size > 0) {
          setSelectedIds(new Set());
        } else if (s.focusedId) {
          setFocusedId(null);
        }
        return;
      }

      const gridActive = s.level === 'days' || s.level === 'all';
      if (!gridActive) return;

      const lower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.shiftKey && lower === 'e') {
          const targets = s.selectedIds.size > 0 ? Array.from(s.selectedIds) : s.focusedId ? [s.focusedId] : [];
          if (targets.length === 0 || !window.gphotos) return;
          e.preventDefault();
          if (targets.length === 1) {
            void window.gphotos.downloadMediaItem(targets[0]);
          } else {
            void (async () => {
              const dest = await window.gphotos?.pickExportDestination();
              if (dest) await window.gphotos?.exportMedia(targets, dest);
            })();
          }
          return;
        }
        if (!e.shiftKey && lower === 'i') {
          e.preventDefault();
          if (!s.showHudInspector && s.selectedIds.size === 0 && !s.focusedId && s.flatLoadedItems[0]) {
            setFocusedId(s.flatLoadedItems[0].id);
          }
          setShowHudInspector((v) => !v);
          return;
        }
        if (!e.shiftKey && lower === 'c') {
          const selectionText = window.getSelection()?.toString() ?? '';
          if (selectionText) return;
          const singleId =
            s.selectedIds.size === 1
              ? Array.from(s.selectedIds)[0]
              : s.selectedIds.size === 0
                ? s.focusedId
                : null;
          if (!singleId || !window.gphotos) return;
          e.preventDefault();
          void window.gphotos.copyMediaImage(singleId);
          return;
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (s.flatLoadedItems.length === 0) return;
        e.preventDefault();
        const curIdx = s.focusedId ? s.flatLoadedItems.findIndex((i) => i.id === s.focusedId) : -1;
        const nextIdx =
          e.key === 'ArrowRight'
            ? curIdx < 0
              ? 0
              : Math.min(s.flatLoadedItems.length - 1, curIdx + 1)
            : curIdx < 0
              ? 0
              : Math.max(0, curIdx - 1);
        const nextId = s.flatLoadedItems[nextIdx]?.id ?? null;
        if (nextId) {
          setFocusedId(nextId);
          requestAnimationFrame(() => {
            document
              .querySelector(`[data-testid="timeline-tile-${nextId}"]`)
              ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          });
        }
        return;
      }

      if (e.key === ' ') {
        if (t instanceof HTMLButtonElement && !t.closest('.photo-tile')) return;
        const targetId =
          s.focusedId ??
          (s.selectedIds.size > 0 ? Array.from(s.selectedIds)[0] : null) ??
          s.flatLoadedItems[0]?.id ??
          null;
        if (!targetId) return;
        e.preventDefault();
        setActiveLightboxId(targetId);
        return;
      }

      if (lower === 'f') {
        const targets = s.selectedIds.size > 0 ? Array.from(s.selectedIds) : s.focusedId ? [s.focusedId] : [];
        if (targets.length === 0 || !window.gphotos) return;
        e.preventDefault();
        const byId = new Map(s.flatLoadedItems.map((i) => [i.id, i]));
        const nextFav = targets.some((id) => !byId.get(id)?.isFav);
        void window.gphotos.setFavorite(targets, nextFav).then(() => {
          void s.reloadBuckets(false);
          if (s.showHudInspector && targets.includes(Array.from(s.selectedIds)[0] ?? s.focusedId ?? '')) {
            void window.gphotos?.getMediaDetail(targets[0]).then((d) => setInspectorDetail(d));
          }
        });
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const targets = s.selectedIds.size > 0 ? Array.from(s.selectedIds) : s.focusedId ? [s.focusedId] : [];
        if (targets.length === 0 || !window.gphotos) return;
        e.preventDefault();
        void window.gphotos.setTrashed(targets, s.activeFilter !== 'trash').then(() => {
          setSelectedIds(new Set());
          if (s.focusedId && targets.includes(s.focusedId)) {
            setFocusedId(null);
          }
          if (s.showHudInspector) setShowHudInspector(false);
          void s.reloadBuckets(false);
        });
        return;
      }

      if (lower === 'z') {
        setZoomIdx((z) => (z + 1) % ZOOM_HEIGHTS.length);
      } else if (e.key === '+' || e.key === '=') {
        setZoomIdx((z) => Math.min(ZOOM_HEIGHTS.length - 1, z + 1));
      } else if (e.key === '-') {
        setZoomIdx((z) => Math.max(0, z - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const displayedSummaries = useMemo(() => {
    if (level === 'months' && selectedYearKey) {
      return summaries.filter((s) =>
        selectedYearKey === 'undated' || selectedYearKey === 'unknown-date'
          ? s.key === selectedYearKey
          : s.key.startsWith(`${selectedYearKey}-`)
      );
    }
    return summaries;
  }, [level, summaries, selectedYearKey]);

  const showToolbar = filter === 'library' || buckets.length > 0;

  // ---------------------------------------------------------------------------
  // Floating glass header chrome (ported into App's .app-header slots)
  //   left : item count (sr-only) + captured date range
  //   right: [Years|Months|All Photos] [AR ≡ •••] [− zoom +]
  // ---------------------------------------------------------------------------
  const metaContent = showToolbar ? (
    selectedIds.size === 0 ? (
      <div className="timeline-meta tnum" data-testid="timeline-meta">
        <span className="sr-only">{totalItems} items</span>
        <span className="ap-date-range">
          {buckets[0]?.label ? `${buckets[0].label.replace(/([A-Za-z]{3})[a-z]*\s/, '$1 ')} · ` : dateRange ? `${dateRange} · ` : ''}
          {totalItems.toLocaleString()} {totalItems === 1 ? 'item' : 'items'}
        </span>
      </div>
    ) : (
      <div className="timeline-meta tnum" data-testid="timeline-meta">
        <span className="sr-only">{selectedIds.size} items</span>
        <b className="tnum">{selectedIds.size}</b> selected
      </div>
    )
  ) : null;

  const toolsContent = showToolbar ? (
    <>
      <div
        className="timeline-segmented ap-pill"
        data-testid="timeline-level-switcher"
        role="tablist"
        aria-label="Timeline view level"
      >
        {LEVEL_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={level === opt.value}
            data-testid={`timeline-level-${opt.value}`}
            className={level === opt.value ? 'is-active' : undefined}
            onClick={() => {
              if (opt.value === 'months') setSelectedYearKey(null);
              setLevel(opt.value);
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="ap-pill ap-actions-pill">
        <button
          type="button"
          data-testid="timeline-grid-toggle"
          className={`ap-icon-btn timeline-grid-toggle${gridMode === 'square' ? ' is-square' : ''}`}
          title={gridMode === 'ar' ? 'Switch to 1:1 Square Grid' : 'Switch to Aspect Ratio Grid'}
          onClick={() => setGridMode((g) => (g === 'ar' ? 'square' : 'ar'))}
        >
          <span>{gridMode === 'square' ? '1:1' : 'AR'}</span>
        </button>

        <select
          data-testid="timeline-filter-select"
          className="timeline-filter-select ap-filter-select"
          aria-label="Filter library items"
          value={activeFilter}
          onChange={(e) => {
            setSelectedYearKey(null);
            setActiveFilter(e.target.value as TimelineFilter);
          }}
        >
          {FILTER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <span className="ap-sep" aria-hidden="true" />
        <div className="ap-more-wrap" ref={moreMenuRef}>
          <button
            type="button"
            data-testid="timeline-more-btn"
            className={`ap-icon-btn${moreMenuOpen ? ' is-on' : ''}`}
            title="More options"
            aria-label="More options"
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen((v) => !v)}
          >
            <Icon name="ellipsis" size={18} />
          </button>
          {moreMenuOpen && (
            <div className="ap-more-popover" role="menu" data-testid="timeline-more-menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const ids = Object.values(loadedBuckets).flat().map((i) => i.id);
                  setSelectedIds(new Set(ids));
                  setMoreMenuOpen(false);
                }}
              >
                <Icon name="check" size={14} />
                Select Loaded Items
              </button>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setSelectedIds(new Set());
                    setMoreMenuOpen(false);
                  }}
                >
                  <Icon name="x" size={14} />
                  Clear Selection ({selectedIds.size})
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  void reloadBuckets(true);
                }}
              >
                <Icon name="refresh" size={14} />
                Refresh Timeline
              </button>
              {onOpenSetup && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenSetup(2);
                  }}
                >
                  <Icon name="sliders" size={14} />
                  Setup Guide &amp; Offline AI
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  window.dispatchEvent(new CustomEvent('fotosk:toggle-sidebar'));
                }}
              >
                <Icon name="sidebarToggle" size={14} />
                Toggle Sidebar (⌘\)
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="ap-pill ap-zoom-pill" role="group" aria-label="Zoom">
        <button
          type="button"
          data-testid="timeline-zoom-out"
          className="ap-zoom-btn"
          title="Zoom out (-)"
          onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
        >
          −
        </button>
        <span data-testid="timeline-zoom-label" className="zoom-label" title="Zoom size">
          <span className="sr-only">{targetRowHeight}px</span>
          <input
            type="range"
            min={0}
            max={ZOOM_HEIGHTS.length - 1}
            step={1}
            value={zoomIdx}
            aria-label="Zoom size"
            onChange={(e) => setZoomIdx(Math.min(ZOOM_HEIGHTS.length - 1, Math.max(0, Number(e.target.value))))}
          />
        </span>
        <button
          type="button"
          data-testid="timeline-zoom-in"
          className="ap-zoom-btn"
          title="Zoom in (+)"
          onClick={() => setZoomIdx((z) => Math.min(ZOOM_HEIGHTS.length - 1, z + 1))}
        >
          +
        </button>
      </div>
    </>
  ) : null;

  const chromePortals = (
    <>
      {metaSlot && metaContent ? createPortal(metaContent, metaSlot) : null}
      {toolsSlot && toolsContent ? createPortal(<div className="ap-tools-cluster">{toolsContent}</div>, toolsSlot) : null}
    </>
  );

  if (loading && buckets.length === 0) {
    return (
      <div className="timeline-root">
        <div className="timeline-loading-state" data-testid="timeline-loading" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="loading-spin" />
          <span>Loading timeline…</span>
        </div>
      </div>
    );
  }

  if (error && buckets.length === 0) {
    return (
      <div className="timeline-root">
        {chromePortals}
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
        {chromePortals}
        {filter === 'library' && activeFilter !== 'library' ? (
          <div className="empty-state timeline-empty-filtered">
            <div className="es-title">No items match this filter</div>
            <div style={{ marginBottom: 14 }}>
              Try switching back to All Items to browse your entire library.
            </div>
            <button
              type="button"
              data-testid="timeline-filter-reset-btn"
              className="btn btn-accent-ghost"
              onClick={() => {
                setSelectedYearKey(null);
                setActiveFilter('library');
              }}
            >
              Show All Items
            </button>
          </div>
        ) : (
          <div className="empty-state welcome-empty-state" data-testid="timeline-empty">
            <HairlineLensFigure />
            <div className="es-title" style={{ marginTop: 6 }}>
              {filter === 'library' ? 'Welcome to FOTOSK' : 'No photos in this view yet'}
            </div>
            <div style={{ marginBottom: 16, maxWidth: 480, marginLeft: 'auto', marginRight: 'auto' }}>
              No photos in this view yet. Add a Mac photo folder, external hard drive, or iPhone import in Drives — your originals stay untouched on disk.
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
              {onGoToDrives && (
                <button
                  type="button"
                  data-testid="timeline-empty-drives-btn"
                  className="btn btn-primary"
                  onClick={onGoToDrives}
                >
                  <Icon name="usb" size={15} />
                  Open Drives
                </button>
              )}
              {onOpenSetup && filter === 'library' && (
                <button
                  type="button"
                  data-testid="timeline-empty-setup-btn"
                  className="btn btn-accent-ghost"
                  onClick={() => onOpenSetup(2)}
                >
                  <Icon name="sliders" size={15} />
                  Set Up Offline AI
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="timeline-root">
      {chromePortals}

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

      {!isGridLevel ? (
        <div className="main-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 24 }}>
          {level === 'months' && selectedYearKey && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSelectedYearKey(null)}
              >
                <Icon name="chevronLeft" size={14} />
                All Months ({selectedYearKey})
              </button>
            </div>
          )}

          {summariesLoading && displayedSummaries.length === 0 ? (
            <div className="timeline-loading-state" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="loading-spin" />
              <span>Loading {level}…</span>
            </div>
          ) : (
            <div className="timeline-summary-grid">
              {displayedSummaries.map((summary) => {
                const testId =
                  level === 'years'
                    ? `timeline-year-card-${summary.key}`
                    : `timeline-month-card-${summary.key}`;
                return (
                  <button
                    key={summary.key}
                    type="button"
                    data-testid={testId}
                    className="timeline-summary-card"
                    onClick={() => {
                      if (level === 'years') {
                        setSelectedYearKey(summary.key);
                        setLevel('months');
                      } else {
                        pendingJumpBucketKeyRef.current = summary.firstMonthKey;
                        setSelectedYearKey(null);
                        setLevel('all');
                      }
                    }}
                  >
                    {summary.coverThumbUrl ? (
                      <img src={summary.coverThumbUrl} decoding="async" alt={summary.label} />
                    ) : (
                      <div className="tsc-placeholder" />
                    )}
                    <div className="tsc-overlay">
                      <span className="tsc-label">{summary.label}</span>
                      <span className="tsc-count tnum">{summary.count.toLocaleString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}>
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
                      let runningTop = headerless ? MONTH_HEADER_H : 0;
                      return (
                        <>
                          {headerless && (
                            <div className="day-header studio-month-header">
                              <span>{entry.bucket.label}</span>
                              <span className="dh-count tnum">
                                {entry.bucket.count.toLocaleString()} {entry.bucket.count === 1 ? 'photo' : 'photos'}
                              </span>
                            </div>
                          )}
                          {entry.groups.map((day) => {
                            const dayTop = runningTop;
                            runningTop += day.totalHeight;
                            const absTop = entry.top + dayTop;
                            if (absTop + day.totalHeight < minY || absTop > maxY) return null;
                            const dayCount = day.rows.reduce((n, r) => n + r.boxes.length, 0);
                            return (
                              <div key={day.dayKey} style={{ position: 'absolute', top: dayTop, left: 0, right: 0 }}>
                                {!headerless && (
                                  <div className={`day-header${level === 'days' ? ' is-featured' : ''}`}>
                                    <span>{day.label}</span>
                                    <span className="dh-count tnum">
                                      {dayCount.toLocaleString()} {dayCount === 1 ? 'photo' : 'photos'}
                                    </span>
                                  </div>
                                )}
                                <div style={{ position: 'relative' }}>
                                  {day.rows.map((row, rIdx) => {
                                    const rowAbsTop = absTop + (headerless ? 0 : 38) + row.y;
                                    if (rowAbsTop + row.height < minY || rowAbsTop > maxY) return null;
                                    return (
                                      <React.Fragment key={rIdx}>
                                        {row.boxes.map((box) => {
                                          const selected = selectedIds.has(box.item.id);
                                          const focused = focusedId === box.item.id;
                                          return (
                                            <div
                                              key={box.item.id}
                                              data-testid={`timeline-tile-${box.item.id}`}
                                              className={`photo-tile${selected ? ' is-selected' : ''}${focused ? ' is-focused' : ''}${box.item.stackCount > 1 ? ' is-stacked' : ''}`}
                                              onClick={(e) => {
                                                setFocusedId(box.item.id);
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
                                                decoding="async"
                                                alt=""
                                              />

                                              <button
                                                type="button"
                                                aria-label="Select item"
                                                data-testid={`timeline-select-${box.item.id}`}
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedId(box.item.id);
                                                  toggleSelect(box.item.id);
                                                }}
                                                className={`tile-select${selected ? ' is-on' : ''}`}
                                              />

                                              <div className="tile-badges">
                                                {box.item.liveCompanionId && (
                                                  <span className="tile-badge live">LIVE</span>
                                                )}
                                                {box.item.stackCount > 1 && (
                                                  <span className="tile-badge stack">{box.item.stackCount}</span>
                                                )}
                                                {box.item.mediaType === 'raw' && (
                                                  <span className="tile-badge raw">RAW</span>
                                                )}
                                                {box.item.mediaType === 'video' && (
                                                  <span className="tile-badge video">
                                                    {formatDuration(box.item.durationMs)}
                                                  </span>
                                                )}
                                              </div>

                                              {box.item.isOffline && (
                                                <span data-testid="tile-offline-badge" className="offline-badge">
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
                          })}
                        </>
                      );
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

          {selectedIds.size === 0 && totalItems > 0 && (
            <div className="studio-status-pill tnum" data-testid="studio-status-pill">
              <span className="studio-dot is-on" aria-hidden="true" />
              <span>
                All {totalItems.toLocaleString()} {totalItems === 1 ? 'item' : 'items'} local
                {onlineDrivesCount !== null
                  ? ` · ${onlineDrivesCount} ${onlineDrivesCount === 1 ? 'Drive' : 'Drives'} Online`
                  : ''}
              </span>
            </div>
          )}
        </div>
      )}

      {showHudInspector && inspectorTargetId && (
        <div className="timeline-hud-inspector" data-testid="timeline-hud-inspector">
          <div className="hud-inspector-head">
            <span>Inspector</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close inspector"
              onClick={() => setShowHudInspector(false)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          {inspectorDetail ? (
            <InfoPanel
              detail={inspectorDetail}
              onDetailUpdated={(updated) => {
                setInspectorDetail(updated);
                void reloadBuckets(false);
              }}
              onOpenOnMap={(target) => {
                setShowHudInspector(false);
                window.dispatchEvent(new CustomEvent('fotosk:jump-to-map', { detail: target }));
              }}
            />
          ) : (
            <div className="muted" style={{ padding: 16, fontSize: 12.5 }}>
              Loading details…
            </div>
          )}
        </div>
      )}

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
            {activeFilter === 'archive' ? 'Unarchive' : 'Archive'}
          </button>
          <button type="button" className="danger" data-testid="batch-trash-btn" onClick={() => void handleBatchAction('trash')}>
            <Icon name="trash" size={14} />
            {activeFilter === 'trash' ? 'Restore' : 'Trash'}
          </button>
          <span className="sb-sep" />
          <button type="button" data-testid="batch-clear-btn" onClick={() => setSelectedIds(new Set())}>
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

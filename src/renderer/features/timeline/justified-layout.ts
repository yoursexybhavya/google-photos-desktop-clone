import type {
  TimelineBrowseLevel,
  TimelineGridMode,
  TimelineItemDescriptor,
} from '../../../shared/platform-bridge';
import { getWasm, wasmPackJustifiedCoords } from '../../wasm-bridge';

export function getEffectiveRowHeight(level: TimelineBrowseLevel, baseRowHeight: number): number {
  return level === 'days' ? Math.min(340, Math.round(baseRowHeight * 1.25)) : baseRowHeight;
}

export interface PackedBox {
  item: TimelineItemDescriptor;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PackedRow {
  y: number;
  height: number;
  boxes: PackedBox[];
}

export interface DayGroup {
  dayKey: string;
  label: string;
  rows: PackedRow[];
  totalHeight: number;
}

const HEADER_HEIGHT = 38;
const MIN_CLAMPED_AR = 0.45;
const MAX_CLAMPED_AR = 3.2;

function clampAspectRatio(ar: number): number {
  if (!Number.isFinite(ar) || ar <= 0) return 1.0;
  return Math.min(MAX_CLAMPED_AR, Math.max(MIN_CLAMPED_AR, ar));
}

export function formatDayKeyAndLabel(tsUtc: number | null, tzOffsetSec: number | null): { dayKey: string; label: string } {
  if (tsUtc === null) return { dayKey: 'undated', label: 'Undated' };
  const shiftedMs = tsUtc + (tzOffsetSec ?? 0) * 1000;
  const d = new Date(shiftedMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const monthShort = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const weekday = d.toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return {
    dayKey: `${y}-${m}-${day}`,
    label: `${weekday}, ${monthShort} ${d.getUTCDate()}, ${y}`,
  };
}

/**
 * Pure justified row-packing algorithm matching Google Photos' timeline geometry.
 * Conserves exact row width without horizontal overflow and avoids stretching incomplete trailing rows.
 */
export function packJustifiedRows(
  items: TimelineItemDescriptor[],
  viewportWidth: number,
  targetRowHeight = 200,
  gap = 4,
  gridMode: TimelineGridMode = 'ar'
): { rows: PackedRow[]; totalHeight: number } {
  if (items.length === 0 || viewportWidth <= 0) {
    return { rows: [], totalHeight: 0 };
  }

  if (getWasm()) {
    const ars = items.map((item) => (gridMode === 'square' ? 1.0 : clampAspectRatio(item.ar)));
    const packed = wasmPackJustifiedCoords(ars, viewportWidth, targetRowHeight, gap, gridMode === 'square');
    if (packed) {
      const rows: PackedRow[] = [];
      let curRowIdx = -1;
      let curRow: PackedRow | null = null;
      for (let i = 0; i < items.length; i++) {
        const base = i * 5;
        const x = packed.boxes[base];
        const y = packed.boxes[base + 1];
        const width = packed.boxes[base + 2];
        const height = packed.boxes[base + 3];
        const rowIdx = packed.boxes[base + 4];
        if (rowIdx !== curRowIdx || !curRow) {
          curRow = { y, height, boxes: [] };
          rows.push(curRow);
          curRowIdx = rowIdx;
        }
        curRow.boxes.push({ item: items[i], x, y, width, height });
      }
      return { rows, totalHeight: packed.totalHeight };
    }
  }

  const rows: PackedRow[] = [];
  let rowItems: Array<{ item: TimelineItemDescriptor; ar: number }> = [];
  let sumAr = 0;
  let cursorY = 0;

  const flushRow = (isLastRow: boolean) => {
    if (rowItems.length === 0) return;
    const totalGapWidth = (rowItems.length - 1) * gap;
    const usableWidth = Math.max(1, viewportWidth - totalGapWidth);
    const exactHeight = usableWidth / sumAr;
    const rowHeight = isLastRow && exactHeight > targetRowHeight * 1.35
      ? targetRowHeight
      : Math.max(72, Math.floor(exactHeight));

    let cursorX = 0;
    const boxes: PackedBox[] = rowItems.map(({ item, ar }, idx) => {
      const rawW = ar * rowHeight;
      let width: number;
      if (gridMode === 'square') {
        width = rowHeight;
      } else if (!isLastRow && idx === rowItems.length - 1) {
        width = Math.max(1, Math.floor(viewportWidth - cursorX));
      } else {
        width = Math.max(1, Math.round(rawW));
      }
      if (cursorX + width > viewportWidth) {
        width = Math.max(1, viewportWidth - cursorX);
      }
      const box: PackedBox = { item, x: cursorX, y: cursorY, width, height: rowHeight };
      cursorX += width + gap;
      return box;
    });

    rows.push({ y: cursorY, height: rowHeight, boxes });
    cursorY += rowHeight + gap;
    rowItems = [];
    sumAr = 0;
  };

  for (const item of items) {
    const ar = gridMode === 'square' ? 1.0 : clampAspectRatio(item.ar);
    rowItems.push({ item, ar });
    sumAr += ar;

    const projectedWidth = sumAr * targetRowHeight + (rowItems.length - 1) * gap;
    if (projectedWidth >= viewportWidth) {
      flushRow(false);
    }
  }
  flushRow(true);

  const totalHeight = Math.max(0, cursorY - gap);
  return { rows, totalHeight };
}

/** Groups pre-sorted timeline items by calendar day and packs justified rows within each day. */
export function packDayGroups(
  items: TimelineItemDescriptor[],
  viewportWidth: number,
  targetRowHeight = 200,
  gap = 4,
  gridMode: TimelineGridMode = 'ar',
  headerless = false
): { groups: DayGroup[]; totalHeight: number } {
  // Apple Photos "All Photos": one continuous justified canvas — rows flow
  // across day boundaries with NO date headings anywhere.
  if (headerless) {
    const packed = packJustifiedRows(items, viewportWidth, targetRowHeight, gap, gridMode);
    return {
      groups: [
        {
          dayKey: '__continuous__',
          label: '',
          rows: packed.rows,
          totalHeight: packed.totalHeight,
        },
      ],
      totalHeight: packed.totalHeight,
    };
  }

  const byDay = new Map<string, { label: string; items: TimelineItemDescriptor[] }>();
  for (const item of items) {
    const { dayKey, label } = formatDayKeyAndLabel(item.ts, item.tzOffsetSec);
    let entry = byDay.get(dayKey);
    if (!entry) {
      entry = { label, items: [] };
      byDay.set(dayKey, entry);
    }
    entry.items.push(item);
  }

  const groups: DayGroup[] = [];
  let totalHeight = 0;
  for (const [dayKey, entry] of byDay.entries()) {
    const packed = packJustifiedRows(entry.items, viewportWidth, targetRowHeight, gap, gridMode);
    const groupHeight = HEADER_HEIGHT + packed.totalHeight + 12;
    groups.push({
      dayKey,
      label: entry.label,
      rows: packed.rows,
      totalHeight: groupHeight,
    });
    totalHeight += groupHeight;
  }
  return { groups, totalHeight };
}

/** Estimates an unmeasured month bucket height for O(1) virtual scrubber layout before scrolling into view. */
export function estimateBucketHeight(
  count: number,
  viewportWidth: number,
  targetRowHeight = 200,
  avgAspectRatio = 1.25,
  gap = 4,
  gridMode: TimelineGridMode = 'ar',
  headerless = false
): number {
  if (count <= 0 || viewportWidth <= 0) return 0;
  const effectiveAr = gridMode === 'square' ? 1.0 : avgAspectRatio;
  const approxPerRow = Math.max(1, viewportWidth / (targetRowHeight * effectiveAr + gap));
  const approxRows = Math.max(1, Math.ceil(count / approxPerRow));
  const approxDays = Math.min(approxRows, Math.max(1, Math.ceil(count / 8)));
  const headerBlock = headerless ? 0 : approxDays * HEADER_HEIGHT;
  return headerBlock + approxRows * (targetRowHeight + gap) + 16;
}

/** Applies single-frame scroll offset correction when an above-viewport bucket switches from estimated to measured height. */
export function applyHeightDeltaScrollAdjustment(
  currentScrollTop: number,
  bucketOffsetTop: number,
  previousEstimatedHeight: number,
  actualMeasuredHeight: number
): number {
  if (bucketOffsetTop >= currentScrollTop) {
    return currentScrollTop;
  }
  const heightDelta = actualMeasuredHeight - previousEstimatedHeight;
  return Math.max(0, currentScrollTop + heightDelta);
}

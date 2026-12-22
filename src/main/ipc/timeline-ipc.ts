import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, ClipboardItem, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron';
import type Database from 'better-sqlite3';
import {
  CopyImageResult,
  DownloadItemResult,
  ExifDetails,
  MediaDetail,
  MediaType,
  PlatformBridge,
  RevealInFinderResult,
  SetMediaLocationInput,
  StackMemberDetail,
  TimelineBucket,
  TimelineFilter,
  TimelineItemDescriptor,
  TimelineLevelSummary,
  UpdateMediaMetadataInput,
} from '../../shared/platform-bridge';
import { ThumbCacheManager } from '../cache/thumb-cache';
import { getDefaultAppSupportDir } from '../db/database';
import { rebuildFtsRow } from '../db/fts-sync';
import { copySingleMediaFile } from '../export/folder-exporter';
import { LocalMediaServer } from '../media-server';
import type { OfflineGazetteer } from '../geo/gazetteer';
import { clearMediaLocation, extractLocationFromPhoto, setMediaLocation } from '../geo/location-service';

export type { TimelineFilter };

// Safe numeric range for SQLite strftime(..., 'unixepoch') after applying tz_offset_sec (years 0001..9999)
const MIN_VALID_TS_MS = -62135596800000;
const MAX_VALID_TS_MS = 253402214400000;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthLabel(ym: string | null | undefined): string {
  if (!ym || ym === 'undated') return 'Undated';
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const [y, m] = parts;
  const mIdx = Number(m) - 1;
  return `${MONTH_NAMES[mIdx] ?? m} ${y}`;
}

function localOffsetSec(): number {
  return -new Date().getTimezoneOffset() * 60;
}

function buildFilterWhere(filter: TimelineFilter): string {
  switch (filter) {
    case 'favorites':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_favorite = 1";
    case 'photos':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type IN ('photo', 'raw', 'gif')";
    case 'archive':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 1 AND m.is_hidden_companion = 0";
    case 'trash':
      return "m.presence_state != 'missing' AND m.is_trashed = 1 AND m.is_hidden_companion = 0";
    case 'videos':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'video'";
    case 'portrait':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'photo' AND (LOWER(COALESCE(m.exif_json,'')) LIKE '%portrait%' OR EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.media_id))";
    case 'raw':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'raw'";
    case 'screenshots':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.is_screenshot = 1 OR EXISTS (SELECT 1 FROM ai_annotations a WHERE a.media_id = m.media_id AND a.doc_type = 'screenshot'))";
    case 'documents':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_document = 1 AND m.media_type != 'video'";
    case 'captured_by_me':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.camera_make IS NOT NULL AND m.camera_make != ''";
    case 'recently_added':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0";
    case 'recently_viewed':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_viewed_at IS NOT NULL";
    case 'recently_edited':
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_edited_at IS NOT NULL";
    default:
      return "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0";
  }
}

function getRecencyTsCol(filter: TimelineFilter): string | null {
  if (filter === 'recently_added') return 'm.indexed_at';
  if (filter === 'recently_viewed') return 'm.last_viewed_at';
  if (filter === 'recently_edited') return 'm.last_edited_at';
  return null;
}

export function getTimelineBuckets(db: Database.Database, filter: TimelineFilter = 'library'): TimelineBucket[] {
  const where = buildFilterWhere(filter);
  const recencyCol = getRecencyTsCol(filter);

  if (recencyCol) {
    const tzSec = localOffsetSec();
    const rows = db
      .prepare(
        `SELECT strftime('%Y-%m', (${recencyCol} + ? * 1000) / 1000.0, 'unixepoch') AS ym,
                COUNT(*) AS cnt
         FROM media_items m
         WHERE ${where} AND ${recencyCol} IS NOT NULL AND ${recencyCol} BETWEEN ? AND ?
         GROUP BY ym
         ORDER BY ym DESC`
      )
      .all(tzSec, MIN_VALID_TS_MS, MAX_VALID_TS_MS) as Array<{ ym: string | null; cnt: number }>;

    const outOfRangeRow = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${recencyCol} < ?) +
           (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${recencyCol} > ?) AS cnt`
      )
      .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number };

    const undatedRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM media_items m WHERE ${where} AND ${recencyCol} IS NULL`)
      .get() as { cnt: number };

    const buckets: TimelineBucket[] = [];
    let offset = 0;
    for (const r of rows) {
      buckets.push({
        bucketKey: r.ym ?? 'unknown-date',
        label: formatMonthLabel(r.ym),
        count: r.cnt,
        startOffset: offset,
      });
      offset += r.cnt;
    }
    if (outOfRangeRow.cnt > 0) {
      buckets.push({
        bucketKey: 'unknown-date',
        label: formatMonthLabel(null),
        count: outOfRangeRow.cnt,
        startOffset: offset,
      });
      offset += outOfRangeRow.cnt;
    }
    if (undatedRow.cnt > 0) {
      buckets.push({
        bucketKey: 'undated',
        label: 'Undated',
        count: undatedRow.cnt,
        startOffset: offset,
      });
    }
    return buckets;
  }

  const datedRows = db
    .prepare(
      `SELECT strftime(
                '%Y-%m',
                (m.capture_ts_utc + (CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END) * 1000) / 1000.0,
                'unixepoch'
              ) AS ym,
              COUNT(*) AS cnt
       FROM media_items m
       WHERE ${where} AND m.capture_ts_utc BETWEEN ? AND ?
       GROUP BY ym
       ORDER BY ym DESC`
    )
    .all(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as Array<{ ym: string | null; cnt: number }>;

  const outOfRangeRow = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM media_items m WHERE ${where} AND m.capture_ts_utc < ?) +
         (SELECT COUNT(*) FROM media_items m WHERE ${where} AND m.capture_ts_utc > ?) AS cnt`
    )
    .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number };

  const undatedRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM media_items m WHERE ${where} AND m.capture_ts_utc IS NULL`)
    .get() as { cnt: number };

  const buckets: TimelineBucket[] = [];
  let offset = 0;
  for (const r of datedRows) {
    buckets.push({
      bucketKey: r.ym ?? 'unknown-date',
      label: formatMonthLabel(r.ym),
      count: r.cnt,
      startOffset: offset,
    });
    offset += r.cnt;
  }

  if (outOfRangeRow.cnt > 0) {
    buckets.push({
      bucketKey: 'unknown-date',
      label: formatMonthLabel(null),
      count: outOfRangeRow.cnt,
      startOffset: offset,
    });
    offset += outOfRangeRow.cnt;
  }

  if (undatedRow.cnt > 0) {
    buckets.push({
      bucketKey: 'undated',
      label: 'Undated',
      count: undatedRow.cnt,
      startOffset: offset,
    });
  }
  return buckets;
}

export function getTimelineLevelSummaries(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  level: 'years' | 'months',
  filter: TimelineFilter = 'library'
): TimelineLevelSummary[] {
  const where = buildFilterWhere(filter);

  interface MonthSummaryEntry {
    key: string;
    label: string;
    count: number;
    startOffset: number;
    coverMediaId: string | null;
  }

  const monthEntries: MonthSummaryEntry[] = [];
  let offset = 0;

  const recencyCol = getRecencyTsCol(filter);
  const tsCol = recencyCol ?? 'm.capture_ts_utc';
  const tzExpr = recencyCol
    ? '?'
    : '(CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END)';
  const datedParams = recencyCol
    ? [localOffsetSec(), MIN_VALID_TS_MS, MAX_VALID_TS_MS]
    : [MIN_VALID_TS_MS, MAX_VALID_TS_MS];

  const datedRows = db
    .prepare(
      `WITH dated AS (
         SELECT m.media_id, ${tsCol} AS sort_ts, m.media_type, m.is_favorite, m.presence_state,
                strftime(
                  '%Y-%m',
                  (${tsCol} + ${tzExpr} * 1000) / 1000.0,
                  'unixepoch'
                ) AS ym
         FROM media_items m
         WHERE ${where} AND ${tsCol} IS NOT NULL AND ${tsCol} BETWEEN ? AND ?
       ),
       ranked AS (
         SELECT ym, media_id,
                COUNT(*) OVER (PARTITION BY ym) AS cnt,
                ROW_NUMBER() OVER (
                  PARTITION BY ym
                  ORDER BY (presence_state = 'online') DESC, (media_type = 'photo') DESC, is_favorite DESC, sort_ts DESC, media_id DESC
                ) AS rn
         FROM dated
       )
       SELECT ym, cnt, media_id AS cover_media_id, rn
       FROM ranked
       WHERE rn <= 8
       ORDER BY ym DESC, rn ASC`
    )
    .all(...datedParams) as Array<{
    ym: string | null;
    cnt: number;
    cover_media_id: string | null;
    rn: number;
  }>;

  const picker = mediaServer as Pick<LocalMediaServer, 'getMediaUrl'> & {
    pickCachedCoverId?: (ids: string[]) => string | null;
  };
  const groupedYm = new Map<string, { cnt: number; candidates: string[] }>();
  for (const r of datedRows) {
    const k = r.ym ?? 'unknown-date';
    let entry = groupedYm.get(k);
    if (!entry) {
      entry = { cnt: r.cnt, candidates: [] };
      groupedYm.set(k, entry);
    }
    if (r.cover_media_id) entry.candidates.push(r.cover_media_id);
  }

  for (const [key, entry] of groupedYm) {
    const chosenCover = picker.pickCachedCoverId
      ? picker.pickCachedCoverId(entry.candidates)
      : entry.candidates[0] ?? null;
    monthEntries.push({
      key,
      label: formatMonthLabel(key === 'unknown-date' ? null : key),
      count: entry.cnt,
      startOffset: offset,
      coverMediaId: chosenCover,
    });
    offset += entry.cnt;
  }

  const outOfRangeRow = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${tsCol} < ?) +
         (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${tsCol} > ?) AS cnt`
    )
    .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number };

  if (outOfRangeRow.cnt > 0) {
    const cover = db
      .prepare(
        `SELECT m.media_id FROM media_items m
         WHERE ${where} AND ${tsCol} IS NOT NULL AND (${tsCol} < ? OR ${tsCol} > ?)
         ORDER BY ${tsCol} DESC, m.media_id DESC LIMIT 1`
      )
      .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { media_id: string } | undefined;
    monthEntries.push({
      key: 'unknown-date',
      label: formatMonthLabel(null),
      count: outOfRangeRow.cnt,
      startOffset: offset,
      coverMediaId: cover?.media_id ?? null,
    });
    offset += outOfRangeRow.cnt;
  }

  const undatedRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM media_items m WHERE ${where} AND ${tsCol} IS NULL`)
    .get() as { cnt: number };

  if (undatedRow.cnt > 0) {
    const cover = db
      .prepare(
        `SELECT m.media_id FROM media_items m WHERE ${where} AND ${tsCol} IS NULL ORDER BY m.media_id DESC LIMIT 1`
      )
      .get() as { media_id: string } | undefined;
    monthEntries.push({
      key: 'undated',
      label: 'Undated',
      count: undatedRow.cnt,
      startOffset: offset,
      coverMediaId: cover?.media_id ?? null,
    });
  }

  if (level === 'months') {
    return monthEntries.map((m) => ({
      key: m.key,
      label: m.label,
      count: m.count,
      startOffset: m.startOffset,
      firstMonthKey: m.key,
      coverThumbUrl: m.coverMediaId ? mediaServer.getMediaUrl(m.coverMediaId, 'grid') : null,
    }));
  }

  const yearMap = new Map<string, TimelineLevelSummary>();
  for (const m of monthEntries) {
    const isSpecial = m.key === 'undated' || m.key === 'unknown-date';
    const yearKey = isSpecial ? m.key : m.key.slice(0, 4);
    const existing = yearMap.get(yearKey);
    if (existing) {
      existing.count += m.count;
    } else {
      yearMap.set(yearKey, {
        key: yearKey,
        label: isSpecial ? m.label : yearKey,
        count: m.count,
        startOffset: m.startOffset,
        firstMonthKey: m.key,
        coverThumbUrl: m.coverMediaId ? mediaServer.getMediaUrl(m.coverMediaId, 'grid') : null,
      });
    }
  }
  return Array.from(yearMap.values());
}

export function getTimelineRange(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  offset: number,
  limit: number,
  filter: TimelineFilter = 'library'
): TimelineItemDescriptor[] {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(offset))) : 0;
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(2000, Math.floor(limit))) : 200;
  const where = buildFilterWhere(filter);

  const selectCols = `
    m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.indexed_at, m.aspect_ratio, m.media_type,
    m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
    CASE WHEN m.stack_id IS NOT NULL
      THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0)
      ELSE 1
    END AS stack_count
  `;

  type RawTimelineRow = {
    media_id: string;
    capture_ts_utc: number | null;
    tz_offset_sec: number | null;
    indexed_at: number;
    aspect_ratio: number;
    media_type: MediaType;
    stack_id: string | null;
    live_companion_id: string | null;
    is_favorite: number;
    presence_state: string;
    duration_ms: number | null;
    last_edited_at: number | null;
    stack_count: number;
  };

  const recencyCol = getRecencyTsCol(filter);
  if (recencyCol) {
    const tzSec = localOffsetSec();
    let rows = db
      .prepare(
        `SELECT ${selectCols}, ${recencyCol} AS sort_recency_ts
         FROM media_items m
         WHERE ${where} AND ${recencyCol} BETWEEN ? AND ?
         ORDER BY ${recencyCol} DESC, m.media_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(MIN_VALID_TS_MS, MAX_VALID_TS_MS, safeLimit, safeOffset) as Array<RawTimelineRow & { sort_recency_ts: number | null }>;

    const remainingAfterValid = safeLimit - rows.length;
    if (remainingAfterValid > 0) {
      let validCount = 0;
      let outOfRangeOffset = 0;
      if (rows.length === 0) {
        validCount = (
          db
            .prepare(`SELECT COUNT(*) AS cnt FROM media_items m WHERE ${where} AND ${recencyCol} BETWEEN ? AND ?`)
            .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number }
        ).cnt;
        outOfRangeOffset = Math.max(0, safeOffset - validCount);
      }
      const outOfRangeRows = db
        .prepare(
          `SELECT ${selectCols}, ${recencyCol} AS sort_recency_ts
           FROM media_items m
           WHERE ${where} AND ${recencyCol} IS NOT NULL AND (${recencyCol} < ? OR ${recencyCol} > ?)
           ORDER BY ${recencyCol} DESC, m.media_id DESC
           LIMIT ? OFFSET ?`
        )
        .all(MIN_VALID_TS_MS, MAX_VALID_TS_MS, remainingAfterValid, outOfRangeOffset) as Array<RawTimelineRow & { sort_recency_ts: number | null }>;
      rows = rows.concat(outOfRangeRows);

      const remainingAfterOutOfRange = safeLimit - rows.length;
      if (remainingAfterOutOfRange > 0) {
        let undatedOffset = 0;
        if (rows.length === 0) {
          const outOfRangeCount = (
            db
              .prepare(
                `SELECT
                   (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${recencyCol} < ?) +
                   (SELECT COUNT(*) FROM media_items m WHERE ${where} AND ${recencyCol} > ?) AS cnt`
              )
              .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number }
          ).cnt;
          undatedOffset = Math.max(0, safeOffset - validCount - outOfRangeCount);
        }
        const undatedRows = db
          .prepare(
            `SELECT ${selectCols}, NULL AS sort_recency_ts
             FROM media_items m
             WHERE ${where} AND ${recencyCol} IS NULL
             ORDER BY m.media_id DESC
             LIMIT ? OFFSET ?`
          )
          .all(remainingAfterOutOfRange, undatedOffset) as Array<RawTimelineRow & { sort_recency_ts: number | null }>;
        rows = rows.concat(undatedRows);
      }
    }

    return rows.map((r) => ({
      id: r.media_id,
      ts: r.sort_recency_ts ?? r.indexed_at,
      tzOffsetSec: tzSec,
      ar: r.aspect_ratio > 0 ? r.aspect_ratio : 1,
      mediaType: r.media_type,
      stackId: r.stack_id,
      stackCount: r.stack_count,
      liveCompanionId: r.live_companion_id,
      isFav: Boolean(r.is_favorite),
      isOffline: r.presence_state !== 'online',
      durationMs: r.duration_ms,
      thumbUrl: mediaServer.getMediaUrl(r.media_id, 'grid', { version: r.last_edited_at }),
    }));
  }

  let rows = db
    .prepare(
      `SELECT ${selectCols}
       FROM media_items m
       WHERE ${where} AND m.capture_ts_utc BETWEEN ? AND ?
       ORDER BY m.capture_ts_utc DESC, m.media_id DESC
       LIMIT ? OFFSET ?`
    )
    .all(MIN_VALID_TS_MS, MAX_VALID_TS_MS, safeLimit, safeOffset) as RawTimelineRow[];

  const remainingAfterValid = safeLimit - rows.length;
  if (remainingAfterValid > 0) {
    let validCount = 0;
    let outOfRangeOffset = 0;
    if (rows.length === 0) {
      validCount = (
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM media_items m WHERE ${where} AND m.capture_ts_utc BETWEEN ? AND ?`)
          .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number }
      ).cnt;
      outOfRangeOffset = Math.max(0, safeOffset - validCount);
    }

    const outOfRangeRows = db
      .prepare(
        `SELECT ${selectCols}
         FROM media_items m
         WHERE ${where} AND m.capture_ts_utc IS NOT NULL AND (m.capture_ts_utc < ? OR m.capture_ts_utc > ?)
         ORDER BY m.capture_ts_utc DESC, m.media_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(MIN_VALID_TS_MS, MAX_VALID_TS_MS, remainingAfterValid, outOfRangeOffset) as RawTimelineRow[];
    rows = rows.concat(outOfRangeRows);

    const remainingAfterOutOfRange = safeLimit - rows.length;
    if (remainingAfterOutOfRange > 0) {
      let undatedOffset = 0;
      if (rows.length === 0) {
        const outOfRangeCount = (
          db
            .prepare(
              `SELECT
                 (SELECT COUNT(*) FROM media_items m WHERE ${where} AND m.capture_ts_utc < ?) +
                 (SELECT COUNT(*) FROM media_items m WHERE ${where} AND m.capture_ts_utc > ?) AS cnt`
            )
            .get(MIN_VALID_TS_MS, MAX_VALID_TS_MS) as { cnt: number }
        ).cnt;
        undatedOffset = Math.max(0, safeOffset - validCount - outOfRangeCount);
      }
      const undatedRows = db
        .prepare(
          `SELECT ${selectCols}
           FROM media_items m
           WHERE ${where} AND m.capture_ts_utc IS NULL
           ORDER BY m.media_id DESC
           LIMIT ? OFFSET ?`
        )
        .all(remainingAfterOutOfRange, undatedOffset) as RawTimelineRow[];
      rows = rows.concat(undatedRows);
    }
  }

  return rows.map((r) => ({
    id: r.media_id,
    ts: r.capture_ts_utc,
    tzOffsetSec: r.tz_offset_sec,
    ar: r.aspect_ratio > 0 ? r.aspect_ratio : 1,
    mediaType: r.media_type,
    stackId: r.stack_id,
    stackCount: r.stack_count,
    liveCompanionId: r.live_companion_id,
    isFav: Boolean(r.is_favorite),
    isOffline: r.presence_state !== 'online',
    durationMs: r.duration_ms,
    thumbUrl: mediaServer.getMediaUrl(r.media_id, 'grid', { version: r.last_edited_at }),
  }));
}

function parseKeywordsJson(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  } catch {
    return [];
  }
}

export function getMediaDetail(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  mediaId: string
): MediaDetail | null {
  const row = db
    .prepare(
      `SELECT m.*, v.display_name AS volume_name, a.caption AS ai_caption
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as Record<string, unknown> | undefined;

  if (!row) return null;

  try {
    db.prepare('UPDATE media_items SET last_viewed_at = ? WHERE media_id = ?').run(Date.now(), mediaId);
  } catch {
    // Non-fatal if DB read-only
  }

  let exif: ExifDetails | null = null;
  if (typeof row.exif_json === 'string' && row.exif_json.length > 0) {
    try {
      exif = JSON.parse(row.exif_json) as ExifDetails;
    } catch {
      exif = null;
    }
  }

  let stackMembers: StackMemberDetail[] = [];
  if (typeof row.stack_id === 'string' && row.stack_id.length > 0) {
    const memberRows = db
      .prepare(
        `SELECT m.media_id, m.filename, m.extension, m.media_type, m.last_edited_at,
                CASE WHEN s.top_pick_media_id = m.media_id THEN 1 ELSE 0 END AS is_top_pick
         FROM media_items m
         JOIN media_stacks s ON s.stack_id = m.stack_id
         WHERE m.stack_id = ? AND m.is_trashed = 0
         ORDER BY is_top_pick DESC, m.filename ASC`
      )
      .all(row.stack_id) as Array<{
      media_id: string;
      filename: string;
      extension: string;
      media_type: MediaType;
      last_edited_at: number | null;
      is_top_pick: number;
    }>;

    stackMembers = memberRows.map((m) => ({
      mediaId: m.media_id,
      filename: m.filename,
      extension: m.extension,
      mediaType: m.media_type,
      isTopPick: Boolean(m.is_top_pick),
      previewUrl: mediaServer.getMediaUrl(m.media_id, 'preview', { version: m.last_edited_at }),
      originalUrl: mediaServer.getMediaUrl(m.media_id, 'original'),
    }));
  }

  const liveId = typeof row.live_companion_id === 'string' ? row.live_companion_id : null;
  const lastEditedAt = typeof row.last_edited_at === 'number' && Number.isFinite(row.last_edited_at) ? row.last_edited_at : null;
  const hasEdits =
    typeof row.edited_preview_path === 'string' &&
    row.edited_preview_path.length > 0 &&
    fs.existsSync(row.edited_preview_path);

  return {
    mediaId: String(row.media_id),
    filename: String(row.filename),
    extension: String(row.extension),
    sniffedMime: String(row.sniffed_mime),
    mediaType: row.media_type as MediaType,
    sizeBytes: Number(row.size_bytes),
    width: Number(row.width),
    height: Number(row.height),
    durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
    captureTsUtc: typeof row.capture_ts_utc === 'number' ? row.capture_ts_utc : null,
    tzOffsetSec: typeof row.tz_offset_sec === 'number' ? row.tz_offset_sec : null,
    dateSource: String(row.date_source),
    gpsLat: typeof row.gps_lat === 'number' ? row.gps_lat : null,
    gpsLon: typeof row.gps_lon === 'number' ? row.gps_lon : null,
    gpsAltM: typeof row.gps_alt_m === 'number' ? row.gps_alt_m : null,
    geoSource: typeof row.geo_source === 'string' ? row.geo_source : null,
    geoConfidence: typeof row.geo_confidence === 'number' ? row.geo_confidence : null,
    placeCity: typeof row.place_city === 'string' ? row.place_city : null,
    placeRegion: typeof row.place_region === 'string' ? row.place_region : null,
    placeCountry: typeof row.place_country === 'string' ? row.place_country : null,
    cameraMake: typeof row.camera_make === 'string' ? row.camera_make : null,
    cameraModel: typeof row.camera_model === 'string' ? row.camera_model : null,
    exif,
    isFavorite: Boolean(row.is_favorite),
    isArchived: Boolean(row.is_archived),
    isTrashed: Boolean(row.is_trashed),
    presenceState: row.presence_state as 'online' | 'drive_offline' | 'missing',
    volumeName: String(row.volume_name),
    relativePath: String(row.relative_path),
    previewUrl: mediaServer.getMediaUrl(mediaId, 'preview', { version: lastEditedAt }),
    originalUrl: mediaServer.getMediaUrl(mediaId, 'original'),
    liveVideoUrl: liveId ? mediaServer.getMediaUrl(liveId, 'original') : null,
    stackMembers,
    title: typeof row.custom_title === 'string' && row.custom_title.length > 0 ? row.custom_title : null,
    caption: typeof row.custom_caption === 'string' && row.custom_caption.length > 0 ? row.custom_caption : null,
    aiCaption: typeof row.ai_caption === 'string' && row.ai_caption.length > 0 ? row.ai_caption : null,
    keywords: parseKeywordsJson(row.custom_keywords_json),
    dateOffsetSec: typeof row.date_offset_sec === 'number' && Number.isFinite(row.date_offset_sec) ? row.date_offset_sec : 0,
    hasEdits,
    editStateJson: typeof row.edit_adjustments_json === 'string' ? row.edit_adjustments_json : null,
    uneditedPreviewUrl: mediaServer.getMediaUrl(mediaId, 'preview', { unedited: true }),
    lastEditedAt,
  };
}

export function saveMediaEdit(
  db: Database.Database,
  appSupportDir: string,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  mediaId: string,
  editStateJson: string,
  renderedDataUrl: string
): MediaDetail | null {
  const safeId = mediaId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) throw new Error('Invalid mediaId');

  const match = renderedDataUrl.match(/^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Invalid rendered image data URL');
  }
  const editsDir = path.join(appSupportDir, 'edits');
  fs.mkdirSync(editsDir, { recursive: true });
  const outPath = path.join(editsDir, `${safeId}.jpg`);
  const tmpPath = `${outPath}.tmp.${Date.now()}`;
  fs.writeFileSync(tmpPath, Buffer.from(match[1], 'base64'));
  fs.renameSync(tmpPath, outPath);

  const now = Date.now();
  db.prepare(
    'UPDATE media_items SET edit_adjustments_json = ?, edited_preview_path = ?, last_edited_at = ? WHERE media_id = ?'
  ).run(editStateJson, outPath, now, mediaId);

  const serverExt = mediaServer as { markEditedMedia?: (id: string, edited: boolean) => void };
  serverExt.markEditedMedia?.(mediaId, true);

  notifyLocationMutated();
  return getMediaDetail(db, mediaServer, mediaId);
}

export function revertMediaEdit(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  mediaId: string
): MediaDetail | null {
  const row = db
    .prepare('SELECT edited_preview_path FROM media_items WHERE media_id = ?')
    .get(mediaId) as { edited_preview_path: string | null } | undefined;
  if (row?.edited_preview_path && fs.existsSync(row.edited_preview_path)) {
    try {
      fs.unlinkSync(row.edited_preview_path);
    } catch {
      // Ignore transient unlink errors
    }
  }
  db.prepare(
    'UPDATE media_items SET edit_adjustments_json = NULL, edited_preview_path = NULL, last_edited_at = NULL WHERE media_id = ?'
  ).run(mediaId);

  const serverExt = mediaServer as { markEditedMedia?: (id: string, edited: boolean) => void };
  serverExt.markEditedMedia?.(mediaId, false);

  notifyLocationMutated();
  return getMediaDetail(db, mediaServer, mediaId);
}

export function updateMediaMetadata(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  mediaId: string,
  input: UpdateMediaMetadataInput
): MediaDetail | null {
  const tx = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT media_id, custom_title, custom_caption, custom_keywords_json, date_offset_sec, capture_ts_utc
         FROM media_items WHERE media_id = ?`
      )
      .get(mediaId) as
      | {
          media_id: string;
          custom_title: string | null;
          custom_caption: string | null;
          custom_keywords_json: string | null;
          date_offset_sec: number;
          capture_ts_utc: number | null;
        }
      | undefined;

    if (!existing) return false;

    const nextTitle =
      input.title !== undefined
        ? (input.title === null ? null : input.title.trim() || null)
        : existing.custom_title;

    const nextCaption =
      input.caption !== undefined
        ? (input.caption === null ? null : input.caption.trim() || null)
        : existing.custom_caption;

    let nextKeywordsJson = existing.custom_keywords_json;
    if (input.keywords !== undefined) {
      const cleanKeywords = Array.from(
        new Set(
          input.keywords
            .filter((k): k is string => typeof k === 'string')
            .map((k) => k.trim())
            .filter(Boolean)
        )
      );
      nextKeywordsJson = cleanKeywords.length > 0 ? JSON.stringify(cleanKeywords) : null;
    }

    const prevOffset = Number.isFinite(existing.date_offset_sec) ? existing.date_offset_sec : 0;
    const nextOffset =
      input.dateOffsetSec !== undefined && Number.isFinite(input.dateOffsetSec)
        ? Math.trunc(input.dateOffsetSec)
        : prevOffset;

    const nextCaptureTsUtc =
      existing.capture_ts_utc !== null && nextOffset !== prevOffset
        ? existing.capture_ts_utc + (nextOffset - prevOffset) * 1000
        : existing.capture_ts_utc;

    db.prepare(
      `UPDATE media_items
       SET custom_title = ?, custom_caption = ?, custom_keywords_json = ?, date_offset_sec = ?, capture_ts_utc = ?
       WHERE media_id = ?`
    ).run(nextTitle, nextCaption, nextKeywordsJson, nextOffset, nextCaptureTsUtc, mediaId);

    rebuildFtsRow(db, mediaId);
    return true;
  });

  const updated = tx();
  if (!updated) return null;
  return getMediaDetail(db, mediaServer, mediaId);
}

const WEB_CLIPBOARD_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function resolveVolumeSourcePath(mountPath: string | null, relativePath: string): string | null {
  if (!mountPath) return null;
  return mountPath === '/' ? `/${relativePath}` : path.join(mountPath, relativePath);
}

function defaultCachePath(appSupportDir: string, tier: 'grid' | 'preview', mediaId: string): string {
  const shard = mediaId.slice(0, 2).toLowerCase();
  return path.join(appSupportDir, 'cache', tier, shard, `${mediaId}.jpg`);
}

function defaultTranscodePath(appSupportDir: string, mediaId: string): string {
  const shard = mediaId.slice(0, 2).toLowerCase();
  return path.join(appSupportDir, 'cache', 'transcode', shard, `${mediaId}.mp4`);
}

export async function prepareCopyImageFile(
  db: Database.Database,
  thumbCache: ThumbCacheManager | null,
  bridge: PlatformBridge | undefined,
  appSupportDir: string,
  mediaId: string
): Promise<{ ok: boolean; filePath?: string; source: 'original' | 'cached_preview' | 'error'; message?: string }> {
  try {
    const row = db
      .prepare(
        `SELECT m.media_id, m.media_type, m.sniffed_mime, m.exif_orientation, m.relative_path,
                m.edited_preview_path, v.last_mount_path, v.is_online
         FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_id = ?`
      )
      .get(mediaId) as
      | {
          media_id: string;
          media_type: MediaType;
          sniffed_mime: string;
          exif_orientation: number;
          relative_path: string;
          edited_preview_path: string | null;
          last_mount_path: string | null;
          is_online: number;
        }
      | undefined;

    if (!row) {
      return { ok: false, source: 'error', message: 'Media item not found.' };
    }

    if (row.edited_preview_path && fs.existsSync(row.edited_preview_path)) {
      return { ok: true, filePath: row.edited_preview_path, source: 'cached_preview' };
    }

    const srcPath = row.is_online ? resolveVolumeSourcePath(row.last_mount_path, row.relative_path) : null;
    let prepError: string | null = null;
    if (srcPath && fs.existsSync(srcPath)) {
      if (
        row.media_type !== 'video' &&
        WEB_CLIPBOARD_IMAGE_MIMES.has(row.sniffed_mime) &&
        row.exif_orientation === 1
      ) {
        return { ok: true, filePath: srcPath, source: 'original' };
      }

      const fullViewPath = path.join(appSupportDir, 'cache', 'fullview', `${mediaId}.jpg`);
      if (!fs.existsSync(fullViewPath) && bridge) {
        try {
          fs.mkdirSync(path.dirname(fullViewPath), { recursive: true });
          await bridge.thumb({
            sourcePath: srcPath,
            outputPath: fullViewPath,
            maxEdgePx: 16384,
            quality: 0.96,
            mediaType: row.media_type,
            orientation: row.exif_orientation,
            sniffedMime: row.sniffed_mime,
          });
        } catch (err) {
          prepError = err instanceof Error ? err.message : String(err);
        }
      }
      if (!prepError && fs.existsSync(fullViewPath)) {
        return { ok: true, filePath: fullViewPath, source: 'original' };
      }
      if (thumbCache) {
        try {
          const previewPath = await thumbCache.ensureThumbnail(mediaId, 'preview');
          if (fs.existsSync(previewPath)) {
            return { ok: true, filePath: previewPath, source: 'original' };
          }
        } catch (err) {
          prepError = prepError ?? (err instanceof Error ? err.message : String(err));
        }
      }
    }

    const candidates = [
      path.join(appSupportDir, 'cache', 'fullview', `${mediaId}.jpg`),
      thumbCache ? thumbCache.getCachedPath(mediaId, 'preview') : defaultCachePath(appSupportDir, 'preview', mediaId),
      thumbCache ? thumbCache.getCachedPath(mediaId, 'grid') : defaultCachePath(appSupportDir, 'grid', mediaId),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return { ok: true, filePath: candidate, source: 'cached_preview' };
      }
    }

    return {
      ok: false,
      source: 'error',
      message: prepError ?? 'Original drive is offline and no cached preview is available.',
    };
  } catch (err) {
    return { ok: false, source: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

export function resolveDownloadSource(
  db: Database.Database,
  thumbCache: ThumbCacheManager | null,
  appSupportDir: string,
  mediaId: string
): {
  ok: boolean;
  srcPath?: string;
  defaultFilename?: string;
  fsType?: string;
  source?: 'original' | 'cached_preview';
  message?: string;
} {
  const row = db
    .prepare(
      `SELECT m.media_id, m.filename, m.extension, m.media_type, m.relative_path, m.edited_preview_path,
              v.last_mount_path, v.is_online, v.fs_type
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as
    | {
        media_id: string;
        filename: string;
        extension: string;
        media_type: MediaType;
        relative_path: string;
        edited_preview_path: string | null;
        last_mount_path: string | null;
        is_online: number;
        fs_type: string;
      }
    | undefined;

  if (!row) {
    return { ok: false, message: 'Media item not found.' };
  }

  const stem = path.basename(row.filename, path.extname(row.filename));
  if (row.edited_preview_path && fs.existsSync(row.edited_preview_path)) {
    return {
      ok: true,
      srcPath: row.edited_preview_path,
      defaultFilename: `${stem}_edited.jpg`,
      fsType: 'apfs',
      source: 'cached_preview',
    };
  }

  const srcPath = row.is_online ? resolveVolumeSourcePath(row.last_mount_path, row.relative_path) : null;
  if (srcPath && fs.existsSync(srcPath)) {
    return {
      ok: true,
      srcPath,
      defaultFilename: row.filename,
      fsType: row.fs_type,
      source: 'original',
    };
  }

  if (row.media_type === 'video') {
    const transcodePath = thumbCache
      ? thumbCache.getTranscodePath(mediaId)
      : defaultTranscodePath(appSupportDir, mediaId);
    if (fs.existsSync(transcodePath)) {
      return {
        ok: true,
        srcPath: transcodePath,
        defaultFilename: `${stem}.mp4`,
        fsType: 'apfs',
        source: 'cached_preview',
      };
    }
  }

  const cachedCandidates = [
    path.join(appSupportDir, 'cache', 'fullview', `${mediaId}.jpg`),
    thumbCache ? thumbCache.getCachedPath(mediaId, 'preview') : defaultCachePath(appSupportDir, 'preview', mediaId),
    thumbCache ? thumbCache.getCachedPath(mediaId, 'grid') : defaultCachePath(appSupportDir, 'grid', mediaId),
  ];
  for (const cachedPath of cachedCandidates) {
    if (fs.existsSync(cachedPath)) {
      const isJpg = /^\.jpe?g$/i.test(row.extension);
      return {
        ok: true,
        srcPath: cachedPath,
        defaultFilename: isJpg ? `${stem}_preview.jpg` : `${stem}.jpg`,
        fsType: 'apfs',
        source: 'cached_preview',
      };
    }
  }

  return { ok: false, message: 'Original drive is offline and no cached preview is available for download.' };
}

export async function performDownloadItem(
  db: Database.Database,
  thumbCache: ThumbCacheManager | null,
  appSupportDir: string,
  mediaId: string,
  pickDestination: (defaultFilename: string) => Promise<{ canceled: boolean; filePath?: string }>
): Promise<DownloadItemResult> {
  try {
    const resolved = resolveDownloadSource(db, thumbCache, appSupportDir, mediaId);
    if (!resolved.ok || !resolved.srcPath) {
      return { ok: false, message: resolved.message ?? 'Source unavailable.' };
    }
    const e2eSavePath = process.env.FOTOSK_E2E_SAVE_PATH?.trim();
    let destPath = e2eSavePath || '';
    if (!destPath) {
      const saveRes = await pickDestination(resolved.defaultFilename ?? 'media');
      if (saveRes.canceled || !saveRes.filePath) {
        return { ok: false, canceled: true };
      }
      destPath = saveRes.filePath;
    }
    await copySingleMediaFile(resolved.srcPath, destPath, resolved.fsType ?? 'apfs', { overwrite: true });
    return { ok: true, savedPath: destPath, source: resolved.source };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function resolveRevealPath(
  db: Database.Database,
  mediaId: string
): { ok: boolean; srcPath?: string; message?: string } {
  const row = db
    .prepare(
      `SELECT m.relative_path, v.last_mount_path, v.is_online
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as { relative_path: string; last_mount_path: string | null; is_online: number } | undefined;

  if (!row) {
    return { ok: false, message: 'Media item not found.' };
  }
  const srcPath = row.is_online ? resolveVolumeSourcePath(row.last_mount_path, row.relative_path) : null;
  if (!srcPath || !fs.existsSync(srcPath)) {
    return { ok: false, message: 'Original file is offline or missing on disk.' };
  }
  return { ok: true, srcPath };
}

function syncClusterIds(db: Database.Database, clusterIds: string[]): void {
  if (clusterIds.length === 0) return;
  const countStmt = db.prepare(
    `SELECT COUNT(*) AS c
     FROM faces f
     JOIN media_items m ON m.media_id = f.media_id
     WHERE f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0`
  );
  const clusterMetaStmt = db.prepare('SELECT cover_face_id FROM person_clusters WHERE cluster_id = ?');
  const activeFaceCheckStmt = db.prepare(
    `SELECT 1 AS ok
     FROM faces f
     JOIN media_items m ON m.media_id = f.media_id
     WHERE f.face_id = ? AND f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
     LIMIT 1`
  );
  const bestActiveFaceStmt = db.prepare(
    `SELECT f.face_id
     FROM faces f
     JOIN media_items m ON m.media_id = f.media_id
     WHERE f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
     ORDER BY f.quality_score DESC
     LIMIT 1`
  );
  const updStmt = db.prepare('UPDATE person_clusters SET face_count = ?, cover_face_id = ?, updated_at = ? WHERE cluster_id = ?');
  const now = Date.now();
  for (const clusterId of clusterIds) {
    const cnt = (countStmt.get(clusterId) as { c: number }).c;
    const clusterMeta = clusterMetaStmt.get(clusterId) as { cover_face_id: string | null } | undefined;
    if (!clusterMeta) continue;
    let nextCoverFaceId = clusterMeta.cover_face_id;
    const coverIsActive =
      nextCoverFaceId !== null && Boolean(activeFaceCheckStmt.get(nextCoverFaceId, clusterId));
    if (!coverIsActive) {
      const bestActive = bestActiveFaceStmt.get(clusterId) as { face_id: string } | undefined;
      nextCoverFaceId = bestActive?.face_id ?? null;
    }
    updStmt.run(cnt, nextCoverFaceId, now, clusterId);
  }
}

export function syncAffectedPersonClusterCounts(db: Database.Database, mediaIds: string[]): void {
  if (mediaIds.length === 0) return;
  const uniqueIds = Array.from(new Set(mediaIds));
  const affectedClusterIds = new Set<string>();
  const CHUNK_SIZE = 500;
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const clusterRows = db
      .prepare(`SELECT DISTINCT cluster_id FROM faces WHERE media_id IN (${placeholders}) AND cluster_id IS NOT NULL`)
      .all(...chunk) as Array<{ cluster_id: string }>;
    for (const r of clusterRows) {
      affectedClusterIds.add(r.cluster_id);
    }
  }
  if (affectedClusterIds.size === 0) return;
  syncClusterIds(db, Array.from(affectedClusterIds));
}

export function syncAllPersonClusterCounts(db: Database.Database): void {
  const clusterRows = db.prepare('SELECT cluster_id FROM person_clusters').all() as Array<{ cluster_id: string }>;
  if (clusterRows.length === 0) return;
  syncClusterIds(
    db,
    clusterRows.map((r) => r.cluster_id)
  );
}

function batchUpdateFlag(
  db: Database.Database,
  column: 'is_favorite' | 'is_archived' | 'is_trashed',
  mediaIds: string[],
  value: boolean
): number {
  if (mediaIds.length === 0) return 0;
  const stmt = db.prepare(`UPDATE media_items SET ${column} = ? WHERE media_id = ?`);
  const flag = value ? 1 : 0;
  const tx = db.transaction((ids: string[]) => {
    let total = 0;
    for (const id of ids) {
      total += stmt.run(flag, id).changes;
    }
    if (column === 'is_trashed') {
      syncAffectedPersonClusterCounts(db, ids);
    }
    return total;
  });
  return tx(mediaIds);
}

function notifyLocationMutated(): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:updated');
  }
}

export function registerTimelineIpc(
  db: Database.Database,
  mediaServer: LocalMediaServer,
  bridge?: PlatformBridge,
  getGazetteer?: () => OfflineGazetteer | null,
  thumbCache?: ThumbCacheManager,
  appSupportDir?: string
): void {
  const resolvedAppSupportDir =
    appSupportDir ?? (db.name && db.name !== ':memory:' ? path.dirname(db.name) : getDefaultAppSupportDir());
  const resolvedThumbCache =
    thumbCache ?? (bridge ? new ThumbCacheManager(db, bridge, resolvedAppSupportDir) : null);

  ipcMain.handle('timeline:get-buckets', (_ev, filter: TimelineFilter = 'library') =>
    getTimelineBuckets(db, filter)
  );
  ipcMain.handle(
    'timeline:get-level-summaries',
    (_ev, level: 'years' | 'months', filter: TimelineFilter = 'library') =>
      getTimelineLevelSummaries(db, mediaServer, level, filter)
  );
  ipcMain.handle('timeline:get-range', (_ev, offset: number, limit: number, filter: TimelineFilter = 'library') =>
    getTimelineRange(db, mediaServer, offset, limit, filter)
  );
  ipcMain.handle('timeline:get-detail', (_ev, mediaId: string) => getMediaDetail(db, mediaServer, mediaId));
  ipcMain.handle(
    'media:save-edit',
    (_ev, mediaId: string, editStateJson: string, renderedDataUrl: string) =>
      saveMediaEdit(db, resolvedAppSupportDir, mediaServer, mediaId, editStateJson, renderedDataUrl)
  );
  ipcMain.handle('media:revert-edit', (_ev, mediaId: string) =>
    revertMediaEdit(db, mediaServer, mediaId)
  );
  ipcMain.handle('media:update-metadata', (_ev, mediaId: string, input: UpdateMediaMetadataInput) =>
    updateMediaMetadata(db, mediaServer, mediaId, input)
  );
  ipcMain.handle('media:extract-location', (_ev, mediaId: string) => {
    if (!bridge) return { found: false, candidate: null };
    return extractLocationFromPhoto(db, bridge, getGazetteer?.() ?? null, mediaId);
  });
  ipcMain.handle('media:set-location', (_ev, mediaId: string, input: SetMediaLocationInput) => {
    setMediaLocation(db, getGazetteer?.() ?? null, mediaId, input);
    notifyLocationMutated();
    return getMediaDetail(db, mediaServer, mediaId);
  });
  ipcMain.handle('media:clear-location', (_ev, mediaId: string) => {
    clearMediaLocation(db, mediaId);
    notifyLocationMutated();
    return getMediaDetail(db, mediaServer, mediaId);
  });
  ipcMain.handle('media:copy-image', async (_ev, mediaId: string): Promise<CopyImageResult> => {
    try {
      const prep = await prepareCopyImageFile(db, resolvedThumbCache, bridge, resolvedAppSupportDir, mediaId);
      if (!prep.ok || !prep.filePath) {
        return { ok: false, source: 'error', message: prep.message ?? 'Unable to resolve image.' };
      }
      let img = nativeImage.createFromPath(prep.filePath);
      if (img.isEmpty() && prep.source === 'original' && bridge) {
        const row = db
          .prepare(
            `SELECT m.media_type, m.sniffed_mime, m.exif_orientation, m.relative_path, v.last_mount_path
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id WHERE m.media_id = ?`
          )
          .get(mediaId) as
          | {
              media_type: MediaType;
              sniffed_mime: string;
              exif_orientation: number;
              relative_path: string;
              last_mount_path: string | null;
            }
          | undefined;
        const srcPath = row ? resolveVolumeSourcePath(row.last_mount_path, row.relative_path) : null;
        if (row && srcPath && fs.existsSync(srcPath)) {
          const fullViewPath = path.join(resolvedAppSupportDir, 'cache', 'fullview', `${mediaId}.jpg`);
          fs.mkdirSync(path.dirname(fullViewPath), { recursive: true });
          await bridge.thumb({
            sourcePath: srcPath,
            outputPath: fullViewPath,
            maxEdgePx: 16384,
            quality: 0.96,
            mediaType: row.media_type,
            orientation: row.exif_orientation,
            sniffedMime: row.sniffed_mime,
          });
          img = nativeImage.createFromPath(fullViewPath);
        }
      }
      if (img.isEmpty()) {
        return { ok: false, source: 'error', message: 'Failed to decode image for clipboard.' };
      }
      const pngBuffer = img.toPNG();
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }),
        }),
      ]);
      return { ok: true, source: prep.source };
    } catch (err) {
      return { ok: false, source: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle('media:download-item', async (ev, mediaId: string): Promise<DownloadItemResult> =>
    performDownloadItem(db, resolvedThumbCache, resolvedAppSupportDir, mediaId, async (defaultFilename) => {
      const win = BrowserWindow.fromWebContents(ev.sender) ?? undefined;
      let defaultDir = '';
      try {
        defaultDir = app.getPath('downloads');
      } catch {
        defaultDir = '';
      }
      const opts = {
        title: 'Save Original Media to Device',
        defaultPath: defaultDir ? path.join(defaultDir, defaultFilename) : defaultFilename,
      };
      return win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts);
    })
  );
  ipcMain.handle('media:reveal-in-finder', (_ev, mediaId: string): RevealInFinderResult => {
    const res = resolveRevealPath(db, mediaId);
    if (!res.ok || !res.srcPath) {
      return { ok: false, message: res.message };
    }
    shell.showItemInFolder(res.srcPath);
    return { ok: true, path: res.srcPath };
  });
  ipcMain.handle('timeline:set-favorite', (_ev, mediaIds: string[], value: boolean) =>
    batchUpdateFlag(db, 'is_favorite', mediaIds, value)
  );
  ipcMain.handle('timeline:set-archived', (_ev, mediaIds: string[], value: boolean) =>
    batchUpdateFlag(db, 'is_archived', mediaIds, value)
  );
  ipcMain.handle('timeline:set-trashed', (_ev, mediaIds: string[], value: boolean) =>
    batchUpdateFlag(db, 'is_trashed', mediaIds, value)
  );
}

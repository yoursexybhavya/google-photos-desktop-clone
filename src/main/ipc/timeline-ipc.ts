import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  ExifDetails,
  MediaDetail,
  MediaType,
  StackMemberDetail,
  TimelineBucket,
  TimelineFilter,
  TimelineItemDescriptor,
} from '../../shared/platform-bridge';
import { LocalMediaServer } from '../media-server';

export type { TimelineFilter };

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthLabel(ym: string): string {
  if (ym === 'undated') return 'Undated';
  const [y, m] = ym.split('-');
  const mIdx = Number(m) - 1;
  return `${MONTH_NAMES[mIdx] ?? m} ${y}`;
}

function buildFilterWhere(filter: TimelineFilter): string {
  switch (filter) {
    case 'favorites':
      return 'is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_favorite = 1';
    case 'archive':
      return 'is_trashed = 0 AND is_archived = 1 AND is_hidden_companion = 0';
    case 'trash':
      return 'is_trashed = 1 AND is_hidden_companion = 0';
    case 'videos':
      return "is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND media_type = 'video'";
    case 'screenshots':
      return 'is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_screenshot = 1';
    case 'documents':
      return 'is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_document = 1';
    default:
      return 'is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0';
  }
}

export function getTimelineBuckets(db: Database.Database, filter: TimelineFilter = 'library'): TimelineBucket[] {
  const where = buildFilterWhere(filter);
  const datedRows = db
    .prepare(
      `SELECT strftime('%Y-%m', (capture_ts_utc + COALESCE(tz_offset_sec, 0) * 1000) / 1000.0, 'unixepoch') AS ym,
              COUNT(*) AS cnt
       FROM media_items
       WHERE ${where} AND capture_ts_utc IS NOT NULL
       GROUP BY ym
       ORDER BY ym DESC`
    )
    .all() as Array<{ ym: string; cnt: number }>;

  const undatedRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM media_items WHERE ${where} AND capture_ts_utc IS NULL`)
    .get() as { cnt: number };

  const buckets: TimelineBucket[] = [];
  let offset = 0;
  for (const r of datedRows) {
    buckets.push({
      bucketKey: r.ym,
      label: formatMonthLabel(r.ym),
      count: r.cnt,
      startOffset: offset,
    });
    offset += r.cnt;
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

export function getTimelineRange(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  offset: number,
  limit: number,
  filter: TimelineFilter = 'library'
): TimelineItemDescriptor[] {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
  const where = buildFilterWhere(filter);

  // Split dated vs undated queries so both hit idx_media_timeline directly without NULL sorting ambiguity
  const datedCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM media_items WHERE ${where} AND capture_ts_utc IS NOT NULL`)
    .get() as { cnt: number };
  const datedCount = datedCountRow.cnt;

  const selectCols = `
    m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
    m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
    CASE WHEN m.stack_id IS NOT NULL
      THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0)
      ELSE 1
    END AS stack_count
  `;

  type RawTimelineRow = {
    media_id: string;
    capture_ts_utc: number | null;
    tz_offset_sec: number | null;
    aspect_ratio: number;
    media_type: MediaType;
    stack_id: string | null;
    live_companion_id: string | null;
    is_favorite: number;
    presence_state: string;
    duration_ms: number | null;
    stack_count: number;
  };

  let rows: RawTimelineRow[] = [];

  if (safeOffset < datedCount) {
    const datedLimit = Math.min(safeLimit, datedCount - safeOffset);
    rows = db
      .prepare(
        `SELECT ${selectCols}
         FROM media_items m
         WHERE ${where} AND m.capture_ts_utc IS NOT NULL
         ORDER BY m.capture_ts_utc DESC, m.media_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(datedLimit, safeOffset) as RawTimelineRow[];
  }

  const remaining = safeLimit - rows.length;
  if (remaining > 0) {
    const undatedOffset = Math.max(0, safeOffset - datedCount);
    const undatedRows = db
      .prepare(
        `SELECT ${selectCols}
         FROM media_items m
         WHERE ${where} AND m.capture_ts_utc IS NULL
         ORDER BY m.media_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(remaining, undatedOffset) as RawTimelineRow[];
    rows = rows.concat(undatedRows);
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
    thumbUrl: mediaServer.getMediaUrl(r.media_id, 'grid'),
  }));
}

export function getMediaDetail(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  mediaId: string
): MediaDetail | null {
  const row = db
    .prepare(
      `SELECT m.*, v.display_name AS volume_name
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as Record<string, unknown> | undefined;

  if (!row) return null;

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
        `SELECT m.media_id, m.filename, m.extension, m.media_type,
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
      is_top_pick: number;
    }>;

    stackMembers = memberRows.map((m) => ({
      mediaId: m.media_id,
      filename: m.filename,
      extension: m.extension,
      mediaType: m.media_type,
      isTopPick: Boolean(m.is_top_pick),
      previewUrl: mediaServer.getMediaUrl(m.media_id, 'preview'),
      originalUrl: mediaServer.getMediaUrl(m.media_id, 'original'),
    }));
  }

  const liveId = typeof row.live_companion_id === 'string' ? row.live_companion_id : null;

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
    previewUrl: mediaServer.getMediaUrl(mediaId, 'preview'),
    originalUrl: mediaServer.getMediaUrl(mediaId, 'original'),
    liveVideoUrl: liveId ? mediaServer.getMediaUrl(liveId, 'original') : null,
    stackMembers,
  };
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
    return total;
  });
  return tx(mediaIds);
}

export function registerTimelineIpc(db: Database.Database, mediaServer: LocalMediaServer): void {
  ipcMain.handle('timeline:get-buckets', (_ev, filter: TimelineFilter = 'library') =>
    getTimelineBuckets(db, filter)
  );
  ipcMain.handle('timeline:get-range', (_ev, offset: number, limit: number, filter: TimelineFilter = 'library') =>
    getTimelineRange(db, mediaServer, offset, limit, filter)
  );
  ipcMain.handle('timeline:get-detail', (_ev, mediaId: string) => getMediaDetail(db, mediaServer, mediaId));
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

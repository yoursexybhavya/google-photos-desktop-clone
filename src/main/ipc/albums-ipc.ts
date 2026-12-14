import crypto from 'node:crypto';
import fs from 'node:fs';
import { dialog, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  AlbumRecord,
  AlbumSortMode,
  MediaType,
  TimelineItemDescriptor,
} from '../../shared/platform-bridge';
import { LocalMediaServer } from '../media-server';
import { exportMediaToFolder, ExportResult } from '../export/folder-exporter';
import { getSmartCollectionCounts, refreshBaselineSmartFlags } from '../utils/smart-collections';

export function listAlbums(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>
): AlbumRecord[] {
  const rows = db
    .prepare(
      `SELECT a.album_id, a.title, a.description, a.cover_media_id, a.sort_mode, a.created_at, a.updated_at,
              COUNT(CASE WHEN m.is_trashed = 0 THEN 1 ELSE NULL END) AS item_count,
              (SELECT ai2.media_id FROM album_items ai2
               JOIN media_items m2 ON m2.media_id = ai2.media_id
               WHERE ai2.album_id = a.album_id AND m2.is_trashed = 0
               ORDER BY ai2.sort_order ASC, ai2.added_at ASC LIMIT 1) AS first_media_id,
              (SELECT m3.is_trashed FROM media_items m3 WHERE m3.media_id = a.cover_media_id) AS cover_trashed
       FROM albums a
       LEFT JOIN album_items ai ON ai.album_id = a.album_id
       LEFT JOIN media_items m ON m.media_id = ai.media_id
       WHERE a.is_smart = 0
       GROUP BY a.album_id
       ORDER BY a.updated_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const explicitCover =
      typeof r.cover_media_id === 'string' && Number(r.cover_trashed ?? 0) === 0
        ? r.cover_media_id
        : null;
    const effectiveCover = explicitCover ?? (typeof r.first_media_id === 'string' ? r.first_media_id : null);
    return {
      albumId: String(r.album_id),
      title: String(r.title),
      description: typeof r.description === 'string' ? r.description : null,
      coverMediaId: effectiveCover,
      coverThumbUrl: effectiveCover ? mediaServer.getMediaUrl(effectiveCover, 'grid') : null,
      sortMode: r.sort_mode as AlbumSortMode,
      itemCount: Number(r.item_count ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  });
}

export function createAlbum(
  db: Database.Database,
  title: string,
  description?: string,
  initialMediaIds: string[] = []
): string {
  const albumId = crypto.randomUUID();
  const now = Date.now();
  const cleanTitle = title.trim() || 'Untitled Album';

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO albums (album_id, title, description, cover_media_id, sort_mode, is_smart, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'date_asc', 0, ?, ?)`
    ).run(albumId, cleanTitle, description?.trim() || null, initialMediaIds[0] ?? null, now, now);

    if (initialMediaIds.length > 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?, ?, ?, ?)');
      initialMediaIds.forEach((id, idx) => ins.run(albumId, id, idx, now));
    }
  });
  tx();
  return albumId;
}

export function addItemsToAlbum(db: Database.Database, albumId: string, mediaIds: string[]): number {
  if (mediaIds.length === 0) return 0;
  const now = Date.now();
  const maxOrderRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_ord FROM album_items WHERE album_id = ?')
    .get(albumId) as { max_ord: number };
  let nextOrder = maxOrderRow.max_ord + 1;

  const ins = db.prepare('INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?, ?, ?, ?)');
  const tx = db.transaction(() => {
    let added = 0;
    for (const id of mediaIds) {
      const res = ins.run(albumId, id, nextOrder++, now);
      added += res.changes;
    }
    db.prepare('UPDATE albums SET updated_at = ?, cover_media_id = COALESCE(cover_media_id, ?) WHERE album_id = ?').run(
      now,
      mediaIds[0],
      albumId
    );
    return added;
  });
  return tx();
}

export function removeItemsFromAlbum(db: Database.Database, albumId: string, mediaIds: string[]): number {
  if (mediaIds.length === 0) return 0;
  const del = db.prepare('DELETE FROM album_items WHERE album_id = ? AND media_id = ?');
  const tx = db.transaction(() => {
    let removed = 0;
    for (const id of mediaIds) removed += del.run(albumId, id).changes;
    db.prepare('UPDATE albums SET updated_at = ? WHERE album_id = ?').run(Date.now(), albumId);
    return removed;
  });
  return tx();
}

export function getAlbumItems(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  albumId: string
): TimelineItemDescriptor[] {
  const albumRow = db.prepare('SELECT sort_mode FROM albums WHERE album_id = ?').get(albumId) as
    | { sort_mode: AlbumSortMode }
    | undefined;
  const sortMode = albumRow?.sort_mode ?? 'date_asc';

  const orderClause =
    sortMode === 'custom'
      ? 'ai.sort_order ASC, ai.added_at ASC'
      : sortMode === 'date_desc'
        ? 'm.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC, ai.sort_order ASC'
        : 'm.capture_ts_utc IS NULL ASC, m.capture_ts_utc ASC, ai.sort_order ASC';

  const rows = db
    .prepare(
      `SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
              m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
              CASE WHEN m.stack_id IS NOT NULL
                THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0)
                ELSE 1
              END AS stack_count
       FROM album_items ai
       JOIN media_items m ON m.media_id = ai.media_id
       WHERE ai.album_id = ? AND m.is_trashed = 0
       ORDER BY ${orderClause}`
    )
    .all(albumId) as Array<{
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
  }>;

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

export async function pickExportDestination(
  openDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>
): Promise<string | null> {
  const e2eExportDir = process.env.FOTOSK_E2E_EXPORT_DIR?.trim();
  if (e2eExportDir) {
    fs.mkdirSync(e2eExportDir, { recursive: true });
    return e2eExportDir;
  }
  const res = await openDialog();
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
}

export function renameAlbum(db: Database.Database, albumId: string, title: string, description?: string): void {
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    if (description !== undefined) {
      db.prepare('UPDATE albums SET description = ?, updated_at = ? WHERE album_id = ?').run(
        description.trim() || null,
        Date.now(),
        albumId
      );
    }
    return;
  }
  db.prepare('UPDATE albums SET title = ?, description = ?, updated_at = ? WHERE album_id = ?').run(
    cleanTitle,
    description?.trim() || null,
    Date.now(),
    albumId
  );
}

export function registerAlbumsIpc(db: Database.Database, mediaServer: LocalMediaServer): void {
  ipcMain.handle('albums:list', () => listAlbums(db, mediaServer));
  ipcMain.handle('albums:create', (_ev, title: string, description?: string, initialMediaIds?: string[]) =>
    createAlbum(db, title, description, initialMediaIds)
  );
  ipcMain.handle('albums:rename', (_ev, albumId: string, title: string, description?: string) => {
    renameAlbum(db, albumId, title, description);
  });
  ipcMain.handle('albums:delete', (_ev, albumId: string) => {
    db.prepare('DELETE FROM albums WHERE album_id = ?').run(albumId);
  });
  ipcMain.handle('albums:set-cover', (_ev, albumId: string, coverMediaId: string | null) => {
    db.prepare('UPDATE albums SET cover_media_id = ?, updated_at = ? WHERE album_id = ?').run(
      coverMediaId,
      Date.now(),
      albumId
    );
  });
  ipcMain.handle('albums:set-sort', (_ev, albumId: string, sortMode: AlbumSortMode) => {
    db.prepare('UPDATE albums SET sort_mode = ?, updated_at = ? WHERE album_id = ?').run(sortMode, Date.now(), albumId);
  });
  ipcMain.handle('albums:add-items', (_ev, albumId: string, mediaIds: string[]) => addItemsToAlbum(db, albumId, mediaIds));
  ipcMain.handle('albums:remove-items', (_ev, albumId: string, mediaIds: string[]) =>
    removeItemsFromAlbum(db, albumId, mediaIds)
  );
  ipcMain.handle('albums:get-items', (_ev, albumId: string) => getAlbumItems(db, mediaServer, albumId));

  ipcMain.handle('collections:get-counts', () => {
    refreshBaselineSmartFlags(db);
    return getSmartCollectionCounts(db);
  });

  ipcMain.handle('export:pick-destination', async (): Promise<string | null> =>
    pickExportDestination(() =>
      dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: 'Choose Destination Folder for Export',
      })
    )
  );

  ipcMain.handle('export:album', async (_ev, albumId: string, destDir: string): Promise<ExportResult> => {
    const rows = db
      .prepare('SELECT media_id FROM album_items WHERE album_id = ? ORDER BY sort_order ASC')
      .all(albumId) as Array<{ media_id: string }>;
    return exportMediaToFolder(
      db,
      rows.map((r) => r.media_id),
      destDir
    );
  });

  ipcMain.handle('export:media', async (_ev, mediaIds: string[], destDir: string): Promise<ExportResult> => {
    return exportMediaToFolder(db, mediaIds, destDir);
  });
}

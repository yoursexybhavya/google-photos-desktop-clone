import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  ExtractedFileMetadata,
  PlatformBridge,
  ScanSummary,
  VolumeEvent,
} from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import { getRustNative } from '../rust-native';
import { readTakeoutSidecar } from './takeout-sidecar';
import { resolveCaptureTimestamp } from './timestamp-chain';
import { WalkedFile, walkWatchRootAsync } from './walk';

interface ExistingItemRow {
  media_id: string;
  rowid: number;
  relative_path: string;
  size_bytes: number;
  fs_mtime_ns: number;
  partial_hash_xxh3: string;
}

const EXTRACT_BATCH_SIZE = 80;
const HASH_BATCH_SIZE = 250;

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** Transitions all items on an unmounted volume cleanly to 'drive_offline' without deleting index or cache. */
export function markVolumeOffline(db: Database.Database, volumeId?: string, mountPath?: string): number {
  let targetId = volumeId;
  if (!targetId && mountPath) {
    const row = db
      .prepare('SELECT volume_id FROM volumes WHERE last_mount_path = ?')
      .get(mountPath) as { volume_id: string } | undefined;
    targetId = row?.volume_id;
  }
  if (!targetId) return 0;

  const tx = db.transaction(() => {
    db.prepare('UPDATE volumes SET is_online = 0 WHERE volume_id = ?').run(targetId);
    const res = db
      .prepare("UPDATE media_items SET presence_state = 'drive_offline' WHERE volume_id = ? AND presence_state != 'missing'")
      .run(targetId);
    return res.changes;
  });

  return tx();
}

/**
 * Registers (or fetches) a watch root using URLResourceValues volume metadata, never modifying source files.
 */
export async function registerWatchRoot(
  db: Database.Database,
  bridge: PlatformBridge,
  folderPath: string,
  customLabel?: string
): Promise<{ rootId: string; volumeId: string; mountPath: string; relativeRootPath: string }> {
  const vol = await bridge.resolveVolume(folderPath);
  const now = Date.now();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(volume_id) DO UPDATE SET
         display_name = excluded.display_name,
         fs_type = excluded.fs_type,
         is_external = excluded.is_external,
         is_read_only = excluded.is_read_only,
         last_mount_path = excluded.last_mount_path,
         total_bytes = excluded.total_bytes,
         is_online = 1,
         last_seen_at = excluded.last_seen_at`
    ).run(
      vol.volumeId,
      vol.displayName,
      vol.fsType,
      vol.isExternal ? 1 : 0,
      vol.isReadOnly ? 1 : 0,
      vol.mountPath,
      vol.totalBytes,
      now
    );

    const existingRoot = db
      .prepare('SELECT root_id FROM watch_roots WHERE volume_id = ? AND relative_root_path = ?')
      .get(vol.volumeId, vol.relativeRootPath) as { root_id: string } | undefined;

    if (existingRoot) {
      return existingRoot.root_id;
    }

    const rootId = crypto.randomUUID();
    const label = customLabel ?? (folderPath.split('/').filter(Boolean).pop() || vol.displayName);
    db.prepare(
      `INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label, auto_scan)
       VALUES (?, ?, ?, ?, 1)`
    ).run(rootId, vol.volumeId, vol.relativeRootPath, label);
    return rootId;
  });

  const rootId = tx();
  return { rootId, volumeId: vol.volumeId, mountPath: vol.mountPath, relativeRootPath: vol.relativeRootPath };
}

/**
 * 4-Step Fast-Reconnect & Incremental In-Place Indexer:
 * Step 1: Mark volume online & load pendingVerificationIds in RAM.
 * Step 2: Stat-only fast path (size + mtime match -> 0 helper/hash/EXIF calls).
 * Step 3: Rename/move reconciliation via XXH3-128 partial hash (192KB + size).
 * Step 4: Extract metadata only for true deltas; remaining pending items -> 'missing'.
 */
export async function scanWatchRoot(
  db: Database.Database,
  bridge: PlatformBridge,
  rootId: string,
  options: { inferFromFsMtime?: boolean; volumeEvent?: VolumeEvent } = {}
): Promise<ScanSummary> {
  const startedAt = Date.now();
  const root = db
    .prepare(
      `SELECT r.root_id, r.volume_id, r.relative_root_path, v.last_mount_path
       FROM watch_roots r
       JOIN volumes v ON v.volume_id = r.volume_id
       WHERE r.root_id = ?`
    )
    .get(rootId) as
    | { root_id: string; volume_id: string; relative_root_path: string; last_mount_path: string | null }
    | undefined;

  if (!root) {
    throw new Error(`Watch root not found: ${rootId}`);
  }

  const mountPath = options.volumeEvent?.mountPath ?? root.last_mount_path;
  if (!mountPath) {
    throw new Error(`Volume ${root.volume_id} has no known mount path`);
  }

  const watchRootAbs =
    mountPath === '/'
      ? `/${root.relative_root_path}`
      : root.relative_root_path
        ? path.join(mountPath, root.relative_root_path)
        : mountPath;

  // Guard: if volume/watch root is unmounted right now, mark drive_offline WITHOUT wiping or marking items 'missing'
  if (!fs.existsSync(mountPath) || !fs.existsSync(watchRootAbs)) {
    markVolumeOffline(db, root.volume_id);
    return {
      rootId: root.root_id,
      volumeId: root.volume_id,
      totalScanned: 0,
      statMatched: 0,
      movedMatched: 0,
      newlyIndexed: 0,
      markedMissing: 0,
      elapsedMs: Date.now() - startedAt,
    };
  }

  // Step 1: Update mount status & snapshot existing items into RAM
  const now = Date.now();
  db.prepare('UPDATE volumes SET is_online = 1, last_mount_path = ?, last_seen_at = ? WHERE volume_id = ?').run(
    mountPath,
    now,
    root.volume_id
  );

  const existingRows = db
    .prepare(
      `SELECT rowid, media_id, relative_path, size_bytes, fs_mtime_ns, partial_hash_xxh3
       FROM media_items
       WHERE root_id = ?`
    )
    .all(root.root_id) as ExistingItemRow[];

  const pendingVerificationIds = new Set<string>(existingRows.map((r) => r.media_id));
  const byRelPath = new Map<string, ExistingItemRow>();
  const byHashSize = new Map<string, ExistingItemRow[]>();

  for (const row of existingRows) {
    byRelPath.set(row.relative_path, row);
    const key = `${row.partial_hash_xxh3}:${row.size_bytes}`;
    const list = byHashSize.get(key) ?? [];
    list.push(row);
    byHashSize.set(key, list);
  }

  const walked = await walkWatchRootAsync(watchRootAbs, mountPath);

  // Step 2: Stat-only fast path (allow <= 1024ns float64 rounding tolerance on 19-digit NTFS timestamps)
  const statMatchedIds: string[] = [];
  const unresolvedFiles: WalkedFile[] = [];

  for (const file of walked) {
    const existing = byRelPath.get(file.relativePath);
    if (existing && existing.size_bytes === file.sizeBytes && Math.abs(existing.fs_mtime_ns - file.fsMtimeNs) <= 1024) {
      pendingVerificationIds.delete(existing.media_id);
      statMatchedIds.push(existing.media_id);
    } else {
      unresolvedFiles.push(file);
    }
  }

  // Batch mark stat-matched rows online inside one transaction
  if (statMatchedIds.length > 0) {
    const markOnlineStmt = db.prepare("UPDATE media_items SET presence_state = 'online' WHERE media_id = ? AND presence_state != 'online'");
    const txOnline = db.transaction((ids: string[]) => {
      for (const id of ids) markOnlineStmt.run(id);
    });
    txOnline(statMatchedIds);
  }

  // Step 3: Rename / Move / Modified check via XXH3-128 partial hash (chunked to keep helper RPC responsive)
  const movedMatches: Array<{ existing: ExistingItemRow; file: WalkedFile }> = [];
  const deltaFiles: Array<{ file: WalkedFile; existingModified?: ExistingItemRow }> = [];

  if (unresolvedFiles.length > 0) {
    const hashMap = new Map<string, string>();
    const toHash = unresolvedFiles.filter((f) => !byRelPath.has(f.relativePath));
    if (pendingVerificationIds.size > 0 && toHash.length > 0) {
      const rust = getRustNative();
      if (rust) {
        for (const batch of chunkArray(toHash, HASH_BATCH_SIZE)) {
          const hashResults = rust.hashFilesPartialFast(batch.map((f) => f.fullPath));
          for (const h of hashResults) {
            hashMap.set(h.path, h.partialHashXxh3);
          }
          await new Promise<void>((r) => setImmediate(r));
        }
      } else {
        for (const batch of chunkArray(toHash, HASH_BATCH_SIZE)) {
          const hashResults = await bridge.hashFiles(batch.map((f) => f.fullPath));
          for (const h of hashResults) {
            hashMap.set(h.path, h.partialHashXxh3);
          }
        }
      }
    }

    for (const file of unresolvedFiles) {
      const existingAtPath = byRelPath.get(file.relativePath);
      if (existingAtPath) {
        // File exists at same relative_path but size/mtime changed
        pendingVerificationIds.delete(existingAtPath.media_id);
        deltaFiles.push({ file, existingModified: existingAtPath });
        continue;
      }

      const partialHash = hashMap.get(file.fullPath) ?? '';
      const candidates = byHashSize.get(`${partialHash}:${file.sizeBytes}`) ?? [];
      const matched = candidates.find((c) => pendingVerificationIds.has(c.media_id));
      if (matched) {
        pendingVerificationIds.delete(matched.media_id);
        movedMatches.push({ existing: matched, file });
      } else {
        deltaFiles.push({ file });
      }
    }
  }

  // Reconcile moved items cleanly without hitting transient UNIQUE(volume_id, relative_path) conflicts
  if (movedMatches.length > 0) {
    const tempRenameStmt = db.prepare('UPDATE media_items SET relative_path = ? WHERE media_id = ?');
    const moveUpdateStmt = db.prepare(
      `UPDATE media_items
       SET relative_path = ?, filename = ?, fs_mtime_ns = ?, fs_birthtime_ns = ?, presence_state = 'online'
       WHERE media_id = ?`
    );
    const txMoves = db.transaction(() => {
      for (const { existing } of movedMatches) {
        tempRenameStmt.run(`__moving__:${existing.media_id}`, existing.media_id);
      }
      for (const { existing, file } of movedMatches) {
        moveUpdateStmt.run(file.relativePath, file.filename, file.fsMtimeNs, file.fsBirthtimeNs, existing.media_id);
        rebuildFtsRow(db, existing.media_id);
      }
    });
    txMoves();
  }

  // Step 4: True delta metadata extraction in bounded batches
  const insertStmt = db.prepare(
    `INSERT INTO media_items (
      media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
      media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3,
      width, height, aspect_ratio, exif_orientation, duration_ms,
      capture_ts_utc, tz_offset_sec, date_source, date_confidence,
      gps_lat, gps_lon, gps_alt_m, geo_source, geo_confidence,
      camera_make, camera_model, exif_json, presence_state, indexed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?)
    ON CONFLICT(volume_id, relative_path) DO UPDATE SET
      size_bytes = excluded.size_bytes,
      fs_mtime_ns = excluded.fs_mtime_ns,
      fs_birthtime_ns = excluded.fs_birthtime_ns,
      partial_hash_xxh3 = excluded.partial_hash_xxh3,
      sniffed_mime = excluded.sniffed_mime,
      media_type = excluded.media_type,
      width = excluded.width,
      height = excluded.height,
      aspect_ratio = excluded.aspect_ratio,
      exif_orientation = excluded.exif_orientation,
      duration_ms = excluded.duration_ms,
      capture_ts_utc = CASE
        WHEN excluded.capture_ts_utc IS NOT NULL
        THEN excluded.capture_ts_utc + media_items.date_offset_sec * 1000
        ELSE media_items.capture_ts_utc
      END,
      tz_offset_sec = excluded.tz_offset_sec,
      date_source = excluded.date_source,
      date_confidence = excluded.date_confidence,
      gps_lat = excluded.gps_lat,
      gps_lon = excluded.gps_lon,
      gps_alt_m = excluded.gps_alt_m,
      geo_source = excluded.geo_source,
      geo_confidence = excluded.geo_confidence,
      camera_make = excluded.camera_make,
      camera_model = excluded.camera_model,
      exif_json = excluded.exif_json,
      presence_state = 'online',
      indexed_at = excluded.indexed_at`
  );
  const upsertRtreeDel = db.prepare('DELETE FROM media_rtree WHERE rowid_ref = ?');
  const upsertRtreeIns = db.prepare(
    'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
  );
  const rowidLookup = db.prepare('SELECT rowid, media_id FROM media_items WHERE volume_id = ? AND relative_path = ?');

  for (const batch of chunkArray(deltaFiles, EXTRACT_BATCH_SIZE)) {
    const extractedList = await bridge.extractMetadataBatch(batch.map((b) => b.file.fullPath));
    const byPath = new Map<string, ExtractedFileMetadata>(extractedList.map((e) => [e.path, e]));
    const batchTs = Date.now();

    const txBatch = db.transaction(() => {
      for (const { file, existingModified } of batch) {
        const meta = byPath.get(file.fullPath);
        if (!meta) continue;

        const takeout = readTakeoutSidecar(file.fullPath);
        const resolvedDate = resolveCaptureTimestamp({
          rawDates: meta.rawDates,
          takeoutTsUtc: takeout?.captureTsUtc ?? null,
          relativePath: file.relativePath,
          filename: file.filename,
          fsMtimeNs: file.fsMtimeNs,
          inferFromFsMtime: options.inferFromFsMtime,
        });

        const gpsLat = meta.gpsLat ?? takeout?.gpsLat ?? null;
        const gpsLon = meta.gpsLon ?? takeout?.gpsLon ?? null;
        const gpsAltM = meta.gpsAltM ?? takeout?.gpsAltM ?? null;
        const geoSource = meta.geoSource ?? (takeout?.gpsLat != null ? 'takeout_json' : null);
        const geoConfidence = geoSource ? (geoSource === 'takeout_json' ? 0.85 : 1.0) : null;

        const safeW = meta.width > 0 ? meta.width : 1;
        const safeH = meta.height > 0 ? meta.height : 1;
        const aspectRatio = safeW / safeH;

        let exifJsonStr = meta.exifJson;
        if (meta.contentIdentifier) {
          const obj = exifJsonStr ? (JSON.parse(exifJsonStr) as Record<string, unknown>) : {};
          obj.contentIdentifier = meta.contentIdentifier;
          exifJsonStr = JSON.stringify(obj);
        }

        const mediaId = existingModified?.media_id ?? crypto.randomUUID();
        insertStmt.run(
          mediaId,
          root.volume_id,
          root.root_id,
          file.relativePath,
          file.filename,
          file.extension,
          meta.sniffedMime,
          meta.mediaType,
          file.sizeBytes,
          file.fsMtimeNs,
          file.fsBirthtimeNs,
          meta.partialHashXxh3,
          safeW,
          safeH,
          aspectRatio,
          meta.exifOrientation,
          meta.durationMs,
          resolvedDate.captureTsUtc,
          resolvedDate.tzOffsetSec,
          resolvedDate.dateSource,
          resolvedDate.dateConfidence,
          gpsLat,
          gpsLon,
          gpsAltM,
          geoSource,
          geoConfidence,
          meta.cameraMake,
          meta.cameraModel,
          exifJsonStr,
          batchTs
        );

        const rowInfo = rowidLookup.get(root.volume_id, file.relativePath) as { rowid: number; media_id: string };
        upsertRtreeDel.run(rowInfo.rowid);
        if (gpsLat !== null && gpsLon !== null) {
          upsertRtreeIns.run(rowInfo.rowid, gpsLat, gpsLat, gpsLon, gpsLon);
        }
        rebuildFtsRow(db, rowInfo.media_id);
      }
    });
    txBatch();
  }

  // Remaining pendingVerificationIds were not seen on disk during this scan -> mark missing
  const missingIds = Array.from(pendingVerificationIds);
  if (missingIds.length > 0) {
    const missingStmt = db.prepare("UPDATE media_items SET presence_state = 'missing' WHERE media_id = ?");
    const txMissing = db.transaction((ids: string[]) => {
      for (const id of ids) missingStmt.run(id);
    });
    txMissing(missingIds);
  }

  db.prepare('UPDATE watch_roots SET last_scan_at = ? WHERE root_id = ?').run(Date.now(), root.root_id);

  return {
    rootId: root.root_id,
    volumeId: root.volume_id,
    totalScanned: walked.length,
    statMatched: statMatchedIds.length,
    movedMatched: movedMatches.length,
    newlyIndexed: deltaFiles.length,
    markedMissing: missingIds.length,
    elapsedMs: Date.now() - startedAt,
  };
}

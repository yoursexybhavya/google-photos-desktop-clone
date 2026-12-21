import fs from 'node:fs';
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import type Database from 'better-sqlite3';
import {
  DrivesSnapshot,
  OfflineCacheStats,
  PlatformBridge,
  RealtimeScanStatus,
  ScanSummary,
  VolumeEvent,
  VolumeRecord,
  WatchRootRecord,
} from '../../shared/platform-bridge';
import type { ThumbCacheManager } from '../cache/thumb-cache';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../indexer/fast-reconnect';
import { runPairingPass } from '../indexer/pairing';
import { refreshBaselineSmartFlags } from '../utils/smart-collections';
import { syncAllPersonClusterCounts } from './timeline-ipc';

const SETTING_AUTO_SCAN_CONNECTED = 'realtime_auto_scan_connected';
const SETTING_AUTO_INDEX_NEW_DRIVES = 'realtime_auto_index_new_drives';

function ensureSettingsTable(db: Database.Database): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`
  );
}

function getBoolSetting(db: Database.Database, key: string, defaultValue: boolean): boolean {
  ensureSettingsTable(db);
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return defaultValue;
  return row.value === '1' || row.value === 'true';
}

function setBoolSetting(db: Database.Database, key: string, value: boolean): void {
  ensureSettingsTable(db);
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value ? '1' : '0');
}

const IGNORED_VIRTUAL_FS = new Set(['nullfs', 'devicefs', 'autofs', 'devfs', 'fdesc', 'mtmfs']);

function isExternalUserStorage(vol: {
  isExternal?: boolean;
  mountPath: string;
  fsType?: string;
}): boolean {
  if (!vol.isExternal) return false;
  const mp = vol.mountPath || '';
  if (
    mp === '/' ||
    mp.startsWith('/System/Volumes') ||
    mp.startsWith('/var/') ||
    mp.startsWith('/private/var/') ||
    mp.includes('/CoreDevice/DeviceFS')
  ) {
    return false;
  }
  if (vol.fsType && IGNORED_VIRTUAL_FS.has(vol.fsType.toLowerCase())) {
    return false;
  }
  return true;
}

export function pruneUnwatchedInternalVolumes(db: Database.Database): number {
  const res = db
    .prepare(
      `DELETE FROM volumes
       WHERE is_external = 0
         AND volume_id NOT IN (SELECT DISTINCT volume_id FROM watch_roots)`
    )
    .run();
  return res.changes;
}

/**
 * Collapses stale offline duplicate external volume rows (e.g. legacy synthetic macFUSE UUIDs)
 * that share the same volume name + exact capacity as an active/watched partition,
 * while preserving unique disconnected drives so offline history stays intact.
 */
export function pruneDuplicateGhostVolumes(db: Database.Database): number {
  let removed = pruneUnwatchedInternalVolumes(db);
  const rows = db
    .prepare(
      `SELECT v.volume_id, LOWER(TRIM(v.display_name)) AS name_key, v.total_bytes,
              v.is_online, v.last_seen_at,
              EXISTS(SELECT 1 FROM watch_roots r WHERE r.volume_id = v.volume_id) AS has_root,
              EXISTS(SELECT 1 FROM media_items m WHERE m.volume_id = v.volume_id) AS has_media
       FROM volumes v
       WHERE v.is_external = 1 AND v.total_bytes IS NOT NULL`
    )
    .all() as Array<{
    volume_id: string;
    name_key: string;
    total_bytes: number;
    is_online: number;
    last_seen_at: number;
    has_root: number;
    has_media: number;
  }>;

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.name_key}::${row.total_bytes}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const delStmt = db.prepare('DELETE FROM volumes WHERE volume_id = ?');
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => {
      const refDiff = (b.has_root + b.has_media) - (a.has_root + a.has_media);
      if (refDiff !== 0) return refDiff;
      const onlineDiff = b.is_online - a.is_online;
      if (onlineDiff !== 0) return onlineDiff;
      return b.last_seen_at - a.last_seen_at;
    });
    for (let i = 1; i < group.length; i++) {
      const ghost = group[i];
      if (!ghost.has_root && !ghost.has_media && !ghost.is_online) {
        removed += delStmt.run(ghost.volume_id).changes;
      }
    }
  }
  return removed;
}

function upsertMountedVolume(
  db: Database.Database,
  vol: {
    volumeId: string;
    displayName: string;
    fsType?: string;
    isExternal?: boolean;
    isReadOnly?: boolean;
    mountPath: string;
    totalBytes?: number | null;
  },
  now = Date.now()
): void {
  db.prepare(
    `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(volume_id) DO UPDATE SET
       display_name = excluded.display_name,
       fs_type = CASE WHEN excluded.fs_type != '' AND excluded.fs_type != 'unknown' THEN excluded.fs_type ELSE volumes.fs_type END,
       is_external = excluded.is_external,
       is_read_only = excluded.is_read_only,
       last_mount_path = excluded.last_mount_path,
       total_bytes = COALESCE(excluded.total_bytes, volumes.total_bytes),
       is_online = 1,
       last_seen_at = excluded.last_seen_at`
  ).run(
    vol.volumeId,
    vol.displayName,
    vol.fsType ?? 'unknown',
    vol.isExternal ? 1 : 0,
    vol.isReadOnly ? 1 : 0,
    vol.mountPath,
    vol.totalBytes ?? null,
    now
  );
}

export async function syncLiveVolumes(
  db: Database.Database,
  bridge: PlatformBridge
): Promise<Map<string, number | null>> {
  const freeMap = new Map<string, number | null>();
  try {
    const mounted = await Promise.race([
      bridge.listVolumes(),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('listVolumes timed out')), 2500).unref()
      ),
    ]);
    const mountedIds = new Set<string>();
    const now = Date.now();
    for (const vol of mounted) {
      if (!vol.volumeId || !isExternalUserStorage(vol)) continue;
      mountedIds.add(vol.volumeId);
      freeMap.set(vol.volumeId, vol.freeBytes ?? null);
      upsertMountedVolume(db, vol, now);
    }
    const onlineExternalRows = db
      .prepare('SELECT volume_id FROM volumes WHERE is_online = 1 AND is_external = 1')
      .all() as Array<{ volume_id: string }>;
    for (const row of onlineExternalRows) {
      if (!mountedIds.has(row.volume_id)) {
        markVolumeOffline(db, row.volume_id);
      }
    }
    pruneDuplicateGhostVolumes(db);
  } catch {
    // Keep existing SQLite state if bridge enumeration fails momentarily
  }
  return freeMap;
}

function getDrivesSnapshot(db: Database.Database, freeMap?: Map<string, number | null>): DrivesSnapshot {
  const volRows = db
    .prepare(
      `SELECT volume_id, display_name, fs_type, is_external, is_read_only,
              last_mount_path, total_bytes, is_online, last_seen_at
       FROM volumes
       ORDER BY is_external DESC, display_name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const rootRows = db
    .prepare(
      `SELECT r.root_id, r.volume_id, r.relative_root_path, r.label, r.auto_scan, r.last_scan_at,
              COUNT(CASE WHEN m.presence_state != 'missing' THEN 1 END) AS media_count,
              SUM(CASE WHEN m.presence_state = 'drive_offline' THEN 1 ELSE 0 END) AS offline_count
       FROM watch_roots r
       LEFT JOIN media_items m ON m.root_id = r.root_id
       GROUP BY r.root_id
       ORDER BY r.label ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const mediaSizeRows = db
    .prepare(
      `SELECT volume_id, COALESCE(SUM(size_bytes), 0) AS media_bytes
       FROM media_items
       WHERE presence_state != 'missing'
       GROUP BY volume_id`
    )
    .all() as Array<{ volume_id: string; media_bytes: number }>;
  const mediaBytesByVol = new Map(mediaSizeRows.map((r) => [String(r.volume_id), Number(r.media_bytes ?? 0)]));

  const volumes: VolumeRecord[] = volRows.map((v) => ({
    volumeId: String(v.volume_id),
    displayName: String(v.display_name),
    fsType: String(v.fs_type),
    isExternal: Boolean(v.is_external),
    isReadOnly: Boolean(v.is_read_only),
    lastMountPath: v.last_mount_path ? String(v.last_mount_path) : null,
    totalBytes: typeof v.total_bytes === 'number' ? v.total_bytes : null,
    freeBytes: freeMap?.get(String(v.volume_id)) ?? null,
    indexedMediaBytes: mediaBytesByVol.get(String(v.volume_id)) ?? 0,
    isOnline: Boolean(v.is_online),
    lastSeenAt: Number(v.last_seen_at),
  }));

  const watchRoots: WatchRootRecord[] = rootRows.map((r) => ({
    rootId: String(r.root_id),
    volumeId: String(r.volume_id),
    relativeRootPath: String(r.relative_root_path),
    label: String(r.label),
    autoScan: Boolean(r.auto_scan),
    lastScanAt: typeof r.last_scan_at === 'number' ? r.last_scan_at : null,
    mediaCount: Number(r.media_count ?? 0),
    offlineCount: Number(r.offline_count ?? 0),
  }));

  return { volumes, watchRoots };
}

function notifyRenderer(): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:updated');
  }
}

function notifyScanStatus(status: RealtimeScanStatus): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:scan-status', status);
  }
}

function notifyCacheProgress(stats: OfflineCacheStats): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:cache-progress', stats);
  }
}

/**
 * Reconciles persisted DB volume states against actual mounted macOS volumes on startup.
 * Marks unplugged external drives `drive_offline` without deleting indexed metadata or local SSD caches,
 * prunes redundant macFUSE ghost rows, and auto-scans connected watch roots in real time.
 */
export async function reconcileVolumesAtStartup(
  db: Database.Database,
  bridge: PlatformBridge,
  enqueueScan?: <T>(fn: () => Promise<T>) => Promise<T>,
  onPostScan?: (rootId: string) => void,
  onRootScanUpdate?: (ev: {
    scanning: boolean;
    activeLabel: string | null;
    queuedCount: number;
    summary?: ScanSummary | null;
    error?: string | null;
  }) => void
): Promise<{ markedOffline: string[]; reconnected: string[] }> {
  const mounted = await bridge.listVolumes().catch(() => []);
  const now = Date.now();
  const mountedById = new Map(mounted.map((m) => [m.volumeId, m]));

  for (const vol of mounted) {
    if (vol.volumeId && isExternalUserStorage(vol)) {
      upsertMountedVolume(db, vol, now);
    }
  }
  pruneDuplicateGhostVolumes(db);

  const dbVols = db
    .prepare('SELECT volume_id, display_name, last_mount_path, is_external, is_online FROM volumes')
    .all() as Array<{
    volume_id: string;
    display_name: string;
    last_mount_path: string | null;
    is_external: number;
    is_online: number;
  }>;

  const autoScanConnected = getBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, true);
  const autoIndexNewDrives = getBoolSetting(db, SETTING_AUTO_INDEX_NEW_DRIVES, false);

  const markedOffline: string[] = [];
  const reconnected: string[] = [];
  const rootsToRefresh: Array<{ rootId: string; mountPath: string; volumeId: string; displayName: string }> = [];

  for (const vol of dbVols) {
    const live = mountedById.get(vol.volume_id);
    const liveExists = Boolean(live?.mountPath && fs.existsSync(live.mountPath));

    if (!live || !liveExists) {
      if (vol.is_external || vol.last_mount_path?.startsWith('/Volumes/')) {
        markVolumeOffline(db, vol.volume_id, vol.last_mount_path ?? undefined);
        markedOffline.push(vol.volume_id);
      }
      continue;
    }

    db.prepare(
      'UPDATE volumes SET is_online = 1, is_read_only = ?, last_mount_path = ?, total_bytes = COALESCE(?, total_bytes), last_seen_at = ? WHERE volume_id = ?'
    ).run(live.isReadOnly ? 1 : 0, live.mountPath, live.totalBytes ?? null, Date.now(), vol.volume_id);

    const hasOfflineItems =
      (
        db
          .prepare("SELECT 1 FROM media_items WHERE volume_id = ? AND presence_state = 'drive_offline' LIMIT 1")
          .get(vol.volume_id) as { 1: number } | undefined
      ) !== undefined;

    if (vol.is_online === 0 || vol.last_mount_path !== live.mountPath || hasOfflineItems) {
      reconnected.push(vol.volume_id);
    }

    if (autoScanConnected) {
      const roots = db
        .prepare('SELECT root_id, label FROM watch_roots WHERE volume_id = ? AND auto_scan = 1')
        .all(vol.volume_id) as Array<{ root_id: string; label: string }>;
      for (const r of roots) {
        rootsToRefresh.push({
          rootId: r.root_id,
          mountPath: live.mountPath,
          volumeId: vol.volume_id,
          displayName: r.label || live.displayName || vol.display_name,
        });
      }
    }
  }

  // Prune any redundant offline duplicate ghost rows created in this startup reconciliation pass
  pruneDuplicateGhostVolumes(db);

  // Optionally auto-add newly connected external drives when user enabled auto-index for new drives
  const newExternalDrivesToAdd =
    autoScanConnected && autoIndexNewDrives
      ? mounted.filter(
          (v) =>
            v.volumeId &&
            isExternalUserStorage(v) &&
            v.mountPath &&
            fs.existsSync(v.mountPath) &&
            !db.prepare('SELECT 1 FROM watch_roots WHERE volume_id = ? LIMIT 1').get(v.volumeId)
        )
      : [];

  if ((rootsToRefresh.length > 0 || newExternalDrivesToAdd.length > 0) && enqueueScan) {
    const totalTasks = rootsToRefresh.length + newExternalDrivesToAdd.length;
    onRootScanUpdate?.({
      scanning: true,
      activeLabel: rootsToRefresh[0]?.displayName ?? newExternalDrivesToAdd[0]?.displayName ?? 'Connected Drive',
      queuedCount: totalTasks,
      error: null,
    });
    void enqueueScan(async () => {
      let lastSum: ScanSummary | null = null;
      let remaining = totalTasks;
      try {
        for (const item of rootsToRefresh) {
          onRootScanUpdate?.({ scanning: true, activeLabel: item.displayName, queuedCount: remaining });
          lastSum = await scanWatchRoot(db, bridge, item.rootId, {
            volumeEvent: {
              type: 'mounted',
              volumeId: item.volumeId,
              mountPath: item.mountPath,
              displayName: item.displayName,
            },
          });
          runPairingPass(db, item.rootId);
          refreshBaselineSmartFlags(db, item.rootId);
          onPostScan?.(item.rootId);
          remaining--;
        }
        for (const newVol of newExternalDrivesToAdd) {
          onRootScanUpdate?.({ scanning: true, activeLabel: newVol.displayName, queuedCount: remaining });
          const reg = await registerWatchRoot(db, bridge, newVol.mountPath, newVol.displayName);
          lastSum = await scanWatchRoot(db, bridge, reg.rootId);
          runPairingPass(db, reg.rootId);
          refreshBaselineSmartFlags(db, reg.rootId);
          onPostScan?.(reg.rootId);
          remaining--;
        }
        onRootScanUpdate?.({ scanning: false, activeLabel: null, queuedCount: 0, summary: lastSum, error: null });
      } catch (err) {
        onRootScanUpdate?.({
          scanning: false,
          activeLabel: null,
          queuedCount: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      notifyRenderer();
    });
  } else if (markedOffline.length > 0 || reconnected.length > 0) {
    notifyRenderer();
  }

  return { markedOffline, reconnected };
}

export function registerDrivesIpc(
  db: Database.Database,
  bridge: PlatformBridge,
  onPostScan?: (rootId: string) => void,
  thumbCache?: ThumbCacheManager
): void {
  let scanQueue = Promise.resolve();
  const enqueueScan = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = scanQueue.then(fn, fn);
    scanQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const warmState = {
    warming: false,
    warmProcessed: 0,
    warmTotal: 0,
  };

  const realtimeState: {
    scanning: boolean;
    activeLabel: string | null;
    queuedCount: number;
    lastScanSummary: ScanSummary | null;
    lastScannedAt: number | null;
    lastError: string | null;
  } = {
    scanning: false,
    activeLabel: null,
    queuedCount: 0,
    lastScanSummary: null,
    lastScannedAt: null,
    lastError: null,
  };

  const getRealtimeStatus = (): RealtimeScanStatus => ({
    scanning: realtimeState.scanning,
    activeLabel: realtimeState.activeLabel,
    queuedCount: realtimeState.queuedCount,
    autoScanConnected: getBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, true),
    autoIndexNewDrives: getBoolSetting(db, SETTING_AUTO_INDEX_NEW_DRIVES, false),
    lastScanSummary: realtimeState.lastScanSummary,
    lastScannedAt: realtimeState.lastScannedAt,
    lastError: realtimeState.lastError,
  });

  const updateRealtimeScan = (ev: {
    scanning: boolean;
    activeLabel: string | null;
    queuedCount: number;
    summary?: ScanSummary | null;
    error?: string | null;
  }) => {
    realtimeState.scanning = ev.scanning;
    realtimeState.activeLabel = ev.activeLabel;
    realtimeState.queuedCount = ev.queuedCount;
    if (ev.summary !== undefined && ev.summary !== null) {
      realtimeState.lastScanSummary = ev.summary;
      realtimeState.lastScannedAt = Date.now();
    }
    if (ev.error !== undefined) {
      realtimeState.lastError = ev.error;
    }
    notifyScanStatus(getRealtimeStatus());
  };

  const pendingRootIds = new Set<string>();

  const runConnectedScanNow = async (): Promise<RealtimeScanStatus> => {
    await syncLiveVolumes(db, bridge);
    const autoIndexNew = getBoolSetting(db, SETTING_AUTO_INDEX_NEW_DRIVES, false);
    const onlineVols = db
      .prepare('SELECT volume_id, display_name, last_mount_path, is_external FROM volumes WHERE is_online = 1')
      .all() as Array<{ volume_id: string; display_name: string; last_mount_path: string | null; is_external: number }>;

    const rootList = db
      .prepare(
        `SELECT r.root_id, r.label, r.volume_id, v.last_mount_path, v.display_name
         FROM watch_roots r
         JOIN volumes v ON v.volume_id = r.volume_id
         WHERE v.is_online = 1 AND v.last_mount_path IS NOT NULL`
      )
      .all() as Array<{ root_id: string; label: string; volume_id: string; last_mount_path: string; display_name: string }>;

    const newDrives = autoIndexNew
      ? onlineVols.filter(
          (v) =>
            v.is_external === 1 &&
            v.last_mount_path &&
            fs.existsSync(v.last_mount_path) &&
            !db.prepare('SELECT 1 FROM watch_roots WHERE volume_id = ? LIMIT 1').get(v.volume_id)
        )
      : [];

    const total = rootList.length + newDrives.length;
    if (total > 0) {
      updateRealtimeScan({
        scanning: true,
        activeLabel: rootList[0]?.label ?? newDrives[0]?.display_name ?? 'Connected Drive',
        queuedCount: total,
        error: null,
      });
      await enqueueScan(async () => {
        let remaining = total;
        let lastSum: ScanSummary | null = null;
        try {
          for (const root of rootList) {
            updateRealtimeScan({ scanning: true, activeLabel: root.label || root.display_name, queuedCount: remaining });
            lastSum = await scanWatchRoot(db, bridge, root.root_id);
            runPairingPass(db, root.root_id);
            refreshBaselineSmartFlags(db, root.root_id);
            onPostScan?.(root.root_id);
            remaining--;
          }
          for (const drv of newDrives) {
            if (!drv.last_mount_path) {
              remaining--;
              continue;
            }
            updateRealtimeScan({ scanning: true, activeLabel: drv.display_name, queuedCount: remaining });
            const reg = await registerWatchRoot(db, bridge, drv.last_mount_path, drv.display_name);
            lastSum = await scanWatchRoot(db, bridge, reg.rootId);
            runPairingPass(db, reg.rootId);
            refreshBaselineSmartFlags(db, reg.rootId);
            onPostScan?.(reg.rootId);
            remaining--;
          }
          updateRealtimeScan({ scanning: false, activeLabel: null, queuedCount: 0, summary: lastSum, error: null });
        } catch (err) {
          updateRealtimeScan({
            scanning: false,
            activeLabel: null,
            queuedCount: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    }

    // Also refresh connected phones / cameras so item counts & lock states reflect live hardware
    if (bridge.listConnectedDevices) {
      const ios = await bridge.listConnectedDevices().catch(() => []);
      for (const dev of ios) {
        if (!dev.requiresUnlock && dev.itemCount == null && bridge.scanDeviceMedia) {
          await bridge.scanDeviceMedia(dev.deviceId).catch(() => []);
        }
      }
    }
    notifyRenderer();
    return getRealtimeStatus();
  };

  const buildCacheStats = (rootId?: string): OfflineCacheStats => {
    const base = thumbCache
      ? thumbCache.getOfflineCacheSummary(rootId)
      : { totalEligible: 0, cachedGrid: 0, facesCached: 0, aiAnnotated: 0 };
    return {
      ...base,
      warming: warmState.warming,
      warmProcessed: warmState.warmProcessed,
      warmTotal: warmState.warmTotal,
    };
  };

  ipcMain.handle('drives:list', async (): Promise<DrivesSnapshot> => {
    const freeMap = await syncLiveVolumes(db, bridge);
    return getDrivesSnapshot(db, freeMap);
  });
  ipcMain.handle('drives:get-realtime-status', (): RealtimeScanStatus => getRealtimeStatus());
  ipcMain.handle(
    'drives:set-realtime-settings',
    async (
      _ev,
      opts: { autoScanConnected?: boolean; autoIndexNewDrives?: boolean }
    ): Promise<RealtimeScanStatus> => {
      if (typeof opts.autoScanConnected === 'boolean') {
        setBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, opts.autoScanConnected);
      }
      if (typeof opts.autoIndexNewDrives === 'boolean') {
        setBoolSetting(db, SETTING_AUTO_INDEX_NEW_DRIVES, opts.autoIndexNewDrives);
      }
      const next = getRealtimeStatus();
      notifyScanStatus(next);
      if (next.autoScanConnected && (opts.autoScanConnected || opts.autoIndexNewDrives)) {
        void runConnectedScanNow();
      }
      return next;
    }
  );
  ipcMain.handle('drives:scan-connected-now', async (): Promise<RealtimeScanStatus> => {
    return runConnectedScanNow();
  });
  ipcMain.handle('drives:get-cache-stats', (_ev, rootId?: string): OfflineCacheStats => buildCacheStats(rootId));

  ipcMain.handle('drives:warm-offline-cache', async (_ev, rootId?: string): Promise<OfflineCacheStats> => {
    if (!thumbCache || warmState.warming) return buildCacheStats(rootId);
    warmState.warming = true;
    warmState.warmProcessed = 0;
    warmState.warmTotal = 0;
    notifyCacheProgress(buildCacheStats(rootId));
    try {
      await thumbCache.warmGridCache(rootId, (progress) => {
        warmState.warmProcessed = progress.processed;
        warmState.warmTotal = progress.total;
        notifyCacheProgress({
          ...thumbCache.getOfflineCacheSummary(rootId),
          warming: !progress.done,
          warmProcessed: progress.processed,
          warmTotal: progress.total,
        });
      });
    } finally {
      warmState.warming = false;
      notifyCacheProgress(buildCacheStats(rootId));
    }
    return buildCacheStats(rootId);
  });

  ipcMain.handle('drives:open-path', async (_ev, targetPath: string): Promise<{ ok: boolean; error?: string }> => {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { ok: false, error: 'Drive or folder is not currently mounted.' };
    }
    const errMsg = await shell.openPath(targetPath);
    return errMsg ? { ok: false, error: errMsg } : { ok: true };
  });

  ipcMain.handle('drives:pick-folder', async (): Promise<string | null> => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select Photo Folder or External Drive',
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('drives:add-watch-root', (_ev, folderPath: string): Promise<ScanSummary> => {
    return enqueueScan(async () => {
      const reg = await registerWatchRoot(db, bridge, folderPath);
      const summary = await scanWatchRoot(db, bridge, reg.rootId);
      runPairingPass(db, reg.rootId);
      refreshBaselineSmartFlags(db, reg.rootId);
      onPostScan?.(reg.rootId);
      notifyRenderer();
      return summary;
    });
  });

  ipcMain.handle('drives:scan-root', (_ev, rootId: string): Promise<ScanSummary> => {
    return enqueueScan(async () => {
      const summary = await scanWatchRoot(db, bridge, rootId);
      const changed = summary.newlyIndexed > 0 || summary.movedMatched > 0 || summary.markedMissing > 0;
      if (changed) {
        runPairingPass(db, rootId);
        refreshBaselineSmartFlags(db, rootId);
        onPostScan?.(rootId);
      }
      notifyRenderer();
      return summary;
    });
  });

  ipcMain.handle('drives:remove-watch-root', (_ev, rootId: string): void => {
    db.transaction(() => {
      db.prepare(
        `UPDATE media_items
         SET stack_id = NULL, is_hidden_companion = 0
         WHERE stack_id IN (
           SELECT stack_id FROM media_stacks
           WHERE top_pick_media_id IN (SELECT media_id FROM media_items WHERE root_id = ?)
         )`
      ).run(rootId);
      db.prepare(
        `DELETE FROM media_stacks
         WHERE top_pick_media_id IN (SELECT media_id FROM media_items WHERE root_id = ?)`
      ).run(rootId);
      db.prepare('DELETE FROM watch_roots WHERE root_id = ?').run(rootId);
      syncAllPersonClusterCounts(db);
    })();
    notifyRenderer();
  });

  void bridge.watchVolumes((event: VolumeEvent) => {
    if (event.type === 'unmounted') {
      markVolumeOffline(db, event.volumeId || undefined, event.mountPath);
      pruneDuplicateGhostVolumes(db);
      notifyRenderer();
      return;
    }

    if (event.type === 'mounted' && event.volumeId) {
      if (isExternalUserStorage(event)) {
        upsertMountedVolume(db, event, Date.now());
      } else {
        db.prepare(
          'UPDATE volumes SET is_online = 1, is_read_only = ?, last_mount_path = ?, total_bytes = COALESCE(?, total_bytes), last_seen_at = ? WHERE volume_id = ?'
        ).run(event.isReadOnly ? 1 : 0, event.mountPath, event.totalBytes ?? null, Date.now(), event.volumeId);
      }
      pruneDuplicateGhostVolumes(db);

      const autoScanConnected = getBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, true);
      const autoIndexNewDrives = getBoolSetting(db, SETTING_AUTO_INDEX_NEW_DRIVES, false);
      if (!autoScanConnected) {
        notifyRenderer();
        return;
      }

      const matchingRoots = db
        .prepare('SELECT root_id, label FROM watch_roots WHERE volume_id = ? AND auto_scan = 1')
        .all(event.volumeId) as Array<{ root_id: string; label: string }>;

      const shouldAutoAddNew = matchingRoots.length === 0 && autoIndexNewDrives && isExternalUserStorage(event) && Boolean(event.mountPath);

      if (matchingRoots.length === 0 && !shouldAutoAddNew) {
        notifyRenderer();
        return;
      }

      const rootsToScan = matchingRoots.filter((r) => !pendingRootIds.has(r.root_id));
      for (const r of rootsToScan) pendingRootIds.add(r.root_id);

      if (rootsToScan.length === 0 && !shouldAutoAddNew) {
        notifyRenderer();
        return;
      }

      updateRealtimeScan({
        scanning: true,
        activeLabel: rootsToScan[0]?.label || event.displayName || 'Connected Drive',
        queuedCount: rootsToScan.length + (shouldAutoAddNew ? 1 : 0),
        error: null,
      });

      void enqueueScan(async () => {
        let lastSum: ScanSummary | null = null;
        try {
          let remaining = rootsToScan.length + (shouldAutoAddNew ? 1 : 0);
          for (const root of rootsToScan) {
            try {
              updateRealtimeScan({ scanning: true, activeLabel: root.label || event.displayName, queuedCount: remaining });
              lastSum = await scanWatchRoot(db, bridge, root.root_id, { volumeEvent: event });
              runPairingPass(db, root.root_id);
              refreshBaselineSmartFlags(db, root.root_id);
              onPostScan?.(root.root_id);
            } finally {
              pendingRootIds.delete(root.root_id);
              remaining--;
            }
          }
          if (shouldAutoAddNew) {
            updateRealtimeScan({ scanning: true, activeLabel: event.displayName, queuedCount: remaining });
            const reg = await registerWatchRoot(db, bridge, event.mountPath, event.displayName);
            lastSum = await scanWatchRoot(db, bridge, reg.rootId, { volumeEvent: event });
            runPairingPass(db, reg.rootId);
            refreshBaselineSmartFlags(db, reg.rootId);
            onPostScan?.(reg.rootId);
          }
          updateRealtimeScan({ scanning: false, activeLabel: null, queuedCount: 0, summary: lastSum, error: null });
        } catch (err) {
          updateRealtimeScan({
            scanning: false,
            activeLabel: null,
            queuedCount: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        notifyRenderer();
      });
    }
  });

  if (bridge.watchDevices) {
    void bridge.watchDevices((devEvent) => {
      const autoScanConnected = getBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, true);
      if (autoScanConnected && (devEvent.type === 'added' || devEvent.type === 'unlocked') && !devEvent.requiresUnlock && bridge.scanDeviceMedia) {
        updateRealtimeScan({
          scanning: true,
          activeLabel: devEvent.name || 'Connected Phone',
          queuedCount: 1,
          error: null,
        });
        void bridge
          .scanDeviceMedia(devEvent.deviceId)
          .catch(() => [])
          .finally(() => {
            updateRealtimeScan({ scanning: false, activeLabel: null, queuedCount: 0 });
            notifyRenderer();
          });
        return;
      }
      notifyRenderer();
    });
  }

  void reconcileVolumesAtStartup(db, bridge, enqueueScan, onPostScan, updateRealtimeScan).then(() => {
    if (getBoolSetting(db, SETTING_AUTO_SCAN_CONNECTED, true) && bridge.listConnectedDevices) {
      void bridge
        .listConnectedDevices()
        .then(async (devs) => {
          for (const d of devs) {
            if (!d.requiresUnlock && d.itemCount == null && bridge.scanDeviceMedia) {
              await bridge.scanDeviceMedia(d.deviceId).catch(() => []);
            }
          }
          if (devs.length > 0) notifyRenderer();
        })
        .catch(() => undefined);
    }
  });
}

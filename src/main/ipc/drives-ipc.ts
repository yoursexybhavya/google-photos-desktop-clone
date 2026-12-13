import fs from 'node:fs';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  DrivesSnapshot,
  OfflineCacheStats,
  PlatformBridge,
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

function getDrivesSnapshot(db: Database.Database): DrivesSnapshot {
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
              COUNT(m.media_id) AS media_count,
              SUM(CASE WHEN m.presence_state = 'drive_offline' THEN 1 ELSE 0 END) AS offline_count
       FROM watch_roots r
       LEFT JOIN media_items m ON m.root_id = r.root_id
       GROUP BY r.root_id
       ORDER BY r.label ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const volumes: VolumeRecord[] = volRows.map((v) => ({
    volumeId: String(v.volume_id),
    displayName: String(v.display_name),
    fsType: String(v.fs_type),
    isExternal: Boolean(v.is_external),
    isReadOnly: Boolean(v.is_read_only),
    lastMountPath: v.last_mount_path ? String(v.last_mount_path) : null,
    totalBytes: typeof v.total_bytes === 'number' ? v.total_bytes : null,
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

function notifyCacheProgress(stats: OfflineCacheStats): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:cache-progress', stats);
  }
}

/**
 * Reconciles persisted DB volume online states against actual mounted macOS volumes on startup.
 * Marks unplugged external drives `drive_offline` without deleting indexed metadata or local SSD caches,
 * and schedules fast stat-based reconnect for drives that reappeared while the app was closed.
 */
export async function reconcileVolumesAtStartup(
  db: Database.Database,
  bridge: PlatformBridge,
  enqueueScan?: <T>(fn: () => Promise<T>) => Promise<T>,
  onPostScan?: (rootId: string) => void
): Promise<{ markedOffline: string[]; reconnected: string[] }> {
  const mounted = await bridge.listVolumes().catch(() => []);
  const mountedById = new Map(mounted.map((m) => [m.volumeId, m]));
  const dbVols = db
    .prepare('SELECT volume_id, display_name, last_mount_path, is_external, is_online FROM volumes')
    .all() as Array<{
    volume_id: string;
    display_name: string;
    last_mount_path: string | null;
    is_external: number;
    is_online: number;
  }>;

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

    db.prepare('UPDATE volumes SET is_online = 1, last_mount_path = ?, last_seen_at = ? WHERE volume_id = ?').run(
      live.mountPath,
      Date.now(),
      vol.volume_id
    );

    const hasOfflineItems =
      (
        db
          .prepare("SELECT 1 FROM media_items WHERE volume_id = ? AND presence_state = 'drive_offline' LIMIT 1")
          .get(vol.volume_id) as { 1: number } | undefined
      ) !== undefined;

    if (vol.is_online === 0 || vol.last_mount_path !== live.mountPath || hasOfflineItems) {
      reconnected.push(vol.volume_id);
      const roots = db
        .prepare('SELECT root_id FROM watch_roots WHERE volume_id = ? AND auto_scan = 1')
        .all(vol.volume_id) as Array<{ root_id: string }>;
      for (const r of roots) {
        rootsToRefresh.push({
          rootId: r.root_id,
          mountPath: live.mountPath,
          volumeId: vol.volume_id,
          displayName: live.displayName || vol.display_name,
        });
      }
    }
  }

  if (rootsToRefresh.length > 0 && enqueueScan) {
    void enqueueScan(async () => {
      for (const item of rootsToRefresh) {
        await scanWatchRoot(db, bridge, item.rootId, {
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

  ipcMain.handle('drives:list', (): DrivesSnapshot => getDrivesSnapshot(db));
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
      runPairingPass(db, rootId);
      refreshBaselineSmartFlags(db, rootId);
      onPostScan?.(rootId);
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
      notifyRenderer();
      return;
    }

    if (event.type === 'mounted' && event.volumeId) {
      db.prepare('UPDATE volumes SET is_online = 1, last_mount_path = ?, last_seen_at = ? WHERE volume_id = ?').run(
        event.mountPath,
        Date.now(),
        event.volumeId
      );
      const matchingRoots = db
        .prepare('SELECT root_id FROM watch_roots WHERE volume_id = ? AND auto_scan = 1')
        .all(event.volumeId) as Array<{ root_id: string }>;

      if (matchingRoots.length === 0) {
        notifyRenderer();
        return;
      }

      void enqueueScan(async () => {
        for (const root of matchingRoots) {
          await scanWatchRoot(db, bridge, root.root_id, { volumeEvent: event });
          runPairingPass(db, root.root_id);
          refreshBaselineSmartFlags(db, root.root_id);
          onPostScan?.(root.root_id);
        }
        notifyRenderer();
      });
    }
  });

  void reconcileVolumesAtStartup(db, bridge, enqueueScan, onPostScan);
}

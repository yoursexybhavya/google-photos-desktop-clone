import { BrowserWindow, dialog, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  DrivesSnapshot,
  PlatformBridge,
  ScanSummary,
  VolumeEvent,
  VolumeRecord,
  WatchRootRecord,
} from '../../shared/platform-bridge';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../indexer/fast-reconnect';
import { runPairingPass } from '../indexer/pairing';
import { refreshBaselineSmartFlags } from '../utils/smart-collections';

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
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:updated');
  }
}

export function registerDrivesIpc(
  db: Database.Database,
  bridge: PlatformBridge,
  onPostScan?: (rootId: string) => void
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

  ipcMain.handle('drives:list', (): DrivesSnapshot => getDrivesSnapshot(db));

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
    db.prepare('DELETE FROM watch_roots WHERE root_id = ?').run(rootId);
    notifyRenderer();
  });

  void bridge.watchVolumes((event: VolumeEvent) => {
    if (event.type === 'unmounted') {
      markVolumeOffline(db, event.volumeId || undefined, event.mountPath);
      notifyRenderer();
      return;
    }

    if (event.type === 'mounted' && event.volumeId) {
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
}

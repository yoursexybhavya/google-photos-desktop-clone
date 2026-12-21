import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type {
  DeviceDiscoverySnapshot,
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizeMode,
  OrganizePlanEntry,
  OrganizePlanPreview,
  OrganizePlanResult,
  OrganizeTemplate,
  PlatformBridge,
} from '../../shared/platform-bridge';
import { registerWatchRoot, scanWatchRoot } from '../indexer/fast-reconnect';
import { runPairingPass } from '../indexer/pairing';
import { refreshBaselineSmartFlags } from '../utils/smart-collections';
import {
  buildDeviceImportPlan,
  discoverConnectedDevices,
  executeDeviceImportPlan,
  type StagedDevicePlan,
} from '../organize/device-discovery';
import { executeOrganizePlan, listOrganizeJobs, undoOrganizeJob } from '../organize/organize-executor';
import { buildOrganizePlan, canWriteDirectorySync, classifySourceFile } from '../organize/organize-planner';

function notifyProgress(p: OrganizeJobProgress): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('organize:progress', p);
  }
}

function notifyDrivesUpdated(): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('drives:updated');
  }
}

function toPreview(plan: OrganizePlanResult): OrganizePlanPreview {
  return {
    planId: plan.planId,
    sourceDir: plan.sourceDir,
    targetRoot: plan.targetRoot,
    mode: plan.mode,
    template: plan.template,
    sourceWritable: plan.sourceWritable,
    targetWritable: plan.targetWritable,
    readOnlyReason: plan.readOnlyReason,
    summary: plan.summary,
  };
}

async function autoIndexOrganizedPhotos(
  db: Database.Database,
  bridge: PlatformBridge,
  targetRoot: string,
  onPostScan?: (rootId: string) => void
): Promise<void> {
  const photosDir = path.join(targetRoot, 'Google Photos Organized');
  if (!fs.existsSync(photosDir)) return;
  const reg = await registerWatchRoot(db, bridge, photosDir, 'Google Photos Organized');
  await scanWatchRoot(db, bridge, reg.rootId);
  runPairingPass(db, reg.rootId);
  refreshBaselineSmartFlags(db, reg.rootId);
  onPostScan?.(reg.rootId);
  notifyDrivesUpdated();
}

function collectDirectCopyFiles(
  sourcePaths: string[],
  targetDir: string | null
): { entries: OrganizePlanEntry[]; totalBytes: number } {
  const entries: OrganizePlanEntry[] = [];
  const taken = new Set<string>();
  let totalBytes = 0;

  const uniqueDest = (relPath: string): { rel: string; renamed: boolean } => {
    const abs = targetDir ? path.join(targetDir, relPath) : '';
    if (!taken.has(relPath) && (!targetDir || !fs.existsSync(abs))) {
      taken.add(relPath);
      return { rel: relPath, renamed: false };
    }
    const dir = path.posix.dirname(relPath);
    const ext = path.posix.extname(relPath);
    const base = path.posix.basename(relPath, ext);
    for (let i = 1; i < 10_000; i++) {
      const candidate = dir === '.' ? `${base} (${i})${ext}` : path.posix.join(dir, `${base} (${i})${ext}`);
      if (!taken.has(candidate) && (!targetDir || !fs.existsSync(path.join(targetDir, candidate)))) {
        taken.add(candidate);
        return { rel: candidate, renamed: true };
      }
    }
    taken.add(relPath);
    return { rel: relPath, renamed: false };
  };

  const addFile = (srcFile: string, relBase: string) => {
    const st = fs.statSync(srcFile);
    if (!st.isFile()) return;
    const filename = path.basename(srcFile);
    if (filename.startsWith('.')) return;
    const { rel, renamed } = uniqueDest(relBase);
    const dstPath = targetDir ? path.join(targetDir, rel) : rel;
    totalBytes += st.size;
    entries.push({
      srcPath: srcFile,
      filename,
      byteSize: st.size,
      category: classifySourceFile(srcFile, filename, true) ?? 'document',
      resolvedIsoDate: null,
      targetRelPath: rel,
      dstPath,
      action: 'copy',
      renamedFromCollision: renamed,
      pairedWithSrcPath: null,
    });
  };

  const walkFolder = (rootFolder: string, rootName: string, curDir: string) => {
    for (const ent of fs.readdirSync(curDir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(curDir, ent.name);
      if (ent.isDirectory()) {
        walkFolder(rootFolder, rootName, full);
      } else if (ent.isFile()) {
        const subRel = path.relative(rootFolder, full).split(path.sep).join('/');
        addFile(full, path.posix.join(rootName, subRel));
      }
    }
  };

  for (const rawPath of sourcePaths) {
    if (!rawPath || !fs.existsSync(rawPath)) continue;
    const st = fs.statSync(rawPath);
    const baseName = path.basename(rawPath);
    if (st.isDirectory()) {
      walkFolder(rawPath, baseName, rawPath);
    } else if (st.isFile()) {
      addFile(rawPath, baseName);
    }
  }

  return { entries, totalBytes };
}

export function registerOrganizeIpc(
  db: Database.Database,
  bridge: PlatformBridge,
  appSupportDir: string,
  onPostScan?: (rootId: string) => void
): void {
  const drivePlans = new Map<string, OrganizePlanResult>();
  const devicePlans = new Map<string, { staged: StagedDevicePlan; skipDuplicates: boolean }>();
  let activeAbort: AbortController | null = null;

  ipcMain.handle('organize:list-devices', (): Promise<DeviceDiscoverySnapshot> => {
    return discoverConnectedDevices(bridge);
  });

  ipcMain.handle(
    'organize:plan-drive',
    async (
      _ev,
      opts: {
        sourceDir: string;
        targetRoot: string;
        mode: OrganizeMode;
        template: OrganizeTemplate;
        includeDownloadsAndDocs: boolean;
        separateScreenshots: boolean;
        skipDuplicates: boolean;
      }
    ): Promise<OrganizePlanPreview> => {
      const plan = await buildOrganizePlan({ ...opts, bridge });
      drivePlans.clear();
      drivePlans.set(plan.planId, plan);
      return toPreview(plan);
    }
  );

  ipcMain.handle(
    'organize:execute-drive',
    async (
      _ev,
      opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }
    ): Promise<OrganizeJobRecord> => {
      const plan = drivePlans.get(opts.planId);
      if (!plan) throw new Error('Plan expired or not found. Run Preview Arrangement again.');
      if (activeAbort) throw new Error('Another organize/import job is already in progress');

      activeAbort = new AbortController();
      try {
        const job = await executeOrganizePlan(db, appSupportDir, plan, {
          sourceLabel: opts.sourceLabel,
          kind: 'drive_arrange',
          onProgress: notifyProgress,
          signal: activeAbort.signal,
        });
        drivePlans.delete(opts.planId);
        if (opts.autoIndexPhotos && (job.status === 'completed' || job.status === 'completed_with_errors') && (job.copiedCount ?? 1) > 0) {
          await autoIndexOrganizedPhotos(db, bridge, plan.targetRoot, onPostScan).catch(() => {});
        }
        return job;
      } finally {
        activeAbort = null;
      }
    }
  );

  ipcMain.handle(
    'organize:plan-device-import',
    async (
      _ev,
      opts: {
        sourceKind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
        deviceId: string;
        sourcePath?: string;
        targetRoot: string;
        template: OrganizeTemplate;
        includeDownloadsAndDocs: boolean;
        separateScreenshots: boolean;
        skipDuplicates: boolean;
      }
    ): Promise<OrganizePlanPreview> => {
      const staged = await buildDeviceImportPlan(bridge, opts);
      devicePlans.clear();
      devicePlans.set(staged.plan.planId, { staged, skipDuplicates: opts.skipDuplicates });
      return toPreview(staged.plan);
    }
  );

  ipcMain.handle(
    'organize:execute-device-import',
    async (
      _ev,
      opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }
    ): Promise<OrganizeJobRecord> => {
      const entry = devicePlans.get(opts.planId);
      if (!entry) throw new Error('Device scan plan expired. Scan & Preview again.');
      if (activeAbort) throw new Error('Another organize/import job is already in progress');

      activeAbort = new AbortController();
      try {
        const job = await executeDeviceImportPlan(db, appSupportDir, bridge, entry.staged, {
          sourceLabel: opts.sourceLabel,
          skipDuplicates: entry.skipDuplicates,
          onProgress: notifyProgress,
          signal: activeAbort.signal,
        });
        devicePlans.delete(opts.planId);
        if (opts.autoIndexPhotos && (job.status === 'completed' || job.status === 'completed_with_errors') && (job.copiedCount ?? 1) > 0) {
          await autoIndexOrganizedPhotos(db, bridge, entry.staged.plan.targetRoot, onPostScan).catch(() => {});
        }
        return job;
      } finally {
        activeAbort = null;
      }
    }
  );

  ipcMain.handle('organize:pick-copy-items', async (): Promise<{ paths: string[]; totalBytes: number; fileCount: number } | null> => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      title: 'Select Photos, Videos, or Folders to Copy to Drive',
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const { entries, totalBytes } = collectDirectCopyFiles(res.filePaths, null);
    return { paths: res.filePaths, totalBytes, fileCount: entries.length };
  });

  ipcMain.handle('organize:measure-copy-items', (_ev, paths: string[]): { paths: string[]; totalBytes: number; fileCount: number } => {
    const { entries, totalBytes } = collectDirectCopyFiles(paths, null);
    return { paths, totalBytes, fileCount: entries.length };
  });

  ipcMain.handle(
    'organize:copy-items-to-drive',
    async (
      _ev,
      opts: { sourcePaths: string[]; targetDir: string; targetLabel?: string }
    ): Promise<OrganizeJobRecord> => {
      if (activeAbort) throw new Error('Another organize/import job is already in progress');
      const targetRoot = path.resolve(opts.targetDir);
      if (!fs.existsSync(targetRoot)) {
        fs.mkdirSync(targetRoot, { recursive: true });
      }
      if (!canWriteDirectorySync(targetRoot)) {
        throw new Error(`This drive is Read-Only (${targetRoot}). Remount it Read-Write via Mounty or pick another drive.`);
      }

      const { entries, totalBytes } = collectDirectCopyFiles(opts.sourcePaths, targetRoot);
      if (entries.length === 0) {
        throw new Error('No files found in the selected items.');
      }

      const volInfo = await bridge.resolveVolume(targetRoot).catch(() => null);
      if (volInfo && typeof volInfo.freeBytes === 'number' && totalBytes > volInfo.freeBytes) {
        const needGb = (totalBytes / 1024 ** 3).toFixed(2);
        const freeGb = (volInfo.freeBytes / 1024 ** 3).toFixed(2);
        throw new Error(`Not enough free space on ${volInfo.displayName}: needs ${needGb} GB, only ${freeGb} GB available.`);
      }

      const byCategory = { photo: 0, video: 0, screenshot: 0, document: 0, download: 0 };
      for (const e of entries) byCategory[e.category] += 1;

      const directPlan: OrganizePlanResult = {
        planId: crypto.randomUUID(),
        sourceDir: opts.sourcePaths[0] ?? 'Selected Files',
        targetRoot,
        mode: 'copy',
        template: 'yyyy_mmm_yyyy',
        sourceWritable: true,
        targetWritable: true,
        readOnlyReason: null,
        entries,
        summary: {
          totalScanned: entries.length,
          actionableCount: entries.length,
          actionableBytes: totalBytes,
          skippedDuplicateCount: 0,
          collisionRenamedCount: entries.filter((e) => e.renamedFromCollision).length,
          pairedGroupCount: 0,
          byCategory,
          previewBuckets: [],
        },
      };

      activeAbort = new AbortController();
      try {
        const job = await executeOrganizePlan(db, appSupportDir, directPlan, {
          sourceLabel:
            opts.targetLabel ??
            (opts.sourcePaths.length === 1 ? path.basename(opts.sourcePaths[0]) : `${opts.sourcePaths.length} selected items`),
          kind: 'drive_arrange',
          onProgress: notifyProgress,
          signal: activeAbort.signal,
        });
        notifyDrivesUpdated();
        return job;
      } finally {
        activeAbort = null;
      }
    }
  );

  ipcMain.handle('organize:cancel-job', (): void => {
    activeAbort?.abort();
  });

  ipcMain.handle('organize:list-jobs', (): OrganizeJobRecord[] => {
    return listOrganizeJobs(db);
  });

  ipcMain.handle('organize:undo-job', (_ev, jobId: string): Promise<{ restoredCount: number; skippedMismatch: number }> => {
    return undoOrganizeJob(db, jobId);
  });
}

import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type {
  DeviceDiscoverySnapshot,
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizeMode,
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
import { buildOrganizePlan } from '../organize/organize-planner';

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
        if (opts.autoIndexPhotos && job.status === 'completed') {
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
        if (opts.autoIndexPhotos && job.status === 'completed') {
          await autoIndexOrganizedPhotos(db, bridge, entry.staged.plan.targetRoot, onPostScan).catch(() => {});
        }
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

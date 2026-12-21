import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type Database from 'better-sqlite3';
import type {
  ConnectedDeviceRecord,
  DeviceDiscoverySnapshot,
  DeviceMediaRecord,
  OrganizeCopiedFileEntry,
  OrganizeFailedFileEntry,
  OrganizeItemCategory,
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizePlanResult,
  OrganizePlanSummary,
  OrganizeTemplate,
  PlatformBridge,
} from '../../shared/platform-bridge';
import {
  attachOrganizeJobDetails,
  atomicTransferFile,
  buildOrganizeProgressPayload,
  executeOrganizePlan,
  saveOrganizeJobRecord,
  type OrganizeManifestItem,
} from './organize-executor';
import {
  buildOrganizePlan,
  canWriteDirectorySync,
  classifySourceFile,
  computeFolderRelPath,
  isValidMediaDate,
  parseDateFromFilename,
  sha256File,
} from './organize-planner';

const execFileAsync = promisify(execFile);

const PHONE_MARKERS = ['DCIM', 'Pictures', 'Movies', 'Download', 'Downloads', 'Documents', 'WhatsApp'];

function hasPhoneDirs(rootPath: string): boolean {
  try {
    if (!fs.existsSync(rootPath)) return false;
    const entries = new Set(fs.readdirSync(rootPath));
    return PHONE_MARKERS.some((m) => entries.has(m));
  } catch {
    return false;
  }
}

export async function probeAdbDevices(): Promise<{
  adbAvailable: boolean;
  devices: ConnectedDeviceRecord[];
  hint: string | null;
}> {
  try {
    const { stdout } = await execFileAsync('adb', ['devices', '-l'], { timeout: 3000, windowsHide: true });
    const devices: ConnectedDeviceRecord[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('List of devices')) continue;
      const parts = trimmed.split(/\s+/);
      const serial = parts[0];
      const state = parts[1];
      if (!serial) continue;
      const modelMatch = trimmed.match(/model:([^\s]+)/);
      const modelName = modelMatch ? modelMatch[1].replace(/_/g, ' ') : `Android (${serial})`;
      const unauthorized = state !== 'device';
      devices.push({
        deviceId: `adb::${serial}`,
        name: modelName,
        kind: 'android_adb',
        transport: 'adb',
        requiresUnlock: unauthorized,
        isRestricted: unauthorized,
        itemCount: null,
        mountPath: null,
        hint: unauthorized ? 'Enable USB Debugging & tap Allow on your Android phone' : null,
      });
    }
    return {
      adbAvailable: true,
      devices,
      hint: devices.length === 0 ? 'Connect Android with USB Debugging or File Transfer/PTP enabled' : null,
    };
  } catch {
    return {
      adbAvailable: false,
      devices: [],
      hint:
        process.platform === 'win32'
          ? 'Optional: install Android Platform Tools (winget install Google.PlatformTools) for direct ADB phone import, or use Windows MTP / mounted SD Card mode.'
          : 'Optional: install Android Platform Tools (brew install android-platform-tools) for direct ADB phone import, or use mounted SD Card / PTP mode.',
    };
  }
}

export async function discoverConnectedDevices(
  bridge: PlatformBridge,
  extraCandidates: Array<{ name: string; mountPath: string }> = []
): Promise<DeviceDiscoverySnapshot> {
  const [iosDevices, adbProbe, volumes] = await Promise.all([
    bridge.listConnectedDevices ? bridge.listConnectedDevices().catch(() => []) : Promise.resolve([]),
    probeAdbDevices(),
    bridge.listVolumes().catch(() => []),
  ]);

  const devices: ConnectedDeviceRecord[] = [...iosDevices, ...adbProbe.devices];
  const seenMount = new Set<string>();

  for (const v of volumes) {
    if (!v.isExternal || !v.mountPath || seenMount.has(v.mountPath)) continue;
    if (!hasPhoneDirs(v.mountPath)) continue;
    seenMount.add(v.mountPath);
    devices.push({
      deviceId: `vol::${v.volumeId}`,
      name: `${v.displayName} (${v.fsType})`,
      kind: 'mounted_volume',
      transport: 'usb-storage',
      requiresUnlock: false,
      isRestricted: v.isReadOnly,
      itemCount: null,
      mountPath: v.mountPath,
      hint: v.isReadOnly ? 'Read-Only source volume (safe to copy from)' : null,
    });
  }

  for (const extra of extraCandidates) {
    const resolved = path.resolve(extra.mountPath);
    if (seenMount.has(resolved) || !hasPhoneDirs(resolved)) continue;
    seenMount.add(resolved);
    devices.push({
      deviceId: `folder::${resolved}`,
      name: extra.name,
      kind: 'mounted_volume',
      transport: 'mounted-folder',
      requiresUnlock: false,
      isRestricted: false,
      itemCount: null,
      mountPath: resolved,
      hint: null,
    });
  }

  return {
    devices,
    adbAvailable: adbProbe.adbAvailable,
    adbHint: adbProbe.hint,
  };
}

export async function scanAdbDeviceMedia(serial: string, separateScreenshots: boolean): Promise<DeviceMediaRecord[]> {
  const roots = '/sdcard/DCIM /sdcard/Pictures /sdcard/Movies /sdcard/Download /sdcard/Documents /sdcard/WhatsApp/Media';
  const { stdout } = await execFileAsync(
    'adb',
    ['-s', serial, 'shell', `for d in ${roots}; do [ -d "$d" ] && find "$d" -type f -exec stat -c "%s|%Y|%n" {} + 2>/dev/null; done`],
    { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }
  );

  const items: DeviceMediaRecord[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    const parts = trimmed.split('|');
    if (parts.length < 3) continue;
    const size = Number(parts[0]) || 0;
    const mtimeSec = Number(parts[1]) || 0;
    const remotePath = parts.slice(2).join('|');
    const filename = path.basename(remotePath);
    if (!filename || filename.startsWith('.')) continue;
    const category = classifySourceFile(remotePath, filename, separateScreenshots);
    if (!category) continue;
    const parsedFromName = parseDateFromFilename(filename);
    const mtimeDate = mtimeSec > 0 ? new Date(mtimeSec * 1000) : null;
    const resolved = parsedFromName ?? (isValidMediaDate(mtimeDate) ? mtimeDate : null);
    items.push({
      itemId: remotePath,
      deviceId: `adb::${serial}`,
      filename,
      relPath: remotePath,
      uti: path.extname(filename).toLowerCase(),
      category,
      byteSize: size,
      creationDateIso: resolved ? resolved.toISOString() : null,
    });
  }
  return items;
}

export interface StagedDevicePlan {
  plan: OrganizePlanResult;
  sourceKind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
  deviceId: string;
  deviceItems: DeviceMediaRecord[];
}

export async function buildDeviceImportPlan(
  bridge: PlatformBridge,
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
): Promise<StagedDevicePlan> {
  if (opts.sourceKind === 'mounted_volume' || opts.sourceKind === 'folder') {
    if (!opts.sourcePath) throw new Error('Missing mounted path for folder/volume import');
    const plan = await buildOrganizePlan({
      sourceDir: opts.sourcePath,
      targetRoot: opts.targetRoot,
      mode: 'copy',
      template: opts.template,
      includeDownloadsAndDocs: opts.includeDownloadsAndDocs,
      separateScreenshots: opts.separateScreenshots,
      skipDuplicates: opts.skipDuplicates,
      bridge,
    });
    return {
      plan,
      sourceKind: opts.sourceKind,
      deviceId: opts.deviceId,
      deviceItems: [],
    };
  }

  let items: DeviceMediaRecord[] = [];
  if (opts.sourceKind === 'ios_usb') {
    items = bridge.scanDeviceMedia ? await bridge.scanDeviceMedia(opts.deviceId) : [];
  } else if (opts.sourceKind === 'android_adb') {
    const serial = opts.deviceId.replace(/^adb::/, '');
    items = await scanAdbDeviceMedia(serial, opts.separateScreenshots);
  }

  const targetRoot = path.resolve(opts.targetRoot);
  const existingSizeMap = new Map<number, Set<string>>();
  const takenRel = new Set<string>();
  if (fs.existsSync(targetRoot)) {
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile()) {
          const st = fs.statSync(full);
          const rel = path.relative(targetRoot, full).split(path.sep).join('/');
          takenRel.add(rel);
          const set = existingSizeMap.get(st.size) ?? new Set<string>();
          set.add(ent.name.toLowerCase());
          existingSizeMap.set(st.size, set);
        }
      }
    };
    walk(targetRoot);
  }

  const byCategory: Record<OrganizeItemCategory, number> = {
    photo: 0,
    video: 0,
    screenshot: 0,
    document: 0,
    download: 0,
  };
  const bucketTotals = new Map<string, { count: number; bytes: number }>();
  const filteredItems: DeviceMediaRecord[] = [];
  const entries: OrganizePlanResult['entries'] = [];
  let actionableCount = 0;
  let actionableBytes = 0;
  let skippedDuplicateCount = 0;
  let collisionRenamedCount = 0;

  for (const item of items) {
    const cat: OrganizeItemCategory =
      !opts.separateScreenshots && item.category === 'screenshot' ? 'photo' : item.category;
    if (!opts.includeDownloadsAndDocs && (cat === 'document' || cat === 'download')) continue;

    byCategory[cat] += 1;
    const d = item.creationDateIso ? new Date(item.creationDateIso) : parseDateFromFilename(item.filename);
    const folderRel = computeFolderRelPath(cat, isValidMediaDate(d) ? d : null, opts.template);
    const exactMatchAlready =
      opts.skipDuplicates && Boolean(existingSizeMap.get(item.byteSize)?.has(item.filename.toLowerCase()));

    if (exactMatchAlready) {
      skippedDuplicateCount += 1;
      entries.push({
        srcPath: item.itemId,
        filename: item.filename,
        byteSize: item.byteSize,
        category: cat,
        resolvedIsoDate: item.creationDateIso,
        targetRelPath: path.posix.join(folderRel, item.filename),
        dstPath: path.resolve(targetRoot, folderRel, item.filename),
        action: 'skip_duplicate',
        renamedFromCollision: false,
        pairedWithSrcPath: null,
      });
      continue;
    }

    let relPath = path.posix.join(folderRel, item.filename);
    let renamed = false;
    if (takenRel.has(relPath)) {
      const ext = path.extname(item.filename);
      const base = path.basename(item.filename, ext);
      for (let i = 1; i < 10_000; i++) {
        const alt = path.posix.join(folderRel, `${base} (${i})${ext}`);
        if (!takenRel.has(alt)) {
          relPath = alt;
          renamed = true;
          break;
        }
      }
    }
    takenRel.add(relPath);
    if (renamed) collisionRenamedCount += 1;

    const dstPath = path.resolve(targetRoot, relPath);
    actionableCount += 1;
    actionableBytes += item.byteSize;
    filteredItems.push({ ...item, category: cat });

    const b = bucketTotals.get(folderRel) ?? { count: 0, bytes: 0 };
    b.count += 1;
    b.bytes += item.byteSize;
    bucketTotals.set(folderRel, b);

    entries.push({
      srcPath: item.itemId,
      filename: item.filename,
      byteSize: item.byteSize,
      category: cat,
      resolvedIsoDate: item.creationDateIso,
      targetRelPath: relPath,
      dstPath,
      action: 'copy',
      renamedFromCollision: renamed,
      pairedWithSrcPath: null,
    });
  }

  const targetWritable = fs.existsSync(targetRoot)
    ? canWriteDirectorySync(targetRoot)
    : canWriteDirectorySync(path.dirname(targetRoot));
  const previewBuckets = Array.from(bucketTotals.entries())
    .map(([folderRelPath, b]) => ({ folderRelPath, count: b.count, bytes: b.bytes }))
    .sort((a, b) => b.count - a.count || a.folderRelPath.localeCompare(b.folderRelPath))
    .slice(0, 60);

  const summary: OrganizePlanSummary = {
    totalScanned: entries.length,
    actionableCount,
    actionableBytes,
    skippedDuplicateCount,
    collisionRenamedCount,
    pairedGroupCount: 0,
    byCategory,
    previewBuckets,
  };

  return {
    plan: {
      planId: crypto.randomUUID(),
      sourceDir: opts.deviceId,
      targetRoot,
      mode: 'copy',
      template: opts.template,
      sourceWritable: false,
      targetWritable,
      readOnlyReason: targetWritable ? null : 'Target directory is read-only',
      entries,
      summary,
    },
    sourceKind: opts.sourceKind,
    deviceId: opts.deviceId,
    deviceItems: filteredItems,
  };
}

export async function executeDeviceImportPlan(
  db: Database.Database,
  appSupportDir: string,
  bridge: PlatformBridge,
  staged: StagedDevicePlan,
  opts: {
    sourceLabel: string;
    skipDuplicates: boolean;
    onProgress?: (p: OrganizeJobProgress) => void;
    signal?: AbortSignal;
  }
): Promise<OrganizeJobRecord> {
  if (staged.sourceKind === 'mounted_volume' || staged.sourceKind === 'folder') {
    return executeOrganizePlan(db, appSupportDir, staged.plan, {
      sourceLabel: opts.sourceLabel,
      kind: 'phone_import',
      onProgress: opts.onProgress,
      signal: opts.signal,
    });
  }

  const { plan } = staged;
  fs.mkdirSync(plan.targetRoot, { recursive: true });
  if (!canWriteDirectorySync(plan.targetRoot)) {
    throw new Error(`Target directory is read-only: ${plan.targetRoot}`);
  }

  const jobId = crypto.randomUUID();
  const stagingDir = path.join(plan.targetRoot, '.fotosk-staging', jobId);
  fs.mkdirSync(stagingDir, { recursive: true });

  const actionable = plan.entries.filter((e) => e.action === 'copy');
  const bytesTotal = actionable.reduce((s, e) => s + e.byteSize, 0);
  const manifestItems: OrganizeManifestItem[] = [];
  const copiedFiles: OrganizeCopiedFileEntry[] = [];
  const failures: OrganizeFailedFileEntry[] = [];
  let skippedCount = plan.summary.skippedDuplicateCount;
  let processed = 0;
  let bytesDone = 0;
  let cancelled = false;

  // Build hash index of existing same-size files at target to catch renamed duplicates too
  const targetSizePaths = new Map<number, string[]>();
  const targetHashes = new Map<string, string>();
  const indexDir = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.fotosk-staging') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) indexDir(full);
      else if (ent.isFile()) {
        const st = fs.statSync(full);
        const list = targetSizePaths.get(st.size) ?? [];
        list.push(full);
        targetSizePaths.set(st.size, list);
      }
    }
  };
  indexDir(plan.targetRoot);

  try {
    for (const entry of actionable) {
      if (opts.signal?.aborted) {
        cancelled = true;
        break;
      }
      opts.onProgress?.(
        buildOrganizeProgressPayload({
          jobId,
          processed,
          total: actionable.length,
          copiedFiles,
          skippedCount,
          failures,
          bytesDone,
          bytesTotal,
          currentFile: entry.filename,
          done: false,
          cancelled: false,
        })
      );

      const stagedName = `${processed}_${entry.filename}`;
      let stagedPath = path.join(stagingDir, stagedName);

      try {
        if (staged.sourceKind === 'ios_usb') {
          if (!bridge.downloadDeviceItem) throw new Error('Native device download is unavailable on this platform');
          const dl = await bridge.downloadDeviceItem({
            deviceId: staged.deviceId,
            itemId: entry.srcPath,
            destDir: stagingDir,
            destFilename: stagedName,
          });
          stagedPath = dl.savedPath;
        } else if (staged.sourceKind === 'android_adb') {
          const serial = staged.deviceId.replace(/^adb::/, '');
          await execFileAsync('adb', ['-s', serial, 'pull', entry.srcPath, stagedPath], { timeout: 120_000, windowsHide: true });
        }

        if (!fs.existsSync(stagedPath)) {
          throw new Error('Device transfer produced no output file');
        }

        const st = fs.statSync(stagedPath);
        const srcHash = await sha256File(stagedPath);
        let exactDup = false;
        if (opts.skipDuplicates) {
          for (const existing of targetSizePaths.get(st.size) ?? []) {
            let h = targetHashes.get(existing);
            if (!h) {
              h = await sha256File(existing);
              targetHashes.set(existing, h);
            }
            if (h === srcHash) {
              exactDup = true;
              break;
            }
          }
        }

        if (exactDup) {
          fs.unlinkSync(stagedPath);
          skippedCount += 1;
        } else {
          await atomicTransferFile(stagedPath, entry.dstPath, 'move');
          manifestItems.push({
            op: 'copy',
            srcPath: entry.srcPath,
            dstPath: entry.dstPath,
            sha256: srcHash,
            bytes: st.size,
          });
          copiedFiles.push({
            filename: entry.filename,
            srcPath: entry.srcPath,
            dstPath: entry.dstPath,
            bytes: st.size,
            sha256: srcHash,
          });
          const list = targetSizePaths.get(st.size) ?? [];
          list.push(entry.dstPath);
          targetSizePaths.set(st.size, list);
          targetHashes.set(entry.dstPath, srcHash);
        }

        bytesDone += st.size;
      } catch (err) {
        if (fs.existsSync(stagedPath)) {
          try {
            fs.unlinkSync(stagedPath);
          } catch {
            // Ignore cleanup of partial file
          }
        }
        failures.push({
          filename: entry.filename,
          srcPath: entry.srcPath,
          dstPath: entry.dstPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      processed += 1;
    }
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    try {
      const parentStaging = path.join(plan.targetRoot, '.fotosk-staging');
      if (fs.existsSync(parentStaging) && fs.readdirSync(parentStaging).length === 0) {
        fs.rmdirSync(parentStaging);
      }
    } catch {
      // Ignore cleanup
    }
  }

  const dbStatus: 'completed' | 'cancelled' | 'failed' = cancelled
    ? 'cancelled'
    : failures.length > 0 && manifestItems.length === 0
      ? 'failed'
      : 'completed';
  const baseRecord = saveOrganizeJobRecord(db, appSupportDir, {
    jobId,
    kind: 'phone_import',
    mode: 'copy',
    sourceLabel: opts.sourceLabel,
    targetRoot: plan.targetRoot,
    status: dbStatus,
    summary: plan.summary,
    items: manifestItems,
  });
  const record = attachOrganizeJobDetails(baseRecord, copiedFiles, failures, skippedCount);

  opts.onProgress?.(
    buildOrganizeProgressPayload({
      jobId,
      processed,
      total: actionable.length,
      copiedFiles,
      skippedCount,
      failures,
      bytesDone,
      bytesTotal,
      currentFile: '',
      done: true,
      cancelled,
    })
  );

  return record;
}

export async function planAndExecuteFolderImport(
  db: Database.Database,
  appSupportDir: string,
  bridge: PlatformBridge,
  opts: {
    sourceDir: string;
    sourceLabel: string;
    targetRoot: string;
    template: OrganizeTemplate;
    includeDownloadsAndDocs: boolean;
    separateScreenshots: boolean;
    skipDuplicates: boolean;
  }
): Promise<OrganizeJobRecord> {
  const staged = await buildDeviceImportPlan(bridge, {
    sourceKind: 'folder',
    deviceId: `folder::${opts.sourceDir}`,
    sourcePath: opts.sourceDir,
    targetRoot: opts.targetRoot,
    template: opts.template,
    includeDownloadsAndDocs: opts.includeDownloadsAndDocs,
    separateScreenshots: opts.separateScreenshots,
    skipDuplicates: opts.skipDuplicates,
  });
  return executeDeviceImportPlan(db, appSupportDir, bridge, staged, {
    sourceLabel: opts.sourceLabel,
    skipDuplicates: opts.skipDuplicates,
  });
}

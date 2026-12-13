import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type Database from 'better-sqlite3';

const execFileAsync = promisify(execFile);

export interface ExportResult {
  destDir: string;
  exportedCount: number;
  apfsClonedCount: number;
  copiedCount: number;
  skippedOfflineCount: number;
  exportedPaths: string[];
}

interface ExportSourceRow {
  media_id: string;
  filename: string;
  relative_path: string;
  last_mount_path: string | null;
  is_online: number;
  fs_type: string;
}

function uniqueDestPath(destDir: string, filename: string, usedNames: Set<string>): string {
  const ext = path.extname(filename);
  const stem = path.basename(filename, ext);
  let candidate = filename;
  let counter = 1;
  while (usedNames.has(candidate.toLowerCase()) || fs.existsSync(path.join(destDir, candidate))) {
    candidate = `${stem} (${counter})${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return path.join(destDir, candidate);
}

function resolveRealPath(targetPath: string): string {
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(targetPath)
    : fs.realpathSync(targetPath);
}

function isSameFilePath(srcPath: string, dstPath: string, srcStat: fs.Stats): boolean {
  if (path.resolve(srcPath) === path.resolve(dstPath)) {
    return true;
  }
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const sameNormalizedPath = (a: string, b: string): boolean =>
    caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;

  let srcReal: string;
  try {
    srcReal = resolveRealPath(srcPath);
  } catch {
    srcReal = path.resolve(srcPath);
  }
  if (fs.existsSync(dstPath)) {
    try {
      const dstReal = resolveRealPath(dstPath);
      if (srcReal === dstReal) return true;
    } catch {
      // Ignore realpath failure and check stat/parent below
    }
    try {
      const dstStat = fs.statSync(dstPath);
      if (srcStat.dev === dstStat.dev && srcStat.ino === dstStat.ino) {
        return true;
      }
    } catch {
      // Ignore stat failure
    }
  } else {
    const dstDir = path.dirname(dstPath);
    if (fs.existsSync(dstDir)) {
      try {
        const srcParentReal = resolveRealPath(path.dirname(srcPath));
        const dstParentReal = resolveRealPath(dstDir);
        const srcCandidate = path.join(srcParentReal, path.basename(srcPath));
        const dstCandidate = path.join(dstParentReal, path.basename(dstPath));
        if (sameNormalizedPath(srcCandidate, dstCandidate) || sameNormalizedPath(srcReal, dstCandidate)) {
          return true;
        }
      } catch {
        // Ignore realpath failure
      }
    }
  }
  return false;
}

export async function copySingleMediaFile(
  srcPath: string,
  dstPath: string,
  srcFsType: string,
  options: { forceCopy?: boolean; overwrite?: boolean } = {}
): Promise<{ method: 'apfs_clone' | 'copy' }> {
  if (path.resolve(srcPath) === path.resolve(dstPath)) {
    throw new Error('Destination path cannot be the same as source file.');
  }
  const srcStat = fs.statSync(srcPath);
  if (isSameFilePath(srcPath, dstPath, srcStat)) {
    throw new Error('Destination path refers to the same underlying file as the source.');
  }

  const destDir = path.dirname(dstPath);
  fs.mkdirSync(destDir, { recursive: true });
  const destStat = fs.statSync(destDir);

  if (options.overwrite) {
    let hasDestEntry = false;
    try {
      fs.lstatSync(dstPath);
      hasDestEntry = true;
    } catch {
      hasDestEntry = false;
    }
    if (hasDestEntry) {
      fs.unlinkSync(dstPath);
    }
  }

  const sameApfsVolume =
    process.platform === 'darwin' &&
    !options.forceCopy &&
    srcFsType.toLowerCase() === 'apfs' &&
    srcStat.dev === destStat.dev;

  if (sameApfsVolume) {
    try {
      await execFileAsync('/bin/cp', ['-c', '-p', srcPath, dstPath]);
      return { method: 'apfs_clone' };
    } catch {
      // Fall through to standard copy if APFS clone not permitted across firmlinks/snapshots
    }
  }

  await fs.promises.copyFile(srcPath, dstPath);
  try {
    await fs.promises.utimes(dstPath, srcStat.atime, srcStat.mtime);
  } catch {
    // Non-fatal metadata preservation fallback
  }
  return { method: 'copy' };
}

/**
 * Optional user-triggered folder exporter reusing claude-photo-sorter's cp -c -p APFS
 * zero-byte clone strategy on matching APFS volumes, falling back cleanly cross-volume.
 * Never mutates or moves originals.
 */
export async function exportMediaToFolder(
  db: Database.Database,
  mediaIds: string[],
  destDir: string,
  options: { forceCopy?: boolean } = {}
): Promise<ExportResult> {
  if (mediaIds.length === 0) {
    return { destDir, exportedCount: 0, apfsClonedCount: 0, copiedCount: 0, skippedOfflineCount: 0, exportedPaths: [] };
  }

  fs.mkdirSync(destDir, { recursive: true });
  const placeholders = mediaIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT m.media_id, m.filename, m.relative_path, v.last_mount_path, v.is_online, v.fs_type
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       WHERE m.media_id IN (${placeholders}) AND m.is_trashed = 0`
    )
    .all(...mediaIds) as ExportSourceRow[];

  const usedNames = new Set<string>();
  let exportedCount = 0;
  let apfsClonedCount = 0;
  let copiedCount = 0;
  let skippedOfflineCount = 0;
  const exportedPaths: string[] = [];

  for (const row of rows) {
    if (!row.is_online || !row.last_mount_path) {
      skippedOfflineCount++;
      continue;
    }

    const srcPath =
      row.last_mount_path === '/'
        ? `/${row.relative_path}`
        : path.join(row.last_mount_path, row.relative_path);

    if (!fs.existsSync(srcPath)) {
      skippedOfflineCount++;
      continue;
    }

    const dstPath = uniqueDestPath(destDir, row.filename, usedNames);
    const copyRes = await copySingleMediaFile(srcPath, dstPath, row.fs_type, { forceCopy: options.forceCopy });
    if (copyRes.method === 'apfs_clone') {
      apfsClonedCount++;
    } else {
      copiedCount++;
    }
    exportedCount++;
    exportedPaths.push(dstPath);
  }

  return { destDir, exportedCount, apfsClonedCount, copiedCount, skippedOfflineCount, exportedPaths };
}

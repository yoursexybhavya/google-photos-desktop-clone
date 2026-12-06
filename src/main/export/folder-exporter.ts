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
  const destStat = fs.statSync(destDir);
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

    const srcStat = fs.statSync(srcPath);
    const dstPath = uniqueDestPath(destDir, row.filename, usedNames);
    const sameApfsVolume =
      process.platform === 'darwin' &&
      !options.forceCopy &&
      row.fs_type.toLowerCase() === 'apfs' &&
      srcStat.dev === destStat.dev;

    if (sameApfsVolume) {
      try {
        await execFileAsync('/bin/cp', ['-c', '-p', srcPath, dstPath]);
        apfsClonedCount++;
        exportedCount++;
        exportedPaths.push(dstPath);
        continue;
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
    copiedCount++;
    exportedCount++;
    exportedPaths.push(dstPath);
  }

  return { destDir, exportedCount, apfsClonedCount, copiedCount, skippedOfflineCount, exportedPaths };
}

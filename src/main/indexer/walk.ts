import fs from 'node:fs';
import path from 'node:path';
import { getRustNative } from '../rust-native';

export interface WalkedFile {
  fullPath: string;
  relativePath: string;
  filename: string;
  extension: string;
  sizeBytes: number;
  fsMtimeNs: number;
  fsBirthtimeNs: number | null;
}

export const SUPPORTED_EXTENSIONS = new Set<string>([
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.heif',
  '.dng', '.cr2', '.nef', '.arw', '.raf', '.orf', '.rw2',
  '.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.3gp',
]);

const IGNORED_DIRS = new Set<string>([
  '.Spotlight-V100', '.Trashes', '.fseventsd', '.TemporaryItems', '$RECYCLE.BIN', 'System Volume Information',
  '_Exact Duplicates Archive', 'found.000', 'node_modules', '.git', '__MACOSX',
]);

const IGNORED_FILES = new Set<string>([
  '.DS_Store', 'Thumbs.db', '_iphone_manifest.json', '_recovery_manifest.json',
]);

function normalizeRelative(volumeMountPath: string, targetPath: string): string {
  const rel = path.relative(volumeMountPath, targetPath);
  return rel.split(path.sep).join('/');
}

/**
 * Recursively walks watchRootPath asynchronously in-place (read-only), yielding cleanly to the
 * Electron main event loop and batching stat calls so 40k+ file NTFS volumes never block UI IPC.
 */
export async function walkWatchRootAsync(watchRootPath: string, volumeMountPath: string): Promise<WalkedFile[]> {
  const rust = getRustNative();
  if (rust) {
    const absRoot = path.resolve(watchRootPath);
    const absMount = path.resolve(volumeMountPath);
    return rust.walkWatchRootFast(absRoot, absMount).map((e) => ({
      fullPath: e.fullPath,
      relativePath: e.relPath,
      filename: e.filename,
      extension: e.ext,
      sizeBytes: e.sizeBytes,
      fsMtimeNs: e.mtimeNs,
      fsBirthtimeNs: e.birthtimeNs > 0 ? e.birthtimeNs : null,
    }));
  }
  const results: WalkedFile[] = [];
  const stack: string[] = [path.resolve(watchRootPath)];
  const normMount = path.resolve(volumeMountPath);
  const pendingStats: Array<{ fullPath: string; name: string; ext: string }> = [];

  const flushStats = async () => {
    if (pendingStats.length === 0) return;
    const batch = pendingStats.splice(0, pendingStats.length);
    const settled = await Promise.all(
      batch.map(async (item) => {
        try {
          const stat = await fs.promises.stat(item.fullPath, { bigint: true });
          return {
            fullPath: item.fullPath,
            relativePath: normalizeRelative(normMount, item.fullPath),
            filename: item.name,
            extension: item.ext,
            sizeBytes: Number(stat.size),
            fsMtimeNs: Number(stat.mtimeNs),
            fsBirthtimeNs: stat.birthtimeNs > 0n ? Number(stat.birthtimeNs) : null,
          } satisfies WalkedFile;
        } catch {
          return null;
        }
      })
    );
    for (const r of settled) {
      if (r) results.push(r);
    }
  };

  let dirsProcessed = 0;
  while (stack.length > 0) {
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith('._') || IGNORED_FILES.has(name)) continue;

      const fullPath = path.join(currentDir, name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(name) && !name.startsWith('.')) {
          stack.push(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(name).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) continue;

      pendingStats.push({ fullPath, name, ext });
      if (pendingStats.length >= 64) {
        await flushStats();
      }
    }

    dirsProcessed++;
    if (dirsProcessed % 16 === 0) {
      await new Promise<void>((r) => setImmediate(r));
    }
  }

  await flushStats();
  return results;
}

/**
 * Synchronous variant preserved for existing standalone indexer unit tests.
 */
export function walkWatchRoot(watchRootPath: string, volumeMountPath: string): WalkedFile[] {
  const rust = getRustNative();
  if (rust) {
    const absRoot = path.resolve(watchRootPath);
    const absMount = path.resolve(volumeMountPath);
    return rust.walkWatchRootFast(absRoot, absMount).map((e) => ({
      fullPath: e.fullPath,
      relativePath: e.relPath,
      filename: e.filename,
      extension: e.ext,
      sizeBytes: e.sizeBytes,
      fsMtimeNs: e.mtimeNs,
      fsBirthtimeNs: e.birthtimeNs > 0 ? e.birthtimeNs : null,
    }));
  }
  const results: WalkedFile[] = [];
  const stack: string[] = [path.resolve(watchRootPath)];
  const normMount = path.resolve(volumeMountPath);

  while (stack.length > 0) {
    const currentDir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith('._') || IGNORED_FILES.has(name)) continue;

      const fullPath = path.join(currentDir, name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(name) && !name.startsWith('.')) {
          stack.push(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(name).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) continue;

      try {
        const stat = fs.statSync(fullPath, { bigint: true });
        results.push({
          fullPath,
          relativePath: normalizeRelative(normMount, fullPath),
          filename: name,
          extension: ext,
          sizeBytes: Number(stat.size),
          fsMtimeNs: Number(stat.mtimeNs),
          fsBirthtimeNs: stat.birthtimeNs > 0n ? Number(stat.birthtimeNs) : null,
        });
      } catch {
        // Ignore unreadable transient entries cleanly
      }
    }
  }

  return results;
}

import fs from 'node:fs';
import path from 'node:path';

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
]);

const IGNORED_FILES = new Set<string>([
  '.DS_Store', 'Thumbs.db', '_iphone_manifest.json', '_recovery_manifest.json',
]);

function normalizeRelative(volumeMountPath: string, targetPath: string): string {
  const rel = path.relative(volumeMountPath, targetPath);
  return rel.split(path.sep).join('/');
}

/**
 * Recursively walks watchRootPath in-place (read-only), skipping AppleDouble ._* files,
 * OS metadata directories, and non-media JSON/manifest artifacts.
 */
export function walkWatchRoot(watchRootPath: string, volumeMountPath: string): WalkedFile[] {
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

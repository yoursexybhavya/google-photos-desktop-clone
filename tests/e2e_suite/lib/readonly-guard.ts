import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FileEntrySnapshot {
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface DirSnapshot {
  path: string;
  exists: boolean;
  dirMtimeMs: number | null;
  fileCount: number;
  files: FileEntrySnapshot[];
}

export interface SourceBaseline {
  capturedAt: string;
  dirs: DirSnapshot[];
}

export function getDefaultSourceFolders(): string[] {
  return [
    path.join(os.homedir(), 'Pictures', 'iPhone Photos'),
    '/Volumes/Photos/Google Photos Organized',
  ];
}

export function captureDirSnapshot(rootDir: string): DirSnapshot {
  if (!fs.existsSync(rootDir)) {
    return {
      path: rootDir,
      exists: false,
      dirMtimeMs: null,
      fileCount: 0,
      files: [],
    };
  }

  const rootStat = fs.lstatSync(rootDir);
  const files: FileEntrySnapshot[] = [];
  const stack: string[] = [rootDir];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const st = fs.lstatSync(fullPath);
        files.push({
          rel: path.relative(rootDir, fullPath),
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
        });
      }
    }
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel));

  return {
    path: rootDir,
    exists: true,
    dirMtimeMs: Math.round(rootStat.mtimeMs),
    fileCount: files.length,
    files,
  };
}

export function captureSourceBaseline(extraDirs: string[] = []): SourceBaseline {
  const targets = Array.from(new Set([...getDefaultSourceFolders(), ...extraDirs]));
  return {
    capturedAt: new Date().toISOString(),
    dirs: targets.map((dir) => captureDirSnapshot(dir)),
  };
}

export function verifySourceFoldersUnchanged(baseline: SourceBaseline): void {
  const violations: string[] = [];

  for (const before of baseline.dirs) {
    const after = captureDirSnapshot(before.path);

    if (before.exists !== after.exists) {
      violations.push(
        `[${before.path}] existence changed: before=${before.exists}, after=${after.exists}`
      );
      continue;
    }

    if (!before.exists) continue;

    if (before.dirMtimeMs !== after.dirMtimeMs) {
      violations.push(
        `[${before.path}] root directory mtimeMs changed: before=${before.dirMtimeMs}, after=${after.dirMtimeMs}`
      );
    }

    if (before.fileCount !== after.fileCount) {
      violations.push(
        `[${before.path}] fileCount changed: before=${before.fileCount}, after=${after.fileCount}`
      );
    }

    const beforeMap = new Map(before.files.map((f) => [f.rel, f]));
    const afterMap = new Map(after.files.map((f) => [f.rel, f]));
    const dirDiffs: string[] = [];

    for (const [rel, fBefore] of beforeMap) {
      const fAfter = afterMap.get(rel);
      if (!fAfter) {
        dirDiffs.push(`removed: ${rel}`);
      } else {
        if (fBefore.size !== fAfter.size) {
          dirDiffs.push(`size changed: ${rel} (${fBefore.size} -> ${fAfter.size})`);
        }
        if (fBefore.mtimeMs !== fAfter.mtimeMs) {
          dirDiffs.push(`mtimeMs changed: ${rel} (${fBefore.mtimeMs} -> ${fAfter.mtimeMs})`);
        }
      }
      if (dirDiffs.length >= 20) break;
    }

    if (dirDiffs.length < 20) {
      for (const rel of afterMap.keys()) {
        if (!beforeMap.has(rel)) {
          dirDiffs.push(`added: ${rel}`);
          if (dirDiffs.length >= 20) break;
        }
      }
    }

    if (dirDiffs.length > 0) {
      violations.push(`[${before.path}] file mutations detected:\n  - ${dirDiffs.join('\n  - ')}`);
    }
  }

  if (violations.length > 0) {
    throw new Error(`Read-only source folder guard FAILED:\n${violations.join('\n')}`);
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  OrganizeItemCategory,
  OrganizeMode,
  OrganizePlanEntry,
  OrganizePlanResult,
  OrganizePlanSummary,
  OrganizeTemplate,
  OrganizeTreePreviewBucket,
  PlatformBridge,
} from '../../shared/platform-bridge';

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const PHOTO_EXTS = new Set([
  '.jpg', '.jpeg', '.heic', '.heif', '.png', '.dng', '.raw', '.cr2', '.nef',
  '.arw', '.orf', '.rw2', '.webp', '.gif', '.tif', '.tiff', '.bmp',
]);
const VIDEO_EXTS = new Set(['.mov', '.mp4', '.m4v', '.3gp', '.avi', '.mkv', '.mts', '.webm']);
const DOC_EXTS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv',
  '.rtf', '.pages', '.numbers', '.key', '.md', '.json', '.xml',
]);
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.Spotlight-V100', '.Trashes', '.fseventsd', '.TemporaryItems', '.fotosk-staging']);

export function isIgnoredName(name: string): boolean {
  return IGNORED_NAMES.has(name) || name.startsWith('._') || name.endsWith('.fotosk.tmp');
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => h.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

export function canWriteDirectorySync(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    const probe = path.join(dirPath, `.fotosk_write_probe_${process.pid}_${Date.now()}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function isValidMediaDate(d: Date | null | undefined): d is Date {
  if (!d || Number.isNaN(d.getTime())) return false;
  const yr = d.getFullYear();
  return yr >= 1985 && yr <= 2100;
}

export function parseRawDateString(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const exifMatch = trimmed.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (exifMatch) {
    const d = new Date(
      `${exifMatch[1]}-${exifMatch[2]}-${exifMatch[3]}T${exifMatch[4]}:${exifMatch[5]}:${exifMatch[6]}`
    );
    return isValidMediaDate(d) ? d : null;
  }
  const iso = new Date(trimmed);
  return isValidMediaDate(iso) ? iso : null;
}

export function parseDateFromFilename(filename: string): Date | null {
  const m = filename.match(/(?:^|\D)(20\d{2}|199\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:\D|$)/);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00`);
  return isValidMediaDate(d) ? d : null;
}

export function classifySourceFile(relPath: string, filename: string, separateScreenshots: boolean): OrganizeItemCategory | null {
  const ext = path.extname(filename).toLowerCase();
  const normRel = relPath.toLowerCase();
  const isScreenshotName = /(?:screenshot|screen\s*shot|screen_shot|screenrecording)/i.test(filename) || normRel.includes('/screenshots/');

  if (PHOTO_EXTS.has(ext)) {
    if (separateScreenshots && isScreenshotName) return 'screenshot';
    return 'photo';
  }
  if (VIDEO_EXTS.has(ext)) {
    return 'video';
  }
  if (DOC_EXTS.has(ext) || normRel.includes('/documents/')) {
    return 'document';
  }
  if (ext.length > 0) {
    return 'download';
  }
  return null;
}

function formatMediaDateSubdir(date: Date | null, template: OrganizeTemplate): string {
  if (!isValidMediaDate(date)) return 'Undated';
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  if (template === 'yyyy_mm') return path.posix.join(y, m);
  if (template === 'yyyy_mm_dd') return path.posix.join(y, `${y}-${m}-${day}`);
  return path.posix.join(y, `${MONTH_ABBR[date.getMonth()]} - ${y}`);
}

export function computeFolderRelPath(
  category: OrganizeItemCategory,
  resolvedDate: Date | null,
  template: OrganizeTemplate
): string {
  const dateSub = formatMediaDateSubdir(resolvedDate, template);
  if (category === 'photo' || category === 'video') {
    return path.posix.join('Google Photos Organized', dateSub);
  }
  if (category === 'screenshot') {
    return path.posix.join('Phone Documents & Downloads', 'Screenshots', dateSub);
  }
  const yearDir = isValidMediaDate(resolvedDate) ? String(resolvedDate.getFullYear()) : 'Undated';
  if (category === 'document') {
    return path.posix.join('Phone Documents & Downloads', 'Documents', yearDir);
  }
  return path.posix.join('Phone Documents & Downloads', 'Downloads', yearDir);
}

function normalizedPairKey(dirPath: string, filename: string): string {
  const stem = path.basename(filename, path.extname(filename));
  const canonicalStem = stem.replace(/^IMG_E(\d+)/i, 'IMG_$1').toLowerCase();
  return `${dirPath}::${canonicalStem}`;
}

function walkFilesRecursive(rootDir: string): Array<{ fullPath: string; relPath: string; size: number; mtime: Date }> {
  const out: Array<{ fullPath: string; relPath: string; size: number; mtime: Date }> = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (isIgnoredName(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          out.push({
            fullPath: full,
            relPath: path.relative(rootDir, full).split(path.sep).join('/'),
            size: st.size,
            mtime: st.mtime,
          });
        } catch {
          // Skip unreadable entry
        }
      }
    }
  };
  walk(rootDir);
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function buildCollisionSafeRelPath(folderRel: string, filename: string, takenRelPaths: Set<string>): { relPath: string; renamed: boolean } {
  const candidate = path.posix.join(folderRel, filename);
  if (!takenRelPaths.has(candidate)) {
    takenRelPaths.add(candidate);
    return { relPath: candidate, renamed: false };
  }
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  for (let i = 1; i < 10_000; i++) {
    const altName = `${base} (${i})${ext}`;
    const altRel = path.posix.join(folderRel, altName);
    if (!takenRelPaths.has(altRel)) {
      takenRelPaths.add(altRel);
      return { relPath: altRel, renamed: true };
    }
  }
  const fallbackRel = path.posix.join(folderRel, `${base} (${Date.now()})${ext}`);
  takenRelPaths.add(fallbackRel);
  return { relPath: fallbackRel, renamed: true };
}

export interface BuildOrganizePlanOptions {
  sourceDir: string;
  targetRoot: string;
  mode: OrganizeMode;
  template: OrganizeTemplate;
  includeDownloadsAndDocs: boolean;
  separateScreenshots: boolean;
  skipDuplicates: boolean;
  bridge?: PlatformBridge;
  readDateFn?: (filePath: string) => Promise<Date | null>;
}

export async function buildOrganizePlan(opts: BuildOrganizePlanOptions): Promise<OrganizePlanResult> {
  const sourceDir = path.resolve(opts.sourceDir);
  const targetRoot = path.resolve(opts.targetRoot);
  const rawFiles = walkFilesRecursive(sourceDir);

  // Build destination dedupe index by file size and occupied relative paths
  const targetFiles = walkFilesRecursive(targetRoot);
  const targetBySize = new Map<number, string[]>();
  const targetHashCache = new Map<string, string>();
  const takenRelPaths = new Set<string>();
  for (const tf of targetFiles) {
    takenRelPaths.add(tf.relPath);
    const arr = targetBySize.get(tf.size);
    if (arr) arr.push(tf.fullPath);
    else targetBySize.set(tf.size, [tf.fullPath]);
  }

  interface StagedScanItem {
    fullPath: string;
    relPath: string;
    filename: string;
    size: number;
    category: OrganizeItemCategory;
    resolvedDate: Date | null;
    pairKey: string;
    pairedWithSrcPath: string | null;
  }

  const metaByPath = new Map<string, { rawDates: { dateTimeOriginal?: string; dateTimeDigitized?: string; quicktimeCreationDate?: string; modifyDate?: string } }>();
  if (opts.bridge && !opts.readDateFn) {
    const mediaPaths = rawFiles
      .filter((f) => {
        const cat = classifySourceFile(f.relPath, path.basename(f.fullPath), opts.separateScreenshots);
        return cat === 'photo' || cat === 'video' || cat === 'screenshot';
      })
      .map((f) => f.fullPath);
    for (let i = 0; i < mediaPaths.length; i += 32) {
      const chunk = mediaPaths.slice(i, i + 32);
      try {
        const extracted = await opts.bridge.extractMetadataBatch(chunk);
        for (const item of extracted) {
          metaByPath.set(item.path, item);
        }
      } catch {
        // Fallback to filename / valid mtime per file
      }
    }
  }

  const staged: StagedScanItem[] = [];
  for (const f of rawFiles) {
    const filename = path.basename(f.fullPath);
    const category = classifySourceFile(f.relPath, filename, opts.separateScreenshots);
    if (!category) continue;
    if (!opts.includeDownloadsAndDocs && (category === 'document' || category === 'download')) continue;

    let resolved: Date | null = null;
    if (opts.readDateFn) {
      const d = await opts.readDateFn(f.fullPath);
      if (isValidMediaDate(d)) resolved = d;
    } else {
      const meta = metaByPath.get(f.fullPath);
      if (meta) {
        resolved =
          parseRawDateString(meta.rawDates.dateTimeOriginal) ??
          parseRawDateString(meta.rawDates.dateTimeDigitized) ??
          parseRawDateString(meta.rawDates.quicktimeCreationDate) ??
          parseRawDateString(meta.rawDates.modifyDate);
      }
      if (!resolved) {
        resolved = parseDateFromFilename(filename) ?? (isValidMediaDate(f.mtime) ? f.mtime : null);
      }
    }

    staged.push({
      fullPath: f.fullPath,
      relPath: f.relPath,
      filename,
      size: f.size,
      category,
      resolvedDate: resolved,
      pairKey: normalizedPairKey(path.dirname(f.fullPath), filename),
      pairedWithSrcPath: null,
    });
  }

  // Pair companion Live Photos (.HEIC + .MOV/.MP4) and edited siblings (IMG_E*)
  const pairGroups = new Map<string, StagedScanItem[]>();
  for (const item of staged) {
    if (item.category !== 'photo' && item.category !== 'video') continue;
    const arr = pairGroups.get(item.pairKey);
    if (arr) arr.push(item);
    else pairGroups.set(item.pairKey, [item]);
  }
  let pairedGroupCount = 0;
  for (const grp of pairGroups.values()) {
    if (grp.length < 2) continue;
    pairedGroupCount += 1;
    const primary =
      grp.find((g) => g.category === 'photo' && !/^IMG_E/i.test(g.filename) && g.resolvedDate) ??
      grp.find((g) => g.category === 'photo' && g.resolvedDate) ??
      grp.find((g) => g.resolvedDate);
    if (primary) {
      for (const member of grp) {
        if (member.fullPath !== primary.fullPath) {
          member.resolvedDate = primary.resolvedDate;
          member.pairedWithSrcPath = primary.fullPath;
        }
      }
    }
  }

  const getTargetHash = async (p: string): Promise<string> => {
    const cached = targetHashCache.get(p);
    if (cached) return cached;
    const digest = await sha256File(p);
    targetHashCache.set(p, digest);
    return digest;
  };

  const entries: OrganizePlanEntry[] = [];
  const bucketTotals = new Map<string, { count: number; bytes: number }>();
  const byCategory: Record<OrganizeItemCategory, number> = {
    photo: 0,
    video: 0,
    screenshot: 0,
    document: 0,
    download: 0,
  };
  let actionableCount = 0;
  let actionableBytes = 0;
  let skippedDuplicateCount = 0;
  let collisionRenamedCount = 0;

  for (const item of staged) {
    byCategory[item.category] += 1;
    const folderRel = computeFolderRelPath(item.category, item.resolvedDate, opts.template);
    const idealDst = path.resolve(targetRoot, folderRel, item.filename);

    // If source file is already in its exact organized target path
    if (item.fullPath === idealDst) {
      skippedDuplicateCount += 1;
      entries.push({
        srcPath: item.fullPath,
        filename: item.filename,
        byteSize: item.size,
        category: item.category,
        resolvedIsoDate: item.resolvedDate ? item.resolvedDate.toISOString() : null,
        targetRelPath: path.posix.join(folderRel, item.filename),
        dstPath: idealDst,
        action: 'skip_duplicate',
        renamedFromCollision: false,
        pairedWithSrcPath: item.pairedWithSrcPath,
      });
      continue;
    }

    let isExactDup = false;
    if (opts.skipDuplicates) {
      const sameSizePaths = targetBySize.get(item.size);
      if (sameSizePaths && sameSizePaths.length > 0) {
        const srcHash = await sha256File(item.fullPath);
        for (const existingPath of sameSizePaths) {
          if ((await getTargetHash(existingPath)) === srcHash) {
            isExactDup = true;
            break;
          }
        }
      }
    }

    if (isExactDup) {
      skippedDuplicateCount += 1;
      entries.push({
        srcPath: item.fullPath,
        filename: item.filename,
        byteSize: item.size,
        category: item.category,
        resolvedIsoDate: item.resolvedDate ? item.resolvedDate.toISOString() : null,
        targetRelPath: path.posix.join(folderRel, item.filename),
        dstPath: idealDst,
        action: 'skip_duplicate',
        renamedFromCollision: false,
        pairedWithSrcPath: item.pairedWithSrcPath,
      });
      continue;
    }

    const { relPath: uniqueRel, renamed } = buildCollisionSafeRelPath(folderRel, item.filename, takenRelPaths);
    const dstPath = path.resolve(targetRoot, uniqueRel);
    const action = opts.mode === 'move' ? 'move' : 'copy';
    actionableCount += 1;
    actionableBytes += item.size;
    if (renamed) collisionRenamedCount += 1;

    const bucket = bucketTotals.get(folderRel) ?? { count: 0, bytes: 0 };
    bucket.count += 1;
    bucket.bytes += item.size;
    bucketTotals.set(folderRel, bucket);

    // Record newly reserved bytes so duplicates inside the same source batch also dedupe safely
    const sizeBucket = targetBySize.get(item.size);
    if (sizeBucket) sizeBucket.push(item.fullPath);
    else targetBySize.set(item.size, [item.fullPath]);

    entries.push({
      srcPath: item.fullPath,
      filename: item.filename,
      byteSize: item.size,
      category: item.category,
      resolvedIsoDate: item.resolvedDate ? item.resolvedDate.toISOString() : null,
      targetRelPath: uniqueRel,
      dstPath,
      action,
      renamedFromCollision: renamed,
      pairedWithSrcPath: item.pairedWithSrcPath,
    });
  }

  let sourceWritable = canWriteDirectorySync(sourceDir);
  let targetWritable = fs.existsSync(targetRoot) ? canWriteDirectorySync(targetRoot) : canWriteDirectorySync(path.dirname(targetRoot));
  let readOnlyReason: string | null = null;
  if (opts.bridge) {
    try {
      const vol = await opts.bridge.resolveVolume(sourceDir);
      if (vol.isReadOnly) {
        sourceWritable = false;
        readOnlyReason = `Read-Only ${vol.fsType || 'volume'} (${vol.displayName})`;
      }
      if (opts.mode === 'copy' && fs.existsSync(targetRoot)) {
        const tVol = await opts.bridge.resolveVolume(targetRoot);
        if (tVol.isReadOnly) {
          targetWritable = false;
          readOnlyReason = `Read-Only target ${tVol.fsType || 'volume'} (${tVol.displayName})`;
        }
      }
    } catch {
      // Non-volume/temp folder; rely on POSIX write probe above
    }
  }
  if (!sourceWritable && opts.mode === 'move' && !readOnlyReason) {
    readOnlyReason = 'Source directory is read-only; Move is disabled';
  }
  if (!targetWritable && !readOnlyReason) {
    readOnlyReason = 'Target directory is read-only';
  }

  const previewBuckets: OrganizeTreePreviewBucket[] = Array.from(bucketTotals.entries())
    .map(([folderRelPath, b]) => ({ folderRelPath, count: b.count, bytes: b.bytes }))
    .sort((a, b) => b.count - a.count || a.folderRelPath.localeCompare(b.folderRelPath))
    .slice(0, 60);

  const summary: OrganizePlanSummary = {
    totalScanned: entries.length,
    actionableCount,
    actionableBytes,
    skippedDuplicateCount,
    collisionRenamedCount,
    pairedGroupCount,
    byCategory,
    previewBuckets,
  };

  return {
    planId: crypto.randomUUID(),
    sourceDir,
    targetRoot,
    mode: opts.mode,
    template: opts.template,
    sourceWritable,
    targetWritable,
    readOnlyReason,
    entries,
    summary,
  };
}

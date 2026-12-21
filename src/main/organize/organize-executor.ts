import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type {
  OrganizeCopiedFileEntry,
  OrganizeFailedFileEntry,
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizePlanResult,
  OrganizePlanSummary,
} from '../../shared/platform-bridge';
import { canWriteDirectorySync, sha256File } from './organize-planner';
import { getRustNative } from '../rust-native';

export interface OrganizeManifestItem {
  op: 'copy' | 'move';
  srcPath: string;
  dstPath: string;
  sha256: string;
  bytes: number;
}

export interface OrganizeManifestFile {
  jobId: string;
  kind: 'drive_arrange' | 'phone_import';
  mode: 'copy' | 'move';
  targetRoot: string;
  createdAt: number;
  items: OrganizeManifestItem[];
}

export async function atomicTransferFile(
  srcPath: string,
  dstPath: string,
  mode: 'copy' | 'move'
): Promise<{ bytes: number; sha256: string }> {
  const dstDir = path.dirname(dstPath);
  fs.mkdirSync(dstDir, { recursive: true });
  const stSrc = fs.statSync(srcPath);
  if (mode === 'move') {
    const sha256 = await sha256File(srcPath);
    try {
      fs.renameSync(srcPath, dstPath);
      return { bytes: stSrc.size, sha256 };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EXDEV') throw err;
    }
  }

  const rust = getRustNative();
  if (rust) {
    const res = rust.copyAndVerifySha256Fast(srcPath, dstPath);
    if (res.bytes !== stSrc.size) {
      try {
        if (fs.existsSync(dstPath)) fs.unlinkSync(dstPath);
      } catch {
        // Ignore cleanup error
      }
      throw new Error(`Byte size mismatch after copy (${res.bytes} vs ${stSrc.size}) for ${srcPath}`);
    }
    try {
      fs.utimesSync(dstPath, stSrc.atime, stSrc.mtime);
    } catch {
      // Best-effort timestamp preservation
    }
    if (mode === 'move') {
      fs.unlinkSync(srcPath);
    }
    return { bytes: stSrc.size, sha256: res.sha256 };
  }

  const sha256 = await sha256File(srcPath);

  const tmpPath = path.join(dstDir, `.${path.basename(dstPath)}.${process.pid}.${Date.now()}.fotosk.tmp`);
  try {
    await fs.promises.copyFile(srcPath, tmpPath);
    const stTmp = fs.statSync(tmpPath);
    if (stTmp.size !== stSrc.size) {
      throw new Error(`Byte size mismatch after copy (${stTmp.size} vs ${stSrc.size}) for ${srcPath}`);
    }
    try {
      fs.utimesSync(tmpPath, stSrc.atime, stSrc.mtime);
    } catch {
      // Best-effort timestamp preservation
    }
    fs.renameSync(tmpPath, dstPath);
    if (mode === 'move') {
      fs.unlinkSync(srcPath);
    }
    return { bytes: stSrc.size, sha256 };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export function saveOrganizeJobRecord(
  db: Database.Database,
  appSupportDir: string,
  opts: {
    jobId: string;
    kind: 'drive_arrange' | 'phone_import';
    mode: 'copy' | 'move';
    sourceLabel: string;
    targetRoot: string;
    status: 'completed' | 'cancelled' | 'failed';
    summary: OrganizePlanSummary;
    items: OrganizeManifestItem[];
  }
): OrganizeJobRecord {
  const jobsDir = path.join(appSupportDir, 'organize-jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const createdAt = Date.now();
  const manifestPath = path.join(jobsDir, `${opts.jobId}.json`);
  const manifest: OrganizeManifestFile = {
    jobId: opts.jobId,
    kind: opts.kind,
    mode: opts.mode,
    targetRoot: opts.targetRoot,
    createdAt,
    items: opts.items,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  db.prepare(
    `INSERT INTO organize_jobs (
       job_id, kind, mode, source_label, target_root, status, summary_json, manifest_path, created_at, undone_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    opts.jobId,
    opts.kind,
    opts.mode,
    opts.sourceLabel,
    opts.targetRoot,
    opts.status,
    JSON.stringify(opts.summary),
    manifestPath,
    createdAt
  );

  return {
    jobId: opts.jobId,
    kind: opts.kind,
    mode: opts.mode,
    sourceLabel: opts.sourceLabel,
    targetRoot: opts.targetRoot,
    status: opts.status,
    summary: opts.summary,
    manifestPath,
    createdAt,
    undoneAt: null,
  };
}

export function buildOrganizeProgressPayload(opts: {
  jobId: string;
  processed: number;
  total: number;
  copiedFiles: OrganizeCopiedFileEntry[];
  skippedCount: number;
  failures: OrganizeFailedFileEntry[];
  bytesDone: number;
  bytesTotal: number;
  currentFile: string;
  done: boolean;
  cancelled: boolean;
}): OrganizeJobProgress {
  return {
    jobId: opts.jobId,
    processed: opts.processed,
    total: opts.total,
    copiedCount: opts.copiedFiles.length,
    skippedCount: opts.skippedCount,
    failedCount: opts.failures.length,
    bytesDone: opts.bytesDone,
    bytesTotal: opts.bytesTotal,
    currentFile: opts.currentFile,
    recentCopied: opts.copiedFiles.slice(-25).reverse(),
    failures: opts.failures.slice(0, 200),
    done: opts.done,
    cancelled: opts.cancelled,
  };
}

export function attachOrganizeJobDetails(
  record: OrganizeJobRecord,
  copiedFiles: OrganizeCopiedFileEntry[],
  failedFiles: OrganizeFailedFileEntry[],
  skippedCount: number
): OrganizeJobRecord {
  const reportPath = `${record.manifestPath}.report.json`;
  const effectiveStatus: OrganizeJobRecord['status'] =
    record.status === 'completed' && failedFiles.length > 0 ? 'completed_with_errors' : record.status;
  try {
    fs.writeFileSync(
      reportPath,
      JSON.stringify({
        copiedCount: copiedFiles.length,
        skippedCount,
        failedCount: failedFiles.length,
        copiedFiles,
        failedFiles,
      }),
      'utf8'
    );
  } catch {
    // Best-effort report cache
  }
  return {
    ...record,
    status: effectiveStatus,
    copiedCount: copiedFiles.length,
    skippedCount,
    failedCount: failedFiles.length,
    copiedFiles,
    failedFiles,
  };
}

export async function executeOrganizePlan(
  db: Database.Database,
  appSupportDir: string,
  plan: OrganizePlanResult,
  opts: {
    sourceLabel: string;
    kind: 'drive_arrange' | 'phone_import';
    onProgress?: (p: OrganizeJobProgress) => void;
    signal?: AbortSignal;
  }
): Promise<OrganizeJobRecord> {
  if (plan.mode === 'move' && (!plan.sourceWritable || !canWriteDirectorySync(plan.sourceDir))) {
    throw new Error(plan.readOnlyReason ?? `Source is read-only; Move is disabled for ${plan.sourceDir}`);
  }
  fs.mkdirSync(plan.targetRoot, { recursive: true });
  if (!plan.targetWritable || !canWriteDirectorySync(plan.targetRoot)) {
    throw new Error(plan.readOnlyReason ?? `Target directory is read-only: ${plan.targetRoot}`);
  }

  const jobId = crypto.randomUUID();
  const actionable = plan.entries.filter((e) => e.action === 'copy' || e.action === 'move');
  const bytesTotal = actionable.reduce((s, e) => s + e.byteSize, 0);
  let processed = 0;
  let bytesDone = 0;
  let cancelled = false;
  const manifestItems: OrganizeManifestItem[] = [];
  const copiedFiles: OrganizeCopiedFileEntry[] = [];
  const failures: OrganizeFailedFileEntry[] = [];
  const skippedCount = plan.summary.skippedDuplicateCount;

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

    const op = entry.action === 'move' ? 'move' : 'copy';
    try {
      const transferred = await atomicTransferFile(entry.srcPath, entry.dstPath, op);
      manifestItems.push({
        op,
        srcPath: entry.srcPath,
        dstPath: entry.dstPath,
        sha256: transferred.sha256,
        bytes: transferred.bytes,
      });
      copiedFiles.push({
        filename: entry.filename,
        srcPath: entry.srcPath,
        dstPath: entry.dstPath,
        bytes: transferred.bytes,
        sha256: transferred.sha256,
      });
      bytesDone += transferred.bytes;
    } catch (err) {
      failures.push({
        filename: entry.filename,
        srcPath: entry.srcPath,
        dstPath: entry.dstPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    processed += 1;
  }

  const dbStatus: 'completed' | 'cancelled' | 'failed' = cancelled
    ? 'cancelled'
    : failures.length > 0 && manifestItems.length === 0
      ? 'failed'
      : 'completed';
  const baseRecord = saveOrganizeJobRecord(db, appSupportDir, {
    jobId,
    kind: opts.kind,
    mode: plan.mode,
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

export function listOrganizeJobs(db: Database.Database): OrganizeJobRecord[] {
  const rows = db
    .prepare(
      `SELECT job_id, kind, mode, source_label, target_root, status, summary_json, manifest_path, created_at, undone_at
       FROM organize_jobs
       ORDER BY created_at DESC
       LIMIT 30`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const manifestPath = String(r.manifest_path);
    const baseStatus = String(r.status) as OrganizeJobRecord['status'];
    const summary = JSON.parse(String(r.summary_json)) as OrganizePlanSummary;
    let extra: Partial<OrganizeJobRecord> = {};
    const reportPath = `${manifestPath}.report.json`;
    if (fs.existsSync(reportPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
          copiedCount?: number;
          skippedCount?: number;
          failedCount?: number;
          copiedFiles?: OrganizeCopiedFileEntry[];
          failedFiles?: OrganizeFailedFileEntry[];
        };
        extra = {
          copiedCount: parsed.copiedCount,
          skippedCount: parsed.skippedCount,
          failedCount: parsed.failedCount,
          copiedFiles: parsed.copiedFiles,
          failedFiles: parsed.failedFiles,
        };
      } catch {
        // Ignore corrupt optional report
      }
    }
    const status: OrganizeJobRecord['status'] =
      baseStatus === 'completed' && (extra.failedCount ?? 0) > 0 ? 'completed_with_errors' : baseStatus;
    return {
      jobId: String(r.job_id),
      kind: String(r.kind) as OrganizeJobRecord['kind'],
      mode: String(r.mode) as OrganizeJobRecord['mode'],
      sourceLabel: String(r.source_label),
      targetRoot: String(r.target_root),
      status,
      summary,
      manifestPath,
      createdAt: Number(r.created_at),
      undoneAt: typeof r.undone_at === 'number' ? r.undone_at : null,
      ...extra,
    };
  });
}

function pruneEmptyParentDirs(startDir: string, stopAtDir: string): void {
  const stopNorm = path.resolve(stopAtDir);
  let cur = path.resolve(startDir);
  while (cur.startsWith(stopNorm) && cur !== stopNorm) {
    try {
      const entries = fs.readdirSync(cur);
      if (entries.length > 0) break;
      fs.rmdirSync(cur);
      cur = path.dirname(cur);
    } catch {
      break;
    }
  }
}

export async function undoOrganizeJob(
  db: Database.Database,
  jobId: string
): Promise<{ restoredCount: number; skippedMismatch: number }> {
  const row = db
    .prepare('SELECT job_id, status, target_root, manifest_path FROM organize_jobs WHERE job_id = ?')
    .get(jobId) as { job_id: string; status: string; target_root: string; manifest_path: string } | undefined;

  if (!row) throw new Error(`Organize job not found: ${jobId}`);
  if (row.status === 'undone') return { restoredCount: 0, skippedMismatch: 0 };
  if (!fs.existsSync(row.manifest_path)) {
    throw new Error(`Rollback manifest missing at ${row.manifest_path}`);
  }

  const manifest = JSON.parse(fs.readFileSync(row.manifest_path, 'utf8')) as OrganizeManifestFile;
  let restoredCount = 0;
  let skippedMismatch = 0;

  for (let i = manifest.items.length - 1; i >= 0; i--) {
    const item = manifest.items[i];
    if (!fs.existsSync(item.dstPath)) {
      skippedMismatch += 1;
      continue;
    }
    const actualHash = await sha256File(item.dstPath);
    if (actualHash !== item.sha256) {
      skippedMismatch += 1;
      continue;
    }

    if (item.op === 'move') {
      if (fs.existsSync(item.srcPath)) {
        skippedMismatch += 1;
        continue;
      }
      await atomicTransferFile(item.dstPath, item.srcPath, 'move');
    } else {
      fs.unlinkSync(item.dstPath);
    }
    restoredCount += 1;
    pruneEmptyParentDirs(path.dirname(item.dstPath), row.target_root);
  }

  db.prepare("UPDATE organize_jobs SET status = 'undone', undone_at = ? WHERE job_id = ?").run(Date.now(), jobId);
  return { restoredCount, skippedMismatch };
}

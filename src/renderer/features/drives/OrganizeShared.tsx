import React, { useMemo, useState } from 'react';
import type {
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizePlanPreview,
  VolumeRecord,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

export function formatByteCount(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function getJobCopiedCount(job: OrganizeJobRecord): number {
  const legacySummary = job.summary as
    | { actionableCount?: number; transferredCount?: number }
    | undefined;
  return Number(
    job.copiedCount ??
      legacySummary?.actionableCount ??
      legacySummary?.transferredCount ??
      job.copiedFiles?.length ??
      0
  );
}

export function DriveStorageBar({
  volume,
  requiredBytes,
}: {
  volume: VolumeRecord;
  requiredBytes?: number | null;
}): React.ReactElement {
  const total = volume.totalBytes ?? 0;
  const free = typeof volume.freeBytes === 'number' ? volume.freeBytes : null;
  const used = total > 0 && free !== null ? Math.max(0, total - free) : 0;
  const mediaBytes = Math.min(used, volume.indexedMediaBytes ?? 0);
  const otherBytes = Math.max(0, used - mediaBytes);

  const mediaPct = total > 0 ? Math.min(100, (mediaBytes / total) * 100) : 0;
  const otherPct = total > 0 ? Math.min(100 - mediaPct, (otherBytes / total) * 100) : 0;
  const insufficient = requiredBytes != null && requiredBytes > 0 && free !== null && requiredBytes > free;
  const lowSpace = !insufficient && total > 0 && free !== null && free / total < 0.12;

  return (
    <div
      className={`storage-bar-wrap${insufficient ? ' is-insufficient' : lowSpace ? ' is-low' : ''}`}
      data-testid={`storage-bar-${volume.volumeId}`}
    >
      {total > 0 && free !== null && (
        <div className="storage-bar-track" aria-hidden="true">
          {mediaPct > 0.3 && <div className="storage-seg-media" style={{ width: `${mediaPct}%` }} />}
          {otherPct > 0.3 && <div className="storage-seg-other" style={{ width: `${otherPct}%` }} />}
        </div>
      )}
      <div className="storage-bar-legend tnum">
        {free !== null ? (
          <span>
            <b style={{ color: insufficient ? '#e5484d' : lowSpace ? '#d97706' : 'var(--ink-1)' }}>
              {formatByteCount(free)} free
            </b>
            {total > 0 ? ` of ${formatByteCount(total)}` : ''}
          </span>
        ) : total > 0 ? (
          <span>Total: {formatByteCount(total)}</span>
        ) : null}
        {used > 0 && (
          <span>
            <span className="storage-dot" style={{ background: 'var(--ink-3)' }} />
            Used: {formatByteCount(used)}
          </span>
        )}
        {mediaBytes > 0 && (
          <span>
            <span className="storage-dot" style={{ background: 'var(--accent)' }} />
            Photos in App: {formatByteCount(mediaBytes)}
          </span>
        )}
        {otherBytes > 0 && mediaBytes > 0 && (
          <span>Other files: {formatByteCount(otherBytes)}</span>
        )}
        {insufficient && requiredBytes != null && (
          <span style={{ color: '#e5484d', fontWeight: 600 }}>
            Needs {formatByteCount(requiredBytes)}
          </span>
        )}
        {lowSpace && (
          <span style={{ color: '#d97706', fontWeight: 600 }}>
            Low space
          </span>
        )}
      </div>
    </div>
  );
}

export function OrganizePlanPreviewCard({
  plan,
  applyLabel,
  busy,
  insufficientSpace = false,
  onApply,
  onSwitchCopy,
}: {
  plan: OrganizePlanPreview;
  applyLabel: string;
  busy: boolean;
  insufficientSpace?: boolean;
  onApply: () => void;
  onSwitchCopy?: () => void;
}): React.ReactElement {
  const { summary } = plan;
  const moveBlocked = plan.mode === 'move' && (!plan.sourceWritable || !plan.targetWritable);

  return (
    <div className="offline-vault-card" data-testid="organize-plan-preview">
      <div className="ovc-head">
        <div>
          <div className="ovc-title">
            Ready to Copy · {summary.actionableCount.toLocaleString()} {plan.mode === 'move' ? 'files to move' : 'files to copy'} ({formatByteCount(summary.actionableBytes)})
          </div>
          <div className="ovc-sub">
            {summary.skippedDuplicateCount.toLocaleString()} already backed up (skipped) ·{' '}
            {summary.collisionRenamedCount.toLocaleString()} name conflicts auto-numbered
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {moveBlocked && onSwitchCopy && (
            <button type="button" className="btn btn-sm" onClick={onSwitchCopy}>
              Switch to Safe Copy
            </button>
          )}
          <button
            type="button"
            data-testid="organize-apply-btn"
            className="btn btn-primary btn-sm"
            disabled={busy || summary.actionableCount === 0 || moveBlocked || insufficientSpace}
            onClick={onApply}
          >
            {applyLabel}
          </button>
        </div>
      </div>

      {moveBlocked && (
        <div className="note error" data-testid="organize-readonly-warning" style={{ marginTop: 10 }}>
          {plan.readOnlyReason ?? 'Read-only drive detected — Move in-place is disabled. Switch to Copy to place organized files onto a writable drive.'}
        </div>
      )}

      <div className="ovc-metrics" style={{ marginTop: 10 }}>
        <div className="ovc-metric">
          <strong className="tnum">{(summary.byCategory.photo + summary.byCategory.video).toLocaleString()}</strong>
          <span>Photos &amp; Videos ({summary.byCategory.photo} / {summary.byCategory.video})</span>
        </div>
        <div className="ovc-metric">
          <strong className="tnum">{summary.byCategory.screenshot.toLocaleString()}</strong>
          <span>Screenshots</span>
        </div>
        <div className="ovc-metric">
          <strong className="tnum">{(summary.byCategory.document + summary.byCategory.download).toLocaleString()}</strong>
          <span>Documents &amp; Downloads</span>
        </div>
      </div>

      {summary.previewBuckets.length > 0 && (
        <div className="org-tree-list" data-testid="organize-preview-buckets">
          {summary.previewBuckets.slice(0, 14).map((b) => (
            <div key={b.folderRelPath} className="org-tree-row">
              <span className="org-tree-path truncate">
                <Icon name="folder" size={13} />
                {b.folderRelPath}
              </span>
              <span className="muted tnum" style={{ fontSize: 12 }}>
                {b.count.toLocaleString()} files · {formatByteCount(b.bytes)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function OrganizeProgressCard({
  progress,
  onCancel,
}: {
  progress: OrganizeJobProgress;
  onCancel: () => void;
}): React.ReactElement {
  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;
  return (
    <div className="drive-card" data-testid="organize-progress-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            Transferring {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} ({pct}%)
            {progress.currentFile ? ` — ${progress.currentFile}` : ''}
          </div>
          <div className="muted tnum" style={{ fontSize: 12, marginTop: 2 }}>
            {formatByteCount(progress.bytesDone)} / {formatByteCount(progress.bytesTotal)} ·{' '}
            <span style={{ color: 'var(--ok, #30a46c)', fontWeight: 600 }}>{progress.copiedCount.toLocaleString()} copied</span> ·{' '}
            <span>{progress.skippedCount.toLocaleString()} skipped</span> ·{' '}
            <span style={{ color: progress.failedCount > 0 ? 'var(--danger, #e5484d)' : 'inherit', fontWeight: progress.failedCount > 0 ? 600 : 400 }}>
              {progress.failedCount.toLocaleString()} errors
            </span>
          </div>
        </div>
        <button type="button" className="btn btn-sm btn-danger" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className="psc-bar">
        <div className="psc-fill is-active" style={{ width: `${pct}%` }} />
      </div>
      {(progress.failures.length > 0 || progress.recentCopied.length > 0) && (
        <div className="org-report-log" data-testid="organize-live-log">
          {progress.failures.map((f, idx) => (
            <div key={`err-${idx}-${f.srcPath}`} className="org-report-row is-error">
              <div style={{ minWidth: 0 }}>
                <strong style={{ color: 'var(--danger, #e5484d)' }}>FAILED: {f.filename}</strong>
                <div className="muted" style={{ fontSize: 11 }}>{f.error}</div>
              </div>
              <span className="code muted" style={{ fontSize: 11 }}>Error</span>
            </div>
          ))}
          {progress.recentCopied.slice(0, 8).map((c) => (
            <div key={`ok-${c.dstPath}`} className="org-report-row">
              <div className="truncate" style={{ minWidth: 0 }}>
                <span style={{ color: 'var(--ok, #30a46c)', fontWeight: 600 }}>Copied:</span> <b>{c.filename}</b>{' '}
                <span className="muted code" style={{ fontSize: 11 }}>{c.dstPath}</span>
              </div>
              <span className="muted tnum" style={{ fontSize: 11, flexShrink: 0 }}>{formatByteCount(c.bytes)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function OrganizeVerificationReportCard({
  job,
  onClose,
}: {
  job: OrganizeJobRecord;
  onClose?: () => void;
}): React.ReactElement {
  const copied = job.copiedFiles ?? [];
  const failed = job.failedFiles ?? [];
  const copiedCount = getJobCopiedCount(job);
  const legacySummary = job.summary as
    | { skippedDuplicateCount?: number; skippedCount?: number }
    | undefined;
  const skippedCount = Number(
    job.skippedCount ??
      legacySummary?.skippedDuplicateCount ??
      legacySummary?.skippedCount ??
      0
  );
  const failedCount = Number(job.failedCount ?? failed.length);
  const [tab, setTab] = useState<'errors' | 'copied'>(failedCount > 0 ? 'errors' : 'copied');
  const [filterText, setFilterText] = useState('');

  const filteredCopied = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = q
      ? copied.filter((f) => f.filename.toLowerCase().includes(q) || f.dstPath.toLowerCase().includes(q))
      : copied;
    return list.slice(0, 250);
  }, [copied, filterText]);

  const safeToClean = job.status === 'completed' && failedCount === 0;

  return (
    <div className="offline-vault-card" data-testid="organize-verification-report">
      <div className="ovc-head">
        <div>
          <div className="ovc-title">
            Transfer Verification Report · {job.sourceLabel}
          </div>
          <div className="ovc-sub">
            Target: <span className="code">{job.targetRoot}</span> · {new Date(job.createdAt).toLocaleString()}
          </div>
        </div>
        {onClose && (
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Dismiss
          </button>
        )}
      </div>

      <div
        className={`note ${safeToClean ? 'good' : 'error'}`}
        data-testid="organize-safety-banner"
        style={{ marginTop: 10 }}
      >
        {safeToClean ? (
          <>
            <b>100% Verified Copy ({copiedCount.toLocaleString()} copied, {skippedCount.toLocaleString()} already backed up, 0 errors):</b>{' '}
            Every photo &amp; video written with size + SHA-256 verification. Safe to clean originals from source.
          </>
        ) : (
          <>
            <b>Do Not Clean Source Yet ({failedCount.toLocaleString()} failed, {copiedCount.toLocaleString()} copied, {job.status}):</b>{' '}
            Review the failed files below before deleting anything from your phone.
          </>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={`pill${tab === 'copied' ? ' is-active' : ''}`}
            data-testid="report-tab-copied"
            onClick={() => setTab('copied')}
          >
            Copied Files ({copiedCount.toLocaleString()})
          </button>
          <button
            type="button"
            className={`pill${tab === 'errors' ? ' is-active' : ''}`}
            data-testid="report-tab-errors"
            onClick={() => setTab('errors')}
          >
            Failed / Errors ({failedCount.toLocaleString()})
          </button>
        </div>
        {tab === 'copied' && copied.length > 0 && (
          <input
            type="text"
            className="input"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter copied files…"
            style={{ width: 220 }}
          />
        )}
      </div>

      {tab === 'errors' ? (
        failed.length === 0 ? (
          <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            Zero errors recorded during this transfer.
          </div>
        ) : (
          <div className="org-report-log" data-testid="organize-failed-list">
            {failed.map((f, idx) => (
              <div key={`${f.srcPath}-${idx}`} className="org-report-row is-error">
                <div style={{ minWidth: 0 }}>
                  <div><b>{f.filename}</b></div>
                  <div className="muted" style={{ fontSize: 11 }}>{f.error}</div>
                  {f.dstPath && <div className="code muted" style={{ fontSize: 10.5 }}>{f.dstPath}</div>}
                </div>
                <span className="muted" style={{ fontSize: 11, flexShrink: 0 }}>Failed</span>
              </div>
            ))}
          </div>
        )
      ) : copied.length === 0 ? (
        <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          {skippedCount > 0
            ? `All ${skippedCount.toLocaleString()} scanned items were already present cleanly on the destination drive.`
            : 'No new files copied in this job.'}
        </div>
      ) : (
        <div className="org-report-log" data-testid="organize-copied-list">
          {filteredCopied.map((f) => (
            <div key={f.dstPath} className="org-report-row">
              <div className="truncate" style={{ minWidth: 0 }}>
                <div>
                  <b>{f.filename}</b>{' '}
                  <span className="muted code" style={{ fontSize: 10.5 }}>sha256:{f.sha256.slice(0, 10)}</span>
                </div>
                <div className="code muted truncate" style={{ fontSize: 11 }}>{f.dstPath}</div>
              </div>
              <span className="muted tnum" style={{ fontSize: 11, flexShrink: 0 }}>{formatByteCount(f.bytes)}</span>
            </div>
          ))}
          {copied.length > 250 && !filterText.trim() && (
            <div className="org-report-row muted" style={{ justifyContent: 'center' }}>
              Showing first 250 of {copied.length.toLocaleString()} copied files — use filter above to search any file.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function OrganizeJobsList({
  jobs,
  busyId,
  onUndo,
  onSelectReport,
}: {
  jobs: OrganizeJobRecord[];
  busyId: string | null;
  onUndo: (jobId: string) => void;
  onSelectReport?: (job: OrganizeJobRecord) => void;
}): React.ReactElement {
  if (jobs.length === 0) return <></>;
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="organize-jobs-list">
      <h2 className="section-title">Recent Transfers &amp; Backups ({jobs.length})</h2>
      {jobs.map((job) => {
        const hasDetails = (job.copiedFiles?.length ?? 0) > 0 || (job.failedFiles?.length ?? 0) > 0;
        const okStatus = job.status === 'completed';
        return (
          <div key={job.jobId} className="drive-card" data-testid={`organize-job-${job.jobId}`}>
            <div className="dc-main">
              <div className="dc-title">
                <span className="drive-ic">
                  <Icon name={job.kind === 'phone_import' ? 'camera' : 'folder'} size={15} />
                </span>
                <b>{job.sourceLabel}</b>
                <span className={`status-line ${okStatus ? 'online' : 'offline'}`}>
                  {job.mode.toUpperCase()} · {job.status === 'completed_with_errors' ? `${job.failedCount ?? 0} errors` : job.status}
                </span>
              </div>
              <div className="dc-sub">
                Target: <span className="code">{job.targetRoot}</span> ·{' '}
                {getJobCopiedCount(job).toLocaleString()} copied
                {(job.failedCount ?? 0) > 0 ? ` · ${job.failedCount} failed` : ''} ·{' '}
                {new Date(job.createdAt).toLocaleString()}
              </div>
            </div>
            <div className="dc-actions">
              {hasDetails && onSelectReport && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid={`report-job-${job.jobId}`}
                  onClick={() => onSelectReport(job)}
                >
                  Files &amp; Errors
                </button>
              )}
              {job.status !== 'undone' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid={`undo-job-${job.jobId}`}
                  disabled={busyId !== null}
                  onClick={() => onUndo(job.jobId)}
                >
                  {busyId === job.jobId ? 'Undoing…' : 'Undo'}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

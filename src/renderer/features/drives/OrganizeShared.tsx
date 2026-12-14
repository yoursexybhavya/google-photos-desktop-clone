import React from 'react';
import type {
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizePlanPreview,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

export function formatByteCount(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function OrganizePlanPreviewCard({
  plan,
  applyLabel,
  busy,
  onApply,
  onSwitchCopy,
}: {
  plan: OrganizePlanPreview;
  applyLabel: string;
  busy: boolean;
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
            Dry-Run Preview · {summary.actionableCount.toLocaleString()} {plan.mode === 'move' ? 'files to move' : 'files to copy'} ({formatByteCount(summary.actionableBytes)})
          </div>
          <div className="ovc-sub">
            {summary.skippedDuplicateCount.toLocaleString()} exact duplicates skipped ·{' '}
            {summary.collisionRenamedCount.toLocaleString()} name collisions auto-numbered ·{' '}
            {summary.pairedGroupCount.toLocaleString()} Live/Edit pairs kept together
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
            disabled={busy || summary.actionableCount === 0 || moveBlocked}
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
    <div className="drive-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>
          Transferring {progress.processed.toLocaleString()} / {progress.total.toLocaleString()} ({pct}%)
          {progress.currentFile ? ` — ${progress.currentFile}` : ''}
        </span>
        <button type="button" className="btn btn-sm btn-danger" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className="psc-bar">
        <div className="psc-fill is-active" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function OrganizeJobsList({
  jobs,
  busyId,
  onUndo,
}: {
  jobs: OrganizeJobRecord[];
  busyId: string | null;
  onUndo: (jobId: string) => void;
}): React.ReactElement {
  if (jobs.length === 0) return <></>;
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="organize-jobs-list">
      <h2 className="section-title">Recent Import &amp; Arrange Jobs ({jobs.length})</h2>
      {jobs.map((job) => (
        <div key={job.jobId} className="drive-card" data-testid={`organize-job-${job.jobId}`}>
          <div className="dc-main">
            <div className="dc-title">
              <span className="drive-ic">
                <Icon name={job.kind === 'phone_import' ? 'camera' : 'folder'} size={15} />
              </span>
              <b>{job.sourceLabel}</b>
              <span className={`status-line ${job.status === 'completed' ? 'online' : 'offline'}`}>
                {job.mode.toUpperCase()} · {job.status}
              </span>
            </div>
            <div className="dc-sub">
              Target: <span className="code">{job.targetRoot}</span> · {job.summary.actionableCount} files ·{' '}
              {new Date(job.createdAt).toLocaleString()}
            </div>
          </div>
          <div className="dc-actions">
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
      ))}
    </section>
  );
}

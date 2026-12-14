import React, { useEffect, useState } from 'react';
import type {
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizeMode,
  OrganizePlanPreview,
  OrganizeTemplate,
  VolumeRecord,
} from '../../../shared/platform-bridge';
import { OrganizeJobsList, OrganizePlanPreviewCard, OrganizeProgressCard } from './OrganizeShared';

export function DriveOrganizerPanel({
  volumes,
  jobs,
  onJobsChanged,
}: {
  volumes: VolumeRecord[];
  jobs: OrganizeJobRecord[];
  onJobsChanged: () => void;
}): React.ReactElement {
  const [sourceDir, setSourceDir] = useState('');
  const [targetRoot, setTargetRoot] = useState('');
  const [mode, setMode] = useState<OrganizeMode>('copy');
  const [template, setTemplate] = useState<OrganizeTemplate>('yyyy_mmm_yyyy');
  const [includeDownloadsAndDocs, setIncludeDownloadsAndDocs] = useState(true);
  const [separateScreenshots, setSeparateScreenshots] = useState(true);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [autoIndexPhotos, setAutoIndexPhotos] = useState(false);
  const [plan, setPlan] = useState<OrganizePlanPreview | null>(null);
  const [progress, setProgress] = useState<OrganizeJobProgress | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = window.gphotos?.onOrganizeProgress((p) => {
      setProgress(p.done ? null : p);
    });
    return () => unsub?.();
  }, []);

  const externalVolumes = volumes.filter((v) => v.isOnline && v.lastMountPath);

  const handlePickSource = async () => {
    const picked = await window.gphotos?.pickFolder();
    if (!picked) return;
    setSourceDir(picked);
    if (!targetRoot || mode === 'move') setTargetRoot(picked);
    setPlan(null);
  };

  const handlePickTarget = async () => {
    const picked = await window.gphotos?.pickFolder();
    if (!picked) return;
    setTargetRoot(picked);
    setPlan(null);
  };

  const handlePreview = async (overrideMode?: OrganizeMode) => {
    if (!window.gphotos) return;
    const effectiveMode = overrideMode ?? mode;
    if (!sourceDir.trim()) {
      setError('Pick a source drive or folder to arrange.');
      return;
    }
    const effectiveTarget = (effectiveMode === 'move' ? targetRoot || sourceDir : targetRoot || sourceDir).trim();
    if (!effectiveTarget) {
      setError('Pick a destination folder / drive.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusy('planning');
    try {
      const preview = await window.gphotos.planDriveArrange({
        sourceDir: sourceDir.trim(),
        targetRoot: effectiveTarget,
        mode: effectiveMode,
        template,
        includeDownloadsAndDocs,
        separateScreenshots,
        skipDuplicates,
      });
      setPlan(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleApply = async () => {
    if (!window.gphotos || !plan) return;
    setError(null);
    setBusy('running');
    try {
      const job = await window.gphotos.executeDriveArrange({
        planId: plan.planId,
        sourceLabel: sourceDir.trim(),
        autoIndexPhotos,
      });
      setPlan(null);
      setNotice(
        `${job.mode === 'move' ? 'Arranged' : 'Copied'} ${job.summary.actionableCount.toLocaleString()} items into ${job.targetRoot} (${job.status}).`
      );
      onJobsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const handleUndo = async (jobId: string) => {
    if (!window.gphotos) return;
    setError(null);
    setBusy(jobId);
    try {
      const res = await window.gphotos.undoOrganizeJob(jobId);
      setNotice(`Undo complete: ${res.restoredCount} files restored (${res.skippedMismatch} skipped).`);
      onJobsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="drive-organizer-panel">
      <div className="drive-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
        <div>
          <div className="ovc-title">Arrange Drive / Folder Structure</div>
          <div className="ovc-sub">
            Organizes messy folders into <code>Google Photos Organized/YYYY/MMM - YYYY</code> plus <code>Phone Documents &amp; Downloads</code>. Always runs a dry-run preview first, disables in-place Move on read-only NTFS drives, and saves a full Undo manifest.
          </div>
        </div>

        <div className="org-form-row">
          <label className="org-label">Source Drive or Folder</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input"
              data-testid="organize-source-input"
              value={sourceDir}
              onChange={(e) => {
                setSourceDir(e.target.value);
                if (mode === 'move') setTargetRoot(e.target.value);
                setPlan(null);
              }}
              placeholder="/Volumes/MyDrive/Camera"
              style={{ flex: 1, minWidth: 240 }}
            />
            <button type="button" className="btn btn-sm" onClick={() => void handlePickSource()}>
              Browse…
            </button>
            {externalVolumes.slice(0, 3).map((v) => (
              <button
                key={v.volumeId}
                type="button"
                className="pill"
                onClick={() => {
                  if (v.lastMountPath) {
                    setSourceDir(v.lastMountPath);
                    if (v.isReadOnly) setMode('copy');
                  }
                  setPlan(null);
                }}
              >
                {v.displayName} {v.isReadOnly ? '(Read-Only)' : ''}
              </button>
            ))}
          </div>
        </div>

        <div className="org-form-row">
          <label className="org-label">Destination Root</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input"
              data-testid="organize-target-input"
              value={targetRoot}
              onChange={(e) => {
                setTargetRoot(e.target.value);
                setPlan(null);
              }}
              placeholder="/Volumes/BackupDrive"
              style={{ flex: 1, minWidth: 240 }}
            />
            <button type="button" className="btn btn-sm" onClick={() => void handlePickTarget()}>
              Browse…
            </button>
          </div>
        </div>

        <div className="org-options-grid">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Mode:</span>
            <select
              className="input"
              style={{ width: 'auto' }}
              data-testid="organize-mode-select"
              value={mode}
              onChange={(e) => {
                const next = e.target.value as OrganizeMode;
                setMode(next);
                if (next === 'move' && sourceDir && !targetRoot) setTargetRoot(sourceDir);
                setPlan(null);
              }}
            >
              <option value="copy">Copy (Safest — leave source originals untouched)</option>
              <option value="move">Move In-Place (Writable drives only · Undoable)</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Template:</span>
            <select
              className="input"
              style={{ width: 'auto' }}
              data-testid="organize-template-select"
              value={template}
              onChange={(e) => {
                setTemplate(e.target.value as OrganizeTemplate);
                setPlan(null);
              }}
            >
              <option value="yyyy_mmm_yyyy">YYYY / MMM - YYYY</option>
              <option value="yyyy_mm">YYYY / MM</option>
              <option value="yyyy_mm_dd">YYYY / YYYY-MM-DD</option>
            </select>
          </div>
        </div>

        <div className="org-options-grid">
          <label className="org-check">
            <input
              type="checkbox"
              checked={includeDownloadsAndDocs}
              onChange={(e) => {
                setIncludeDownloadsAndDocs(e.target.checked);
                setPlan(null);
              }}
            />
            <span>Organize Documents &amp; Downloads separately</span>
          </label>
          <label className="org-check">
            <input
              type="checkbox"
              checked={separateScreenshots}
              onChange={(e) => {
                setSeparateScreenshots(e.target.checked);
                setPlan(null);
              }}
            />
            <span>Separate Screenshots</span>
          </label>
          <label className="org-check">
            <input
              type="checkbox"
              checked={skipDuplicates}
              onChange={(e) => {
                setSkipDuplicates(e.target.checked);
                setPlan(null);
              }}
            />
            <span>Skip exact duplicates (SHA-256)</span>
          </label>
          <label className="org-check">
            <input
              type="checkbox"
              checked={autoIndexPhotos}
              onChange={(e) => setAutoIndexPhotos(e.target.checked)}
            />
            <span>Index organized Photos folder into FOTOSK</span>
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="organize-preview-btn"
            disabled={busy !== null}
            onClick={() => void handlePreview()}
          >
            {busy === 'planning' ? 'Analyzing…' : 'Preview Arrangement'}
          </button>
        </div>
      </div>

      {error && <div className="note error">{error}</div>}
      {notice && <div className="note good">{notice}</div>}
      {progress && (
        <OrganizeProgressCard progress={progress} onCancel={() => void window.gphotos?.cancelOrganizeJob()} />
      )}
      {plan && (
        <OrganizePlanPreviewCard
          plan={plan}
          applyLabel={busy === 'running' ? 'Applying…' : mode === 'move' ? 'Apply Move' : 'Apply Copy'}
          busy={busy !== null}
          onApply={() => void handleApply()}
          onSwitchCopy={() => {
            setMode('copy');
            void handlePreview('copy');
          }}
        />
      )}

      <OrganizeJobsList jobs={jobs} busyId={busy} onUndo={(id) => void handleUndo(id)} />
    </div>
  );
}

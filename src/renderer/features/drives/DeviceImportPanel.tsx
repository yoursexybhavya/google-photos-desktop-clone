import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ConnectedDeviceRecord,
  DeviceDiscoverySnapshot,
  OrganizeJobProgress,
  OrganizeJobRecord,
  OrganizePlanPreview,
  OrganizeTemplate,
  VolumeRecord,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';
import {
  OrganizeJobsList,
  OrganizePlanPreviewCard,
  OrganizeProgressCard,
  OrganizeVerificationReportCard,
  DriveStorageBar,
  formatByteCount,
} from './OrganizeShared';

export function DeviceImportPanel({
  volumes,
  jobs,
  onJobsChanged,
}: {
  volumes: VolumeRecord[];
  jobs: OrganizeJobRecord[];
  onJobsChanged: () => void;
}): React.ReactElement {
  const [discovery, setDiscovery] = useState<DeviceDiscoverySnapshot>({ devices: [], adbAvailable: false, adbHint: null });
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [customFolder, setCustomFolder] = useState<string>('');
  const [targetRoot, setTargetRoot] = useState<string>('');
  const [template, setTemplate] = useState<OrganizeTemplate>('yyyy_mmm_yyyy');
  const [includeDownloadsAndDocs, setIncludeDownloadsAndDocs] = useState(true);
  const [separateScreenshots, setSeparateScreenshots] = useState(true);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [autoIndexPhotos, setAutoIndexPhotos] = useState(true);
  const [plan, setPlan] = useState<OrganizePlanPreview | null>(null);
  const [progress, setProgress] = useState<OrganizeJobProgress | null>(null);
  const [lastReport, setLastReport] = useState<OrganizeJobRecord | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const externalVolumes = useMemo(
    () => volumes.filter((v) => v.isOnline && v.isExternal && v.lastMountPath),
    [volumes]
  );

  const writableVolumes = useMemo(
    () => externalVolumes.filter((v) => !v.isReadOnly),
    [externalVolumes]
  );

  const targetVolume = useMemo(() => {
    const trimmed = targetRoot.trim();
    if (!trimmed) return undefined;
    return volumes
      .filter((v) => v.lastMountPath && (trimmed === v.lastMountPath || trimmed.startsWith(`${v.lastMountPath}/`) || v.lastMountPath === '/'))
      .sort((a, b) => (b.lastMountPath?.length ?? 0) - (a.lastMountPath?.length ?? 0))[0];
  }, [targetRoot, volumes]);

  const refreshDevices = useCallback(async () => {
    if (!window.gphotos) return;
    setError(null);
    const snap = await window.gphotos.listConnectedDevicesForImport();
    setDiscovery(snap);
    setSelectedDeviceId((prev) => prev || snap.devices[0]?.deviceId || '');
  }, []);

  useEffect(() => {
    void refreshDevices();
    return window.gphotos?.onDrivesUpdated(() => {
      void refreshDevices();
    });
  }, [refreshDevices]);

  useEffect(() => {
    if (!targetRoot && writableVolumes.length > 0 && writableVolumes[0].lastMountPath) {
      setTargetRoot(writableVolumes[0].lastMountPath);
    }
  }, [targetRoot, writableVolumes]);

  useEffect(() => {
    const unsub = window.gphotos?.onOrganizeProgress((p) => {
      setProgress(p.done ? null : p);
    });
    return () => unsub?.();
  }, []);

  const selectedDevice: ConnectedDeviceRecord | undefined = discovery.devices.find(
    (d) => d.deviceId === selectedDeviceId
  );

  const handlePickTarget = async () => {
    const picked = await window.gphotos?.pickFolder();
    if (picked) {
      setTargetRoot(picked);
      setPlan(null);
    }
  };

  const handlePickCustomPhoneFolder = async () => {
    const picked = await window.gphotos?.pickFolder();
    if (picked) {
      setCustomFolder(picked);
      setSelectedDeviceId('__custom_folder__');
      setPlan(null);
    }
  };

  const resolveSourceInput = (): {
    sourceKind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
    deviceId: string;
    sourcePath?: string;
    label: string;
  } | null => {
    if (selectedDeviceId === '__custom_folder__' || (!selectedDevice && customFolder.trim())) {
      const p = customFolder.trim();
      if (!p) return null;
      return { sourceKind: 'folder', deviceId: `folder::${p}`, sourcePath: p, label: p };
    }
    if (!selectedDevice) return null;
    return {
      sourceKind: selectedDevice.kind,
      deviceId: selectedDevice.deviceId,
      sourcePath: selectedDevice.mountPath ?? undefined,
      label: selectedDevice.name,
    };
  };

  const handlePreview = async () => {
    if (!window.gphotos) return;
    const src = resolveSourceInput();
    if (!src) {
      setError('Select a connected phone, SD card, or phone backup folder first.');
      return;
    }
    if (!targetRoot.trim()) {
      setError('Choose a writable Target Drive or destination folder.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusy('scanning');
    try {
      const preview = await window.gphotos.planDeviceImport({
        sourceKind: src.sourceKind,
        deviceId: src.deviceId,
        sourcePath: src.sourcePath,
        targetRoot: targetRoot.trim(),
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

  const handleExecute = async () => {
    if (!window.gphotos || !plan) return;
    const src = resolveSourceInput();
    if (!src) return;
    setError(null);
    setBusy('copying');
    try {
      const job = await window.gphotos.executeDeviceImport({
        planId: plan.planId,
        sourceLabel: src.label,
        autoIndexPhotos,
      });
      setPlan(null);
      setLastReport(job);
      const copied = job.copiedCount ?? job.summary.actionableCount;
      const failed = job.failedCount ?? 0;
      setNotice(
        `Finished copying ${copied.toLocaleString()} items from ${src.label} to ${job.targetRoot} (${failed > 0 ? `${failed} failed` : job.status}).`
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
      setNotice(`Undid job: ${res.restoredCount} files reverted (${res.skippedMismatch} skipped).`);
      onJobsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="device-import-panel">
      <div className="offline-vault-card">
        <div className="ovc-head">
          <div>
            <div className="ovc-title">1. Choose Phone or Photo Folder</div>
            <div className="ovc-sub">
              Pick your connected iPhone, Android phone, SD card, or any folder to back up safely.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => void refreshDevices()} disabled={busy !== null}>
              <Icon name="refresh" size={14} />
              Scan Devices
            </button>
            <button type="button" className="btn btn-sm btn-accent-ghost" onClick={() => void handlePickCustomPhoneFolder()}>
              <Icon name="folder" size={14} />
              Pick Folder…
            </button>
          </div>
        </div>

        <div className="org-device-list" style={{ marginTop: 12 }}>
          {discovery.devices.length === 0 && !customFolder ? (
            <div className="empty-state" style={{ padding: 16 }}>
              No phone detected yet. Unlock your iPhone &amp; tap <b>Trust This Computer</b>, plug in an SD card, or click <b>Pick Folder…</b>.
            </div>
          ) : (
            discovery.devices.map((dev) => {
              const active = selectedDeviceId === dev.deviceId;
              return (
                <button
                  key={dev.deviceId}
                  type="button"
                  data-testid={`device-source-${dev.deviceId}`}
                  className={`provider-row${active ? ' is-selected-row' : ''}`}
                  onClick={() => {
                    setSelectedDeviceId(dev.deviceId);
                    setPlan(null);
                  }}
                >
                  <span className="pr-label" style={{ gap: 10 }}>
                    <span className="drive-ic">
                      <Icon name={dev.kind === 'mounted_volume' ? 'usb' : 'camera'} size={15} />
                    </span>
                    <span style={{ textAlign: 'left' }}>
                      <strong>{dev.name}</strong>{' '}
                      <span className="muted" style={{ fontSize: 12 }}>
                        · {dev.kind === 'ios_usb' ? 'iPhone' : dev.kind === 'android_adb' ? 'Android' : 'External Storage'}
                        {typeof dev.itemCount === 'number' && dev.itemCount > 0 ? ` · ${dev.itemCount.toLocaleString()} items` : ''}
                        {dev.requiresUnlock ? ' · Unlock phone' : ''}
                      </span>
                      {dev.hint && (
                        <div className="muted" style={{ fontSize: 11 }}>{dev.hint}</div>
                      )}
                    </span>
                  </span>
                  <span className="status-line online">{active ? 'Selected' : 'Select'}</span>
                </button>
              );
            })
          )}
          {customFolder && (
            <div className="provider-row is-selected-row">
              <span className="pr-label" style={{ gap: 10 }}>
                <span className="drive-ic"><Icon name="folder" size={15} /></span>
                <span><strong>Selected Folder:</strong> <span className="code">{customFolder}</span></span>
              </span>
              <span className="status-line online">Selected</span>
            </div>
          )}
        </div>
      </div>

      <div className="drive-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
        <div className="org-form-row">
          <label className="org-label">2. Choose Where to Save</label>
          {externalVolumes.length > 0 && (
            <div className="drive-target-grid">
              {externalVolumes.map((v) => {
                const mount = v.lastMountPath ?? '';
                const selected = targetRoot.trim() === mount;
                const readOnly = v.isReadOnly;
                const notEnough =
                  plan != null && typeof v.freeBytes === 'number' && plan.summary.actionableBytes > v.freeBytes;
                return (
                  <button
                    key={v.volumeId}
                    type="button"
                    className={`drive-target-option${selected ? ' is-selected' : ''}${readOnly ? ' is-disabled' : ''}`}
                    onClick={() => {
                      if (readOnly) {
                        setError(`${v.displayName} is Read-Only right now. Enable write access in Mounty, or choose another folder.`);
                        return;
                      }
                      setError(null);
                      setTargetRoot(mount);
                      setPlan(null);
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{v.displayName}</span>
                      <span className={`status-line ${readOnly || notEnough ? 'offline' : 'online'}`}>
                        {readOnly ? 'Read-Only' : notEnough ? 'Not Enough Space' : selected ? 'Selected' : 'Ready'}
                      </span>
                    </div>
                    <DriveStorageBar volume={v} requiredBytes={selected ? plan?.summary.actionableBytes : null} />
                  </button>
                );
              })}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
            <input
              type="text"
              className="input"
              data-testid="device-target-input"
              value={targetRoot}
              onChange={(e) => {
                setTargetRoot(e.target.value);
                setPlan(null);
              }}
              placeholder={`Choose an external drive above or any ${window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'} folder…`}
              style={{ flex: 1, minWidth: 240 }}
            />
            <button type="button" className="btn btn-sm" onClick={() => void handlePickTarget()}>
              Choose Folder…
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
            <span className="muted" style={{ fontSize: 12 }}>Folder Layout:</span>
            <select
              className="input"
              style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
              value={template}
              onChange={(e) => {
                setTemplate(e.target.value as OrganizeTemplate);
                setPlan(null);
              }}
            >
              <option value="yyyy_mmm_yyyy">Year / Month (2026 / Dec - 2026)</option>
              <option value="yyyy_mm">Year / Month Number (2026 / 12)</option>
              <option value="yyyy_mm_dd">Year / Exact Date (2026 / 2026-12-16)</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            className="org-collapse-btn"
            onClick={() => setShowAdvanced((s) => !s)}
          >
            {showAdvanced ? '▾ Hide Options' : '▸ Customize Folders & Options'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="device-preview-btn"
            disabled={busy !== null}
            onClick={() => void handlePreview()}
          >
            {busy === 'scanning' ? 'Scanning…' : 'Scan & Preview Copy'}
          </button>
        </div>

        {showAdvanced && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
            <div className="org-options-grid">
              <label className="org-check">
                <input
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={(e) => {
                    setSkipDuplicates(e.target.checked);
                    setPlan(null);
                  }}
                />
                <span>Skip files already backed up</span>
              </label>
              <label className="org-check">
                <input
                  type="checkbox"
                  checked={autoIndexPhotos}
                  onChange={(e) => setAutoIndexPhotos(e.target.checked)}
                />
                <span>Show copied photos inside FOTOSK</span>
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
                <span>Put Screenshots in separate folder</span>
              </label>
              <label className="org-check">
                <input
                  type="checkbox"
                  checked={includeDownloadsAndDocs}
                  onChange={(e) => {
                    setIncludeDownloadsAndDocs(e.target.checked);
                    setPlan(null);
                  }}
                />
                <span>Also include Documents &amp; Downloads</span>
              </label>
            </div>
          </div>
        )}
      </div>

      {error && <div className="note error">{error}</div>}
      {notice && <div className="note good">{notice}</div>}
      {plan &&
        typeof targetVolume?.freeBytes === 'number' &&
        plan.summary.actionableBytes > targetVolume.freeBytes && (
          <div className="note error" data-testid="device-low-space-warning">
            Not enough free space on <b>{targetVolume.displayName}</b>: needs {formatByteCount(plan.summary.actionableBytes)} but only {formatByteCount(targetVolume.freeBytes)} free. Free up space, enable Read-Write (e.g. via Mounty) on a larger volume, or pick another drive.
          </div>
        )}
      {progress && (
        <OrganizeProgressCard progress={progress} onCancel={() => void window.gphotos?.cancelOrganizeJob()} />
      )}
      {lastReport && (
        <OrganizeVerificationReportCard job={lastReport} onClose={() => setLastReport(null)} />
      )}
      {plan && (
        <OrganizePlanPreviewCard
          plan={plan}
          applyLabel={busy === 'copying' ? 'Copying…' : 'Copy New Items to Drive'}
          busy={busy !== null}
          insufficientSpace={
            typeof targetVolume?.freeBytes === 'number' && plan.summary.actionableBytes > targetVolume.freeBytes
          }
          onApply={() => void handleExecute()}
        />
      )}

      <OrganizeJobsList
        jobs={jobs}
        busyId={busy}
        onUndo={(id) => void handleUndo(id)}
        onSelectReport={(job) => setLastReport(job)}
      />
    </div>
  );
}

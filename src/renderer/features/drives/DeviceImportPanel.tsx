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
import { OrganizeJobsList, OrganizePlanPreviewCard, OrganizeProgressCard } from './OrganizeShared';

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
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const writableVolumes = useMemo(
    () => volumes.filter((v) => v.isOnline && !v.isReadOnly && v.lastMountPath),
    [volumes]
  );

  const refreshDevices = useCallback(async () => {
    if (!window.gphotos) return;
    setError(null);
    const snap = await window.gphotos.listConnectedDevicesForImport();
    setDiscovery(snap);
    setSelectedDeviceId((prev) => prev || snap.devices[0]?.deviceId || '');
  }, []);

  useEffect(() => {
    void refreshDevices();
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
      setNotice(
        `Finished copying ${job.summary.actionableCount.toLocaleString()} items from ${src.label} to ${job.targetRoot} (${job.status}).`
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
            <div className="ovc-title">Connected Mobile Phones &amp; SD Cards</div>
            <div className="ovc-sub">
              Detects USB iPhones/iPads (ImageCaptureCore), Android devices (ADB / MTP), SD cards, or any phone folder and copies Photos, Live Photos, Videos, Screenshots, Documents, and Downloads straight into structured folders.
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
              No USB phones or SD cards detected yet. Unlock your iPhone &amp; tap <b>Trust</b>, connect Android with USB File Transfer/ADB, or click <b>Pick Folder…</b>.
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
                        · {dev.transport.toUpperCase()}
                        {dev.requiresUnlock ? ' · Unlock required' : ''}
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

        {!discovery.adbAvailable && discovery.adbHint && (
          <div className="muted" style={{ fontSize: 11.5, marginTop: 10 }}>{discovery.adbHint}</div>
        )}
      </div>

      <div className="drive-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
        <div className="org-form-row">
          <label className="org-label">Target Drive / Destination Folder</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input"
              data-testid="device-target-input"
              value={targetRoot}
              onChange={(e) => {
                setTargetRoot(e.target.value);
                setPlan(null);
              }}
              placeholder="/Volumes/MyDrive"
              style={{ flex: 1, minWidth: 240 }}
            />
            <button type="button" className="btn btn-sm" onClick={() => void handlePickTarget()}>
              Browse…
            </button>
            {writableVolumes.slice(0, 3).map((v) => (
              <button
                key={v.volumeId}
                type="button"
                className="pill"
                onClick={() => {
                  if (v.lastMountPath) setTargetRoot(v.lastMountPath);
                  setPlan(null);
                }}
              >
                Use {v.displayName}
              </button>
            ))}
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
            <span>Copy Documents &amp; Downloads into categorized folders</span>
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
            <span>Separate Screenshots folder</span>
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
            <span>Skip duplicates already backed up (SHA-256)</span>
          </label>
          <label className="org-check">
            <input
              type="checkbox"
              checked={autoIndexPhotos}
              onChange={(e) => setAutoIndexPhotos(e.target.checked)}
            />
            <span>Add organized Photos folder to FOTOSK Library</span>
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Folder Structure:</span>
            <select
              className="input"
              style={{ width: 'auto' }}
              value={template}
              onChange={(e) => {
                setTemplate(e.target.value as OrganizeTemplate);
                setPlan(null);
              }}
            >
              <option value="yyyy_mmm_yyyy">YYYY / MMM - YYYY (Google Photos style)</option>
              <option value="yyyy_mm">YYYY / MM</option>
              <option value="yyyy_mm_dd">YYYY / YYYY-MM-DD</option>
            </select>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="device-preview-btn"
            disabled={busy !== null}
            onClick={() => void handlePreview()}
          >
            {busy === 'scanning' ? 'Scanning Device…' : 'Scan & Preview Copy'}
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
          applyLabel={busy === 'copying' ? 'Copying…' : 'Copy New Items to Drive'}
          busy={busy !== null}
          onApply={() => void handleExecute()}
        />
      )}

      <OrganizeJobsList jobs={jobs} busyId={busy} onUndo={(id) => void handleUndo(id)} />
    </div>
  );
}

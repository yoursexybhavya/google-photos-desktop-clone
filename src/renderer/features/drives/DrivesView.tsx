import React, { useCallback, useEffect, useState } from 'react';
import type {
  ConnectedDeviceRecord,
  DrivesSnapshot,
  OfflineCacheStats,
  OrganizeJobProgress,
  OrganizeJobRecord,
  RealtimeScanStatus,
  ScanSummary,
  VolumeRecord,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';
import { DeviceImportPanel } from './DeviceImportPanel';
import { DriveOrganizerPanel } from './DriveOrganizerPanel';
import {
  DriveStorageBar,
  OrganizeProgressCard,
  OrganizeVerificationReportCard,
  formatByteCount,
} from './OrganizeShared';

function formatTime(ms: number | null): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString();
}

export function DrivesView(): React.ReactElement {
  const [subTab, setSubTab] = useState<'library' | 'phone' | 'arrange'>('library');
  const [snapshot, setSnapshot] = useState<DrivesSnapshot>({ volumes: [], watchRoots: [] });
  const [phones, setPhones] = useState<ConnectedDeviceRecord[]>([]);
  const [cacheStats, setCacheStats] = useState<OfflineCacheStats | null>(null);
  const [organizeJobs, setOrganizeJobs] = useState<OrganizeJobRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<ScanSummary | null>(null);
  const [copyProgress, setCopyProgress] = useState<OrganizeJobProgress | null>(null);
  const [lastCopyReport, setLastCopyReport] = useState<OrganizeJobRecord | null>(null);
  const [dropTargetVolId, setDropTargetVolId] = useState<string | null>(null);
  const [expandedDetailsId, setExpandedDetailsId] = useState<string | null>(null);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeScanStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const pList = window.gphotos
      .listDrives()
      .then((data) => setSnapshot(data))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    const pStats = window.gphotos
      .getOfflineCacheStats()
      .then((stats) => setCacheStats(stats))
      .catch(() => undefined);
    const pJobs = window.gphotos
      .listOrganizeJobs()
      .then((jobs) => setOrganizeJobs(jobs))
      .catch(() => undefined);
    const pDevs = Promise.race([
      window.gphotos.listConnectedDevicesForImport(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
    ])
      .then((devSnap) => {
        if (devSnap) {
          setPhones(devSnap.devices.filter((d) => d.kind === 'ios_usb' || d.kind === 'android_adb'));
        }
      })
      .catch(() => undefined);
    const pRt = window.gphotos
      .getRealtimeScanStatus()
      .then((rtStatus) => {
        if (rtStatus) setRealtimeStatus(rtStatus);
      })
      .catch(() => undefined);
    await Promise.all([pList, pStats, pJobs, pDevs, pRt]);
  }, []);

  useEffect(() => {
    void refresh();
    const unsubDrives = window.gphotos?.onDrivesUpdated(() => {
      void refresh();
    });
    const unsubRealtime = window.gphotos?.onRealtimeScanStatus((st) => {
      setRealtimeStatus(st);
      if (!st.scanning) {
        void refresh();
      }
    });
    const unsubCache = window.gphotos?.onOfflineCacheProgress((st) => {
      setCacheStats(st);
    });
    const unsubCopy = window.gphotos?.onOrganizeProgress((p) => {
      if (subTab === 'library') {
        setCopyProgress(p.done ? null : p);
      }
    });
    return () => {
      unsubDrives?.();
      unsubRealtime?.();
      unsubCache?.();
      unsubCopy?.();
    };
  }, [refresh, subTab]);

  const runDirectCopyToVolume = async (v: VolumeRecord, sourcePaths: string[], knownTotalBytes?: number) => {
    if (!window.gphotos || !v.lastMountPath) return;
    if (v.isReadOnly) {
      setError(`${v.displayName} is Read-Only right now. Enable write access in Mounty, or choose another drive.`);
      return;
    }
    setError(null);
    let totalBytes = knownTotalBytes;
    if (totalBytes == null) {
      const measured = await window.gphotos.measureItemsToCopy(sourcePaths);
      if (measured.fileCount === 0) {
        setError('No files found in the dropped items.');
        return;
      }
      totalBytes = measured.totalBytes;
    }
    if (typeof v.freeBytes === 'number' && totalBytes > v.freeBytes) {
      setError(
        `Not enough free space on ${v.displayName}: selected items need ${formatByteCount(totalBytes)}, but only ${formatByteCount(v.freeBytes)} is available.`
      );
      return;
    }
    setBusyId(`__copy__${v.volumeId}`);
    try {
      const job = await window.gphotos.copyItemsToDrive({
        sourcePaths,
        targetDir: v.lastMountPath,
        targetLabel: `Copy to ${v.displayName}`,
      });
      setLastCopyReport(job);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
      setCopyProgress(null);
    }
  };

  const handleCopyFilesClick = async (v: VolumeRecord) => {
    if (!window.gphotos) return;
    if (v.isReadOnly) {
      setError(`${v.displayName} is Read-Only right now. Remount it Read-Write in Mounty to copy files onto it.`);
      return;
    }
    setError(null);
    const picked = await window.gphotos.pickItemsToCopy();
    if (!picked || picked.paths.length === 0) return;
    await runDirectCopyToVolume(v, picked.paths, picked.totalBytes);
  };

  const handleWarmCache = async () => {
    if (!window.gphotos) return;
    setError(null);
    const stats = await window.gphotos.warmOfflineCache();
    setCacheStats(stats);
  };

  const handleAddFolder = async () => {
    if (!window.gphotos) return;
    setError(null);
    const chosen = await window.gphotos.pickFolder();
    if (!chosen) return;
    setBusyId('__adding__');
    try {
      const summary = await window.gphotos.addWatchRoot(chosen);
      setLastSummary(summary);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRescan = async (rootId: string) => {
    if (!window.gphotos) return;
    setError(null);
    setBusyId(rootId);
    try {
      const summary = await window.gphotos.scanWatchRoot(rootId);
      setLastSummary(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
    void refresh();
  };

  const handleRemove = async (rootId: string) => {
    if (!window.gphotos) return;
    await window.gphotos.removeWatchRoot(rootId);
    await refresh();
  };

  return (
    <div data-testid="drives-view" style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 880 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div className="segmented" style={{ display: 'inline-flex', gap: 6 }}>
          <button
            type="button"
            data-testid="drives-tab-library"
            className={`pill${subTab === 'library' ? ' is-active' : ''}`}
            onClick={() => setSubTab('library')}
          >
            <Icon name="drives" size={14} />
            Your Drives
          </button>
          <button
            type="button"
            data-testid="drives-tab-phone"
            className={`pill${subTab === 'phone' ? ' is-active' : ''}`}
            onClick={() => setSubTab('phone')}
          >
            <Icon name="camera" size={14} />
            Import from Phone
          </button>
          <button
            type="button"
            data-testid="drives-tab-arrange"
            className={`pill${subTab === 'arrange' ? ' is-active' : ''}`}
            onClick={() => setSubTab('arrange')}
          >
            <Icon name="folder" size={14} />
            Organize Drive
          </button>
        </div>

        {subTab === 'library' && (
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void handleAddFolder()}
            className="btn btn-accent-ghost"
          >
            <Icon name="folder" size={15} />
            {busyId === '__adding__' ? 'Adding…' : '+ Add Photos Folder'}
          </button>
        )}
      </div>

      {subTab === 'phone' ? (
        <DeviceImportPanel volumes={snapshot.volumes} jobs={organizeJobs} onJobsChanged={() => void refresh()} />
      ) : subTab === 'arrange' ? (
        <DriveOrganizerPanel volumes={snapshot.volumes} jobs={organizeJobs} onJobsChanged={() => void refresh()} />
      ) : (
        <>
          <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
            View connected external drives, phones, and photo folders. FOTOSK keeps your originals untouched where they are and remembers disconnected drives automatically.
          </div>

      {error && (
        <div className="note error">{error}</div>
      )}

      {copyProgress && (
        <OrganizeProgressCard progress={copyProgress} onCancel={() => void window.gphotos?.cancelOrganizeJob()} />
      )}

      {lastCopyReport && (
        <OrganizeVerificationReportCard job={lastCopyReport} onClose={() => setLastCopyReport(null)} />
      )}

      {realtimeStatus && (
        <div className="offline-vault-card" data-testid="realtime-scan-card">
          <div className="ovc-head">
            <div>
              <div className="ovc-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Real-Time Connected Device Scan</span>
                <span className={`status-line ${realtimeStatus.scanning ? 'external' : realtimeStatus.autoScanConnected ? 'online' : 'offline'}`}>
                  {realtimeStatus.scanning
                    ? `Scanning ${realtimeStatus.activeLabel ?? 'devices'}…`
                    : realtimeStatus.autoScanConnected
                      ? 'Live Auto-Scan On'
                      : 'Paused'}
                </span>
              </div>
              <div className="ovc-sub">
                {realtimeStatus.scanning
                  ? `Scanning ${realtimeStatus.activeLabel ?? 'connected drive'} in real time (${realtimeStatus.queuedCount} queued)…`
                  : realtimeStatus.lastScanSummary
                    ? `Last live scan checked ${realtimeStatus.lastScanSummary.totalScanned.toLocaleString()} items (${realtimeStatus.lastScanSummary.newlyIndexed.toLocaleString()} new, ${realtimeStatus.lastScanSummary.movedMatched.toLocaleString()} relinked).`
                    : 'Automatically detects and scans connected external drives and phones when FOTOSK opens or whenever a device is plugged in.'}
              </div>
            </div>
            {realtimeStatus.scanning ? (
              <button
                type="button"
                data-testid="stop-connected-scan-btn"
                onClick={async () => {
                  const next = await window.gphotos?.stopRealtimeScan?.();
                  if (next) setRealtimeStatus(next);
                }}
                className="btn btn-sm btn-danger"
              >
                Stop Scan
              </button>
            ) : (
              <button
                type="button"
                data-testid="scan-connected-now-btn"
                disabled={busyId !== null}
                onClick={async () => {
                  if (!window.gphotos) return;
                  setError(null);
                  const next = await window.gphotos.scanConnectedNow();
                  setRealtimeStatus(next);
                }}
                className="btn btn-sm btn-primary"
              >
                <Icon name="refresh" size={13} />
                Scan Connected Now
              </button>
            )}
          </div>
          {realtimeStatus.scanning && (
            <div className="psc-bar" style={{ marginTop: 10 }}>
              <div className="psc-fill is-active is-indeterminate" />
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 10, fontSize: 12.5, color: 'var(--ink-2)' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={realtimeStatus.autoScanConnected}
                onChange={async (e) => {
                  const next = await window.gphotos?.setRealtimeScanSettings({ autoScanConnected: e.target.checked });
                  if (next) setRealtimeStatus(next);
                }}
              />
              Auto-scan connected devices &amp; folders on open and plug-in
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={realtimeStatus.autoIndexNewDrives}
                onChange={async (e) => {
                  const next = await window.gphotos?.setRealtimeScanSettings({ autoIndexNewDrives: e.target.checked });
                  if (next) setRealtimeStatus(next);
                }}
              />
              Auto-add newly connected drives into FOTOSK
            </label>
          </div>
        </div>
      )}

      {cacheStats && cacheStats.totalEligible > 0 && (
        <div className="offline-vault-card" data-testid="offline-vault-card">
          <div className="ovc-head">
            <div>
              <div className="ovc-title">Offline Photo Viewing</div>
              <div className="ovc-sub">
                {cacheStats.cachedGrid.toLocaleString()} of {cacheStats.totalEligible.toLocaleString()} thumbnails saved on this {window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'} so you can still browse People, Places, and Photos when your drives are unplugged.
              </div>
            </div>
            {cacheStats.warming ? (
              <button
                type="button"
                data-testid="drives-stop-cache-btn"
                onClick={() => void window.gphotos?.stopOfflineCacheWarm?.()}
                className="btn btn-sm btn-danger"
              >
                Stop ({cacheStats.warmProcessed}/{cacheStats.warmTotal})
              </button>
            ) : (
              <button
                type="button"
                data-testid="drives-warm-cache-btn"
                disabled={
                  cacheStats.cachedGrid >= cacheStats.totalEligible ||
                  (snapshot.volumes.length > 0 && !snapshot.volumes.some((v) => v.isOnline))
                }
                onClick={() => void handleWarmCache()}
                className="btn btn-sm btn-accent-ghost"
              >
                {cacheStats.cachedGrid >= cacheStats.totalEligible
                  ? '100% Offline Ready'
                  : 'Save All Offline'}
              </button>
            )}
          </div>
          {cacheStats.warming && cacheStats.warmTotal > 0 && (
            <div className="psc-bar" style={{ marginTop: 10 }}>
              <div
                className="psc-fill is-active"
                style={{ width: `${Math.min(100, Math.round((cacheStats.warmProcessed / cacheStats.warmTotal) * 100))}%` }}
              />
            </div>
          )}
        </div>
      )}

      {lastSummary && (
        <div className="note good">
          Folder updated: {lastSummary.totalScanned.toLocaleString()} items checked ·{' '}
          {lastSummary.newlyIndexed.toLocaleString()} new added
          {lastSummary.markedMissing > 0 ? ` · ${lastSummary.markedMissing} removed` : ''}
        </div>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="connected-phones-list">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <h2 className="section-title" style={{ marginBottom: 2 }}>Connected Phones &amp; Devices ({phones.length})</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              iPhone, iPad, or Android phones connected over USB for direct photo &amp; video import.
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void refresh()} disabled={busyId !== null}>
            <Icon name="refresh" size={13} />
            Refresh
          </button>
        </div>
        {phones.length === 0 ? (
          <div className="empty-state">
            No phone currently detected over USB. Connect your iPhone (unlock &amp; tap <strong>Trust</strong>) or Android phone, or use <strong>Import from Phone</strong> above.
          </div>
        ) : (
          phones.map((p) => (
            <div key={p.deviceId} className="drive-card" data-testid={`phone-row-${p.deviceId}`}>
              <div className="dc-main">
                <div className="dc-title">
                  <span className="drive-ic"><Icon name="camera" size={16} /></span>
                  <b>{p.name}</b>
                  <span className={`status-line ${p.requiresUnlock ? 'offline' : 'online'}`}>
                    {p.requiresUnlock ? 'Unlock Required' : 'Connected'}
                  </span>
                  {typeof p.itemCount === 'number' && p.itemCount > 0 && (
                    <span className="status-line external">
                      {p.itemCount.toLocaleString()} photos &amp; videos
                    </span>
                  )}
                </div>
                <div className="dc-sub">
                  {p.hint ?? `Ready to copy photos & videos onto your drive or ${window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'}`}
                </div>
              </div>
              <div className="dc-actions">
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setSubTab('phone')}>
                  Copy Photos &amp; Videos
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      {(() => {
        const externalVolumes = snapshot.volumes.filter((v) => v.isExternal);
        if (externalVolumes.length === 0) return null;
        return (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="known-volumes-list">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div>
                <h2 className="section-title" style={{ marginBottom: 2 }}>External Drives &amp; Storage ({externalVolumes.length})</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  Drop files onto a writable drive or click Copy Files Here.
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => void refresh()} disabled={busyId !== null}>
                <Icon name="refresh" size={13} />
                Refresh
              </button>
            </div>
            {externalVolumes.map((v) => {
              const isWatched = snapshot.watchRoots.some((r) => r.volumeId === v.volumeId);
              const showDetails = expandedDetailsId === v.volumeId;
              const isLowSpace = v.isOnline && typeof v.freeBytes === 'number' && v.totalBytes && v.freeBytes / v.totalBytes < 0.12;
              return (
                <div
                  key={v.volumeId}
                  className={`drive-card${dropTargetVolId === v.volumeId ? ' is-drop-target' : ''}`}
                  data-testid={`volume-row-${v.volumeId}`}
                  onDragOver={(e) => {
                    if (!v.isOnline || v.isReadOnly) return;
                    e.preventDefault();
                    setDropTargetVolId(v.volumeId);
                  }}
                  onDragLeave={() => {
                    if (dropTargetVolId === v.volumeId) setDropTargetVolId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropTargetVolId(null);
                    const paths: string[] = [];
                    for (const f of Array.from(e.dataTransfer.files)) {
                      const p = (f as File & { path?: string }).path;
                      if (p) paths.push(p);
                    }
                    if (paths.length > 0) {
                      void runDirectCopyToVolume(v, paths);
                    } else {
                      setError('Use "Copy Files Here…" to pick files or folders for this drive.');
                    }
                  }}
                >
                  <div className="dc-main" style={{ flex: 1 }}>
                    <div className="dc-title">
                      <span className="drive-ic"><Icon name="usb" size={16} /></span>
                      <b>{v.displayName}</b>
                      <span className={`status-line ${v.isOnline ? 'online' : 'offline'}`}>
                        {v.isOnline ? 'Connected (Online)' : 'Disconnected'}
                      </span>
                      <span className={`status-line ${v.isReadOnly ? 'offline' : 'external'}`}>
                        {v.isReadOnly ? 'Read-Only (Mounty needed to write)' : 'Ready to Write'}
                      </span>
                      {isLowSpace && !v.isReadOnly && (
                        <span className="status-line offline">Low Space</span>
                      )}
                    </div>
                    <DriveStorageBar volume={v} />
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="org-collapse-btn"
                        style={{ fontSize: 11.5 }}
                        onClick={() => setExpandedDetailsId(showDetails ? null : v.volumeId)}
                      >
                        {showDetails ? '▾ Hide Details' : '▸ Drive Path & Format'}
                      </button>
                      {showDetails && (
                        <div className="dc-sub" style={{ marginTop: 2 }}>
                          Format: {v.fsType.toUpperCase()}
                          {v.lastMountPath ? <> · Folder: <span className="code">{v.lastMountPath}</span></> : null} · ID:{' '}
                          <span className="code">{v.volumeId}</span>
                        </div>
                      )}
                    </div>
                  </div>
                  {v.isOnline && v.lastMountPath && (
                    <div className="dc-actions" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${v.isReadOnly ? '' : 'btn-primary'}`}
                        disabled={busyId !== null || v.isReadOnly}
                        title={v.isReadOnly ? 'Drive is Read-Only — enable write in Mounty first' : 'Pick photos, videos, or folders to copy onto this drive'}
                        onClick={() => void handleCopyFilesClick(v)}
                      >
                        {v.isReadOnly
                          ? 'Read-Only Drive'
                          : busyId === `__copy__${v.volumeId}`
                            ? 'Copying…'
                            : 'Copy Files Here…'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => v.lastMountPath && void window.gphotos?.openPathInFinder(v.lastMountPath)}
                      >
                        {window.gphotos?.platform === 'win32' ? 'Open in File Explorer' : 'Open in Finder'}
                      </button>
                      {!isWatched && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busyId !== null}
                          onClick={async () => {
                            if (!window.gphotos || !v.lastMountPath) return;
                            setError(null);
                            setBusyId(`__vol__${v.volumeId}`);
                            try {
                              const summary = await window.gphotos.addWatchRoot(v.lastMountPath);
                              setLastSummary(summary);
                              await refresh();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusyId(null);
                            }
                          }}
                        >
                          {busyId === `__vol__${v.volumeId}` ? 'Adding…' : '+ Show Photos in App'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })()}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <h2 className="section-title" style={{ marginBottom: 2 }}>Photo Folders in FOTOSK ({snapshot.watchRoots.length})</h2>
          <div className="muted" style={{ fontSize: 12 }}>
            FOTOSK displays photos from these folders without moving or changing your original files.
          </div>
        </div>
        {snapshot.watchRoots.length === 0 ? (
          <div className="empty-state">
            No photo folders added yet. Click <strong>“+ Add Photos Folder”</strong> above to display photos from any folder or drive inside FOTOSK.
          </div>
        ) : (
          snapshot.watchRoots.map((root) => {
            const vol = snapshot.volumes.find((v) => v.volumeId === root.volumeId);
            const fullSourcePath = vol?.lastMountPath
              ? root.relativeRootPath
                ? `${vol.lastMountPath.replace(/\/+$/, '')}/${root.relativeRootPath}`
                : vol.lastMountPath
              : root.relativeRootPath || root.label;
            return (
              <div key={root.rootId} className="drive-card" data-testid={`watch-root-${root.rootId}`}>
                <div className="dc-main">
                  <div className="dc-title">
                    <span className="drive-ic"><Icon name="folder" size={17} /></span>
                    <b>{root.label}</b>
                    {vol && (
                      <span className="status-line external">
                        Source: {vol.displayName} ({vol.fsType.toUpperCase()})
                      </span>
                    )}
                    <span className={`status-line ${vol?.isOnline ? 'online' : 'offline'}`}>
                      {vol?.isOnline ? 'Connected (Online)' : 'Drive Offline'}
                    </span>
                  </div>
                  <div className="dc-sub">
                    Path: <span className="code">{fullSourcePath}</span> ·{' '}
                    <span className="tnum">{root.mediaCount.toLocaleString()}</span> photos &amp; videos · Updated {formatTime(root.lastScanAt)}
                  </div>
                </div>
                <div className="dc-actions">
                  {vol?.isOnline && vol.lastMountPath && (
                    <button
                      type="button"
                      onClick={() => void window.gphotos?.openPathInFinder(fullSourcePath)}
                      className="btn btn-sm"
                    >
                      {window.gphotos?.platform === 'win32' ? 'Open in File Explorer' : 'Open in Finder'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId !== null || !vol?.isOnline}
                    onClick={() => void handleRescan(root.rootId)}
                    className="btn btn-sm"
                  >
                    <Icon name="refresh" size={14} />
                    {busyId === root.rootId ? 'Updating…' : 'Update'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    title="Removes folder from FOTOSK view only — does not delete any files on your drive"
                    onClick={() => void handleRemove(root.rootId)}
                    className="btn btn-sm"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>
        </>
      )}
    </div>
  );
}

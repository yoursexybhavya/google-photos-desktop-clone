import React, { useCallback, useEffect, useState } from 'react';
import type { DrivesSnapshot, OfflineCacheStats, OrganizeJobRecord, ScanSummary } from '../../../shared/platform-bridge';
import { Icon, type IconName } from '../../icons';
import { DeviceImportPanel } from './DeviceImportPanel';
import { DriveOrganizerPanel } from './DriveOrganizerPanel';

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatTime(ms: number | null): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString();
}

export function DrivesView(): React.ReactElement {
  const [subTab, setSubTab] = useState<'library' | 'phone' | 'arrange'>('library');
  const [snapshot, setSnapshot] = useState<DrivesSnapshot>({ volumes: [], watchRoots: [] });
  const [cacheStats, setCacheStats] = useState<OfflineCacheStats | null>(null);
  const [organizeJobs, setOrganizeJobs] = useState<OrganizeJobRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<ScanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const [data, stats, jobs] = await Promise.all([
      window.gphotos.listDrives(),
      window.gphotos.getOfflineCacheStats(),
      window.gphotos.listOrganizeJobs().catch(() => []),
    ]);
    setSnapshot(data);
    setCacheStats(stats);
    setOrganizeJobs(jobs);
  }, []);

  useEffect(() => {
    void refresh();
    const unsubDrives = window.gphotos?.onDrivesUpdated(() => {
      void refresh();
    });
    const unsubCache = window.gphotos?.onOfflineCacheProgress((st) => {
      setCacheStats(st);
    });
    return () => {
      unsubDrives?.();
      unsubCache?.();
    };
  }, [refresh]);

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
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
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
            Library Drives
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
            Arrange Drive
          </button>
        </div>

        {subTab === 'library' && (
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void handleAddFolder()}
            className="btn btn-accent-ghost"
          >
            <Icon name="usb" size={15} />
            {busyId === '__adding__' ? 'Indexing…' : 'Add Folder / External Drive'}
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
            Folders and external drives are indexed strictly read-only in-place using Volume UUIDs.
          </div>

      {error && (
        <div className="note error">{error}</div>
      )}

      {cacheStats && cacheStats.totalEligible > 0 && (
        <div className="offline-vault-card">
          <div className="ovc-head">
            <div>
              <div className="ovc-title">Local Offline SSD Cache</div>
              <div className="ovc-sub">
                All People clusters, face crops, AI descriptions, search vectors, and 256px grid thumbnails persist on your Mac SSD when external drives disconnect — reconnecting never re-runs face or AI scans on already indexed photos.
              </div>
            </div>
            <button
              type="button"
              disabled={cacheStats.warming || cacheStats.cachedGrid >= cacheStats.totalEligible || !snapshot.volumes.some((v) => v.isOnline)}
              onClick={() => void handleWarmCache()}
              className="btn btn-sm btn-accent-ghost"
            >
              {cacheStats.warming
                ? `Caching ${cacheStats.warmProcessed}/${cacheStats.warmTotal}…`
                : cacheStats.cachedGrid >= cacheStats.totalEligible
                  ? '100% Offline Ready'
                  : 'Cache Thumbs for Offline'}
            </button>
          </div>
          <div className="ovc-metrics">
            <div className="ovc-metric">
              <strong className="tnum">
                {cacheStats.cachedGrid.toLocaleString()} / {cacheStats.totalEligible.toLocaleString()}
              </strong>
              <span>Grid Thumbs Cached ({Math.round((cacheStats.cachedGrid / Math.max(1, cacheStats.totalEligible)) * 100)}%)</span>
            </div>
            <div className="ovc-metric">
              <strong className="tnum">{cacheStats.facesCached.toLocaleString()}</strong>
              <span>Face-Indexed Photos Stored</span>
            </div>
            <div className="ovc-metric">
              <strong className="tnum">{cacheStats.aiAnnotated.toLocaleString()}</strong>
              <span>AI Tags Cached</span>
            </div>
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
          Scan complete in <b>{lastSummary.elapsedMs} ms</b>: {lastSummary.totalScanned} files checked ·{' '}
          {lastSummary.statMatched} fast-path hits · {lastSummary.movedMatched} renamed/moved ·{' '}
          {lastSummary.newlyIndexed} newly indexed · {lastSummary.markedMissing} missing
        </div>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h2 className="section-title">Watched Folders ({snapshot.watchRoots.length})</h2>
        {snapshot.watchRoots.length === 0 ? (
          <div className="empty-state">
            No watch roots added yet. Click <strong>“Add Folder / External Drive”</strong> to index a local folder or USB drive in-place.
          </div>
        ) : (
          snapshot.watchRoots.map((root) => {
            const vol = snapshot.volumes.find((v) => v.volumeId === root.volumeId);
            return (
              <div key={root.rootId} className="drive-card">
                <div className="dc-main">
                  <div className="dc-title">
                    <span className="drive-ic"><Icon name="folder" size={17} /></span>
                    <b>{root.label}</b>
                    <span className={`status-line ${vol?.isOnline ? 'online' : 'offline'}`}>
                      {vol?.isOnline ? 'Online' : 'Drive Offline'}
                    </span>
                    {vol?.isExternal && (
                      <span className="status-line external">
                        External ({vol.fsType.toUpperCase()}{vol.isReadOnly ? ', Read-Only' : ''})
                      </span>
                    )}
                  </div>
                  <div className="dc-sub">
                    {vol?.displayName ?? root.volumeId}: /{root.relativeRootPath} · <span className="tnum">{root.mediaCount}</span> indexed items
                    {root.offlineCount > 0 ? ` (${root.offlineCount} offline cached)` : ''} · Last scan:{' '}
                    {formatTime(root.lastScanAt)}
                  </div>
                </div>
                <div className="dc-actions">
                  <button
                    type="button"
                    disabled={busyId !== null || !vol?.isOnline}
                    onClick={() => void handleRescan(root.rootId)}
                    className="btn btn-sm"
                  >
                    <Icon name="refresh" size={14} />
                    {busyId === root.rootId ? 'Scanning…' : 'Re-scan'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleRemove(root.rootId)}
                    className="btn btn-sm btn-danger"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>

      {snapshot.volumes.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 className="section-title">Known Volumes ({snapshot.volumes.length})</h2>
          {snapshot.volumes.map((v) => {
            const ic: IconName = v.isExternal ? 'usb' : 'drives';
            return (
              <div key={v.volumeId} className="provider-row" style={{ cursor: 'default' }}>
                <span className="pr-label" style={{ gap: 10 }}>
                  <span className="drive-ic"><Icon name={ic} size={16} /></span>
                  <span>
                    <strong>{v.displayName}</strong> · UUID <span className="code">{v.volumeId}</span> · {v.fsType.toUpperCase()}
                  </span>
                </span>
                <span className="muted tnum" style={{ fontSize: 12 }}>
                  {formatBytes(v.totalBytes)} · {v.isOnline ? 'Connected' : 'Disconnected'}
                </span>
              </div>
            );
          })}
        </section>
      )}
        </>
      )}
    </div>
  );
}

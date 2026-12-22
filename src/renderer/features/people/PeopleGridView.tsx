import React, { useCallback, useEffect, useState } from 'react';
import type { FaceScanStatus, PersonClusterRecord } from '../../../shared/platform-bridge';
import { PersonDetailView } from './PersonDetailView';
import { Icon } from '../../icons';

export function PeopleGridView(): React.ReactElement {
  const [clusters, setClusters] = useState<PersonClusterRecord[]>([]);
  const [showPets, setShowPets] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [scanStatus, setScanStatus] = useState<FaceScanStatus | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [reclustering, setReclustering] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const [list, status] = await Promise.all([
      window.gphotos.listPersonClusters(showPets, includeHidden),
      window.gphotos.getFaceScanStatus(),
    ]);
    setClusters(list);
    setScanStatus(status);
  }, [showPets, includeHidden]);

  useEffect(() => {
    void refresh();
    const syncVis = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', syncVis);
    window.addEventListener('focus', syncVis);
    return () => {
      document.removeEventListener('visibilitychange', syncVis);
      window.removeEventListener('focus', syncVis);
    };
  }, [refresh]);

  useEffect(() => {
    if (!window.gphotos) return;
    return window.gphotos.onFaceScanProgress((st) => {
      setScanStatus(st);
      void window.gphotos?.listPersonClusters(showPets, includeHidden).then(setClusters);
      if (!st.running && st.processedInRun > 0) {
        setStatusMsg(
          `Finished scanning ${st.processedInRun.toLocaleString()} photos · ${st.facesInRun.toLocaleString()} new faces · ${st.clustersTotal.toLocaleString()} people`
        );
      }
    });
  }, [showPets, includeHidden]);

  const active = clusters.find((c) => c.clusterId === selectedId);
  if (active) {
    return (
      <PersonDetailView
        cluster={active}
        allClusters={clusters}
        onBack={() => setSelectedId(null)}
        onUpdated={(focusClusterId) => {
          void refresh();
          if (focusClusterId) setSelectedId(focusClusterId);
        }}
      />
    );
  }

  const handleStartScan = async () => {
    if (!window.gphotos) return;
    setStatusMsg(null);
    const st = await window.gphotos.startFaceScan(showPets);
    setScanStatus(st);
  };

  const handleStopScan = async () => {
    if (!window.gphotos) return;
    const st = await window.gphotos.stopFaceScan();
    setScanStatus(st);
  };

  const handleRecluster = async () => {
    if (!window.gphotos || reclustering) return;
    setReclustering(true);
    setStatusMsg(null);
    try {
      const res = await window.gphotos.reclusterFaces();
      await refresh();
      setStatusMsg(
        `Re-clustered ${res.facesAssigned.toLocaleString()} quality-verified faces into ${res.clustersCount.toLocaleString()} clean people groups (zero drive rescan needed).`
      );
    } finally {
      setReclustering(false);
    }
  };

  const handleResetScan = async () => {
    if (!window.gphotos || resetting) return;
    setResetting(true);
    setStatusMsg(null);
    try {
      const st = await window.gphotos.resetFaceScan();
      setScanStatus(st);
      await refresh();
      setStatusMsg('Face detections reset. Click “Scan Faces” to build fresh 5-point aligned clusters.');
    } finally {
      setResetting(false);
    }
  };

  const scanning = Boolean(scanStatus?.running);
  const totalOnline = scanStatus?.totalOnlineEligible ?? 0;
  const scannedOnline = scanStatus?.scannedOnline ?? 0;
  const remainingOnline = scanStatus?.remainingOnline ?? 0;
  const pct = totalOnline > 0 ? Math.min(100, Math.round((scannedOnline / totalOnline) * 100)) : 0;

  return (
    <div data-testid="people-grid-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="people-toolbar">
        <div className="people-filters">
          <label className="provider-row" style={{ cursor: 'pointer', width: 'auto' }}>
            <input type="checkbox" checked={showPets} onChange={(e) => setShowPets(e.target.checked)} />
            <span>Pets</span>
          </label>
          <label className="provider-row" style={{ cursor: 'pointer', width: 'auto' }}>
            <input type="checkbox" checked={includeHidden} onChange={(e) => setIncludeHidden(e.target.checked)} />
            <span>Show hidden</span>
          </label>
          {clusters.length > 0 && (
            <span className="people-summary-pill tnum">
              {clusters.length} {clusters.length === 1 ? 'person' : 'people'} ·{' '}
              {(scanStatus?.facesTotal ?? 0).toLocaleString()} faces
            </span>
          )}
        </div>

        <div className="people-actions">
          {(scanStatus?.facesTotal ?? 0) > 0 && !scanning && (
            <>
              <button
                type="button"
                data-testid="people-recluster-btn"
                disabled={reclustering || resetting}
                onClick={() => void handleRecluster()}
                className="btn btn-sm"
                title="Refine people groups cleanly from locally cached face embeddings without rescanning drives"
              >
                <Icon name="people" size={14} />
                {reclustering ? 'Grouping…' : 'Re-cluster'}
              </button>
              <button
                type="button"
                disabled={resetting || reclustering}
                onClick={() => void handleResetScan()}
                className="btn btn-sm"
                title="Clear old auto-detected faces (keeps manual splits) and prepare a clean rescan"
              >
                <Icon name="refresh" size={14} />
                {resetting ? 'Resetting…' : 'Rebuild Faces'}
              </button>
            </>
          )}
          {scanning ? (
            <button type="button" onClick={() => void handleStopScan()} className="btn btn-danger btn-sm">
              Stop Scan
            </button>
          ) : (
            <button
              type="button"
              disabled={resetting || (totalOnline > 0 && remainingOnline === 0)}
              onClick={() => void handleStartScan()}
              className="btn btn-accent-ghost"
            >
              <Icon name="scan" size={15} />
              {remainingOnline > 0
                ? `Scan Faces (${remainingOnline.toLocaleString()} left)`
                : totalOnline > 0
                  ? 'All Online Photos Scanned'
                  : 'Scan Faces (On-Device)'}
            </button>
          )}
        </div>
      </div>

      {(reclustering || resetting) && (
        <div className="task-progress-banner" role="status">
          <div className="task-progress-head">
            <span style={{ fontWeight: 600 }}>
              {reclustering ? 'Re-clustering people groups from cached embeddings…' : 'Resetting face index…'}
            </span>
          </div>
          <div className="psc-bar">
            <div className="psc-fill is-active is-indeterminate" />
          </div>
        </div>
      )}

      {scanStatus && (scanning || scanStatus.lastError || (scanStatus.unscannedOffline ?? 0) > 0 || (totalOnline > 0 && remainingOnline > 0)) && (
        <div className="people-scan-card">
          <div className="psc-top">
            <div className="psc-title">
              <strong>
                {scanning
                  ? `Scanning faces locally with ${window.gphotos?.platform === 'win32' ? 'SCRFD' : 'Apple Vision'} + 5-point ArcFace…`
                  : remainingOnline === 0
                    ? 'Face index up to date for connected drives'
                    : `${remainingOnline.toLocaleString()} online photos waiting for face detection`}
              </strong>
              <span className="tnum muted">
                {scannedOnline.toLocaleString()} / {totalOnline.toLocaleString()} ({pct}%)
              </span>
            </div>
            <div className="psc-bar">
              <div className={`psc-fill${scanning ? ' is-active' : ''}`} style={{ width: `${pct}%` }} />
            </div>
            {(scanStatus.unscannedOffline ?? 0) > 0 && (
              <div className="psc-sub">
                {scanStatus.unscannedOffline.toLocaleString()} photos live on disconnected hard drives — existing face clusters stay cached on your {window.gphotos?.platform === 'win32' ? 'PC SSD' : 'Mac SSD'} and won’t re-scan already indexed photos when you reconnect.
              </div>
            )}
            {scanStatus.lastError && <div className="note error">{scanStatus.lastError}</div>}
          </div>
        </div>
      )}

      {statusMsg && <div className="note good">{statusMsg}</div>}

      {clusters.length === 0 ? (
        <div className="empty-state">
          {scanning ? (
            <>Finding faces in your photos — groups will appear live right here as batches finish.</>
          ) : (
            <>
              No face groups detected yet. Click <strong>“Scan Faces”</strong> to cluster people locally on your {window.gphotos?.platform === 'win32' ? 'PC' : 'Mac'} with zero cloud API cost.
            </>
          )}
        </div>
      ) : (
        <div className="people-grid">
          {clusters.map((c) => (
            <button
              key={c.clusterId}
              type="button"
              data-testid={`person-card-${c.clusterId}`}
              onClick={() => setSelectedId(c.clusterId)}
              className={`person-card${c.hideMode !== 'none' ? ' is-hidden-mode' : ''}`}
            >
              <div className="face-avatar">
                {c.coverFaceUrl ? (
                  <img src={c.coverFaceUrl} loading="lazy" alt={c.name ?? ''} />
                ) : (
                  <span className="face-avatar-fallback">{(c.name?.[0] ?? '?').toUpperCase()}</span>
                )}
              </div>
              <div className={`pc-name truncate${c.name ? '' : ' is-unnamed'}`}>
                {c.name || (c.entityType === 'pet' ? 'Unnamed pet' : 'Add a name')}
              </div>
              <div className="pc-sub tnum">
                {c.faceCount} {c.faceCount === 1 ? 'face' : 'faces'}
                {c.hideMode === 'blocked' ? ' · Hidden' : c.hideMode === 'show_less' ? ' · Less' : ''}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

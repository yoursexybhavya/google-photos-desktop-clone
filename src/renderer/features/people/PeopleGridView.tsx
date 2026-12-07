import React, { useCallback, useEffect, useState } from 'react';
import type { PersonClusterRecord } from '../../../shared/platform-bridge';
import { PersonDetailView } from './PersonDetailView';
import { Icon } from '../../icons';

export function PeopleGridView(): React.ReactElement {
  const [clusters, setClusters] = useState<PersonClusterRecord[]>([]);
  const [showPets, setShowPets] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const list = await window.gphotos.listPersonClusters(showPets, false);
    setClusters(list);
  }, [showPets]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const active = clusters.find((c) => c.clusterId === selectedId);
  if (active) {
    return <PersonDetailView cluster={active} onBack={() => setSelectedId(null)} onUpdated={() => void refresh()} />;
  }

  const handleScan = async () => {
    if (!window.gphotos) return;
    setScanning(true);
    setStatusMsg(null);
    try {
      const res = await window.gphotos.scanFaces(showPets);
      setStatusMsg(`Scanned ${res.processed} photos · ${res.facesDetected} faces · ${res.clustersCount} clusters`);
      await refresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  return (
    <div data-testid="people-grid-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tab-row">
        <label className="provider-row" style={{ cursor: 'pointer', width: 'auto' }}>
          <input type="checkbox" checked={showPets} onChange={(e) => setShowPets(e.target.checked)} />
          <span>Show pets with people</span>
        </label>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScan()}
          className="btn btn-accent-ghost"
          style={{ marginLeft: 'auto' }}
        >
          <Icon name={scanning ? 'scan' : 'pet'} size={15} />
          {scanning ? 'Detecting faces on-device…' : 'Scan Faces (On-Device, No API Key)'}
        </button>
      </div>

      {statusMsg && <div className="note">{statusMsg}</div>}

      {clusters.length === 0 ? (
        <div className="empty-state">
          No face groups detected yet. Click <strong>“Scan Faces”</strong> to cluster people locally via Apple Vision + ArcFace.
        </div>
      ) : (
        <div className="people-grid stagger">
          {clusters.map((c) => (
            <button
              key={c.clusterId}
              type="button"
              data-testid={`person-card-${c.clusterId}`}
              onClick={() => setSelectedId(c.clusterId)}
              className="person-card"
            >
              <div className="face-avatar">
                {c.coverFaceUrl && <img src={c.coverFaceUrl} alt={c.name ?? ''} />}
              </div>
              <div className="pc-name truncate">{c.name || (c.entityType === 'pet' ? 'Pet' : 'Add name')}</div>
              <div className="pc-sub tnum">{c.faceCount} faces</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

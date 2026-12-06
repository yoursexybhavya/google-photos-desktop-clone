import React, { useCallback, useEffect, useState } from 'react';
import type { PersonClusterRecord } from '../../../shared/platform-bridge';
import { PersonDetailView } from './PersonDetailView';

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
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={showPets} onChange={(e) => setShowPets(e.target.checked)} />
          <span>Show pets with people</span>
        </label>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScan()}
          style={{
            padding: '8px 14px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--accent-tint)',
            color: 'var(--ink)',
            fontWeight: 600,
            fontSize: 13,
            cursor: scanning ? 'wait' : 'pointer',
          }}
        >
          {scanning ? 'Detecting faces on-device...' : 'Scan Faces (On-Device, No API Key)'}
        </button>
      </div>

      {statusMsg && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)', fontSize: 12 }}>
          {statusMsg}
        </div>
      )}

      {clusters.length === 0 ? (
        <div style={{ padding: 22, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink-3)', fontSize: 13, maxWidth: 540 }}>
          No face groups detected yet. Click &ldquo;Scan Faces&rdquo; to cluster people locally via Apple Vision + ArcFace.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 16 }}>
          {clusters.map((c) => (
            <button
              key={c.clusterId}
              type="button"
              data-testid={`person-card-${c.clusterId}`}
              onClick={() => setSelectedId(c.clusterId)}
              style={{
                padding: 10,
                borderRadius: 12,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              <div style={{ width: 96, height: 96, borderRadius: '50%', overflow: 'hidden', background: 'var(--hover)', margin: '0 auto 8px' }}>
                {c.coverFaceUrl && <img src={c.coverFaceUrl} alt={c.name ?? ''} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
              </div>
              <div style={{ fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {c.name || (c.entityType === 'pet' ? 'Pet' : 'Add name')}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{c.faceCount} faces</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

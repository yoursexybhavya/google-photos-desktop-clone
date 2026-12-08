import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PersonClusterRecord, PersonFaceSample, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { packJustifiedRows } from '../timeline/justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';
import { MergeConfirmModal } from './MergeConfirmModal';
import { Icon } from '../../icons';

interface PersonDetailViewProps {
  cluster: PersonClusterRecord;
  allClusters?: PersonClusterRecord[];
  onBack: () => void;
  onUpdated: () => void;
}

export function PersonDetailView({ cluster, allClusters = [], onBack, onUpdated }: PersonDetailViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [tab, setTab] = useState<'photos' | 'faces'>('photos');
  const [items, setItems] = useState<TimelineItemDescriptor[]>([]);
  const [faces, setFaces] = useState<PersonFaceSample[]>([]);
  const [selectedFaceIds, setSelectedFaceIds] = useState<Set<string>>(new Set());
  const [nameInput, setNameInput] = useState(cluster.name ?? '');
  const [mergePrompt, setMergePrompt] = useState<{ target: PersonClusterRecord; name: string } | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  useEffect(() => {
    setNameInput(cluster.name ?? '');
  }, [cluster.clusterId, cluster.name]);

  const loadAll = useCallback(async () => {
    if (!window.gphotos) return;
    const [mediaList, faceList] = await Promise.all([
      window.gphotos.getPersonMedia(cluster.clusterId),
      window.gphotos.getPersonFaces(cluster.clusterId),
    ]);
    setItems(mediaList);
    setFaces(faceList);
  }, [cluster.clusterId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(300, el.clientWidth - 8));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const packed = useMemo(() => packJustifiedRows(items, width, 200, 4), [items, width]);

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || !nameInput.trim()) return;
    const res = await window.gphotos.renamePersonCluster(cluster.clusterId, nameInput.trim(), false);
    if (res.status === 'merge_required') {
      setMergePrompt({ target: res.targetCluster, name: nameInput.trim() });
    } else {
      onUpdated();
    }
  };

  const handleConfirmMerge = async () => {
    if (!window.gphotos || !mergePrompt) return;
    await window.gphotos.renamePersonCluster(cluster.clusterId, mergePrompt.name, true);
    setMergePrompt(null);
    onUpdated();
    onBack();
  };

  const handleRemoveSelectedFaces = async () => {
    if (!window.gphotos || selectedFaceIds.size === 0) return;
    await window.gphotos.splitFacesFromCluster(cluster.clusterId, Array.from(selectedFaceIds));
    setSelectedFaceIds(new Set());
    await loadAll();
    onUpdated();
  };

  const handleHideChange = async (mode: 'none' | 'show_less' | 'blocked') => {
    if (!window.gphotos) return;
    await window.gphotos.setPersonHideMode(cluster.clusterId, mode);
    onUpdated();
    if (mode === 'blocked') onBack();
  };

  return (
    <div data-testid="person-detail-view" ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={15} />
            People
          </button>
          <div className="face-avatar" style={{ width: 48, height: 48, margin: 0 }}>
            {cluster.coverFaceUrl && <img src={cluster.coverFaceUrl} alt="" />}
          </div>
          <form onSubmit={(e) => void handleRenameSubmit(e)} style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Add a name…"
              className="input"
              style={{ fontSize: 15, fontWeight: 600, maxWidth: 220 }}
            />
            <button type="submit" className="btn btn-accent-ghost btn-sm">Save</button>
          </form>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setTab('photos')}
            className={`pill${tab === 'photos' ? ' is-active' : ''}`}
          >
            Photos ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('faces')}
            className={`pill${tab === 'faces' ? ' is-active' : ''}`}
          >
            Review Faces ({faces.length})
          </button>
          {allClusters.filter((c) => c.clusterId !== cluster.clusterId && c.entityType === cluster.entityType).length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const targetId = e.target.value;
                const target = allClusters.find((c) => c.clusterId === targetId);
                if (target) {
                  setMergePrompt({ target, name: target.name ?? cluster.name ?? 'Same person' });
                }
              }}
              className="input"
              style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
              title="Merge this group into another person"
            >
              <option value="">Merge into…</option>
              {allClusters
                .filter((c) => c.clusterId !== cluster.clusterId && c.entityType === cluster.entityType)
                .map((c) => (
                  <option key={c.clusterId} value={c.clusterId}>
                    {c.name || `Unnamed (${c.faceCount} faces)`}
                  </option>
                ))}
            </select>
          )}
          <select
            value={cluster.hideMode}
            onChange={(e) => void handleHideChange(e.target.value as 'none' | 'show_less' | 'blocked')}
            className="input"
            style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
          >
            <option value="none">Visible</option>
            <option value="show_less">Show less</option>
            <option value="blocked">Hide person</option>
          </select>
        </div>
      </div>

      {tab === 'faces' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {selectedFaceIds.size > 0 && (
            <div className="selection-bar is-inline show">
              <span className="sb-count tnum">{selectedFaceIds.size} selected</span>
              <button type="button" onClick={() => void handleRemoveSelectedFaces()}>
                Remove results (split into separate person)
              </button>
              <button type="button" onClick={() => setSelectedFaceIds(new Set())}>Clear</button>
            </div>
          )}
          <div className="face-grid">
            {faces.map((f) => {
              const sel = selectedFaceIds.has(f.faceId);
              return (
                <button
                  key={f.faceId}
                  type="button"
                  onClick={() =>
                    setSelectedFaceIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(f.faceId)) next.delete(f.faceId);
                      else next.add(f.faceId);
                      return next;
                    })
                  }
                  className={`face-tile${sel ? ' is-selected' : ''}`}
                >
                  <img src={f.faceUrl} alt={f.filename} />
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="justified-canvas" style={{ position: 'relative', height: packed.totalHeight, width: '100%' }}>
          {packed.rows.map((row, idx) => (
            <React.Fragment key={idx}>
              {row.boxes.map((box) => (
                <div
                  key={box.item.id}
                  onClick={() => setLightboxId(box.item.id)}
                  className="photo-tile"
                  style={{
                    left: box.x,
                    top: box.y,
                    width: box.width,
                    height: box.height,
                    borderRadius: 8,
                  }}
                >
                  <img src={box.item.thumbUrl} loading="lazy" alt="" />
                  {box.item.isOffline && (
                    <span className="tile-offline-badge" title="Drive offline — showing cached local preview">
                      Cached
                    </span>
                  )}
                </div>
              ))}
            </React.Fragment>
          ))}
        </div>
      )}

      {mergePrompt && (
        <MergeConfirmModal
          sourceCluster={cluster}
          targetCluster={mergePrompt.target}
          proposedName={mergePrompt.name}
          onCancel={() => setMergePrompt(null)}
          onConfirm={() => void handleConfirmMerge()}
        />
      )}

      {lightboxId && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = items.findIndex((i) => i.id === lightboxId);
            if (idx >= 0 && items[idx + delta]) setLightboxId(items[idx + delta].id);
          }}
          onMutated={() => void loadAll()}
        />
      )}
    </div>
  );
}

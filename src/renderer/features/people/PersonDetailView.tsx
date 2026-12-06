import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PersonClusterRecord, PersonFaceSample, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { packJustifiedRows } from '../timeline/justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';
import { MergeConfirmModal } from './MergeConfirmModal';

interface PersonDetailViewProps {
  cluster: PersonClusterRecord;
  onBack: () => void;
  onUpdated: () => void;
}

export function PersonDetailView({ cluster, onBack, onUpdated }: PersonDetailViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [tab, setTab] = useState<'photos' | 'faces'>('photos');
  const [items, setItems] = useState<TimelineItemDescriptor[]>([]);
  const [faces, setFaces] = useState<PersonFaceSample[]>([]);
  const [selectedFaceIds, setSelectedFaceIds] = useState<Set<string>>(new Set());
  const [nameInput, setNameInput] = useState(cluster.name ?? '');
  const [mergePrompt, setMergePrompt] = useState<{ target: PersonClusterRecord; name: string } | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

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
    <div data-testid="person-detail-view" style={{ display: 'flex', flexDirection: 'column', gap: 14, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            onClick={onBack}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer' }}
          >
            ← People
          </button>
          <div style={{ width: 42, height: 42, borderRadius: '50%', overflow: 'hidden', background: 'var(--hover)' }}>
            {cluster.coverFaceUrl && <img src={cluster.coverFaceUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
          </div>
          <form onSubmit={(e) => void handleRenameSubmit(e)} style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Add a name..."
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontSize: 15,
                fontWeight: 600,
              }}
            />
            <button type="submit" style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--accent-tint)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}>
              Save
            </button>
          </form>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => setTab('photos')}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: tab === 'photos' ? 'var(--accent-tint)' : 'var(--surface)',
              color: 'var(--ink)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Photos ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('faces')}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: tab === 'faces' ? 'var(--accent-tint)' : 'var(--surface)',
              color: 'var(--ink)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            Review Faces / Remove results ({faces.length})
          </button>
          <select
            value={cluster.hideMode}
            onChange={(e) => void handleHideChange(e.target.value as 'none' | 'show_less' | 'blocked')}
            style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12 }}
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 8, background: 'var(--surface)', fontSize: 12 }}>
              <strong>{selectedFaceIds.size} selected</strong>
              <button type="button" onClick={() => void handleRemoveSelectedFaces()}>
                Remove results (split into separate person)
              </button>
              <button type="button" onClick={() => setSelectedFaceIds(new Set())}>Clear</button>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 10 }}>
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
                  style={{
                    padding: 0,
                    aspectRatio: '1 / 1',
                    borderRadius: 10,
                    overflow: 'hidden',
                    border: sel ? '3px solid #60a5fa' : '1px solid var(--border)',
                    cursor: 'pointer',
                    background: 'var(--surface)',
                  }}
                >
                  <img src={f.faceUrl} alt={f.filename} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div ref={containerRef} style={{ flex: 1, overflowY: 'auto' }}>
          <div style={{ position: 'relative', height: packed.totalHeight, width: '100%' }}>
            {packed.rows.map((row, idx) => (
              <React.Fragment key={idx}>
                {row.boxes.map((box) => (
                  <div
                    key={box.item.id}
                    onClick={() => setLightboxId(box.item.id)}
                    style={{
                      position: 'absolute',
                      left: box.x,
                      top: box.y,
                      width: box.width,
                      height: box.height,
                      overflow: 'hidden',
                      borderRadius: 2,
                      cursor: 'pointer',
                    }}
                  >
                    <img src={box.item.thumbUrl} loading="lazy" alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  </div>
                ))}
              </React.Fragment>
            ))}
          </div>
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

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MergeCandidateRecord, PersonClusterRecord, PersonFaceSample, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { packJustifiedRows } from '../timeline/justified-layout';
import { LightboxModal } from '../lightbox/LightboxModal';
import { MergeConfirmModal } from './MergeConfirmModal';
import { Icon } from '../../icons';

interface PersonDetailViewProps {
  cluster: PersonClusterRecord;
  allClusters?: PersonClusterRecord[];
  onBack: () => void;
  onUpdated: (focusClusterId?: string) => void;
}

export function PersonDetailView({ cluster, allClusters = [], onBack, onUpdated }: PersonDetailViewProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [tab, setTab] = useState<'photos' | 'faces'>('photos');
  const [items, setItems] = useState<TimelineItemDescriptor[]>([]);
  const [faces, setFaces] = useState<PersonFaceSample[]>([]);
  const [selectedFaceIds, setSelectedFaceIds] = useState<Set<string>>(new Set());
  const [nameInput, setNameInput] = useState(cluster.name ?? '');
  const [mergePrompt, setMergePrompt] = useState<{ target: PersonClusterRecord; name: string; viaRename: boolean } | null>(null);
  const [mergePickerOpen, setMergePickerOpen] = useState(false);
  const [mergeCandidates, setMergeCandidates] = useState<MergeCandidateRecord[]>([]);
  const [mergeSearch, setMergeSearch] = useState('');
  const [mergeLoading, setMergeLoading] = useState(false);
  const [selectedMergeIds, setSelectedMergeIds] = useState<Set<string>>(new Set());
  const [mergingBatch, setMergingBatch] = useState(false);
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
      setMergePrompt({ target: res.targetCluster, name: nameInput.trim(), viaRename: true });
    } else {
      onUpdated();
    }
  };

  const handleOpenMergePicker = async () => {
    setMergePickerOpen(true);
    setMergeSearch('');
    setSelectedMergeIds(new Set());
    if (!window.gphotos) return;
    setMergeLoading(true);
    try {
      const list = await window.gphotos.getMergeCandidates(cluster.clusterId);
      setMergeCandidates(list);
    } catch {
      setMergeCandidates(
        allClusters
          .filter((c) => c.clusterId !== cluster.clusterId && c.entityType === cluster.entityType)
          .map((c) => ({ ...c, similarity: 0 }))
      );
    } finally {
      setMergeLoading(false);
    }
  };

  const toggleMergeCandidate = (clusterId: string) => {
    setSelectedMergeIds((prev) => {
      const next = new Set(prev);
      if (next.has(clusterId)) next.delete(clusterId);
      else next.add(clusterId);
      return next;
    });
  };

  const handleConfirmBatchMerge = async () => {
    if (!window.gphotos || selectedMergeIds.size === 0 || mergingBatch) return;
    setMergingBatch(true);
    try {
      const selectedList = mergeCandidates.filter((c) => selectedMergeIds.has(c.clusterId));
      const namedCandidate = !cluster.name ? selectedList.find((c) => Boolean(c.name?.trim())) : undefined;
      const targetId = namedCandidate ? namedCandidate.clusterId : cluster.clusterId;
      const sourceIds = namedCandidate
        ? [cluster.clusterId, ...selectedList.filter((c) => c.clusterId !== targetId).map((c) => c.clusterId)]
        : Array.from(selectedMergeIds);
      await window.gphotos.mergePersonClustersBatch(sourceIds, targetId);
      setMergePickerOpen(false);
      setSelectedMergeIds(new Set());
      if (namedCandidate) {
        onUpdated(namedCandidate.clusterId);
      } else {
        await loadAll();
        onUpdated();
      }
    } finally {
      setMergingBatch(false);
    }
  };

  const handleConfirmMerge = async () => {
    if (!window.gphotos || !mergePrompt) return;
    if (mergePrompt.viaRename) {
      await window.gphotos.renamePersonCluster(cluster.clusterId, mergePrompt.name, true);
    } else {
      await window.gphotos.mergePersonClusters(cluster.clusterId, mergePrompt.target.clusterId);
    }
    setMergePrompt(null);
    onUpdated();
    onBack();
  };

  const filteredMergeCandidates = useMemo(() => {
    const q = mergeSearch.trim().toLowerCase();
    const list = q
      ? mergeCandidates.filter((c) => (c.name ?? 'unnamed').toLowerCase().includes(q))
      : mergeCandidates;
    return list.slice(0, 120);
  }, [mergeCandidates, mergeSearch]);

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
            <button
              type="button"
              data-testid="open-merge-picker-btn"
              onClick={() => void handleOpenMergePicker()}
              className="btn btn-sm"
              title="Browse people by face photo and merge into the same person (across ages or angles)"
            >
              <Icon name="people" size={14} />
              Merge into…
            </button>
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

      {mergePickerOpen &&
        createPortal(
          <div className="modal-backdrop" onClick={() => setMergePickerOpen(false)}>
            <div
              className="modal merge-picker-modal"
              data-testid="merge-picker-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mp-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="face-avatar" style={{ width: 42, height: 42, margin: 0 }}>
                    {cluster.coverFaceUrl && <img src={cluster.coverFaceUrl} alt="" />}
                  </div>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>Merge {cluster.name || 'this person'} into…</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Select one or more matching groups to merge all at once
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setMergePickerOpen(false)}
                  aria-label="Close merge picker"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>

              <input
                type="search"
                data-testid="merge-picker-search"
                value={mergeSearch}
                onChange={(e) => setMergeSearch(e.target.value)}
                placeholder="Filter by person name…"
                className="input"
                autoFocus
              />

              {!mergeLoading && filteredMergeCandidates.length > 0 && (() => {
                const suggestedVisible = filteredMergeCandidates.filter((c) => c.similarity >= 0.45);
                const allVisibleSelected = filteredMergeCandidates.every((c) => selectedMergeIds.has(c.clusterId));
                return (
                  <div className="mp-controls-row">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {suggestedVisible.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="merge-select-suggested-btn"
                          onClick={() => {
                            setSelectedMergeIds((prev) => {
                              const next = new Set(prev);
                              for (const c of suggestedVisible) next.add(c.clusterId);
                              return next;
                            });
                          }}
                        >
                          Select Suggested ({suggestedVisible.length})
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid="merge-select-all-btn"
                        onClick={() => {
                          setSelectedMergeIds((prev) => {
                            const next = new Set(prev);
                            if (allVisibleSelected) {
                              for (const c of filteredMergeCandidates) next.delete(c.clusterId);
                            } else {
                              for (const c of filteredMergeCandidates) next.add(c.clusterId);
                            }
                            return next;
                          });
                        }}
                      >
                        {allVisibleSelected ? 'Deselect Visible' : `Select Visible (${filteredMergeCandidates.length})`}
                      </button>
                      {selectedMergeIds.size > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          data-testid="merge-clear-btn"
                          onClick={() => setSelectedMergeIds(new Set())}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {selectedMergeIds.size > 0 && (
                      <span className="mp-selected-pill tnum">{selectedMergeIds.size} selected</span>
                    )}
                  </div>
                );
              })()}

              {mergeLoading ? (
                <div className="muted" style={{ padding: 24, textAlign: 'center', fontSize: 13 }}>
                  Finding visual face matches…
                </div>
              ) : filteredMergeCandidates.length === 0 ? (
                <div className="muted" style={{ padding: 24, textAlign: 'center', fontSize: 13 }}>
                  No matching people groups found.
                </div>
              ) : (
                <div className="mp-grid">
                  {filteredMergeCandidates.map((c) => {
                    const pct = Math.round(c.similarity * 100);
                    const isLikely = c.similarity >= 0.4;
                    const isSelected = selectedMergeIds.has(c.clusterId);
                    return (
                      <button
                        key={c.clusterId}
                        type="button"
                        aria-pressed={isSelected}
                        data-testid={`merge-candidate-${c.clusterId}`}
                        className={`mp-card${isLikely ? ' is-suggested' : ''}${isSelected ? ' is-selected' : ''}`}
                        onClick={() => toggleMergeCandidate(c.clusterId)}
                      >
                        <span className={`mp-check${isSelected ? ' is-checked' : ''}`} aria-hidden="true">
                          {isSelected && <Icon name="check" size={11} />}
                        </span>
                        <div className="face-avatar mp-avatar">
                          {c.coverFaceUrl ? (
                            <img src={c.coverFaceUrl} loading="lazy" alt={c.name ?? ''} />
                          ) : (
                            <span className="face-avatar-fallback">{(c.name?.[0] ?? '?').toUpperCase()}</span>
                          )}
                        </div>
                        <div className="mp-name truncate">{c.name || 'Unnamed'}</div>
                        <div className="mp-meta tnum">{c.faceCount.toLocaleString()} faces</div>
                        {isLikely && (
                          <span className="mp-badge tnum" title="Strong visual similarity (same person at different age or angle)">
                            {pct}% look match
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="mp-footer">
                <div className="muted tnum" style={{ fontSize: 12 }}>
                  {selectedMergeIds.size === 0
                    ? 'Click face groups above to select multiple'
                    : (() => {
                        const addFaces = mergeCandidates
                          .filter((c) => selectedMergeIds.has(c.clusterId))
                          .reduce((acc, c) => acc + c.faceCount, 0);
                        return `${selectedMergeIds.size} ${selectedMergeIds.size === 1 ? 'group' : 'groups'} · +${addFaces.toLocaleString()} faces`;
                      })()}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setMergePickerOpen(false)}
                    disabled={mergingBatch}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="merge-batch-submit-btn"
                    disabled={selectedMergeIds.size === 0 || mergingBatch}
                    onClick={() => void handleConfirmBatchMerge()}
                  >
                    {mergingBatch
                      ? 'Merging…'
                      : selectedMergeIds.size > 0
                        ? `Merge Selected (${selectedMergeIds.size})`
                        : 'Merge Selected'}
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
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

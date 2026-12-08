import React from 'react';
import type { PersonClusterRecord } from '../../../shared/platform-bridge';

interface MergeConfirmModalProps {
  sourceCluster: PersonClusterRecord;
  targetCluster: PersonClusterRecord;
  proposedName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function MergeConfirmModal({
  sourceCluster,
  targetCluster,
  proposedName,
  onCancel,
  onConfirm,
}: MergeConfirmModalProps): React.ReactElement {
  return (
    <div
      data-testid="merge-confirm-modal"
      className="modal-backdrop"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="modal"
        style={{ width: 400 }}
      >
        <div style={{ fontSize: 17, fontWeight: 700 }}>Is this the same person?</div>
        <div style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.5 }}>
          {targetCluster.name ? (
            <>
              Merging combines all faces and photos into <strong>{proposedName}</strong>.
            </>
          ) : (
            <>Merging combines all faces and photos from both groups into one person.</>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
          {[sourceCluster, targetCluster].map((c, idx) => (
            <div key={c.clusterId} style={{ textAlign: 'center' }}>
              <div className="face-avatar" style={{ width: 84, height: 84 }}>
                {c.coverFaceUrl && <img src={c.coverFaceUrl} alt="" />}
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, marginTop: 6 }}>{c.name || (idx === 0 ? 'This person' : proposedName)}</div>
              <div className="muted tnum" style={{ fontSize: 11 }}>{c.faceCount} faces</div>
            </div>
          ))}
        </div>

        <div className="modal-foot">
          <button type="button" onClick={onCancel} className="btn btn-ghost">
            Cancel
          </button>
          <button
            type="button"
            data-testid="confirm-merge-btn"
            onClick={onConfirm}
            className="btn btn-primary"
          >
            Yes, same person
          </button>
        </div>
      </div>
    </div>
  );
}

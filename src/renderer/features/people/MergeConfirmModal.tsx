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
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 65,
        background: 'rgba(0,0,0,0.68)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 400,
          borderRadius: 14,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--ink)',
          padding: 22,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 700 }}>Is this the same person?</div>
        <div style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.5 }}>
          You already have a face group named <strong>{proposedName}</strong>. Merging combines all faces and photos
          from both groups.
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
          {[sourceCluster, targetCluster].map((c, idx) => (
            <div key={c.clusterId} style={{ textAlign: 'center' }}>
              <div style={{ width: 84, height: 84, borderRadius: '50%', overflow: 'hidden', background: 'var(--hover)', margin: '0 auto 6px' }}>
                {c.coverFaceUrl && <img src={c.coverFaceUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
              </div>
              <div style={{ fontSize: 12, fontWeight: 600 }}>{c.name || (idx === 0 ? 'This person' : proposedName)}</div>
              <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{c.faceCount} faces</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button
            type="button"
            onClick={onCancel}
            style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--ink)', cursor: 'pointer' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="confirm-merge-btn"
            onClick={onConfirm}
            style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontWeight: 600, cursor: 'pointer' }}
          >
            Yes, same person
          </button>
        </div>
      </div>
    </div>
  );
}

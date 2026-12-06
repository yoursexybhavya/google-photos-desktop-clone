import React, { useEffect, useState } from 'react';
import type { AppStatusSnapshot } from '../../shared/platform-bridge';

export function DiagnosticsModal({ onClose }: { onClose: () => void }): React.ReactElement {
  const [status, setStatus] = useState<AppStatusSnapshot | null>(null);

  useEffect(() => {
    void window.gphotos?.getAppStatus().then(setStatus);
  }, []);

  return (
    <div
      role="dialog"
      aria-label="Library Diagnostics"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        background: 'rgba(0,0,0,0.62)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 540,
          borderRadius: 14,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--ink)',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          fontSize: 13,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>System &amp; Index Diagnostics</h2>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '4px 10px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              color: 'var(--ink)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Close
          </button>
        </div>

        {status ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, lineHeight: 1.55 }}>
            <div>Platform: <strong>{status.platform}</strong></div>
            <div>Data Directory: <code style={{ fontSize: 11 }}>{status.appSupportDir}</code></div>
            <div>Library / Vectors WAL: <strong>{status.libraryJournalMode.toUpperCase()} / {status.vectorsJournalMode.toUpperCase()}</strong></div>
            <div>Indexed Media Items: <strong>{status.mediaCount.toLocaleString()}</strong></div>
            <div>Registered Volumes: <strong>{status.onlineVolumesCount} online / {status.volumesCount} total</strong></div>
            <div>
              Native Helper:{' '}
              {'pong' in status.helperStatus ? (
                <strong style={{ color: 'var(--green)' }}>Connected ({status.helperStatus.xxh3Selfcheck.slice(0, 12)}…)</strong>
              ) : (
                <strong style={{ color: 'var(--accent)' }}>{status.helperStatus.error}</strong>
              )}
            </div>
            <div style={{ marginTop: 6, paddingTop: 8, borderTop: '1px solid var(--hair)' }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Offline Assets &amp; Models</div>
              <div>Gazetteer (172k cities): <strong>{status.resources.gazetteerReady ? 'Ready' : 'Missing'}</strong></div>
              <div>PMTiles Offline Basemap: <strong>{status.resources.basemapReady ? 'Ready' : 'Missing'}</strong></div>
              <div>ArcFace Face Model (`w600k_r50`): <strong>{status.resources.arcFaceReady ? 'Ready' : 'Missing'}</strong></div>
              <div>MobileCLIP-S2 Vision+Text: <strong>{status.resources.mobileClipReady ? 'Ready' : 'Missing'}</strong></div>
            </div>
          </div>
        ) : (
          <div style={{ color: 'var(--ink-3)' }}>Inspecting local databases and native helper…</div>
        )}
      </div>
    </div>
  );
}

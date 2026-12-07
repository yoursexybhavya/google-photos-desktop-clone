import React, { useEffect, useState } from 'react';
import type { AppStatusSnapshot } from '../../shared/platform-bridge';
import { Icon } from '../icons';

export function DiagnosticsModal({ onClose }: { onClose: () => void }): React.ReactElement {
  const [status, setStatus] = useState<AppStatusSnapshot | null>(null);

  useEffect(() => {
    void window.gphotos?.getAppStatus().then(setStatus);
  }, []);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-label="Library Diagnostics"
      onClick={onClose}
    >
      <div
        className="modal"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>System &amp; Index Diagnostics</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            <Icon name="x" size={14} />
            Close
          </button>
        </div>

        {status ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.55 }}>
            <div className="kv"><span className="k">Platform</span><span className="v">{status.platform}</span></div>
            <div className="kv"><span className="k">Data Directory</span><span className="v code">{status.appSupportDir}</span></div>
            <div className="kv">
              <span className="k">Library / Vectors WAL</span>
              <span className="v tnum">{status.libraryJournalMode.toUpperCase()} / {status.vectorsJournalMode.toUpperCase()}</span>
            </div>
            <div className="kv"><span className="k">Indexed Media Items</span><span className="v tnum">{status.mediaCount.toLocaleString()}</span></div>
            <div className="kv">
              <span className="k">Registered Volumes</span>
              <span className="v tnum">{status.onlineVolumesCount} online / {status.volumesCount} total</span>
            </div>
            <div className="kv">
              <span className="k">Native Helper</span>
              <span className="v">
                {'pong' in status.helperStatus ? (
                  <span className="dx-ok">Connected ({status.helperStatus.xxh3Selfcheck.slice(0, 12)}…)</span>
                ) : (
                  <span>{status.helperStatus.error}</span>
                )}
              </span>
            </div>
            <div className="divider" />
            <div className="subhead">Offline Assets &amp; Models</div>
            <div className="kv"><span className="k">Gazetteer (172k cities)</span><span className="v">{status.resources.gazetteerReady ? 'Ready' : 'Missing'}</span></div>
            <div className="kv"><span className="k">PMTiles Offline Basemap</span><span className="v">{status.resources.basemapReady ? 'Ready' : 'Missing'}</span></div>
            <div className="kv"><span className="k">ArcFace Face Model</span><span className="v">{status.resources.arcFaceReady ? 'Ready' : 'Missing'}</span></div>
            <div className="kv"><span className="k">MobileCLIP-S2 Vision+Text</span><span className="v">{status.resources.mobileClipReady ? 'Ready' : 'Missing'}</span></div>
          </div>
        ) : (
          <div className="muted">Inspecting local databases and native helper…</div>
        )}
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import type { AppStatusSnapshot, UpdateStatus } from '../../shared/platform-bridge';
import { Icon } from '../icons';

export function DiagnosticsModal({
  onClose,
  onOpenSetup,
}: {
  onClose: () => void;
  onOpenSetup?: () => void;
}): React.ReactElement {
  const [status, setStatus] = useState<AppStatusSnapshot | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);

  useEffect(() => {
    void window.gphotos?.getAppStatus().then(setStatus);
    void window.gphotos?.getUpdateStatus().then(setUpdate);
    return window.gphotos?.onUpdateStatus(setUpdate);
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

        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.55 }}>
          {status ? (
            <>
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
              <div className="kv">
                <span className="k">Rust Native Engine</span>
                <span className="v">
                  {status.rustCoreReady ? (
                    <span className="dx-ok">Active (fotosk-core v0.4.0 · Multi-Core Rayon)</span>
                  ) : (
                    <span>Fallback (JS)</span>
                  )}
                </span>
              </div>
              <div className="divider" />
              <div className="subhead">Offline Assets &amp; Models</div>
              <div className="kv"><span className="k">Gazetteer (172k cities)</span><span className="v">{status.resources.gazetteerReady ? 'Ready' : 'Missing'}</span></div>
              <div className="kv"><span className="k">PMTiles Offline Basemap</span><span className="v">{status.resources.basemapReady ? 'Ready' : 'Missing'}</span></div>
              <div className="kv"><span className="k">ArcFace Face Model</span><span className="v">{status.resources.arcFaceReady ? 'Ready' : 'Missing'}</span></div>
              <div className="kv"><span className="k">MobileCLIP-S2 Vision+Text</span><span className="v">{status.resources.mobileClipReady ? 'Ready' : 'Missing'}</span></div>
              <div className="divider" />
            </>
          ) : (
            <div className="muted" style={{ paddingBottom: 8 }}>Inspecting local databases and native helper…</div>
          )}

          <div className="subhead">FOTOSK Auto-Updater</div>
          <div className="kv">
            <span className="k">App Version</span>
            <span className="v tnum">
              v{update?.currentVersion ?? '0.1.0'} · {update?.state ?? 'idle'}
              {update?.latestVersion ? ` (latest v${update.latestVersion})` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button
              type="button"
              data-testid="check-updates-btn"
              className="btn btn-sm"
              onClick={() => void window.gphotos?.checkForUpdates().then(setUpdate)}
            >
              Check for Updates
            </button>
            {onOpenSetup && (
              <button
                type="button"
                data-testid="open-setup-guide-btn"
                className="btn btn-sm"
                onClick={onOpenSetup}
              >
                <Icon name="sparkles" size={14} />
                Setup Guide &amp; Offline AI
              </button>
            )}
            {update?.state === 'ready_to_install' && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void window.gphotos?.installUpdate()}
              >
                Install &amp; Relaunch v{update.latestVersion}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

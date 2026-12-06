import React, { useCallback, useEffect, useState } from 'react';
import type { DrivesSnapshot, ScanSummary } from '../../../shared/platform-bridge';

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatTime(ms: number | null): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString();
}

export function DrivesView(): React.ReactElement {
  const [snapshot, setSnapshot] = useState<DrivesSnapshot>({ volumes: [], watchRoots: [] });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<ScanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const data = await window.gphotos.listDrives();
    setSnapshot(data);
  }, []);

  useEffect(() => {
    void refresh();
    return window.gphotos?.onDrivesUpdated(() => {
      void refresh();
    });
  }, [refresh]);

  const handleAddFolder = async () => {
    if (!window.gphotos) return;
    setError(null);
    const chosen = await window.gphotos.pickFolder();
    if (!chosen) return;
    setBusyId('__adding__');
    try {
      const summary = await window.gphotos.addWatchRoot(chosen);
      setLastSummary(summary);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRescan = async (rootId: string) => {
    if (!window.gphotos) return;
    setError(null);
    setBusyId(rootId);
    try {
      const summary = await window.gphotos.scanWatchRoot(rootId);
      setLastSummary(summary);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (rootId: string) => {
    if (!window.gphotos) return;
    await window.gphotos.removeWatchRoot(rootId);
    await refresh();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 820 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
          Folders and external drives are indexed strictly read-only in-place using Volume UUIDs.
        </div>
        <button
          type="button"
          disabled={busyId !== null}
          onClick={() => void handleAddFolder()}
          style={{
            padding: '8px 14px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--accent-tint)',
            color: 'var(--ink)',
            fontWeight: 600,
            fontSize: 13,
            cursor: busyId ? 'wait' : 'pointer',
          }}
        >
          {busyId === '__adding__' ? 'Indexing...' : '+ Add Folder / External Drive'}
        </button>
      </div>

      {error && (
        <div style={{ padding: 12, borderRadius: 8, border: '1px solid #d97757', color: '#f4a28c', fontSize: 13 }}>
          {error}
        </div>
      )}

      {lastSummary && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: '1px solid var(--border)',
            background: 'var(--green-tint)',
            fontSize: 13,
          }}
        >
          Scan complete in <strong>{lastSummary.elapsedMs} ms</strong>: {lastSummary.totalScanned} files checked ·{' '}
          {lastSummary.statMatched} fast-path hits · {lastSummary.movedMatched} renamed/moved ·{' '}
          {lastSummary.newlyIndexed} newly indexed · {lastSummary.markedMissing} missing
        </div>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>Watched Folders ({snapshot.watchRoots.length})</h2>
        {snapshot.watchRoots.length === 0 ? (
          <div
            style={{
              padding: 18,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--ink-3)',
              fontSize: 13,
            }}
          >
            No watch roots added yet. Click &ldquo;Add Folder / External Drive&rdquo; to index a local folder or USB drive in-place.
          </div>
        ) : (
          snapshot.watchRoots.map((root) => {
            const vol = snapshot.volumes.find((v) => v.volumeId === root.volumeId);
            return (
              <div
                key={root.rootId}
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <strong style={{ fontSize: 14 }}>{root.label}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        padding: '2px 7px',
                        borderRadius: 99,
                        background: vol?.isOnline ? 'var(--green-tint)' : 'var(--hover)',
                        color: vol?.isOnline ? 'var(--green)' : 'var(--ink-3)',
                      }}
                    >
                      {vol?.isOnline ? 'Online' : 'Drive Offline'}
                    </span>
                    {vol?.isExternal && (
                      <span style={{ fontSize: 11, color: 'var(--accent)' }}>
                        External ({vol.fsType.toUpperCase()}{vol.isReadOnly ? ', Read-Only' : ''})
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-3)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {vol?.displayName ?? root.volumeId}: /{root.relativeRootPath} · {root.mediaCount} indexed items
                    {root.offlineCount > 0 ? ` (${root.offlineCount} offline cached)` : ''} · Last scan:{' '}
                    {formatTime(root.lastScanAt)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    disabled={busyId !== null || !vol?.isOnline}
                    onClick={() => void handleRescan(root.rootId)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--paper)',
                      color: 'var(--ink)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {busyId === root.rootId ? 'Scanning...' : 'Re-scan'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleRemove(root.rootId)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'transparent',
                      color: 'var(--ink-3)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>

      {snapshot.volumes.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 style={{ margin: '6px 0 0', fontSize: 15 }}>Known Volumes ({snapshot.volumes.length})</h2>
          {snapshot.volumes.map((v) => (
            <div
              key={v.volumeId}
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                border: '1px solid var(--hair)',
                background: 'var(--surface)',
                fontSize: 12,
                display: 'flex',
                justifyContent: 'space-between',
                color: 'var(--ink-2)',
              }}
            >
              <span>
                <strong>{v.displayName}</strong> · UUID <code>{v.volumeId}</code> · {v.fsType.toUpperCase()}
              </span>
              <span>
                {formatBytes(v.totalBytes)} · {v.isOnline ? 'Connected' : 'Disconnected'}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

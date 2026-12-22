import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { DedupeScanStatus, DuplicateGroupRecord } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

export function DuplicatesView(): React.ReactElement {
  const [groups, setGroups] = useState<DuplicateGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanStatus, setScanStatus] = useState<DedupeScanStatus | null>(null);
  const [busyStackId, setBusyStackId] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  const scanning = Boolean(scanStatus?.running);

  const refresh = useCallback(async () => {
    if (!window.gphotos) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const [g, st] = await Promise.all([
        window.gphotos.listDuplicateGroups(),
        window.gphotos.getDedupeScanStatus?.() ?? Promise.resolve(null),
      ]);
      setGroups(g);
      if (st) setScanStatus(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load duplicate groups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const syncSt = () => {
      void window.gphotos?.getDedupeScanStatus?.().then((st) => {
        if (st) setScanStatus(st);
      });
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') syncSt();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', syncSt);
    const unsub = window.gphotos?.onDedupeScanProgress?.((st) => {
      setScanStatus(st);
      if (!st.running && st.done) {
        setSummary(
          `Scan complete: ${st.exactGroups} exact groups · ${st.nearGroups} visually similar groups · ${st.pngRejectedPairs} distinct PNG pairs preserved`
        );
        void refresh();
      } else if (st.cancelled) {
        setSummary('Duplicate scan stopped.');
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncSt);
      unsub?.();
    };
  }, [refresh]);

  const flatMemberIds = useMemo(
    () => groups.flatMap((g) => g.members.map((m) => m.mediaId)),
    [groups]
  );

  const handleScan = async () => {
    if (!window.gphotos) return;
    setError(null);
    setSummary(null);
    try {
      const st = await window.gphotos.runDedupeScan();
      setScanStatus(st);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Duplicate scan failed');
    }
  };

  const handleStopScan = async () => {
    if (!window.gphotos?.stopDedupeScan) return;
    const st = await window.gphotos.stopDedupeScan();
    setScanStatus(st);
  };

  const handleSetKeeper = async (stackId: string, keeperId: string) => {
    if (!window.gphotos || busyStackId) return;
    setBusyStackId(stackId);
    setError(null);
    try {
      await window.gphotos.keepDuplicatePick(stackId, keeperId);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update top pick');
    } finally {
      setBusyStackId(null);
    }
  };

  const dupPct =
    scanStatus && scanStatus.total > 0
      ? Math.min(100, Math.round((scanStatus.processed / scanStatus.total) * 100))
      : 0;

  return (
    <div data-testid="duplicates-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
          Multi-core exact &amp; visual similarity duplicate scan with pixel-level safety check.
        </div>
        {scanning ? (
          <button type="button" onClick={() => void handleStopScan()} className="btn btn-danger btn-sm">
            Stop Scan
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleScan()}
            className="btn btn-accent-ghost"
          >
            <Icon name="scan" size={15} />
            Scan Duplicates &amp; Bursts
          </button>
        )}
      </div>

      {scanning && (
        <div className="task-progress-banner" data-testid="dedupe-progress-banner" role="status">
          <div className="task-progress-head">
            <span style={{ fontWeight: 600 }}>
              Scanning Duplicates ({scanStatus?.stage ?? 'hashing'}) ·{' '}
              {(scanStatus?.processed ?? 0).toLocaleString()} / {(scanStatus?.total ?? 0).toLocaleString()}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <span className="tnum muted">{dupPct}%</span>
              <button type="button" onClick={() => void handleStopScan()} className="btn btn-xs btn-danger">
                Stop
              </button>
            </div>
          </div>
          <div className="psc-bar">
            {scanStatus && scanStatus.total > 0 ? (
              <div className="psc-fill is-active" style={{ width: `${Math.max(3, dupPct)}%` }} />
            ) : (
              <div className="psc-fill is-active is-indeterminate" />
            )}
          </div>
        </div>
      )}

      {error && <div className="note error" role="alert">{error}</div>}
      {summary && <div className="note good">{summary}</div>}

      {loading && groups.length === 0 ? (
        <div className="task-progress-banner" role="status">
          <div className="task-progress-head">
            <span>Loading duplicate groups…</span>
          </div>
          <div className="psc-bar">
            <div className="psc-fill is-active is-indeterminate" />
          </div>
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-state">
          No duplicate stacks flagged. Click <strong>“Scan Duplicates &amp; Bursts”</strong> to inspect perceptual matches.
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.stackId} className="dup-card">
            <div className="dup-type">{g.stackType.replace('_', ' ').toUpperCase()} · {g.members.length} items</div>
            <div className="dup-strip">
              {g.members.map((m) => {
                const isKeeper = m.mediaId === g.topPickMediaId;
                return (
                  <div key={m.mediaId} className="dup-member">
                    <button
                      type="button"
                      data-testid={`dup-thumb-${m.mediaId}`}
                      className={`dup-thumb${isKeeper ? ' is-keeper' : ''}`}
                      onClick={() => setLightboxId(m.mediaId)}
                      title={`Inspect ${m.filename}`}
                    >
                      <img src={m.thumbUrl} alt={m.filename} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                    </button>
                    <div className="dup-name truncate">{m.filename}</div>
                    <button
                      type="button"
                      disabled={isKeeper || busyStackId === g.stackId}
                      onClick={() => void handleSetKeeper(g.stackId, m.mediaId)}
                      className={`dup-pick${isKeeper ? ' is-keeper' : ''}`}
                    >
                      {isKeeper ? 'Top Pick' : busyStackId === g.stackId ? 'Updating…' : 'Set Top Pick'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {lightboxId && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = flatMemberIds.indexOf(lightboxId);
            if (idx >= 0 && flatMemberIds[idx + delta]) {
              setLightboxId(flatMemberIds[idx + delta]);
            }
          }}
          onMutated={() => void refresh()}
        />
      )}
    </div>
  );
}

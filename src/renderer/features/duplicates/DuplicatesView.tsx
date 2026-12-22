import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { DuplicateGroupRecord } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

export function DuplicatesView(): React.ReactElement {
  const [groups, setGroups] = useState<DuplicateGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyStackId, setBusyStackId] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const g = await window.gphotos.listDuplicateGroups();
      setGroups(g);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load duplicate groups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const flatMemberIds = useMemo(
    () => groups.flatMap((g) => g.members.map((m) => m.mediaId)),
    [groups]
  );

  const handleScan = async () => {
    if (!window.gphotos) return;
    setScanning(true);
    setError(null);
    try {
      const res = await window.gphotos.runDedupeScan();
      setSummary(
        `Scan complete: ${res.exactGroups} exact groups · ${res.nearGroups} visually similar groups · ${res.pngRejectedPairs} distinct PNG pairs preserved`
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Duplicate scan failed');
    } finally {
      setScanning(false);
    }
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

  return (
    <div data-testid="duplicates-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
          Multi-core exact &amp; visual similarity duplicate scan with pixel-level safety check.
        </div>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScan()}
          className="btn btn-accent-ghost"
        >
          <Icon name="scan" size={15} />
          {scanning ? 'Scanning Duplicates…' : 'Scan Duplicates & Bursts'}
        </button>
      </div>

      {error && <div className="note error" role="alert">{error}</div>}
      {summary && <div className="note good">{summary}</div>}

      {loading && groups.length === 0 ? (
        <div className="empty-state" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="loading-spin" />
          <span>Loading duplicate groups…</span>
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

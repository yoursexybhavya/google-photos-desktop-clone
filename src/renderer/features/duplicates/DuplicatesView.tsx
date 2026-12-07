import React, { useCallback, useEffect, useState } from 'react';
import type { DuplicateGroupRecord } from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

export function DuplicatesView(): React.ReactElement {
  const [groups, setGroups] = useState<DuplicateGroupRecord[]>([]);
  const [scanning, setScanning] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!window.gphotos) return;
    const g = await window.gphotos.listDuplicateGroups();
    setGroups(g);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleScan = async () => {
    if (!window.gphotos) return;
    setScanning(true);
    try {
      const res = await window.gphotos.runDedupeScan();
      setSummary(
        `BK-Tree scan complete: ${res.exactGroups} exact groups · ${res.nearGroups} near-dup groups · ${res.pngRejectedPairs} distinct PNG pairs preserved`
      );
      await refresh();
    } finally {
      setScanning(false);
    }
  };

  const handleSetKeeper = async (stackId: string, keeperId: string) => {
    if (!window.gphotos) return;
    await window.gphotos.keepDuplicatePick(stackId, keeperId);
    await refresh();
  };

  return (
    <div data-testid="duplicates-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>
          Fast O(n log n) BK-Tree pHash deduplication with PNG pixel-diff safety guard.
        </div>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScan()}
          className="btn btn-accent-ghost"
        >
          <Icon name="scan" size={15} />
          {scanning ? 'Scanning BK-Tree…' : 'Scan Duplicates & Bursts'}
        </button>
      </div>

      {summary && <div className="note good">{summary}</div>}

      {groups.length === 0 ? (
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
                    <div className={`dup-thumb${isKeeper ? ' is-keeper' : ''}`}>
                      <img src={m.thumbUrl} alt={m.filename} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                    <div className="dup-name truncate">{m.filename}</div>
                    <button
                      type="button"
                      disabled={isKeeper}
                      onClick={() => void handleSetKeeper(g.stackId, m.mediaId)}
                      className={`dup-pick${isKeeper ? ' is-keeper' : ''}`}
                    >
                      {isKeeper ? 'Top Pick' : 'Set Top Pick'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

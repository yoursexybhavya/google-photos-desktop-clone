import React, { useCallback, useEffect, useState } from 'react';
import type { DuplicateGroupRecord } from '../../../shared/platform-bridge';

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
          style={{
            padding: '7px 14px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--accent-tint)',
            color: 'var(--ink)',
            fontWeight: 600,
            fontSize: 12,
            cursor: scanning ? 'wait' : 'pointer',
          }}
        >
          {scanning ? 'Scanning BK-Tree...' : 'Scan Duplicates & Bursts'}
        </button>
      </div>

      {summary && <div style={{ padding: 10, borderRadius: 8, background: 'var(--green-tint)', fontSize: 12 }}>{summary}</div>}

      {groups.length === 0 ? (
        <div style={{ padding: 18, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink-3)', fontSize: 13 }}>
          No duplicate stacks flagged. Click &ldquo;Scan Duplicates &amp; Bursts&rdquo; to inspect perceptual matches.
        </div>
      ) : (
        groups.map((g) => (
          <div
            key={g.stackId}
            style={{
              padding: 14,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600 }}>
              {g.stackType.replace('_', ' ').toUpperCase()} · {g.members.length} items
            </div>
            <div style={{ display: 'flex', gap: 10, overflowX: 'auto' }}>
              {g.members.map((m) => {
                const isKeeper = m.mediaId === g.topPickMediaId;
                return (
                  <div key={m.mediaId} style={{ width: 132, flexShrink: 0 }}>
                    <div
                      style={{
                        width: 132,
                        height: 132,
                        borderRadius: 8,
                        overflow: 'hidden',
                        border: isKeeper ? '3px solid var(--green)' : '1px solid var(--border)',
                      }}
                    >
                      <img src={m.thumbUrl} alt={m.filename} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                    <div style={{ fontSize: 11, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {m.filename}
                    </div>
                    <button
                      type="button"
                      disabled={isKeeper}
                      onClick={() => void handleSetKeeper(g.stackId, m.mediaId)}
                      style={{ marginTop: 4, fontSize: 11, padding: '3px 7px', cursor: isKeeper ? 'default' : 'pointer' }}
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

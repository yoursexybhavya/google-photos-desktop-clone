import React, { useCallback, useEffect, useState } from 'react';
import type { SmartCollectionCounts, TimelineFilter } from '../../../shared/platform-bridge';
import { DuplicatesView } from '../duplicates/DuplicatesView';
import { TimelineView } from '../timeline/TimelineView';

const COLLECTION_CARDS: Array<{ id: TimelineFilter; title: string; countKey: keyof SmartCollectionCounts; desc: string }> = [
  { id: 'favorites', title: 'Favorites', countKey: 'favorites', desc: 'Starred photos & videos' },
  { id: 'videos', title: 'Videos', countKey: 'videos', desc: 'All video clips & movies' },
  { id: 'screenshots', title: 'Screenshots', countKey: 'screenshots', desc: 'Screen captures & clipped images' },
  { id: 'documents', title: 'Documents & Receipts', countKey: 'documents', desc: 'Scans, receipts, notes & documents' },
  { id: 'recently_added', title: 'Recently Added', countKey: 'recentlyAdded', desc: 'Newest indexed captures' },
  { id: 'archive', title: 'Archive', countKey: 'archive', desc: 'Hidden from main photo timeline' },
  { id: 'trash', title: 'Trash', countKey: 'trash', desc: 'Soft-deleted in local catalog (originals untouched)' },
];

export function UtilitiesView(): React.ReactElement {
  const [counts, setCounts] = useState<SmartCollectionCounts | null>(null);
  const [activeFilter, setActiveFilter] = useState<TimelineFilter | null>(null);
  const [showDuplicates, setShowDuplicates] = useState(false);

  const loadCounts = useCallback(async () => {
    if (!window.gphotos) return;
    const c = await window.gphotos.getSmartCollectionCounts();
    setCounts(c);
  }, []);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  if (showDuplicates) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <button
            type="button"
            onClick={() => setShowDuplicates(false)}
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer', fontSize: 12 }}
          >
            ← Collections
          </button>
        </div>
        <DuplicatesView />
      </div>
    );
  }

  if (activeFilter) {
    const meta = COLLECTION_CARDS.find((c) => c.id === activeFilter);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={() => {
              setActiveFilter(null);
              void loadCounts();
            }}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--ink)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            ← Collections
          </button>
          <strong style={{ fontSize: 16 }}>{meta?.title}</strong>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          <TimelineView filter={activeFilter} />
        </div>
      </div>
    );
  }

  return (
    <div data-testid="utilities-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 14, maxWidth: 860 }}>
        <button
          type="button"
          onClick={() => setShowDuplicates(true)}
          style={{
            padding: 16,
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--accent-tint)',
            color: 'var(--ink)',
            textAlign: 'left',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <strong style={{ fontSize: 15 }}>Duplicates &amp; Stacks</strong>
          <div style={{ fontSize: 12, color: 'var(--ink-2)' }}>BK-Tree perceptual &amp; exact duplicate review</div>
        </button>
      {COLLECTION_CARDS.map((card) => (
        <button
          key={card.id}
          type="button"
          data-testid={`collection-card-${card.id}`}
          onClick={() => setActiveFilter(card.id)}
          style={{
            padding: 16,
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            textAlign: 'left',
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 15 }}>{card.title}</strong>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent)' }}>
              {counts ? counts[card.countKey] : '—'}
            </span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{card.desc}</div>
        </button>
      ))}
      </div>
    </div>
  );
}

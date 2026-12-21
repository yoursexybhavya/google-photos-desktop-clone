import React, { useCallback, useEffect, useState } from 'react';
import type { SmartCollectionCounts, TimelineFilter } from '../../../shared/platform-bridge';
import { DuplicatesView } from '../duplicates/DuplicatesView';
import { TimelineView } from '../timeline/TimelineView';
import { Icon, type IconName } from '../../icons';

const CARD_ICON: Record<string, IconName> = {
  favorites: 'heart',
  videos: 'video',
  portrait: 'portrait',
  raw: 'raw',
  screenshots: 'squareGrid',
  documents: 'doc',
  captured_by_me: 'camera',
  recently_added: 'download',
  recently_viewed: 'eye',
  recently_edited: 'edit',
  archive: 'archive',
  trash: 'trash',
};

const COLLECTION_CARDS: Array<{ id: TimelineFilter; title: string; countKey: keyof SmartCollectionCounts; desc: string }> = [
  { id: 'favorites', title: 'Favorites', countKey: 'favorites', desc: 'Starred photos & videos' },
  { id: 'videos', title: 'Videos', countKey: 'videos', desc: 'All video clips & movies' },
  { id: 'portrait', title: 'Portrait', countKey: 'portrait', desc: 'Portraits & people shots' },
  { id: 'raw', title: 'RAW', countKey: 'raw', desc: 'DNG, CR2, NEF & camera RAW captures' },
  { id: 'screenshots', title: 'Screenshots', countKey: 'screenshots', desc: 'Screen captures & clipped images' },
  { id: 'documents', title: 'Documents & Receipts', countKey: 'documents', desc: 'Scans, receipts, notes & documents' },
  { id: 'captured_by_me', title: 'Captured by Me', countKey: 'capturedByMe', desc: 'Photos with camera EXIF metadata' },
  { id: 'recently_added', title: 'Recently Saved', countKey: 'recentlyAdded', desc: 'Newest indexed captures' },
  { id: 'recently_viewed', title: 'Recently Viewed', countKey: 'recentlyViewed', desc: 'Photos you opened recently' },
  { id: 'recently_edited', title: 'Recently Edited', countKey: 'recentlyEdited', desc: 'Non-destructive edits & crops' },
  { id: 'archive', title: 'Archive', countKey: 'archive', desc: 'Hidden from main photo timeline' },
  { id: 'trash', title: 'Recently Deleted', countKey: 'trash', desc: 'Soft-deleted in local catalog (originals untouched)' },
];

export function UtilitiesView({
  initialFilter = null,
  initialShowDuplicates = false,
}: {
  initialFilter?: TimelineFilter | null;
  initialShowDuplicates?: boolean;
} = {}): React.ReactElement {
  const [counts, setCounts] = useState<SmartCollectionCounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<TimelineFilter | null>(initialFilter);
  const [showDuplicates, setShowDuplicates] = useState(initialShowDuplicates);

  useEffect(() => {
    setActiveFilter(initialFilter);
    setShowDuplicates(initialShowDuplicates);
  }, [initialFilter, initialShowDuplicates]);

  const loadCounts = useCallback(async () => {
    if (!window.gphotos) return;
    setError(null);
    try {
      const c = await window.gphotos.getSmartCollectionCounts();
      setCounts(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load collection counts');
    }
  }, []);

  useEffect(() => {
    void loadCounts();
    return window.gphotos?.onDrivesUpdated(() => {
      void loadCounts();
    });
  }, [loadCounts]);

  if (showDuplicates) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <button
            type="button"
            className="back-link"
            onClick={() => {
              setCounts(null);
              setShowDuplicates(false);
              void loadCounts();
            }}
          >
            <Icon name="chevronLeft" size={15} />
            Collections
          </button>
        </div>
        <DuplicatesView />
      </div>
    );
  }

  if (activeFilter) {
    const meta = COLLECTION_CARDS.find((c) => c.id === activeFilter);
    return (
      <div
        className="utilities-timeline-view"
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <button
            type="button"
            className="back-link"
            onClick={() => {
              setCounts(null);
              setActiveFilter(null);
              void loadCounts();
            }}
          >
            <Icon name="chevronLeft" size={15} />
            Collections
          </button>
          <strong style={{ fontSize: 16 }}>{meta?.title}</strong>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <TimelineView filter={activeFilter} />
        </div>
      </div>
    );
  }

  return (
    <div data-testid="utilities-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div className="note error" role="alert">
          {error}
        </div>
      )}
      <div className="collection-grid">
        <button
          type="button"
          onClick={() => setShowDuplicates(true)}
          className="collection-card feature"
        >
          <div className="cc-row">
            <span className="cc-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="layers" size={17} />
              Duplicates &amp; Stacks
            </span>
          </div>
          <div className="cc-desc">BK-Tree perceptual &amp; exact duplicate review</div>
        </button>
        {COLLECTION_CARDS.map((card) => (
          <button
            key={card.id}
            type="button"
            data-testid={`collection-card-${card.id}`}
            onClick={() => setActiveFilter(card.id)}
            className="collection-card"
          >
            <div className="cc-row">
              <span className="cc-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name={CARD_ICON[card.id]} size={17} />
                {card.title}
              </span>
              <span className="cc-count tnum">
                {counts ? counts[card.countKey] : '—'}
              </span>
            </div>
            <div className="cc-desc">{card.desc}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

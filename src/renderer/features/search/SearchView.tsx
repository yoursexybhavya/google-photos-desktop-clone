import React, { useEffect, useState } from 'react';
import type { SearchHit } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

interface SearchViewProps {
  query: string;
  onSelectQuery?: (query: string) => void;
}

const PREFIX_HINTS: Array<{ label: string; sample: string; title: string }> = [
  { label: 'person:', sample: 'person:', title: 'Filter by person name (e.g. person:Alice)' },
  { label: 'place:', sample: 'place:', title: 'Filter by city, region, or country (e.g. place:Tokyo)' },
  { label: 'type:video', sample: 'type:video', title: 'Videos only' },
  { label: 'type:photo', sample: 'type:photo', title: 'Photos only' },
  { label: 'type:screenshot', sample: 'type:screenshot', title: 'Screenshots only' },
  { label: 'type:receipt', sample: 'type:receipt', title: 'Receipts & bills' },
  { label: 'year:YYYY', sample: `year:${new Date().getFullYear()}`, title: 'Filter by capture year (e.g. year:2024)' },
];

export function SearchView({ query, onSelectQuery }: SearchViewProps): React.ReactElement {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [indexing, setIndexing] = useState(false);
  const [indexNote, setIndexNote] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  const runSearch = async (q: string) => {
    if (!window.gphotos || !q.trim()) {
      setHits([]);
      return;
    }
    const res = await window.gphotos.searchMedia(q.trim());
    setHits(res);
  };

  useEffect(() => {
    void runSearch(query);
  }, [query]);

  const handleRunTierA = async () => {
    if (!window.gphotos) return;
    setIndexing(true);
    try {
      const stats = await window.gphotos.runTierAIndexing();
      setIndexNote(`Indexed ${stats.processed} images · ${stats.embedded} MobileCLIP vectors · ${stats.ocrFound} OCR texts`);
      if (query.trim()) await runSearch(query);
    } finally {
      setIndexing(false);
    }
  };

  return (
    <div data-testid="search-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
          {query.trim()
            ? <><b className="tnum">{hits.length}</b> offline hybrid matches for “{query}”</>
            : 'Type a natural-language query or text from receipts/screenshots above'}
        </div>
        <button
          type="button"
          disabled={indexing}
          onClick={() => void handleRunTierA()}
          className="btn btn-accent-ghost btn-sm"
        >
          <Icon name="sparkles" size={14} />
          {indexing ? 'Indexing On-Device…' : 'Index OCR & MobileCLIP-S2'}
        </button>
      </div>

      {indexNote && <div className="note good">{indexNote}</div>}

      {(!query.trim() || hits.length === 0) && (
        <div className="search-prefix-hints" data-testid="search-prefix-hints">
          <span className="muted" style={{ fontSize: 12 }}>Filter prefixes:</span>
          {PREFIX_HINTS.map((hint) => (
            <button
              key={hint.label}
              type="button"
              className="chip"
              title={hint.title}
              onClick={() => {
                if (onSelectQuery) {
                  const next = query.trim() && !hint.sample.endsWith(':')
                    ? `${query.trim()} ${hint.sample}`
                    : hint.sample;
                  onSelectQuery(next);
                }
              }}
            >
              <code>{hint.label}</code>
            </button>
          ))}
        </div>
      )}

      {hits.length > 0 && (
        <div className="cite-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))' }}>
          {hits.map((h) => (
            <button
              type="button"
              key={h.id}
              data-testid={`search-hit-${h.id}`}
              onClick={() => setLightboxId(h.id)}
              className="cite-card"
            >
              <div style={{ position: 'relative', width: '100%' }}>
                <img className="cite-thumb" src={h.thumbUrl} alt="" />
                <span className="tile-badge" style={{ position: 'absolute', top: 6, right: 6, textTransform: 'uppercase' }}>
                  {h.matchKind}
                </span>
              </div>
              {h.snippet && <div className="cite-cap">{h.snippet}</div>}
            </button>
          ))}
        </div>
      )}

      {lightboxId && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = hits.findIndex((i) => i.id === lightboxId);
            if (idx >= 0 && hits[idx + delta]) setLightboxId(hits[idx + delta].id);
          }}
          onMutated={() => void runSearch(query)}
        />
      )}
    </div>
  );
}

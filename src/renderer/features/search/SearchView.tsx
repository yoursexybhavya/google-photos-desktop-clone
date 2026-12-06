import React, { useEffect, useState } from 'react';
import type { SearchHit } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';

interface SearchViewProps {
  query: string;
}

export function SearchView({ query }: SearchViewProps): React.ReactElement {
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
            ? `${hits.length} offline hybrid matches for "${query}"`
            : 'Type a natural-language query or text from receipts/screenshots above'}
        </div>
        <button
          type="button"
          disabled={indexing}
          onClick={() => void handleRunTierA()}
          style={{
            padding: '7px 12px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--accent-tint)',
            color: 'var(--ink)',
            fontWeight: 600,
            fontSize: 12,
            cursor: indexing ? 'wait' : 'pointer',
          }}
        >
          {indexing ? 'Indexing On-Device...' : 'Index OCR & MobileCLIP-S2 (Offline)'}
        </button>
      </div>

      {indexNote && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--green-tint)', fontSize: 12 }}>{indexNote}</div>
      )}

      {hits.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10 }}>
          {hits.map((h) => (
            <div
              key={h.id}
              data-testid={`search-hit-${h.id}`}
              onClick={() => setLightboxId(h.id)}
              style={{
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                overflow: 'hidden',
                cursor: 'pointer',
              }}
            >
              <div style={{ position: 'relative', aspectRatio: '1 / 1', background: 'var(--hover)' }}>
                <img src={h.thumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                <span
                  style={{
                    position: 'absolute',
                    top: 6,
                    right: 6,
                    padding: '2px 6px',
                    borderRadius: 99,
                    background: 'rgba(12,12,15,0.8)',
                    color: '#93c5fd',
                    fontSize: 10,
                    textTransform: 'uppercase',
                  }}
                >
                  {h.matchKind}
                </span>
              </div>
              {h.snippet && (
                <div style={{ padding: '6px 8px', fontSize: 11, color: 'var(--ink-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {h.snippet}
                </div>
              )}
            </div>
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

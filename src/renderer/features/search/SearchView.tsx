import React, { useEffect, useState } from 'react';
import type { SearchHit, TierAProgress } from '../../../shared/platform-bridge';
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
  const [tierAProgress, setTierAProgress] = useState<TierAProgress | null>(null);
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

  useEffect(() => {
    const syncTierA = () => {
      void window.gphotos?.getTierAStatus?.().then((p) => {
        if (p) {
          setTierAProgress(p);
          setIndexing(Boolean(p.running));
        }
      });
    };
    syncTierA();
    const onVis = () => {
      if (document.visibilityState === 'visible') syncTierA();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', syncTierA);
    const unsub = window.gphotos?.onTierAProgress((p) => {
      setTierAProgress(p);
      setIndexing(p.running);
      if (p.done) {
        setIndexNote(`Indexed ${p.processed} images · ${p.embedded} MobileCLIP vectors · ${p.ocrFound} OCR texts`);
        if (query.trim()) void runSearch(query);
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncTierA);
      unsub?.();
    };
  }, [query]);

  const handleRunTierA = async () => {
    if (!window.gphotos) return;
    setIndexing(true);
    const initial = await window.gphotos.runTierAIndexing();
    setTierAProgress(initial);
    setIndexing(Boolean(initial?.running));
    if (initial?.done) {
      setIndexNote(`Indexed ${initial.processed} images · ${initial.embedded} MobileCLIP vectors · ${initial.ocrFound} OCR texts`);
      if (query.trim()) await runSearch(query);
    }
  };

  const tierAPct =
    tierAProgress && tierAProgress.total > 0
      ? Math.min(100, Math.round((tierAProgress.processed / tierAProgress.total) * 100))
      : 0;

  return (
    <div data-testid="search-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
          {query.trim()
            ? <><b className="tnum">{hits.length}</b> offline hybrid matches for “{query}”</>
            : 'Type a natural-language query or text from receipts/screenshots above'}
        </div>
        {indexing ? (
          <button
            type="button"
            onClick={() => void window.gphotos?.stopTierAIndexing()}
            className="btn btn-sm btn-danger"
          >
            Stop Indexing
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleRunTierA()}
            className="btn btn-accent-ghost btn-sm"
          >
            <Icon name="sparkles" size={14} />
            Index OCR &amp; MobileCLIP-S2
          </button>
        )}
      </div>

      {indexing && (
        <div className="task-progress-banner" data-testid="search-tier-a-progress-banner" role="status">
          <div className="task-progress-head">
            <span style={{ fontWeight: 600 }}>
              {tierAProgress && tierAProgress.total > 0
                ? `Indexing OCR & MobileCLIP · ${tierAProgress.processed.toLocaleString()} / ${tierAProgress.total.toLocaleString()} (${tierAProgress.embedded.toLocaleString()} CLIP · ${tierAProgress.ocrFound.toLocaleString()} OCR)`
                : 'Preparing on-device OCR & MobileCLIP indexing…'}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              {tierAProgress && tierAProgress.total > 0 && (
                <span className="tnum muted">{tierAPct}%</span>
              )}
              <button
                type="button"
                onClick={() => void window.gphotos?.stopTierAIndexing()}
                className="btn btn-xs btn-danger"
              >
                Stop
              </button>
            </div>
          </div>
          <div className="psc-bar">
            {tierAProgress && tierAProgress.total > 0 ? (
              <div className="psc-fill is-active" style={{ width: `${Math.max(3, tierAPct)}%` }} />
            ) : (
              <div className="psc-fill is-active is-indeterminate" />
            )}
          </div>
        </div>
      )}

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

import React, { useEffect, useState } from 'react';
import type { ExploreSummary } from '../../../shared/platform-bridge';
import { AskPhotosView } from './AskPhotosView';
import { AiSettingsView } from './AiSettingsView';
import { Icon } from '../../icons';

interface ExploreViewProps {
  onSearchQuery: (query: string) => void;
}

const TABS: Array<{ id: 'categories' | 'ask' | 'settings'; label: string; icon: 'grid' | 'sparkles' | 'sliders' }> = [
  { id: 'categories', label: 'Categories & Tags', icon: 'grid' },
  { id: 'ask', label: 'Ask Photos (RAG)', icon: 'sparkles' },
  { id: 'settings', label: 'AI Tiers & Keys', icon: 'sliders' },
];

export function ExploreView({ onSearchQuery }: ExploreViewProps): React.ReactElement {
  const [tab, setTab] = useState<'categories' | 'ask' | 'settings'>('categories');
  const [summary, setSummary] = useState<ExploreSummary | null>(null);
  const [indexing, setIndexing] = useState(false);

  const loadSummary = async () => {
    if (!window.gphotos) return;
    setSummary(await window.gphotos.getExploreSummary());
  };

  useEffect(() => {
    void loadSummary();
  }, []);

  const handleRunTierA = async () => {
    if (!window.gphotos) return;
    setIndexing(true);
    try {
      await window.gphotos.runTierAIndexing();
      await loadSummary();
    } finally {
      setIndexing(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="tab-row">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            data-testid={`explore-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`pill${tab === t.id ? ' is-active' : ''}`}
          >
            <Icon name={t.icon} size={15} />
            {t.label}
          </button>
        ))}

        <button
          type="button"
          disabled={indexing}
          onClick={() => void handleRunTierA()}
          className="btn btn-accent-ghost"
          style={{ marginLeft: 'auto' }}
        >
          <Icon name="sparkles" size={15} />
          {indexing ? 'Indexing On-Device AI…' : 'Index Offline OCR & CLIP'}
        </button>
      </div>

      {tab === 'categories' && summary && (
        <>
          <div className="cat-grid stagger">
            {summary.categories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => onSearchQuery(cat.query)}
                className="cat-card"
              >
                {cat.coverThumbUrl ? (
                  <img className="cat-cover" src={cat.coverThumbUrl} alt={cat.label} />
                ) : (
                  <div className="cat-cover empty">No items yet</div>
                )}
                <div className="cat-meta">
                  <div className="cm-title truncate">{cat.label}</div>
                  <div className="cm-sub tnum">{cat.count} item(s)</div>
                </div>
              </button>
            ))}
          </div>

          {summary.topTags.length > 0 && (
            <div>
              <div className="subhead" style={{ marginBottom: 8 }}>Discovered Things &amp; Concepts</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {summary.topTags.map((t) => (
                  <button key={t.tag} type="button" onClick={() => onSearchQuery(t.tag)} className="chip">
                    {t.tag} <span className="muted tnum">({t.count})</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {summary.suggestedAlbums.length > 0 && (
            <div>
              <div className="subhead" style={{ marginBottom: 8 }}>Suggested Smart Albums</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {summary.suggestedAlbums.map((alb) => (
                  <button
                    key={alb.title}
                    type="button"
                    onClick={() => void window.gphotos?.createAlbum(alb.title, 'Auto-suggested from AI Explore', alb.mediaIds)}
                    className="btn btn-sm"
                  >
                    <Icon name="plus" size={14} />
                    Create “{alb.title}” <span className="muted tnum">({alb.count})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'ask' && <AskPhotosView />}
      {tab === 'settings' && <AiSettingsView onChanged={() => void loadSummary()} />}
    </div>
  );
}

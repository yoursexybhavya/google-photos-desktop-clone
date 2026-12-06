import React, { useEffect, useState } from 'react';
import type { ExploreSummary } from '../../../shared/platform-bridge';
import { AskPhotosView } from './AskPhotosView';
import { AiSettingsView } from './AiSettingsView';

interface ExploreViewProps {
  onSearchQuery: (query: string) => void;
}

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
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {(
          [
            ['categories', 'Categories & Tags'],
            ['ask', 'Ask Photos (RAG)'],
            ['settings', 'AI Tiers & Keys'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-testid={`explore-tab-${id}`}
            onClick={() => setTab(id)}
            style={{
              padding: '7px 14px',
              borderRadius: 999,
              border: '1px solid var(--border)',
              background: tab === id ? 'var(--accent-tint)' : 'var(--surface)',
              color: 'var(--ink)',
              fontWeight: tab === id ? 600 : 400,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            {label}
          </button>
        ))}

        <button
          type="button"
          disabled={indexing}
          onClick={() => void handleRunTierA()}
          style={{
            marginLeft: 'auto',
            padding: '7px 14px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          {indexing ? 'Indexing On-Device AI…' : 'Index Offline OCR & CLIP'}
        </button>
      </div>

      {tab === 'categories' && summary && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
            {summary.categories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => onSearchQuery(cat.query)}
                style={{
                  padding: 0,
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  overflow: 'hidden',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                {cat.coverThumbUrl ? (
                  <img
                    src={cat.coverThumbUrl}
                    alt={cat.label}
                    style={{ width: '100%', height: 112, objectFit: 'cover', display: 'block' }}
                  />
                ) : (
                  <div style={{ height: 112, background: 'var(--paper)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-3)', fontSize: 12 }}>
                    No items yet
                  </div>
                )}
                <div style={{ padding: '10px 12px' }}>
                  <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink)' }}>{cat.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{cat.count} item(s)</div>
                </div>
              </button>
            ))}
          </div>

          {summary.topTags.length > 0 && (
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Discovered Things &amp; Concepts</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {summary.topTags.map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    onClick={() => onSearchQuery(t.tag)}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'var(--ink)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {t.tag} ({t.count})
                  </button>
                ))}
              </div>
            </div>
          )}

          {summary.suggestedAlbums.length > 0 && (
            <div>
              <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Suggested Smart Albums</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {summary.suggestedAlbums.map((alb) => (
                  <button
                    key={alb.title}
                    type="button"
                    onClick={() => void window.gphotos?.createAlbum(alb.title, 'Auto-suggested from AI Explore', alb.mediaIds)}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--surface)',
                      color: 'var(--ink)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    + Create &ldquo;{alb.title}&rdquo; ({alb.count})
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

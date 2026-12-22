import React, { useEffect, useState } from 'react';
import type { ExploreCategoryKey, ExploreSummary, TierAProgress, TimelineItemDescriptor } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { AskPhotosView } from './AskPhotosView';
import { AiSettingsView } from './AiSettingsView';
import { Icon } from '../../icons';

interface ExploreViewProps {
  onSearchQuery: (query: string) => void;
}

const TABS: Array<{ id: 'categories' | 'ask' | 'settings'; label: string; icon: 'grid' | 'sparkles' | 'sliders' }> = [
  { id: 'categories', label: 'Categories & Tags', icon: 'grid' },
  { id: 'ask', label: 'Ask Photos', icon: 'sparkles' },
  { id: 'settings', label: 'AI & Offline Models', icon: 'sliders' },
];

export function ExploreView({ onSearchQuery }: ExploreViewProps): React.ReactElement {
  const [tab, setTab] = useState<'categories' | 'ask' | 'settings'>('categories');
  const [summary, setSummary] = useState<ExploreSummary | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [tierAProgress, setTierAProgress] = useState<TierAProgress | null>(null);
  const [activeCat, setActiveCat] = useState<{
    key: ExploreCategoryKey;
    label: string;
    totalCount: number;
    items: TimelineItemDescriptor[];
  } | null>(null);
  const [catLoading, setCatLoading] = useState(false);
  const [catLightboxId, setCatLightboxId] = useState<string | null>(null);
  const [albumToast, setAlbumToast] = useState<string | null>(null);
  const [creatingAlbumTitle, setCreatingAlbumTitle] = useState<string | null>(null);

  const loadSummary = async () => {
    if (!window.gphotos) return;
    setSummary(await window.gphotos.getExploreSummary());
  };

  useEffect(() => {
    void loadSummary();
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
        void loadSummary();
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncTierA);
      unsub?.();
    };
  }, []);

  const openCategory = async (key: ExploreCategoryKey, label: string) => {
    if (!window.gphotos) return;
    setCatLoading(true);
    try {
      const res = await window.gphotos.getExploreCategoryItems(key, 50000, 0);
      setActiveCat({ key: res.key, label: res.label || label, totalCount: res.totalCount, items: res.items });
    } finally {
      setCatLoading(false);
    }
  };

  const handleCreateSuggestedAlbum = async (title: string, mediaIds: string[], count: number) => {
    if (!window.gphotos || creatingAlbumTitle) return;
    setCreatingAlbumTitle(title);
    try {
      await window.gphotos.createAlbum(title, 'Auto-suggested from AI Explore', mediaIds);
      setAlbumToast(`Created album “${title}” (${count} items)`);
      window.setTimeout(() => {
        setAlbumToast((cur) => (cur?.includes(title) ? null : cur));
      }, 4000);
    } finally {
      setCreatingAlbumTitle(null);
    }
  };

  const handleRunTierA = async () => {
    if (!window.gphotos) return;
    setIndexing(true);
    const initial = await window.gphotos.runTierAIndexing();
    setTierAProgress(initial);
    setIndexing(Boolean(initial?.running));
    if (initial?.done) {
      await loadSummary();
      if (activeCat) await openCategory(activeCat.key, activeCat.label);
    }
  };

  const tierAPct =
    tierAProgress && tierAProgress.total > 0
      ? Math.min(100, Math.round((tierAProgress.processed / tierAProgress.total) * 100))
      : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="tab-row">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            data-testid={`explore-tab-${t.id}`}
            onClick={() => {
              setTab(t.id);
              if (t.id !== 'categories') setActiveCat(null);
            }}
            className={`pill${tab === t.id ? ' is-active' : ''}`}
          >
            <Icon name={t.icon} size={15} />
            {t.label}
          </button>
        ))}

        {indexing ? (
          <button
            type="button"
            onClick={() => void window.gphotos?.stopTierAIndexing()}
            className="btn btn-sm btn-danger"
            style={{ marginLeft: 'auto' }}
          >
            Stop Indexing
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleRunTierA()}
            className="btn btn-accent-ghost"
            style={{ marginLeft: 'auto' }}
          >
            <Icon name="sparkles" size={15} />
            Index Scenes &amp; Text
          </button>
        )}
      </div>

      {indexing && (
        <div className="task-progress-banner" data-testid="tier-a-progress-banner" role="status">
          <div className="task-progress-head">
            <span style={{ fontWeight: 600 }}>
              {tierAProgress && tierAProgress.total > 0
                ? `Indexing Scenes & Text · ${tierAProgress.processed.toLocaleString()} / ${tierAProgress.total.toLocaleString()} (${tierAProgress.embedded.toLocaleString()} CLIP · ${tierAProgress.ocrFound.toLocaleString()} OCR)`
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

      {albumToast && (
        <div className="note good" data-testid="explore-toast" role="status">
          {albumToast}
        </div>
      )}

      {tab === 'categories' && activeCat ? (
        <div data-testid="explore-category-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              className="back-link"
              data-testid="explore-category-back"
              onClick={() => setActiveCat(null)}
            >
              <Icon name="chevronLeft" size={15} />
              Categories
            </button>
            <strong style={{ fontSize: 16 }}>{activeCat.label}</strong>
            <span data-testid="explore-category-count" className="muted tnum" style={{ fontSize: 13 }}>
              {activeCat.totalCount.toLocaleString()} {activeCat.totalCount === 1 ? 'item' : 'items'}
            </span>
          </div>

          {catLoading ? (
            <div className="muted" style={{ padding: 20, fontSize: 13 }}>Loading items…</div>
          ) : activeCat.items.length === 0 ? (
            <div className="empty-state">No items in this category yet.</div>
          ) : (
            <div className="explore-cat-grid">
              {activeCat.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`explore-category-tile-${item.id}`}
                  className="explore-cat-tile"
                  onClick={() => setCatLightboxId(item.id)}
                >
                  <img src={item.thumbUrl} loading="lazy" alt="" />
                  {item.mediaType === 'video' && <span className="explore-tile-badge">▶</span>}
                </button>
              ))}
            </div>
          )}

          {catLightboxId && (
            <LightboxModal
              mediaId={catLightboxId}
              onClose={() => setCatLightboxId(null)}
              onNavigate={(delta) => {
                const idx = activeCat.items.findIndex((i) => i.id === catLightboxId);
                const next = idx >= 0 ? activeCat.items[idx + delta] : undefined;
                if (next) setCatLightboxId(next.id);
              }}
              onMutated={() => {
                void openCategory(activeCat.key, activeCat.label);
                void loadSummary();
              }}
            />
          )}
        </div>
      ) : tab === 'categories' && summary ? (
        <>
          <div className="cat-grid">
            {summary.categories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                data-testid={`explore-category-${cat.key}`}
                onClick={() => void openCategory(cat.key, cat.label)}
                className="cat-card"
              >
                {cat.coverThumbUrl ? (
                  <img className="cat-cover" src={cat.coverThumbUrl} alt={cat.label} />
                ) : (
                  <div className="cat-cover empty">No items yet</div>
                )}
                <div className="cat-meta">
                  <div className="cm-title truncate">{cat.label}</div>
                  <div className="cm-sub tnum">{cat.count.toLocaleString()} {cat.count === 1 ? 'item' : 'items'}</div>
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
                    data-testid={`suggested-album-btn-${alb.title}`}
                    disabled={creatingAlbumTitle === alb.title}
                    onClick={() => void handleCreateSuggestedAlbum(alb.title, alb.mediaIds, alb.count)}
                    className="btn btn-sm"
                  >
                    <Icon name="plus" size={14} />
                    {creatingAlbumTitle === alb.title ? 'Creating…' : `Create “${alb.title}”`}{' '}
                    <span className="muted tnum">({alb.count})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      ) : null}

      {tab === 'ask' && <AskPhotosView onMutatedSummary={() => void loadSummary()} />}
      {tab === 'settings' && <AiSettingsView onChanged={() => void loadSummary()} />}
    </div>
  );
}

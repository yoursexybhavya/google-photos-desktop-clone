import React, { Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppStatusSnapshot, DesktopApi, NavSection, UpdateStatus } from '../shared/platform-bridge';
import './styles.css';
import { AlbumsView } from './features/albums/AlbumsView';
import { UtilitiesView } from './features/albums/UtilitiesView';
import { DrivesView } from './features/drives/DrivesView';
import { PeopleGridView } from './features/people/PeopleGridView';
import { SearchView } from './features/search/SearchView';
import { ExploreView } from './features/explore/ExploreView';
import { TimelineView } from './features/timeline/TimelineView';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { Icon, type IconName } from './icons';

const PlacesMapView = React.lazy(() =>
  import('./features/places/PlacesMapView').then((m) => ({ default: m.PlacesMapView }))
);

declare global {
  interface Window {
    gphotos?: DesktopApi;
  }
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; hint: string; icon: IconName }> = [
  { id: 'photos', label: 'Photos', hint: 'Date-wise timeline grid & stacks', icon: 'photos' },
  { id: 'explore', label: 'Explore', hint: 'Categories, documents & semantic discoveries', icon: 'explore' },
  { id: 'places', label: 'Places', hint: 'Offline world map, heatmap & cities', icon: 'places' },
  { id: 'people', label: 'People', hint: 'On-device face & pet clustering', icon: 'people' },
  { id: 'albums', label: 'Albums', hint: 'Zero-copy virtual collections', icon: 'albums' },
  { id: 'utilities', label: 'Utilities', hint: 'Duplicates, Screenshots, Archive & Trash', icon: 'utilities' },
  { id: 'drives', label: 'Drives', hint: 'External volumes & fast-reconnect status', icon: 'drives' },
];

const QUICK_FILTERS: Array<{ q: string; label: string; icon: IconName }> = [
  { q: 'dog', label: 'Pets & animals', icon: 'people' },
  { q: 'beach', label: 'Landscapes & nature', icon: 'places' },
  { q: 'receipt', label: 'Receipts & documents', icon: 'utilities' },
  { q: 'food', label: 'Food & dining', icon: 'explore' },
  { q: 'screenshot', label: 'Screenshots', icon: 'albums' },
];

export function App(): React.ReactElement {
  const [section, setSection] = useState<NavSection>('photos');
  const [searchQuery, setSearchQuery] = useState('');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [status, setStatus] = useState<AppStatusSnapshot | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const refreshStatus = () => void window.gphotos?.getAppStatus().then(setStatus);
    refreshStatus();
    return window.gphotos?.onDrivesUpdated(refreshStatus);
  }, []);

  useEffect(() => {
    void window.gphotos?.getUpdateStatus().then(setUpdateStatus);
    return window.gphotos?.onUpdateStatus(setUpdateStatus);
  }, []);

  // "/" focuses search, Esc clears focus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (e.key === '/' && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchRef.current) {
        searchRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const current = NAV_ITEMS.find((n) => n.id === section) ?? NAV_ITEMS[0];

  const onlineVolumes = status ? status.onlineVolumesCount : 0;
  const totalVolumes = status ? status.volumesCount : 0;

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-brand">
          <span className="brand-mark" aria-hidden>
            <Icon name="photos" size={18} />
          </span>
          <span>
            <b>FOTOSK</b>
            <small>Local-First Desktop</small>
          </span>
        </div>

        <div className="search-wrap">
          <form
            className="search-pill"
            onSubmit={(e) => {
              e.preventDefault();
              setSection('search');
            }}
            role="search"
          >
            <Icon name="search" size={17} />
            <input
              ref={searchRef}
              type="search"
              data-testid="global-search-input"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => window.setTimeout(() => setSearchFocused(false), 120)}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search photos, places, people, OCR text…"
            />
            <span className="kbd" title="Press / to search">/</span>

            <div className={`search-filters${searchFocused && !searchQuery ? ' show' : ''}`}>
              {QUICK_FILTERS.map((f) => (
                <button
                  key={f.q}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setSearchQuery(f.q);
                    setSection('search');
                  }}
                >
                  <span className="sf-ic">
                    <Icon name={f.icon} size={15} />
                  </span>
                  {f.label}
                </button>
              ))}
            </div>
          </form>
        </div>

        <div className="header-actions">
          {updateStatus?.state === 'ready_to_install' && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void window.gphotos?.installUpdate()}
              title={`Install FOTOSK v${updateStatus.latestVersion} and relaunch`}
            >
              Update to v{updateStatus.latestVersion}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label="Toggle theme"
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
          </button>
          <button
            type="button"
            data-testid="diagnostics-btn"
            className="btn btn-sm"
            onClick={() => setShowDiagnostics(true)}
          >
            <Icon name="pulse" size={14} />
            Diagnostics
          </button>
        </div>
      </header>

      <div className="app-body">
        <nav className="app-sidebar" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                className={`nav-item${active ? ' is-active' : ''}`}
                onClick={() => setSection(item.id)}
                title={item.hint}
              >
                <span className="nav-ic">
                  <Icon name={item.icon} size={20} />
                </span>
                {item.label}
              </button>
            );
          })}

          <div className="sidebar-foot">
            <div className="drive-summary">
              <span className={`ds-dot ${onlineVolumes > 0 ? 'online' : 'offline'}${totalVolumes === 0 ? ' offline' : ''}`} />
              <span className="ds-text">
                <b>{onlineVolumes} online</b>
                {totalVolumes > 0 ? ` · ${totalVolumes} total drives` : ' · no drives'}
              </span>
            </div>
          </div>
        </nav>

        <main className="app-main">
          {section === 'photos' ? (
            <TimelineView filter="library" onGoToDrives={() => setSection('drives')} />
          ) : (
            <div className="main-scroll">
              <div className="page-head">
                <div>
                  <h1>{current?.label ?? 'Search'}</h1>
                  <p>{current?.hint ?? 'Hybrid OCR + Places + People + MobileCLIP-S2 semantic search'}</p>
                </div>
              </div>

              {section === 'explore' ? (
                <ExploreView
                  onSearchQuery={(q) => {
                    setSearchQuery(q);
                    setSection('search');
                  }}
                />
              ) : section === 'search' ? (
                <SearchView query={searchQuery} />
              ) : section === 'places' ? (
                <Suspense fallback={<div className="muted" style={{ fontSize: 13 }}>Loading offline map…</div>}>
                  <PlacesMapView />
                </Suspense>
              ) : section === 'people' ? (
                <PeopleGridView />
              ) : section === 'albums' ? (
                <AlbumsView />
              ) : section === 'utilities' ? (
                <UtilitiesView />
              ) : section === 'drives' ? (
                <DrivesView />
              ) : (
                <section className="card" style={{ maxWidth: 680, padding: 18, fontSize: 13, lineHeight: 1.6 }}>
                  <div className="subhead" style={{ marginBottom: 8 }}>Library &amp; Helper Status</div>
                  {status ? (
                    <div>
                      <div className="kv"><span className="k">Library DB Mode</span><span className="v">{status.libraryJournalMode.toUpperCase()}</span></div>
                      <div className="kv"><span className="k">Vectors DB Mode</span><span className="v">{status.vectorsJournalMode.toUpperCase()}</span></div>
                      <div className="kv"><span className="k">Indexed Items</span><span className="v tnum">{status.mediaCount.toLocaleString()}</span></div>
                      <div className="kv">
                        <span className="k">Swift Helper</span>
                        <span className="v">
                          {'pong' in status.helperStatus ? (
                            <span className="dx-ok">Connected (XXH3 {status.helperStatus.xxh3Selfcheck.slice(0, 12)}…)</span>
                          ) : (
                            <span>{status.helperStatus.error}</span>
                          )}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="muted">Loading local database and Swift helper status…</div>
                  )}
                </section>
              )}
            </div>
          )}
        </main>
      </div>

      {showDiagnostics && <DiagnosticsModal onClose={() => setShowDiagnostics(false)} />}
    </div>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}

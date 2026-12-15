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
import { BugReportsView } from './features/bugs/BugReportsView';
import { SupportView } from './features/support/SupportView';
import { TimelineView } from './features/timeline/TimelineView';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import type { MapJumpTarget } from './features/places/PlacesMapView';
import { Icon, type IconName } from './icons';
import fotoskIconUrl from '../../resources/icon.png';

const PlacesMapView = React.lazy(() =>
  import('./features/places/PlacesMapView').then((m) => ({ default: m.PlacesMapView }))
);

interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
  title?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[FOTOSK ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="empty-state" role="alert" data-testid="error-boundary-fallback" style={{ margin: 22 }}>
          <div className="es-title">{this.props.title ?? 'Something went wrong'}</div>
          <div className="note error" style={{ marginBottom: 12 }}>
            {this.state.error?.message || 'Unexpected rendering error'}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => this.setState({ hasError: false, error: null })}
            >
              Retry
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => window.location.reload()}
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

declare global {
  interface Window {
    gphotos?: DesktopApi;
  }
}

if (typeof document !== 'undefined') {
  document.documentElement.dataset.platform =
    window.gphotos?.platform ?? (/Mac/i.test(navigator.platform) ? 'darwin' : 'other');
  if (!document.documentElement.dataset.fullscreen) {
    document.documentElement.dataset.fullscreen = 'false';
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
  { id: 'bugs', label: 'Bug Reports', hint: 'Browse known bugs & upload screenshots or videos', icon: 'bug' },
  { id: 'support', label: 'Buy Me a Coffee', hint: 'Support FOTOSK development & upcoming releases', icon: 'coffee' },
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
  const [mapJumpTarget, setMapJumpTarget] = useState<MapJumpTarget | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const jumpToMap = (target: { lat: number; lon: number; zoom?: number; mediaId?: string }) => {
    setMapJumpTarget({ ...target, nonce: Date.now() });
    setSection('places');
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const applyFullscreen = (isFullscreen: boolean) => {
      document.documentElement.dataset.fullscreen = isFullscreen ? 'true' : 'false';
    };
    void window.gphotos?.isWindowFullscreen().then(applyFullscreen).catch(() => applyFullscreen(false));
    return window.gphotos?.onWindowFullscreenChange(applyFullscreen);
  }, []);

  useEffect(() => {
    const refreshStatus = () => void window.gphotos?.getAppStatus().then(setStatus).catch(() => undefined);
    refreshStatus();
    return window.gphotos?.onDrivesUpdated(refreshStatus);
  }, []);

  useEffect(() => {
    void window.gphotos?.getUpdateStatus().then(setUpdateStatus).catch(() => undefined);
    return window.gphotos?.onUpdateStatus(setUpdateStatus);
  }, []);

  useEffect(() => {
    const onJump = (ev: Event) => {
      const detail = (ev as CustomEvent<{ lat: number; lon: number; zoom?: number; mediaId?: string }>).detail;
      if (detail && Number.isFinite(detail.lat) && Number.isFinite(detail.lon)) {
        jumpToMap(detail);
      }
    };
    window.addEventListener('fotosk:jump-to-map', onJump);
    return () => window.removeEventListener('fotosk:jump-to-map', onJump);
  }, []);

  // "/" or Cmd/Ctrl+K focuses search (respecting input focus & open modals), Esc blurs search / closes diagnostics
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = Boolean(
        t &&
          (t instanceof HTMLInputElement ||
            t instanceof HTMLTextAreaElement ||
            t instanceof HTMLSelectElement ||
            t.isContentEditable)
      );
      if (e.key === 'Escape') {
        if (document.activeElement === searchRef.current) {
          searchRef.current?.blur();
        } else if (
          showDiagnostics &&
          !document.querySelector('[data-testid="lightbox-modal"], .loc-modal-backdrop')
        ) {
          setShowDiagnostics(false);
        }
        return;
      }
      if (typing) return;
      const hasOverlay = Boolean(
        document.querySelector(
          '[data-testid="lightbox-modal"], .loc-modal-backdrop, .modal-backdrop, [role="dialog"][aria-modal="true"]'
        )
      );
      if (hasOverlay) return;
      const isSlash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
      const isCmdK = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k';
      if (isSlash || isCmdK) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showDiagnostics]);

  const current = NAV_ITEMS.find((n) => n.id === section);
  const pageTitle = current?.label ?? (section === 'search' ? 'Search' : 'FOTOSK');
  const pageHint =
    current?.hint ??
    (section === 'search' ? 'Hybrid OCR + Places + People + MobileCLIP-S2 semantic search' : '');

  const onlineVolumes = status ? status.onlineVolumesCount : 0;
  const totalVolumes = status ? status.volumesCount : 0;

  return (
    <div className={`app${section === 'places' ? ' is-places-fullbleed' : ''}`}>
      <nav className="app-sidebar" aria-label="Primary navigation">
        <div className="sidebar-drag-spacer" aria-hidden />
        <div className="app-brand">
          <img
            src={fotoskIconUrl}
            alt="FOTOSK"
            data-testid="app-brand-icon"
            className="brand-icon-img"
          />
          <span>
            <b>FOTOSK</b>
            <small>Local Library</small>
          </span>
        </div>

        <div className="sidebar-section">Library</div>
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
                <Icon name={item.icon} size={18} />
              </span>
              {item.label}
            </button>
          );
        })}

        <div className="sidebar-foot">
          <div className="drive-summary">
            <span className={`ds-dot ${onlineVolumes > 0 ? 'online' : 'offline'}${totalVolumes === 0 ? ' offline' : ''}`} />
            <span className="ds-text tnum">
              <b>{onlineVolumes} online</b>
              {totalVolumes > 0 ? ` · ${totalVolumes} total drives` : ' · no drives'}
            </span>
          </div>
        </div>
      </nav>

      <div className="app-main-col">
        <header className="app-header">
          <div className="search-wrap">
            <form
              className="search-pill"
              onSubmit={(e) => {
                e.preventDefault();
                setSection('search');
              }}
              role="search"
            >
              <Icon name="search" size={16} />
              <input
                ref={searchRef}
                type="search"
                data-testid="global-search-input"
                value={searchQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => window.setTimeout(() => setSearchFocused(false), 120)}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search photos, places, people, OCR, person:, place:, type:, year:…"
              />
              <span className="kbd" title="Press / or Cmd+K to search">/</span>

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
                <div className="search-prefix-footer">
                  Prefixes: <code>person:</code> · <code>place:</code> · <code>type:video|photo|screenshot|receipt</code> · <code>year:YYYY</code>
                </div>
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
              data-testid="theme-toggle-btn"
              className="icon-btn"
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle theme"
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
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

        <main className="app-main">
          <ErrorBoundary resetKey={section} title="This view could not render">
            {section === 'photos' ? (
              <TimelineView filter="library" onGoToDrives={() => setSection('drives')} />
            ) : section === 'places' ? (
              <ErrorBoundary resetKey={`${section}-places`} title="Map view failed to load">
                <Suspense fallback={<div className="muted" style={{ padding: 24, fontSize: 13 }}>Loading HD Satellite Globe…</div>}>
                  <PlacesMapView
                    onBack={() => setSection('photos')}
                    focusTarget={mapJumpTarget}
                    onJumpToMap={jumpToMap}
                  />
                </Suspense>
              </ErrorBoundary>
            ) : (
              <div className="main-scroll">
                <div className="page-head">
                  <div>
                    <h1>{pageTitle}</h1>
                    <p>{pageHint}</p>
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
                  <SearchView
                    query={searchQuery}
                    onSelectQuery={(q) => {
                      setSearchQuery(q);
                      setSection('search');
                      searchRef.current?.focus();
                    }}
                  />
                ) : section === 'people' ? (
                <PeopleGridView />
              ) : section === 'albums' ? (
                <AlbumsView />
              ) : section === 'utilities' ? (
                <UtilitiesView />
              ) : section === 'drives' ? (
                <DrivesView />
              ) : section === 'bugs' ? (
                <BugReportsView />
              ) : section === 'support' ? (
                <SupportView />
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
          </ErrorBoundary>
        </main>
      </div>

      {showDiagnostics && <DiagnosticsModal onClose={() => setShowDiagnostics(false)} />}
    </div>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <ErrorBoundary title="Application Error">
      <App />
    </ErrorBoundary>
  );
}

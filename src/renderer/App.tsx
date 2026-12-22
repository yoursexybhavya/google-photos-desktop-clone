import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './tauri-bridge';
import type {
  AppStatusSnapshot,
  DedupeScanStatus,
  DesktopApi,
  FaceScanStatus,
  NavSection,
  OfflineAiInstallProgress,
  OfflineCacheStats,
  OrganizeJobProgress,
  RealtimeScanStatus,
  TierAProgress,
  TimelineFilter,
  UpdateStatus,
} from '../shared/platform-bridge';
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
import { AppleSidebar } from './features/shell/AppleSidebar';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { SetupGuideModal } from './components/SetupGuideModal';
import type { MapJumpTarget } from './features/places/PlacesMapView';
import { Icon, type IconName } from './icons';
import { WindowTrafficLights } from './components/WindowTrafficLights';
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
  { id: 'photos', label: 'Photos', hint: 'Date-wise photo & video timeline', icon: 'photos' },
  { id: 'explore', label: 'Explore', hint: 'Categories, documents & private AI answers', icon: 'explore' },
  { id: 'places', label: 'Places', hint: 'Interactive satellite globe & city directory', icon: 'places' },
  { id: 'people', label: 'People', hint: 'Automatic on-device face & pet groups', icon: 'people' },
  { id: 'albums', label: 'Albums', hint: 'Virtual collections without duplicating files', icon: 'albums' },
  { id: 'utilities', label: 'Utilities', hint: 'Duplicates, screenshots, archive & trash', icon: 'utilities' },
  { id: 'drives', label: 'Drives', hint: 'External drives, phone import & folders', icon: 'drives' },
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
  const [setupGuideStep, setSetupGuideStep] = useState<1 | 2 | 3 | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [mapJumpTarget, setMapJumpTarget] = useState<MapJumpTarget | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Persistent background activity state across tab & app switches --------
  const [bgTierA, setBgTierA] = useState<TierAProgress | null>(null);
  const [bgFaces, setBgFaces] = useState<FaceScanStatus | null>(null);
  const [bgDupes, setBgDupes] = useState<DedupeScanStatus | null>(null);
  const [bgDrives, setBgDrives] = useState<RealtimeScanStatus | null>(null);
  const [bgCache, setBgCache] = useState<OfflineCacheStats | null>(null);
  const [bgOrganize, setBgOrganize] = useState<OrganizeJobProgress | null>(null);
  const [bgAiInstall, setBgAiInstall] = useState<OfflineAiInstallProgress | null>(null);

  // Apple Photos shell state ------------------------------------------------
  /** Library media filter driven by the sidebar's Media Types / Utilities rows. */
  const [photosFilter, setPhotosFilter] = useState<TimelineFilter>('library');
  const [utilitiesDupMode, setUtilitiesDupMode] = useState(false);
  /** Floating sidebar capsule collapse (◫ toggle). */
  const [sideCollapsed, setSideCollapsed] = useState(false);
  /** DOM slots inside .app-header that TimelineView portals its glass chrome into. */
  const [headerSlots, setHeaderSlots] = useState<{ meta: HTMLElement | null; tools: HTMLElement | null }>({
    meta: null,
    tools: null,
  });

  const jumpToMap = (target: { lat: number; lon: number; zoom?: number; mediaId?: string }) => {
    setMapJumpTarget({ ...target, nonce: Date.now() });
    setSection('places');
  };

  // Stable header-slot ref callbacks (inline arrows would detach/reattach on
  // every render and thrash setHeaderSlots between null and the element).
  const setMetaSlot = useCallback((el: HTMLElement | null) => {
    setHeaderSlots((s) => (s.meta === el ? s : { ...s, meta: el }));
  }, []);
  const setToolsSlot = useCallback((el: HTMLElement | null) => {
    setHeaderSlots((s) => (s.tools === el ? s : { ...s, tools: el }));
  }, []);

  const handleSidebarSelect = useCallback(
    (target: NavSection, opts?: { filter?: TimelineFilter; query?: string; duplicates?: boolean }) => {
      if (target === 'photos') {
        setUtilitiesDupMode(false);
        setPhotosFilter(opts?.filter ?? 'library');
        setSection('photos');
        return;
      }
      if (target === 'utilities') {
        setUtilitiesDupMode(Boolean(opts?.duplicates));
        setPhotosFilter('library');
        setSection('utilities');
        return;
      }
      if (target === 'search') {
        setUtilitiesDupMode(false);
        setSearchQuery(opts?.query ?? '');
        setSection('search');
        return;
      }
      setUtilitiesDupMode(false);
      setPhotosFilter('library');
      setSection(target);
    },
    []
  );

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
    const syncAllTasks = () => {
      void window.gphotos?.getTierAStatus?.().then(setBgTierA).catch(() => undefined);
      void window.gphotos?.getFaceScanStatus?.().then(setBgFaces).catch(() => undefined);
      void window.gphotos?.getDedupeScanStatus?.().then(setBgDupes).catch(() => undefined);
      void window.gphotos?.getRealtimeScanStatus?.().then(setBgDrives).catch(() => undefined);
      void window.gphotos?.getOfflineCacheStats?.().then(setBgCache).catch(() => undefined);
    };
    syncAllTasks();
    const onVis = () => {
      if (document.visibilityState === 'visible') syncAllTasks();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', syncAllTasks);
    const u1 = window.gphotos?.onTierAProgress?.(setBgTierA);
    const u2 = window.gphotos?.onFaceScanProgress?.(setBgFaces);
    const u3 = window.gphotos?.onDedupeScanProgress?.(setBgDupes);
    const u4 = window.gphotos?.onRealtimeScanStatus?.(setBgDrives);
    const u5 = window.gphotos?.onOfflineCacheProgress?.(setBgCache);
    const u6 = window.gphotos?.onOrganizeProgress?.((p) => setBgOrganize(p.done || p.cancelled ? null : p));
    const u7 = window.gphotos?.onOfflineAiInstallProgress?.((p) =>
      setBgAiInstall(p.stage === 'ready' || p.stage === 'error' ? null : p)
    );
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncAllTasks);
      u1?.();
      u2?.();
      u3?.();
      u4?.();
      u5?.();
      u6?.();
      u7?.();
    };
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

  useEffect(() => {
    const onCustomToggle = () => setSideCollapsed((c) => !c);
    window.addEventListener('fotosk:toggle-sidebar', onCustomToggle);
    const offIpc = window.gphotos?.onToggleSidebar?.(() => setSideCollapsed((c) => !c));
    return () => {
      window.removeEventListener('fotosk:toggle-sidebar', onCustomToggle);
      offIpc?.();
    };
  }, []);

  // "/" or Cmd/Ctrl+K focuses search (respecting input focus & open modals), Esc blurs search / closes diagnostics
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The Dark Studio editor owns the keyboard while it is open.
      if (document.querySelector('.ed-root')) return;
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
          '[data-testid="lightbox-modal"], .loc-modal-backdrop, .modal-backdrop, [role="dialog"][aria-modal="true"], .ed-root'
        )
      );
      if (hasOverlay) return;
      const isSlash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
      const isCmdKF = (e.metaKey || e.ctrlKey) && !e.altKey && ['k', 'f'].includes(e.key.toLowerCase());
      const isCmdBackslash = (e.metaKey || e.ctrlKey) && !e.altKey && e.key === '\\';
      if (isCmdBackslash) {
        e.preventDefault();
        setSideCollapsed((c) => !c);
        return;
      }
      if (isSlash || isCmdKF) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showDiagnostics]);

  const FILTER_LABELS: Record<TimelineFilter, string> = {
    library: 'Library',
    favorites: 'Favorites',
    photos: 'Photos',
    archive: 'Archive',
    trash: 'Recently Deleted',
    videos: 'Videos',
    portrait: 'Portrait',
    raw: 'RAW',
    screenshots: 'Screenshots',
    documents: 'Documents',
    captured_by_me: 'Captured by Me',
    recently_added: 'Recently Saved',
    recently_viewed: 'Recently Viewed',
    recently_edited: 'Recently Edited',
  };
  const current = NAV_ITEMS.find((n) => n.id === section);
  const pageTitle =
    section === 'utilities' && utilitiesDupMode
      ? 'Duplicates'
      : current?.label ?? (section === 'search' ? 'Search' : 'FOTOSK');
  const pageHint =
    current?.hint ??
    (section === 'search' ? 'Instant offline search across photos, people, places & text' : '');
  /** Apple Photos shows the big "Library" title + date range over Library, and the active collection title when filtered. */
  const headerTitle = section === 'photos' ? (FILTER_LABELS[photosFilter] ?? 'Library') : pageTitle;
  const statusSubtitle =
    status && status.mediaCount > 0
      ? `${status.mediaCount.toLocaleString()} items`
      : pageHint;

  return (
    <div
      className={`app${section === 'places' ? ' is-places-fullbleed' : ''}${sideCollapsed ? ' side-collapsed' : ''}`}
    >
      <header className="app-header" data-tauri-drag-region>
        <div className="studio-header-left">
          <WindowTrafficLights />
          <button
            type="button"
            className="ap-side-toggle"
            aria-label={sideCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            data-testid={sideCollapsed ? 'sidebar-restore-btn' : 'sidebar-toggle-btn'}
            title="Toggle Sidebar (⌘\)"
            onClick={() => setSideCollapsed((c) => !c)}
          >
            <Icon name="sidebarToggle" size={16} />
          </button>

          <div className="ap-title-block">
            <div className="ap-title">{headerTitle}</div>
            <div
              key="meta-slot-host"
              className="ap-meta-slot"
              ref={setMetaSlot}
              style={{ display: section === 'photos' ? 'block' : 'none' }}
            />
            {section !== 'photos' && (
              <div key="non-photos-meta" className="timeline-meta tnum">
                {statusSubtitle}
              </div>
            )}
          </div>
        </div>

        <div className="ap-tools-slot" ref={setToolsSlot} />

        <div className="studio-header-right">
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

          <div className="search-wrap">
            <form
              className="search-pill"
              onSubmit={(e) => {
                e.preventDefault();
                setSection('search');
              }}
              role="search"
            >
              <Icon name="search" size={15} />
              <input
                ref={searchRef}
                type="search"
                data-testid="global-search-input"
                value={searchQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => window.setTimeout(() => setSearchFocused(false), 120)}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search people, places, or ask..."
              />
              <span className="kbd" title="Press ⌘F, ⌘K or / to search">⌘F</span>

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
        </div>
      </header>

      <div className="app-body">
        <AppleSidebar
          section={section}
          photosFilter={photosFilter}
          utilitiesDupMode={utilitiesDupMode}
          collapsed={sideCollapsed}
          theme={theme}
          onSelect={handleSidebarSelect}
          onToggleCollapsed={() => setSideCollapsed((c) => !c)}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onDiagnostics={() => setShowDiagnostics(true)}
        />

        <main className="app-main">
          <ErrorBoundary resetKey={section} title="This view could not render">
            {section === 'photos' ? (
              <TimelineView
                filter={photosFilter}
                onGoToDrives={() => setSection('drives')}
                onOpenSetup={(step = 1) => setSetupGuideStep(step)}
                metaSlot={headerSlots.meta}
                toolsSlot={headerSlots.tools}
              />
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
                <UtilitiesView initialShowDuplicates={utilitiesDupMode} />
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

      {showDiagnostics && (
        <DiagnosticsModal
          onClose={() => setShowDiagnostics(false)}
          onOpenSetup={() => {
            setShowDiagnostics(false);
            setSetupGuideStep(1);
          }}
        />
      )}
      {setupGuideStep !== null && (
        <SetupGuideModal
          initialStep={setupGuideStep}
          onClose={() => setSetupGuideStep(null)}
          onGoToDrives={() => setSection('drives')}
        />
      )}

      {(bgTierA?.running ||
        bgFaces?.running ||
        bgDupes?.running ||
        bgDrives?.scanning ||
        bgCache?.warming ||
        bgOrganize ||
        bgAiInstall) && (
        <aside className="bg-task-dock" aria-label="Background progress">
          {bgTierA?.running && (
            <div className="bg-task-item" data-testid="dock-tier-a">
              <div className="bg-task-row">
                <span className="bg-task-title">Indexing Scenes &amp; Text</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.stopTierAIndexing()}
                >
                  Stop
                </button>
              </div>
              <div className="bg-task-meta tnum">
                {bgTierA.total > 0
                  ? `${bgTierA.processed.toLocaleString()} / ${bgTierA.total.toLocaleString()} (${Math.round((bgTierA.processed / bgTierA.total) * 100)}%)`
                  : 'Preparing…'}
              </div>
              <div className="psc-bar">
                {bgTierA.total > 0 ? (
                  <div
                    className="psc-fill is-active"
                    style={{ width: `${Math.max(3, Math.round((bgTierA.processed / bgTierA.total) * 100))}%` }}
                  />
                ) : (
                  <div className="psc-fill is-active is-indeterminate" />
                )}
              </div>
            </div>
          )}

          {bgFaces?.running && (
            <div className="bg-task-item" data-testid="dock-faces">
              <div className="bg-task-row">
                <span className="bg-task-title">Scanning People &amp; Faces</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.stopFaceScan()}
                >
                  Stop
                </button>
              </div>
              <div className="bg-task-meta tnum">
                {bgFaces.scannedOnline.toLocaleString()} / {bgFaces.totalOnlineEligible.toLocaleString()} photos
              </div>
              <div className="psc-bar">
                <div
                  className="psc-fill is-active"
                  style={{
                    width: `${bgFaces.totalOnlineEligible > 0 ? Math.max(3, Math.round((bgFaces.scannedOnline / bgFaces.totalOnlineEligible) * 100)) : 5}%`,
                  }}
                />
              </div>
            </div>
          )}

          {bgDupes?.running && (
            <div className="bg-task-item" data-testid="dock-dupes">
              <div className="bg-task-row">
                <span className="bg-task-title">Scanning Duplicates</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.stopDedupeScan?.()}
                >
                  Stop
                </button>
              </div>
              <div className="bg-task-meta tnum">
                {bgDupes.processed.toLocaleString()} / {bgDupes.total.toLocaleString()}
              </div>
              <div className="psc-bar">
                <div
                  className="psc-fill is-active"
                  style={{
                    width: `${bgDupes.total > 0 ? Math.max(3, Math.round((bgDupes.processed / bgDupes.total) * 100)) : 10}%`,
                  }}
                />
              </div>
            </div>
          )}

          {bgDrives?.scanning && (
            <div className="bg-task-item" data-testid="dock-drives">
              <div className="bg-task-row">
                <span className="bg-task-title">Scanning {bgDrives.activeLabel ?? 'Drives'}</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.stopRealtimeScan?.()}
                >
                  Stop
                </button>
              </div>
              <div className="psc-bar">
                <div className="psc-fill is-active is-indeterminate" />
              </div>
            </div>
          )}

          {bgCache?.warming && (
            <div className="bg-task-item" data-testid="dock-offline-cache">
              <div className="bg-task-row">
                <span className="bg-task-title">Saving Offline Thumbnails</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.stopOfflineCacheWarm?.()}
                >
                  Stop
                </button>
              </div>
              <div className="bg-task-meta tnum">
                {bgCache.warmProcessed.toLocaleString()} / {bgCache.warmTotal.toLocaleString()}
              </div>
              <div className="psc-bar">
                <div
                  className="psc-fill is-active"
                  style={{
                    width: `${bgCache.warmTotal > 0 ? Math.max(3, Math.round((bgCache.warmProcessed / bgCache.warmTotal) * 100)) : 5}%`,
                  }}
                />
              </div>
            </div>
          )}

          {bgOrganize && (
            <div className="bg-task-item" data-testid="dock-organize">
              <div className="bg-task-row">
                <span className="bg-task-title">Copying / Organizing Files</span>
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  onClick={() => void window.gphotos?.cancelOrganizeJob()}
                >
                  Stop
                </button>
              </div>
              <div className="bg-task-meta tnum">
                {bgOrganize.processed.toLocaleString()} / {bgOrganize.total.toLocaleString()}
              </div>
              <div className="psc-bar">
                <div
                  className="psc-fill is-active"
                  style={{
                    width: `${bgOrganize.total > 0 ? Math.max(3, Math.round((bgOrganize.processed / bgOrganize.total) * 100)) : 5}%`,
                  }}
                />
              </div>
            </div>
          )}

          {bgAiInstall && (
            <div className="bg-task-item" data-testid="dock-ai-install">
              <div className="bg-task-row">
                <span className="bg-task-title">Setting up {bgAiInstall.model}</span>
              </div>
              <div className="bg-task-meta">{bgAiInstall.message}</div>
              <div className="psc-bar">
                <div className="psc-fill is-active" style={{ width: `${Math.max(5, bgAiInstall.percent)}%` }} />
              </div>
            </div>
          )}
        </aside>
      )}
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

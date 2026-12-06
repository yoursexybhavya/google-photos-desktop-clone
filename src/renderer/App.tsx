import React, { Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppStatusSnapshot, DesktopApi, NavSection } from '../shared/platform-bridge';
import { AlbumsView } from './features/albums/AlbumsView';
import { UtilitiesView } from './features/albums/UtilitiesView';
import { DrivesView } from './features/drives/DrivesView';
import { PeopleGridView } from './features/people/PeopleGridView';
import { SearchView } from './features/search/SearchView';
import { ExploreView } from './features/explore/ExploreView';
import { TimelineView } from './features/timeline/TimelineView';
import { DiagnosticsModal } from './components/DiagnosticsModal';

const PlacesMapView = React.lazy(() =>
  import('./features/places/PlacesMapView').then((m) => ({ default: m.PlacesMapView }))
);

declare global {
  interface Window {
    gphotos?: DesktopApi;
  }
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; hint: string }> = [
  { id: 'photos', label: 'Photos', hint: 'Date-wise timeline grid & stacks' },
  { id: 'explore', label: 'Explore', hint: 'Categories, documents & semantic discoveries' },
  { id: 'places', label: 'Places', hint: 'Offline world map, heatmap & cities' },
  { id: 'people', label: 'People', hint: 'On-device face & pet clustering' },
  { id: 'albums', label: 'Albums', hint: 'Zero-copy virtual collections' },
  { id: 'utilities', label: 'Utilities', hint: 'Duplicates, Screenshots, Archive & Trash' },
  { id: 'drives', label: 'Drives', hint: 'External volumes & fast-reconnect status' },
];

export function App(): React.ReactElement {
  const [section, setSection] = useState<NavSection>('photos');
  const [searchQuery, setSearchQuery] = useState('');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [status, setStatus] = useState<AppStatusSnapshot | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const refreshStatus = () => void window.gphotos?.getAppStatus().then(setStatus);
    refreshStatus();
    return window.gphotos?.onDrivesUpdated(refreshStatus);
  }, []);

  const current = NAV_ITEMS.find((n) => n.id === section) ?? NAV_ITEMS[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <header
        style={{
          height: 56,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 18px',
          borderBottom: '1px solid var(--hair)',
          background: 'var(--surface)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontWeight: 600, fontSize: 16 }}>Photos</span>
          <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>Local-First Desktop</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSection('search');
          }}
          style={{ display: 'flex', alignItems: 'center' }}
        >
          <input
            type="search"
            data-testid="global-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search photos, places, people, OCR text (Offline CLIP+FTS)"
            style={{
              width: 360,
              maxWidth: '42vw',
              padding: '7px 12px',
              borderRadius: 20,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              color: 'var(--ink)',
              fontSize: 13,
            }}
          />
        </form>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            data-testid="diagnostics-btn"
            onClick={() => setShowDiagnostics(true)}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              color: 'var(--ink)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Diagnostics
          </button>
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--paper)',
              color: 'var(--ink)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
        </div>
      </header>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <nav
          aria-label="Primary navigation"
          style={{
            width: 224,
            borderRight: '1px solid var(--hair)',
            background: 'var(--surface)',
            padding: '12px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {NAV_ITEMS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                onClick={() => setSection(item.id)}
                style={{
                  textAlign: 'left',
                  padding: '9px 12px',
                  borderRadius: 20,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 13,
                  fontWeight: active ? 600 : 400,
                  background: active ? 'var(--accent-tint)' : 'transparent',
                  color: active ? 'var(--ink)' : 'var(--ink-2)',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <main style={{ flex: 1, padding: section === 'photos' ? '16px 20px 8px' : 28, overflow: section === 'photos' ? 'hidden' : 'auto', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {section !== 'photos' && (
            <>
          <h1 style={{ margin: '0 0 6px', fontSize: 22 }}>{current?.label ?? 'Search'}</h1>
          <p style={{ margin: '0 0 20px', color: 'var(--ink-3)', fontSize: 14 }}>
            {current?.hint ?? 'Hybrid OCR + Places + People + MobileCLIP-S2 semantic search'}
          </p>
            </>
          )}

          {section === 'photos' ? (
            <TimelineView filter="library" onGoToDrives={() => setSection('drives')} />
          ) : section === 'explore' ? (
            <ExploreView
              onSearchQuery={(q) => {
                setSearchQuery(q);
                setSection('search');
              }}
            />
          ) : section === 'search' ? (
            <SearchView query={searchQuery} />
          ) : section === 'places' ? (
            <Suspense fallback={<div style={{ color: 'var(--ink-3)', fontSize: 13 }}>Loading offline map…</div>}>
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
            <section
              style={{
                maxWidth: 680,
                padding: 18,
                borderRadius: 12,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                fontSize: 13,
                lineHeight: 1.6,
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 8 }}>Library &amp; Helper Status</div>
              {status ? (
                <div>
                  <div>Library DB Mode: <strong>{status.libraryJournalMode.toUpperCase()}</strong></div>
                  <div>Vectors DB Mode: <strong>{status.vectorsJournalMode.toUpperCase()}</strong></div>
                  <div>Indexed Items: <strong>{status.mediaCount}</strong></div>
                  <div>
                    Swift Helper:{' '}
                    {'pong' in status.helperStatus ? (
                      <span style={{ color: 'var(--green)' }}>
                        Connected (XXH3 check: {status.helperStatus.xxh3Selfcheck.slice(0, 12)}...)
                      </span>
                    ) : (
                      <span>{status.helperStatus.error}</span>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ color: 'var(--ink-3)' }}>Loading local database and Swift helper status...</div>
              )}
            </section>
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

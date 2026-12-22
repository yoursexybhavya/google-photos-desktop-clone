import React, { useEffect, useRef, useState } from 'react';
import type { NavSection, TimelineFilter, VolumeRecord } from '../../../shared/platform-bridge';
import { Icon, type IconName } from '../../icons';
import fotoskIconUrl from '../../../../resources/icon.png';

export interface AppleSidebarProps {
  section: NavSection;
  photosFilter: TimelineFilter;
  utilitiesDupMode?: boolean;
  collapsed: boolean;
  theme: 'dark' | 'light';
  onSelect: (section: NavSection, opts?: { filter?: TimelineFilter; query?: string; duplicates?: boolean }) => void;
  onToggleCollapsed?: () => void;
  onToggleTheme: () => void;
  onDiagnostics: () => void;
}

interface NavRowProps {
  testId?: string;
  icon: IconName;
  label: string;
  active: boolean;
  onClick: () => void;
}

function NavRow({ testId, icon, label, active, onClick }: NavRowProps): React.ReactElement {
  return (
    <button
      type="button"
      data-testid={testId}
      className={`nav-item${active ? ' is-active' : ''}`}
      onClick={onClick}
      title={label}
    >
      <span className="nav-ic">
        <Icon name={icon} size={15} />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function SectionHead({ label }: { label: string }): React.ReactElement {
  return <div className="ap-section">{label}</div>;
}

function formatFreeCompact(vol: VolumeRecord): string {
  if (typeof vol.freeBytes === 'number' && Number.isFinite(vol.freeBytes)) {
    const gb = vol.freeBytes / (1024 * 1024 * 1024);
    if (gb >= 10) return `${Math.round(gb)} GB`;
    return `${gb.toFixed(1).replace(/\.0$/, '')} GB`;
  }
  return vol.isOnline ? 'Online' : 'Offline';
}

export function AppleSidebar({
  section,
  photosFilter,
  utilitiesDupMode = false,
  collapsed,
  theme,
  onSelect,
  onToggleTheme,
  onDiagnostics,
}: AppleSidebarProps): React.ReactElement {
  const goPhotos = (filter: TimelineFilter) => onSelect('photos', { filter });
  const [volumes, setVolumes] = useState<VolumeRecord[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const loadDrives = () => {
      void window.gphotos
        ?.listDrives()
        .then((snap) => {
          const ext = snap.volumes.filter((v) => v.isExternal);
          setVolumes(ext.length > 0 ? ext : snap.volumes.slice(0, 2));
        })
        .catch(() => undefined);
    };
    loadDrives();
    return window.gphotos?.onDrivesUpdated(loadDrives);
  }, []);

  useEffect(() => {
    if (!helpOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (helpRef.current && !helpRef.current.contains(ev.target as Node)) {
        setHelpOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setHelpOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [helpOpen]);

  return (
    <nav
      className={`app-sidebar${collapsed ? ' is-collapsed' : ''}`}
      aria-label="Primary navigation"
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="ap-side-scroll" data-tauri-drag-region>
        <NavRow
          testId="nav-photos"
          icon="photoStack"
          label="Library"
          active={section === 'photos' && photosFilter === 'library'}
          onClick={() => goPhotos('library')}
        />
        <NavRow
          testId="nav-explore"
          icon="explore"
          label="Explore & Ask"
          active={section === 'explore'}
          onClick={() => onSelect('explore')}
        />
        <NavRow
          testId="nav-people"
          icon="people"
          label="People & Pets"
          active={section === 'people'}
          onClick={() => onSelect('people')}
        />
        <NavRow
          testId="nav-places"
          icon="places"
          label="Places"
          active={section === 'places'}
          onClick={() => onSelect('places')}
        />
        <NavRow
          testId="nav-albums"
          icon="albums"
          label="Albums"
          active={section === 'albums'}
          onClick={() => onSelect('albums')}
        />

        <SectionHead label="MEDIA" />
        <NavRow
          testId="nav-media-videos"
          icon="video"
          label="Videos"
          active={section === 'photos' && photosFilter === 'videos'}
          onClick={() => goPhotos('videos')}
        />
        <NavRow
          testId="nav-media-portrait"
          icon="portrait"
          label="Portrait"
          active={section === 'photos' && photosFilter === 'portrait'}
          onClick={() => goPhotos('portrait')}
        />
        <NavRow
          testId="nav-media-screenshots"
          icon="viewfinder"
          label="Screenshots"
          active={section === 'photos' && photosFilter === 'screenshots'}
          onClick={() => goPhotos('screenshots')}
        />
        <NavRow
          testId="nav-media-raw"
          icon="rawMark"
          label="RAW"
          active={section === 'photos' && photosFilter === 'raw'}
          onClick={() => goPhotos('raw')}
        />

        <SectionHead label="UTILITIES" />
        <NavRow
          testId="nav-utility-duplicates"
          icon="copy"
          label="Duplicates"
          active={section === 'utilities' && utilitiesDupMode}
          onClick={() => onSelect('utilities', { duplicates: true })}
        />
        <NavRow
          testId="nav-utility-documents"
          icon="doc"
          label="Documents"
          active={section === 'photos' && photosFilter === 'documents'}
          onClick={() => goPhotos('documents')}
        />
        <NavRow
          testId="nav-utility-trash"
          icon="trash"
          label="Recently Deleted"
          active={section === 'photos' && photosFilter === 'trash'}
          onClick={() => goPhotos('trash')}
        />
      </div>

      <div className="studio-drives-pinned">
        <div className="ap-section" style={{ marginTop: 0 }}>DRIVES &amp; DEVICES</div>
        {volumes.slice(0, 3).map((vol) => {
          const fsLabel = vol.fsType && vol.fsType !== 'unknown' ? ` (${vol.fsType.toUpperCase()})` : '';
          return (
            <button
              key={vol.volumeId}
              type="button"
              className="nav-item studio-drive-row"
              onClick={() => onSelect('drives')}
              title={`${vol.displayName}${fsLabel} · ${formatFreeCompact(vol)}`}
            >
              <span className="nav-ic">
                <Icon name="drives" size={14} />
              </span>
              <span className="studio-drive-text tnum truncate">
                <span className="studio-drive-name">{vol.displayName}{fsLabel}</span>
                <span className="studio-drive-free"> · {formatFreeCompact(vol)}</span>
              </span>
              <span
                className={`studio-dot ${vol.isOnline ? 'is-on' : 'is-off'}`}
                aria-label={vol.isOnline ? 'Online' : 'Offline'}
              />
            </button>
          );
        })}
        <button
          type="button"
          data-testid="nav-drives"
          className={`nav-item studio-drive-manage${section === 'drives' ? ' is-active' : ''}`}
          onClick={() => onSelect('drives')}
        >
          <span className="nav-ic">
            <Icon name="plus" size={14} />
          </span>
          <span className="truncate">Manage Drives &amp; Phone</span>
        </button>
      </div>

      <div className="sidebar-foot" ref={helpRef}>
        <div className="app-brand">
          <span className="brand-mark">
            <img
              src={fotoskIconUrl}
              alt="FOTOSK"
              data-testid="app-brand-icon"
              className="brand-icon-img"
            />
          </span>
          <span className="studio-brand-text">
            <b>FOTOSK</b>
            <span className="studio-ver-pill tnum">v0.5</span>
          </span>
        </div>
        <div className="ap-foot-actions">
          <button
            type="button"
            data-testid="theme-toggle-btn"
            aria-label="Toggle theme"
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={onToggleTheme}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={14} />
          </button>
          <button
            type="button"
            data-testid="sidebar-help-btn"
            aria-label="More & Support"
            title="Diagnostics, Utilities, Bug Reports & Support"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen((v) => !v)}
          >
            <Icon name="info" size={14} />
          </button>
        </div>

        {helpOpen && (
          <div className="ap-help-popover" role="menu">
            <button
              type="button"
              role="menuitem"
              data-testid="nav-utilities"
              onClick={() => {
                setHelpOpen(false);
                onSelect('utilities', { duplicates: false });
              }}
            >
              <Icon name="utilities" size={14} />
              All Utilities &amp; Archive
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="diagnostics-btn"
              onClick={() => {
                setHelpOpen(false);
                onDiagnostics();
              }}
            >
              <Icon name="pulse" size={14} />
              Library Diagnostics
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="nav-bugs"
              onClick={() => {
                setHelpOpen(false);
                onSelect('bugs');
              }}
            >
              <Icon name="bug" size={14} />
              Bug Reports
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="nav-support"
              onClick={() => {
                setHelpOpen(false);
                onSelect('support');
              }}
            >
              <Icon name="coffee" size={14} />
              Buy Me a Coffee
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}

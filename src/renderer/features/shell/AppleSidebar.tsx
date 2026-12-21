import React from 'react';
import type { NavSection, TimelineFilter } from '../../../shared/platform-bridge';
import { Icon, type IconName } from '../../icons';
import { WindowTrafficLights } from '../../components/WindowTrafficLights';
import fotoskIconUrl from '../../../../resources/icon.png';

/**
 * Apple Photos (macOS Sequoia / Tahoe) floating sidebar capsule.
 *
 * ┌ traffic lights ─────────────────── ◫ ┐
 * │ Library                             │  ← #0a84ff SF-style icons,
 * │ Collections                         │     active row = soft white pill
 * │ Pinned                              │
 * │ Albums            (→ Albums view)   │
 * │ Sharing                           › │
 * │   Shared Albums                     │
 * │ Media Types                         │
 * │   Videos · Portrait · Screenshots · RAW
 * │ Utilities                           │
 * │   Recently Deleted 🔒 … Map         │
 * │ Projects                            │
 * │   Drives · Bug Reports · Coffee     │
 * ├ brand + theme + diagnostics ────────┤
 * └─────────────────────────────────────┘
 */

export interface AppleSidebarProps {
  section: NavSection;
  photosFilter: TimelineFilter;
  utilitiesDupMode?: boolean;
  collapsed: boolean;
  theme: 'dark' | 'light';
  onSelect: (section: NavSection, opts?: { filter?: TimelineFilter; query?: string; duplicates?: boolean }) => void;
  onToggleCollapsed: () => void;
  onToggleTheme: () => void;
  onDiagnostics: () => void;
}

interface NavRowProps {
  testId?: string;
  icon: IconName;
  label: string;
  active: boolean;
  badge?: React.ReactNode;
  leadChevron?: boolean;
  onClick: () => void;
}

function NavRow({ testId, icon, label, active, badge, leadChevron, onClick }: NavRowProps): React.ReactElement {
  return (
    <button
      type="button"
      data-testid={testId}
      className={`nav-item${active ? ' is-active' : ''}`}
      onClick={onClick}
      title={label}
    >
      {leadChevron && (
        <span className="nav-lead-chevron" aria-hidden>
          <Icon name="chevronRight" size={10} />
        </span>
      )}
      <span className="nav-ic">
        <Icon name={icon} size={16} />
      </span>
      {label}
      {badge && <span className="nav-trail">{badge}</span>}
    </button>
  );
}

function SectionHead({
  label,
  testId,
  active,
  onClick,
}: {
  label: string;
  testId?: string;
  active?: boolean;
  onClick?: () => void;
}): React.ReactElement {
  if (onClick) {
    return (
      <button
        type="button"
        data-testid={testId}
        className={`ap-section${active ? ' is-active' : ''}`}
        onClick={onClick}
      >
        {label}
      </button>
    );
  }
  return <div className="ap-section">{label}</div>;
}

export function AppleSidebar({
  section,
  photosFilter,
  utilitiesDupMode = false,
  collapsed,
  theme,
  onSelect,
  onToggleCollapsed,
  onToggleTheme,
  onDiagnostics,
}: AppleSidebarProps): React.ReactElement {
  const goPhotos = (filter: TimelineFilter) => onSelect('photos', { filter });

  return (
    <nav
      className={`app-sidebar${collapsed ? ' is-collapsed' : ''}`}
      aria-label="Primary navigation"
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="ap-side-chrome" aria-hidden={false}>
        <WindowTrafficLights />
        <button
          type="button"
          className="ap-side-toggle"
          aria-label="Toggle sidebar"
          data-testid="sidebar-toggle-btn"
          onClick={onToggleCollapsed}
        >
          <Icon name="sidebarToggle" size={16} />
        </button>
      </div>

      <div className="ap-side-scroll">
        <NavRow
          testId="nav-photos"
          icon="photoStack"
          label="Library"
          active={section === 'photos' && photosFilter === 'library'}
          onClick={() => goPhotos('library')}
        />
        <NavRow
          testId="nav-explore"
          icon="collections"
          label="Collections"
          active={section === 'explore'}
          onClick={() => onSelect('explore')}
        />

        <SectionHead label="Pinned" />
        <NavRow
          testId="nav-people"
          icon="people"
          label="People & Pets"
          active={section === 'people'}
          onClick={() => onSelect('people')}
        />

        <SectionHead
          label="Albums"
          testId="nav-albums"
          active={section === 'albums'}
          onClick={() => onSelect('albums')}
        />

        <SectionHead label="Sharing" />
        <NavRow
          testId="nav-shared-albums"
          icon="sharedAlbums"
          label="Shared Albums"
          active={false}
          leadChevron
          onClick={() => onSelect('albums')}
        />

        <SectionHead label="Media Types" />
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

        <SectionHead
          label="Utilities"
          testId="nav-utilities"
          active={section === 'utilities' && !utilitiesDupMode}
          onClick={() => onSelect('utilities', { duplicates: false })}
        />
        <NavRow
          testId="nav-utility-trash"
          icon="trash"
          label="Recently Deleted"
          active={section === 'photos' && photosFilter === 'trash'}
          badge={<Icon name="lock" size={11} />}
          onClick={() => goPhotos('trash')}
        />
        <NavRow
          testId="nav-utility-duplicates"
          icon="copy"
          label="Duplicates"
          active={section === 'utilities' && utilitiesDupMode}
          onClick={() => onSelect('utilities', { duplicates: true })}
        />
        <NavRow
          testId="nav-utility-captured"
          icon="cameraViewfinder"
          label="Captured by Me"
          active={section === 'photos' && photosFilter === 'captured_by_me'}
          onClick={() => goPhotos('captured_by_me')}
        />
        <NavRow
          testId="nav-utility-handwriting"
          icon="pen"
          label="Handwriting"
          active={false}
          onClick={() => onSelect('search', { query: 'handwriting' })}
        />
        <NavRow
          testId="nav-utility-illustrations"
          icon="penSparkle"
          label="Illustrations"
          active={false}
          onClick={() => onSelect('search', { query: 'illustration' })}
        />
        <NavRow
          testId="nav-utility-saved"
          icon="saveBox"
          label="Recently Saved"
          active={section === 'photos' && photosFilter === 'recently_added'}
          onClick={() => goPhotos('recently_added')}
        />
        <NavRow
          testId="nav-utility-viewed"
          icon="eye"
          label="Recently Viewed"
          active={section === 'photos' && photosFilter === 'recently_viewed'}
          onClick={() => goPhotos('recently_viewed')}
        />
        <NavRow
          testId="nav-utility-edited"
          icon="sliders"
          label="Recently Edited"
          active={section === 'photos' && photosFilter === 'recently_edited'}
          onClick={() => goPhotos('recently_edited')}
        />
        <NavRow
          testId="nav-utility-documents"
          icon="doc"
          label="Documents"
          active={section === 'photos' && photosFilter === 'documents'}
          onClick={() => goPhotos('documents')}
        />
        <NavRow
          testId="nav-imports"
          icon="importBox"
          label="Imports"
          active={false}
          onClick={() => onSelect('drives')}
        />
        <NavRow
          testId="nav-places"
          icon="map"
          label="Map"
          active={section === 'places'}
          onClick={() => onSelect('places')}
        />

        <SectionHead label="Projects" />
        <NavRow
          testId="nav-drives"
          icon="drives"
          label="Drives"
          active={section === 'drives'}
          onClick={() => onSelect('drives')}
        />
        <NavRow
          testId="nav-bugs"
          icon="bug"
          label="Bug Reports"
          active={section === 'bugs'}
          onClick={() => onSelect('bugs')}
        />
        <NavRow
          testId="nav-support"
          icon="coffee"
          label="Buy Me a Coffee"
          active={section === 'support'}
          onClick={() => onSelect('support')}
        />
      </div>

      <div className="sidebar-foot">
        <div className="app-brand">
          <span className="brand-mark">
            <img
              src={fotoskIconUrl}
              alt="FOTOSK"
              data-testid="app-brand-icon"
              className="brand-icon-img"
            />
          </span>
          <span>
            <b>FOTOSK</b>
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
            data-testid="diagnostics-btn"
            title="Library Diagnostics"
            onClick={onDiagnostics}
          >
            <Icon name="pulse" size={14} />
          </button>
        </div>
      </div>
    </nav>
  );
}

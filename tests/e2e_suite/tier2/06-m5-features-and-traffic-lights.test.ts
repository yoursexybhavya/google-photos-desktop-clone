import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  assert,
  assertButtonsInlineAligned,
  assertEqual,
  assertGreaterThan,
  assertNoOverlap,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

function parseRgb(colorStr: string): { r: number; g: number; b: number; a: number } {
  const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) {
    throw new Error(`Unable to parse RGB(A) color: ${JSON.stringify(colorStr)}`);
  }
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] !== undefined ? Number(m[4]) : 1,
  };
}

function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function wcagContrast(
  fg: { r: number; g: number; b: number },
  bg: { r: number; g: number; b: number }
): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function compositeRgb(
  top: { r: number; g: number; b: number; a: number },
  bottom: { r: number; g: number; b: number }
): { r: number; g: number; b: number } {
  const a = Math.max(0, Math.min(1, top.a));
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
  };
}

async function assertLightboxHeaderClearance(cdp: CdpClient, label: string): Promise<void> {
  const metrics = await cdp.evaluate(() => {
    const closeBtn = document.querySelector('[data-testid="lightbox-close"]');
    const trashBtn = document.querySelector('[data-testid="lightbox-trash-btn"]');
    if (!closeBtn || !trashBtn) return null;
    const c = closeBtn.getBoundingClientRect();
    const t = trashBtn.getBoundingClientRect();
    return {
      platform: document.documentElement.dataset.platform ?? '',
      fullscreen: document.documentElement.dataset.fullscreen === 'true',
      closeLeft: c.left,
      closeTop: c.top,
      trashTop: t.top,
    };
  });
  assert(metrics !== null, `${label}: expected lightbox-close and lightbox-trash-btn`);
  if (process.platform === 'darwin' && !metrics.fullscreen) {
    assert(
      metrics.closeLeft >= 80,
      `${label}: lightbox-close rect.left (${metrics.closeLeft.toFixed(1)}) must clear macOS traffic lights (>= 80)`
    );
  }
  assert(
    Math.abs(metrics.closeTop - metrics.trashTop) < 12,
    `${label}: lightbox header buttons must stay inline (closeTop=${metrics.closeTop.toFixed(1)}, trashTop=${metrics.trashTop.toFixed(1)})`
  );
  await assertNoOverlap(cdp, '[data-testid="lightbox-close"]', '.lb-filename');
  await assertNoOverlap(cdp, '.lightbox-header .lb-group', '.lightbox-header .lb-toolbar');
  await assertButtonsInlineAligned(cdp, '.lightbox-header .lb-toolbar', 'button');
}

async function runGlobalSearch(cdp: CdpClient, query: string): Promise<void> {
  await cdp.fill('[data-testid="global-search-input"]', query);
  await cdp.click('[data-testid="global-search-input"]');
  await cdp.pressKey('Enter');
  await cdp.waitForSelector('[data-testid="search-view"]', 8_000, { visible: true });
}

export const suite: TestSuite = {
  id: 'tier2-m5-features-and-traffic-lights',
  tier: 2,
  cases: [
    {
      id: 'T2-M5-01',
      tier: 2,
      section: 'lightbox',
      name: 'Lightbox traffic-light clearance, light-theme overlays, Places sidebar contrast & Phone Import stability',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-m5-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            stacks: 1,
            livePairs: 1,
            monthsSpread: 1,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          const firstTile = '[data-testid^="timeline-tile-"]';
          await app.cdp.waitForSelector(firstTile, 10_000, { visible: true });
          await app.cdp.click(firstTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          // 1. Dark theme at default window size and narrow 960x720
          await assertLightboxHeaderClearance(app.cdp, 'dark-default');
          await app.setWindowBounds({ width: 960, height: 720 });
          await assertLightboxHeaderClearance(app.cdp, 'dark-960x720');

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'close lightbox before theme toggle'
          );

          // 2. Toggle to Light theme and verify 960x720 + default size Lightbox & LocationEditorModal
          await app.cdp.click('[data-testid="theme-toggle-btn"]');
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'light'`,
            5_000,
            'light theme active'
          );

          await app.cdp.click(firstTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await assertLightboxHeaderClearance(app.cdp, 'light-960x720');
          await app.resetWindowBounds();
          await assertLightboxHeaderClearance(app.cdp, 'light-default');

          // 3. Open LocationEditorModal inside InfoPanel, verify light contrast & Escape isolation
          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="edit-location-btn"]');
          await app.cdp.waitForSelector('[data-testid="location-editor-modal"]', 8_000, { visible: true });

          const modalStyles = await app.cdp.evaluate(() => {
            const modal = document.querySelector('[data-testid="location-editor-modal"]');
            const backdrop = document.querySelector('.loc-modal-backdrop');
            const lightbox = document.querySelector('.lightbox');
            if (!modal || !backdrop || !lightbox) return null;
            const mcs = window.getComputedStyle(modal);
            const bcs = window.getComputedStyle(backdrop);
            const lcs = window.getComputedStyle(lightbox);
            return {
              bg: mcs.backgroundColor,
              color: mcs.color,
              backdropZ: Number(bcs.zIndex) || 0,
              lightboxZ: Number(lcs.zIndex) || 0,
            };
          });
          assert(modalStyles !== null, 'Expected LocationEditorModal & backdrop styles');
          assert(
            modalStyles.backdropZ > modalStyles.lightboxZ,
            `Location modal backdrop zIndex (${modalStyles.backdropZ}) must exceed lightbox (${modalStyles.lightboxZ})`
          );
          const modalBg = parseRgb(modalStyles.bg);
          const modalInk = parseRgb(modalStyles.color);
          assertGreaterThan(
            relativeLuminance(modalBg),
            0.55,
            `Light-theme LocationEditorModal surface must be light (got ${modalStyles.bg})`
          );
          assertGreaterThan(
            wcagContrast(modalInk, modalBg),
            4.5,
            `Light-theme LocationEditorModal text contrast must be >= 4.5 (bg=${modalStyles.bg}, color=${modalStyles.color})`
          );

          await app.cdp.pressKey('Escape');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="location-editor-modal"]') === null`,
            5_000,
            'Escape closes LocationEditorModal'
          );
          assertEqual(
            await app.cdp.count('[data-testid="lightbox-modal"]'),
            1,
            'Pressing Escape in LocationEditorModal must keep Lightbox open'
          );

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'close lightbox after LocationEditorModal'
          );

          // 4. Places sidebar readability in Light theme
          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000, { visible: true });
          const sidebarStyles = await app.cdp.evaluate(() => {
            const sb = document.querySelector('.app-sidebar');
            const nav = document.querySelector('.app-sidebar .nav-item:not(.is-active)');
            if (!sb || !nav) return null;
            return {
              sbBg: window.getComputedStyle(sb).backgroundColor,
              navColor: window.getComputedStyle(nav).color,
            };
          });
          assert(sidebarStyles !== null, 'Expected sidebar styles in Places Light theme');
          const sbBg = parseRgb(sidebarStyles.sbBg);
          const navInk = parseRgb(sidebarStyles.navColor);
          assertGreaterThan(
            relativeLuminance(sbBg),
            0.55,
            `Places Light-theme sidebar must have light background (got ${sidebarStyles.sbBg})`
          );
          assertGreaterThan(
            wcagContrast(navInk, sbBg),
            4.5,
            `Places Light-theme sidebar text contrast must be >= 4.5 (bg=${sidebarStyles.sbBg}, ink=${sidebarStyles.navColor})`
          );

          // 4b. Places -> Grid readability & non-zero geometry in Light theme
          await app.cdp.click('[data-testid="places-mode-grid"]');
          await app.cdp.waitForSelector('[data-testid="places-grid-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('.places-grid-card', 8_000, { visible: true });
          const gridStyles = await app.cdp.evaluate(() => {
            const view = document.querySelector('.places-grid-view');
            const filter =
              document.querySelector('[data-testid="places-grid-filter"]') ??
              document.querySelector('.places-grid-view input');
            const sortBtns = Array.from(
              document.querySelectorAll('.places-grid-view .places-grid-sort button, .places-grid-view .abp-sort-tabs button')
            );
            const card = document.querySelector('.places-grid-card');
            const count = document.querySelector('.places-grid-count');
            if (!view || !filter || sortBtns.length === 0 || !card || !count) return null;
            const inspect = (el: Element) => {
              const r = el.getBoundingClientRect();
              const cs = window.getComputedStyle(el);
              return { width: r.width, height: r.height, color: cs.color, bg: cs.backgroundColor };
            };
            const cardTitle = card.querySelector('strong');
            return {
              viewBg: window.getComputedStyle(view).backgroundColor,
              filter: inspect(filter),
              sortButtons: sortBtns.map(inspect),
              card: inspect(card),
              cardTitleColor: cardTitle ? window.getComputedStyle(cardTitle).color : null,
              count: inspect(count),
            };
          });
          assert(gridStyles !== null, 'Expected Places Grid view filter, sort buttons, card, and count in Light theme');
          const gridViewBg = compositeRgb(parseRgb(gridStyles.viewBg), { r: 255, g: 255, b: 255 });
          const assertReadableControl = (
            label: string,
            item: { width: number; height: number; color: string; bg: string },
            backdrop: { r: number; g: number; b: number }
          ) => {
            assertGreaterThan(item.width, 0, `${label} width must be > 0`);
            assertGreaterThan(item.height, 0, `${label} height must be > 0`);
            const effBg = compositeRgb(parseRgb(item.bg), backdrop);
            const effFg = compositeRgb(parseRgb(item.color), effBg);
            assertGreaterThan(
              wcagContrast(effFg, effBg),
              3,
              `${label} Light-theme contrast must be >= 3 (color=${item.color}, bg=${item.bg})`
            );
          };
          assertReadableControl('Places Grid filter input', gridStyles.filter, gridViewBg);
          gridStyles.sortButtons.forEach((btn, idx) =>
            assertReadableControl(`Places Grid sort button #${idx + 1}`, btn, gridViewBg)
          );
          assertReadableControl('Places Grid card', gridStyles.card, gridViewBg);
          const cardEffBg = compositeRgb(parseRgb(gridStyles.card.bg), gridViewBg);
          if (gridStyles.cardTitleColor) {
            const titleFg = compositeRgb(parseRgb(gridStyles.cardTitleColor), cardEffBg);
            assertGreaterThan(
              wcagContrast(titleFg, cardEffBg),
              3,
              `Places Grid card title contrast must be >= 3 (color=${gridStyles.cardTitleColor}, cardBg=${gridStyles.card.bg})`
            );
          }
          assertReadableControl('Places Grid count badge', gridStyles.count, cardEffBg);

          // 5. Drives -> Import from Phone: no infinite render/IPC loop and <select> uses .input styling
          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('[data-testid="drives-view"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="drives-tab-phone"]');
          await app.cdp.waitForSelector('[data-testid="device-import-panel"]', 8_000, { visible: true });

          await new Promise((r) => setTimeout(r, 1500));
          const panelAudit = await app.cdp.evaluate(async () => {
            const panel = document.querySelector('[data-testid="device-import-panel"]');
            if (!panel) return null;
            const styledSelects = panel.querySelectorAll('select.input').length;
            const unstyledSelects = panel.querySelectorAll('select.select').length;
            let windowMutations = 0;
            const observer = new MutationObserver((records) => {
              windowMutations += records.length;
            });
            observer.observe(panel, { childList: true, subtree: true, attributes: true, characterData: true });
            let quietWindows = 0;
            let lastMutations = 0;
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline) {
              windowMutations = 0;
              await new Promise((r) => setTimeout(r, 350));
              lastMutations = windowMutations;
              if (lastMutations === 0) {
                quietWindows += 1;
                if (quietWindows >= 2) break;
              } else {
                quietWindows = 0;
              }
            }
            observer.disconnect();
            return { styledSelects, unstyledSelects, mutationCount: quietWindows >= 2 ? 0 : lastMutations };
          });
          assert(panelAudit !== null, 'Expected DeviceImportPanel in DOM');
          assertGreaterThan(panelAudit.styledSelects, 0, 'DeviceImportPanel <select> must use .input styling');
          assertEqual(panelAudit.unstyledSelects, 0, 'DeviceImportPanel must not use unstyled .select class');
          assertEqual(
            panelAudit.mutationCount,
            0,
            `DeviceImportPanel must stay idle after mount (detected ${panelAudit.mutationCount} DOM mutations)`
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-M5-02',
      tier: 2,
      section: 'photos',
      name: 'Timeline browsing levels, 1:1 vs AR grid toggle, filter reset, and Places Map | Satellite | Grid switcher',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-m5-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 1,
            screenshots: 0,
            documents: 0,
            favorites: 1,
            geotagged: 3,
            includeAntimeridian: false,
            includeClassificationEdgeCases: false,
            includePeopleAuditEdges: false,
            monthsSpread: 12,
            includeUndated: false,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          // 1. Default Timeline state: All Photos + AR
          await app.cdp.waitForSelector('[data-testid="timeline-level-switcher"]', 8_000, { visible: true });
          const defaultState = await app.cdp.evaluate(() => ({
            allSelected: document.querySelector('[data-testid="timeline-level-all"]')?.getAttribute('aria-selected'),
            gridText: (document.querySelector('[data-testid="timeline-grid-toggle"]')?.textContent ?? '').trim(),
          }));
          assertEqual(defaultState.allSelected, 'true', 'Timeline should default to All Photos');
          assert(defaultState.gridText.includes('AR'), `Timeline should default to AR grid (got ${defaultState.gridText})`);

          // 1b. Scroll down in All Photos -> Years -> All Photos resets scrollTop === 0 with top tiles visible
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 8_000, { visible: true });
          const scrolledTop = await app.cdp.evaluate(() => {
            const el = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
            if (!el) return 0;
            el.scrollTop = Math.min(800, Math.max(200, el.scrollHeight - el.clientHeight));
            el.dispatchEvent(new Event('scroll', { bubbles: true }));
            return el.scrollTop;
          });
          assertGreaterThan(scrolledTop, 0, 'Expected .timeline-scroll to scroll down in All Photos');
          await app.cdp.click('[data-testid="timeline-level-years"]');
          await app.cdp.waitForSelector('[data-testid^="timeline-year-card-"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="timeline-level-all"]');
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 8_000, { visible: true });
          const afterSwitchBack = await app.cdp.evaluate(() => {
            const el = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
            const visibleTiles = Array.from(document.querySelectorAll('[data-testid^="timeline-tile-"]')).filter((t) => {
              const r = t.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
            }).length;
            return { scrollTop: el?.scrollTop ?? -1, visibleTiles };
          });
          assertEqual(
            afterSwitchBack.scrollTop,
            0,
            '.timeline-scroll scrollTop must reset to 0 when returning from Years to All Photos'
          );
          assertGreaterThan(
            afterSwitchBack.visibleTiles,
            0,
            'Top tiles must be visible after returning from Years to All Photos'
          );

          // 2. Years -> click year card -> Months -> click month card -> Days
          await app.cdp.click('[data-testid="timeline-level-years"]');
          await app.cdp.waitForSelector('[data-testid^="timeline-year-card-"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="timeline-year-card-2026"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="timeline-level-months"]')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('[data-testid^="timeline-month-card-"]').length > 0`,
            8_000,
            'drilled from Years to Months'
          );

          await app.cdp.click('[data-testid^="timeline-month-card-"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="timeline-level-all"]')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('[data-testid^="timeline-tile-"]').length > 0`,
            8_000,
            'drilled from Months into the continuous All Photos grid'
          );

          // 3. Toggle 1:1 vs AR and verify square tile geometry
          await app.cdp.click('[data-testid="timeline-grid-toggle"]');
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="timeline-grid-toggle"]')?.textContent ?? '').includes('1:1')`,
            5_000,
            '1:1 square grid mode active'
          );
          const squareDiffs = await app.cdp.evaluate(() => {
            const tiles = Array.from(document.querySelectorAll('[data-testid^="timeline-tile-"]'));
            return tiles.map((el) => {
              const r = el.getBoundingClientRect();
              return Math.abs(r.width - r.height);
            });
          });
          assertGreaterThan(squareDiffs.length, 0, 'Expected visible tiles in 1:1 mode');
          for (const diff of squareDiffs) {
            assert(diff <= 2, `Expected square tile (|width - height| <= 2) in 1:1 mode, got ${diff}`);
          }

          await app.cdp.click('[data-testid="timeline-grid-toggle"]');
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="timeline-grid-toggle"]')?.textContent ?? '').includes('AR')`,
            5_000,
            'AR grid mode restored'
          );

          // 4. Filter dropdown: Videos -> Favorites -> Documents (0 items -> reset)
          await app.cdp.selectOption('[data-testid="timeline-filter-select"]', 'videos');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="timeline-tile-"]').length === 1 && document.querySelector('[data-testid="timeline-tile-synth-video-001"]') !== null`,
            6_000,
            'Videos filter shows 1 video'
          );

          await app.cdp.selectOption('[data-testid="timeline-filter-select"]', 'favorites');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="timeline-tile-"]').length === 1 && document.querySelector('[data-testid="timeline-tile-synth-photo-001"]') !== null`,
            6_000,
            'Favorites filter shows 1 favorite'
          );

          await app.cdp.selectOption('[data-testid="timeline-filter-select"]', 'documents');
          await app.cdp.waitForSelector('[data-testid="timeline-filter-reset-btn"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="timeline-filter-reset-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="timeline-filter-select"]')?.value === 'library' && document.querySelectorAll('[data-testid^="timeline-tile-"]').length > 1`,
            6_000,
            'All Items restored via timeline-filter-reset-btn'
          );

          // 5. PlacesMapView Map | Satellite | Grid pill switcher
          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-mode-switcher"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.evaluate(() =>
              document.querySelector('[data-testid="places-mode-satellite"]')?.getAttribute('aria-selected')
            ),
            'true',
            'Places must default to Satellite mode'
          );
          await assertNoOverlap(app.cdp, '[data-testid="places-mode-switcher"]', '[data-testid="map-back-btn"]');

          await app.cdp.click('[data-testid="places-mode-map"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="places-mode-map"]')?.getAttribute('aria-selected') === 'true'`,
            5_000,
            'Places switched to Map mode'
          );

          await app.cdp.click('[data-testid="places-mode-grid"]');
          await app.cdp.waitForSelector('[data-testid="places-grid-view"]', 8_000, { visible: true });
          await assertNoOverlap(app.cdp, '[data-testid="places-mode-switcher"]', '[data-testid="map-back-btn"]');

          await app.cdp.click('[data-testid="places-mode-satellite"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="places-mode-satellite"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-testid="places-grid-view"]') === null`,
            5_000,
            'Places switched back to Satellite mode'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-M5-03',
      tier: 2,
      section: 'search',
      name: 'Non-destructive metadata edits persist across restart, keyboard shortcuts, and structured search prefixes',
      timeoutMs: 75_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-m5-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 1,
            screenshots: 1,
            documents: 1,
            geotagged: 3,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includePeopleAuditEdges: false,
            monthsSpread: 24,
            includeUndated: false,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 2,
            includeBlockedPerson: false,
            aiAnnotated: 2,
            withRecentlyAddedSpread: false,
            includeZeroFavorites: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });

          // 1. ArrowRight focuses tile without opening selection bar, Space opens Lightbox
          await app.cdp.pressKey('ArrowRight');
          await app.cdp.waitForSelector('.photo-tile.is-focused', 5_000, { visible: true });
          assertEqual(
            await app.cdp.count('.selection-bar.show'),
            0,
            'ArrowRight focus must not trigger .selection-bar.show'
          );
          const focusedMediaId = await app.cdp.evaluate(() => {
            const el = document.querySelector('.photo-tile.is-focused');
            const testId = el?.getAttribute('data-testid') ?? '';
            return testId.replace(/^timeline-tile-/, '');
          });
          assert(focusedMediaId.length > 0, 'Expected focused timeline tile mediaId');

          await app.cdp.pressKey('Space');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          // 2. Cmd+I / Ctrl+I opens InfoPanel, edit metadata & save
          const isMac = process.platform === 'darwin';
          await app.cdp.pressKey('i', isMac ? { meta: true } : { ctrl: true });
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="info-reveal-finder-btn"]', 5_000, { visible: true });

          await app.cdp.fill('[data-testid="info-title-input"]', 'Alpine Sunrise');
          await app.cdp.fill('[data-testid="info-caption-input"]', 'Edited non-destructive test caption');
          await app.cdp.fill('[data-testid="info-keywords-input"]', 'panorama, sunrise');
          await app.cdp.fill('[data-testid="info-date-offset-input"]', '3600');
          await app.cdp.click('[data-testid="info-metadata-save-btn"]');
          await app.cdp.waitForSelector('[data-testid="info-metadata-saved"]', 6_000, { visible: true });

          // 3. Blur input so F toggles favorite and Escape closes Lightbox
          await app.cdp.evaluate(() => {
            (document.activeElement as HTMLElement | null)?.blur();
          });
          await app.cdp.pressKey('f');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-favorite-btn"]')?.classList.contains('is-on')`,
            5_000,
            'F shortcut marks favorite'
          );
          await app.cdp.pressKey('Escape');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Escape closes Lightbox'
          );

          app.assertNoUncaughtErrors();
          await app.close();
          app = null;

          // 4. Verify SQLite persistence directly before & after relaunch on same env.appSupportDir
          const db = new Database(path.join(env.appSupportDir, 'library.sqlite'), { readonly: true });
          try {
            const row = db
              .prepare(
                `SELECT custom_title, custom_caption, custom_keywords_json, date_offset_sec, is_favorite
                 FROM media_items WHERE media_id = ?`
              )
              .get(focusedMediaId) as
              | {
                  custom_title: string | null;
                  custom_caption: string | null;
                  custom_keywords_json: string | null;
                  date_offset_sec: number;
                  is_favorite: number;
                }
              | undefined;
            assert(row !== undefined, `Expected SQLite row for ${focusedMediaId}`);
            assertEqual(row.custom_title, 'Alpine Sunrise', 'custom_title persisted in SQLite');
            assertEqual(
              row.custom_caption,
              'Edited non-destructive test caption',
              'custom_caption persisted in SQLite'
            );
            assertEqual(
              JSON.parse(row.custom_keywords_json ?? '[]'),
              ['panorama', 'sunrise'],
              'custom_keywords_json persisted in SQLite'
            );
            assertEqual(row.date_offset_sec, 3600, 'date_offset_sec === 3600 persisted in SQLite');
            assertEqual(row.is_favorite, 1, 'is_favorite persisted in SQLite');
          } finally {
            db.close();
          }

          // 5. Relaunch app on same env.appSupportDir with a fresh Chromium userDataDir so CDP never stalls on DevToolsActivePort
          const relaunchUserDataDir = path.join(env.rootDir, 'chromiumUserDataRelaunch');
          fs.mkdirSync(relaunchUserDataDir, { recursive: true });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: relaunchUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });
          const targetTile = `[data-testid="timeline-tile-${focusedMediaId}"]`;
          await app.cdp.waitForSelector(targetTile, 10_000, { visible: true });
          await app.cdp.click(targetTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 6_000, { visible: true });

          const persistedUi = await app.cdp.evaluate(() => ({
            title: (document.querySelector('[data-testid="info-title-input"]') as HTMLInputElement | null)?.value ?? '',
            caption:
              (document.querySelector('[data-testid="info-caption-input"]') as HTMLTextAreaElement | null)?.value ?? '',
            offset:
              (document.querySelector('[data-testid="info-date-offset-input"]') as HTMLInputElement | null)?.value ?? '',
            chips: Array.from(document.querySelectorAll('.info-keyword-chip span')).map((el) =>
              (el.textContent ?? '').trim()
            ),
            isFav: Boolean(document.querySelector('[data-testid="lightbox-favorite-btn"]')?.classList.contains('is-on')),
          }));
          assertEqual(persistedUi.title, 'Alpine Sunrise', 'Title persisted across restart');
          assertEqual(persistedUi.caption, 'Edited non-destructive test caption', 'Caption persisted across restart');
          assertEqual(persistedUi.offset, '3600', 'Date offset persisted across restart');
          assertEqual(persistedUi.chips, ['panorama', 'sunrise'], 'Keywords persisted across restart');
          assert(persistedUi.isFav, 'Favorite state persisted across restart');

          await app.cdp.pressKey('Escape');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'close lightbox before structured search'
          );

          // 6. Structured search prefixes
          await runGlobalSearch(app.cdp, 'person:Alice');
          await app.cdp.waitForSelector('[data-testid="search-hit-synth-photo-001"]', 8_000, { visible: true });
          assertEqual(await app.cdp.count('[data-testid^="search-hit-"]'), 1, 'person:Alice should match 1 item');

          await runGlobalSearch(app.cdp, 'place:"San Francisco"');
          await app.cdp.waitForSelector('[data-testid="search-hit-synth-photo-003"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid^="search-hit-"]'),
            1,
            'place:"San Francisco" should match 1 item'
          );

          await runGlobalSearch(app.cdp, 'type:video');
          await app.cdp.waitForSelector('[data-testid="search-hit-synth-video-001"]', 8_000, { visible: true });
          assertEqual(await app.cdp.count('[data-testid^="search-hit-"]'), 1, 'type:video should match 1 item');

          await runGlobalSearch(app.cdp, 'type:photo');
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid="search-hit-synth-video-001"]'),
            0,
            'type:photo must exclude video items'
          );

          await runGlobalSearch(app.cdp, 'year:2024');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="search-hit-"]').length === 6 && Array.from(document.querySelectorAll('[data-testid^="search-hit-"]')).every(el => (el.getAttribute('data-testid') || '').startsWith('search-hit-synth-month-2024-'))`,
            8_000,
            'year:2024 returns exact 6 2024 items'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};

import {
  assert,
  assertElementsWithinBounds,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertNoHorizontalOverflow,
} from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import type { TestSuite } from '../types';

async function waitForAnySelector(
  app: FotoskAppHandle,
  selectors: string[],
  timeoutMs = 8_000
): Promise<string> {
  const joined = selectors.join(', ');
  await app.cdp.waitForSelector(joined, timeoutMs);
  for (const sel of selectors) {
    if ((await app.cdp.count(sel)) > 0) return sel;
  }
  return selectors[0];
}

function parseRgba(rgbStr: string): { r: number; g: number; b: number; a: number } {
  const m = rgbStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
  if (!m) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] !== undefined ? Number(m[4]) : 1,
  };
}

function luminance({ r, g, b }: { r: number; g: number; b: number }): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function getOpaqueRootSurfaceStyles(
  app: FotoskAppHandle
): Promise<{ selector: string; backgroundColor: string; color: string }> {
  const candidates = await app.cdp.evaluate(() => {
    const selectors = ['body', '.app', '.app-main', '.timeline-main', '#root'];
    return selectors.map((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = window.getComputedStyle(el);
      return {
        selector: sel,
        backgroundColor: cs.backgroundColor.trim(),
        color: cs.color.trim(),
      };
    });
  });

  for (const item of candidates) {
    if (!item) continue;
    const rgba = parseRgba(item.backgroundColor);
    if (rgba.a > 0) return item;
  }
  return (
    candidates.find((c) => c !== null) ?? {
      selector: 'body',
      backgroundColor: 'rgb(0, 0, 0)',
      color: 'rgb(255, 255, 255)',
    }
  );
}

async function scrollTimelineToSelector(
  app: FotoskAppHandle,
  selector: string,
  timeoutMs = 15_000
): Promise<void> {
  await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', timeoutMs);
  await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', timeoutMs);

  const deadline = Date.now() + timeoutMs;
  let wrapped = false;

  while (Date.now() <= deadline) {
    const state = await app.cdp.evaluate((sel: string) => {
      const container = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
      if (!container) return { found: false, atBottom: false };
      const target = document.querySelector(sel) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { found: true, atBottom: false };
      }
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const atBottom = container.scrollTop >= maxTop - 2;
      if (!atBottom) {
        const step = Math.max(240, Math.floor(container.clientHeight * 0.55));
        container.scrollTop = Math.min(maxTop, container.scrollTop + step);
      }
      return { found: false, atBottom };
    }, selector);

    if (state.found) {
      await app.cdp.waitForSelector(selector, 2_000);
      return;
    }

    if (state.atBottom) {
      await new Promise((r) => setTimeout(r, 250));
      if ((await app.cdp.count(selector)) > 0) {
        await app.cdp.evaluate((sel: string) => {
          document.querySelector(sel)?.scrollIntoView({ block: 'center', inline: 'nearest' });
        }, selector);
        return;
      }
      if (!wrapped) {
        wrapped = true;
        await app.cdp.evaluate(() => {
          const container = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
          if (container) container.scrollTop = 0;
        });
      }
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  throw new Error(`Timed out after ${timeoutMs}ms scrolling timeline to selector: ${selector}`);
}

export const suite: TestSuite = {
  id: 'tier1-shell-theme-timeline',
  tier: 1,
  cases: [
    {
      id: 'T1-F1-01',
      tier: 1,
      section: 'photos',
      name: 'F1: Custom FOTOSK brand icon renders as loaded raster <img> without generic 4-dot SVG',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f1-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="nav-photos"]', 10_000);
          const imgSel = await waitForAnySelector(
            app,
            ['[data-testid="app-brand-icon"]', '.app-brand .brand-mark img', '.sidebar-brand img'],
            8_000
          );

          const dims = await assertImageLoaded(app.cdp, imgSel);
          assertGreaterThan(dims.naturalWidth, 16, 'Brand icon naturalWidth should exceed 16px');
          assertGreaterThan(dims.naturalHeight, 16, 'Brand icon naturalHeight should exceed 16px');

          const svgCount = await app.cdp.count('.brand-mark svg');
          assertEqual(svgCount, 0, 'Generic 4-dot blue SVG must not render inside .brand-mark');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F1-02',
      tier: 1,
      section: 'photos',
      name: 'F1: Sidebar navigation cycles cleanly across all 7 sections without overflow or errors',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f1-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 1,
            geotagged: 2,
            albums: 1,
            peopleClusters: 1,
            monthsSpread: 3,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const routes: Array<{ nav: string; readySelectors: string[] }> = [
            { nav: 'nav-explore', readySelectors: ['[data-testid="explore-tab-categories"]'] },
            { nav: 'nav-places', readySelectors: ['[data-testid="places-view"]', '[data-testid="places-map-container"]'] },
            { nav: 'nav-people', readySelectors: ['[data-testid="people-grid-view"]'] },
            { nav: 'nav-albums', readySelectors: ['[data-testid="albums-view"]'] },
            { nav: 'nav-utilities', readySelectors: ['[data-testid="utilities-view"]'] },
            { nav: 'nav-drives', readySelectors: ['.drive-card', '.offline-vault-card', '[data-testid^="drive-card-"]'] },
            { nav: 'nav-photos', readySelectors: ['[data-testid="timeline-scroll"]'] },
          ];

          for (const route of routes) {
            await app.cdp.click(`[data-testid="${route.nav}"]`);
            await waitForAnySelector(app, route.readySelectors, 10_000);
            const isActive = await app.cdp.evaluate(
              (navId: string) =>
                document.querySelector(`[data-testid="${navId}"]`)?.classList.contains('is-active') ?? false,
              route.nav
            );
            assert(isActive, `${route.nav} should carry .is-active when selected`);
            await assertNoHorizontalOverflow(app.cdp);
          }

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F1-03',
      tier: 1,
      section: 'photos',
      name: 'F1: Dark/Light theme toggle updates data-theme attribute and surface luminance cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f1-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const toggleSel = await waitForAnySelector(
            app,
            ['[data-testid="theme-toggle-btn"]', 'button[aria-label="Toggle theme"]'],
            8_000
          );

          const initialTheme = await app.cdp.evaluate(() => document.documentElement.dataset.theme ?? '');
          assert(initialTheme === 'dark' || initialTheme === 'light', `Expected valid initial theme, got "${initialTheme}"`);
          const initialStyles = await getOpaqueRootSurfaceStyles(app);

          await app.cdp.click(toggleSel);
          const expectedNext = initialTheme === 'dark' ? 'light' : 'dark';
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === ${JSON.stringify(expectedNext)}`,
            4_000,
            'theme attribute toggle'
          );
          const toggledStyles = await getOpaqueRootSurfaceStyles(app);

          const initialLum = luminance(parseRgba(initialStyles.backgroundColor));
          const toggledLum = luminance(parseRgba(toggledStyles.backgroundColor));
          if (expectedNext === 'light') {
            assertGreaterThan(toggledLum, initialLum + 40, `Light theme background (${toggledStyles.selector}) should be visibly brighter than dark theme (${initialStyles.selector})`);
          } else {
            assertGreaterThan(initialLum, toggledLum + 40, `Light theme background (${initialStyles.selector}) should be visibly brighter than dark theme (${toggledStyles.selector})`);
          }
          assert(
            toggledStyles.color !== toggledStyles.backgroundColor,
            'Foreground text color must remain distinct from background color'
          );

          await app.cdp.click(toggleSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === ${JSON.stringify(initialTheme)}`,
            4_000,
            'theme restore toggle'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F1-04',
      tier: 1,
      section: 'photos',
      name: 'F1: prefers-reduced-motion emulation zeroes CSS animation and transition durations',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f1-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            albums: 2,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.setEmulatedMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid^="album-card-"]', 8_000);

          const durations = await app.cdp.evaluate(() => {
            const card = document.querySelector('[data-testid^="album-card-"]');
            if (!card) return null;
            const cs = window.getComputedStyle(card);
            return {
              animationDuration: cs.animationDuration,
              transitionDuration: cs.transitionDuration,
            };
          });
          assert(durations !== null, 'Expected at least one album card in DOM');
          const animSec = parseFloat(durations.animationDuration);
          const transSec = parseFloat(durations.transitionDuration);
          assert(animSec <= 0.01, `Expected reduced animationDuration <= 0.01s, got ${durations.animationDuration}`);
          assert(transSec <= 0.01, `Expected reduced transitionDuration <= 0.01s, got ${durations.transitionDuration}`);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F1-05',
      tier: 1,
      section: 'diagnostics',
      name: 'F1: Diagnostics modal displays isolated data directory, WAL modes, media count & closes cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f1-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000);
          await app.cdp.waitForCondition(
            `document.querySelector('[aria-label="Library Diagnostics"]')?.textContent?.includes('WAL / WAL')`,
            6_000,
            'diagnostics snapshot populated'
          );

          const text = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(text, env.appSupportDir, 'Diagnostics must display isolated GPHOTOS_DATA_DIR');
          assertIncludes(text, 'WAL / WAL', 'Diagnostics must confirm WAL mode on both DBs');
          assertIncludes(text, 'Indexed Media Items', 'Diagnostics must display Indexed Media Items row');
          assertIncludes(
            text,
            seeded.counts.totalMediaItems.toLocaleString(),
            'Diagnostics media count should reflect seeded total'
          );

          await app.cdp.click('[aria-label="Library Diagnostics"] button.btn-ghost');
          await app.cdp.waitForCondition(
            `document.querySelector('[aria-label="Library Diagnostics"]') === null`,
            5_000,
            'diagnostics modal close'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F2-01',
      tier: 1,
      section: 'photos',
      name: 'F2: Justified timeline renders chronological headers, loaded thumbnails, and stays within bounds',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f2-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 10,
            monthsSpread: 4,
            preCacheOnlineThumbs: true,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000);
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000);

          const tileCount = await app.cdp.count('[data-testid^="timeline-tile-"]');
          const headerCount = await app.cdp.count('.day-header');
          const metaText = await app.cdp.getText('.timeline-meta');
          assertIncludes(metaText, 'items', 'Timeline meta should display total item count');
          assertGreaterThan(tileCount, 2, 'Timeline should mount visible virtualized justified tiles');
          assertEqual(
            headerCount,
            0,
            'All Photos is a continuous justified grid — no day date headings'
          );

          await assertImageLoaded(app.cdp, '[data-testid^="timeline-tile-"] img');
          await assertNoHorizontalOverflow(app.cdp);
          await assertElementsWithinBounds(app.cdp, '[data-testid="timeline-scroll"]', '[data-testid^="timeline-tile-"]');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F2-02',
      tier: 1,
      section: 'photos',
      name: 'F2: Timeline zoom controls step row heights (140px / 200px / 270px) and re-pack tile geometry',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f2-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 12,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000);
          const zoomInSel = await waitForAnySelector(
            app,
            ['[data-testid="timeline-zoom-in"]', '[aria-label="Zoom"] button:last-child'],
            5_000
          );
          const zoomOutSel = await waitForAnySelector(
            app,
            ['[data-testid="timeline-zoom-out"]', '[aria-label="Zoom"] button:first-child'],
            5_000
          );
          const labelSel = await waitForAnySelector(
            app,
            ['[data-testid="timeline-zoom-label"]', '[aria-label="Zoom"] .zoom-label'],
            5_000
          );

          assertIncludes(await app.cdp.getText(labelSel), '200px', 'Initial zoom level should be 200px');
          const box200 = await app.cdp.getBoundingBox('[data-testid^="timeline-tile-"]');

          await app.cdp.click(zoomInSel);
          await app.cdp.waitForCondition(
            `(document.querySelector(${JSON.stringify(labelSel)})?.textContent ?? '').includes('270px')`,
            4_000,
            'zoom to 270px'
          );
          const box270 = await app.cdp.getBoundingBox('[data-testid^="timeline-tile-"]');
          assertGreaterThan(box270.height, box200.height + 20, '270px zoom should produce taller tiles than 200px');

          await app.cdp.click(zoomOutSel);
          await app.cdp.waitForCondition(
            `(document.querySelector(${JSON.stringify(labelSel)})?.textContent ?? '').includes('200px')`,
            4_000,
            'zoom back to 200px'
          );
          await app.cdp.click(zoomOutSel);
          await app.cdp.waitForCondition(
            `(document.querySelector(${JSON.stringify(labelSel)})?.textContent ?? '').includes('140px')`,
            4_000,
            'zoom to 140px'
          );
          const box140 = await app.cdp.getBoundingBox('[data-testid^="timeline-tile-"]');
          assertGreaterThan(box200.height, box140.height + 20, '140px zoom should produce shorter tiles than 200px');

          await app.cdp.pressKey('z');
          await app.cdp.waitForCondition(
            `(document.querySelector(${JSON.stringify(labelSel)})?.textContent ?? '').includes('200px')`,
            4_000,
            'z shortcut cycles zoom'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F2-03',
      tier: 1,
      section: 'photos',
      name: 'F2: Timeline media badges reflect Live Photos, Stacks, Videos, and Offline cached items',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f2-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 1,
            screenshots: 0,
            documents: 0,
            archived: 0,
            trashed: 0,
            livePairs: 1,
            stacks: 1,
            geotagged: 0,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includePeopleAuditEdges: false,
            includeUndated: false,
            offlineItems: 2,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 1,
            aiAnnotated: 0,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000);

          const liveTile = `[data-testid="timeline-tile-${seeded.liveStillIds[0]}"]`;
          await scrollTimelineToSelector(app, liveTile);
          assertIncludes(
            await app.cdp.getText(`${liveTile} .tile-badge.live`),
            'LIVE',
            'Live Photo tile must show LIVE badge'
          );

          const stackTile = `[data-testid="timeline-tile-synth-stack-top-001"]`;
          await scrollTimelineToSelector(app, stackTile);
          assertIncludes(
            await app.cdp.getText(`${stackTile} .tile-badge.stack`),
            '2',
            'Stack tile must show stack count badge'
          );

          const videoTile = `[data-testid="timeline-tile-${seeded.videoIds[0]}"]`;
          await scrollTimelineToSelector(app, videoTile);
          assertIncludes(
            await app.cdp.getText(`${videoTile} .tile-badge.video`),
            '0:01',
            'Video tile must show formatted duration badge'
          );

          assert(seeded.offlinePhotoId !== null, 'Expected seeded offline photo');
          const offlineTile = `[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`;
          await scrollTimelineToSelector(app, offlineTile);
          assertIncludes(
            await app.cdp.getText(`${offlineTile} [data-testid="tile-offline-badge"]`),
            'Offline',
            'Offline tile must display Offline badge'
          );
          await assertImageLoaded(app.cdp, `${offlineTile} img`);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F2-04',
      tier: 1,
      section: 'photos',
      name: 'F2: DateScrubber jump navigates a 156-month timeline to historical buckets',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f2-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            monthsSpread: 156,
            includeUndated: true,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('.date-scrubber[role="slider"]', 10_000);
          await app.cdp.waitForSelector('.date-scrubber .scrub-tick', 10_000);
          const initialScrollTop = await app.cdp.evaluate(
            () => document.querySelector('[data-testid="timeline-scroll"]')?.scrollTop ?? 0
          );
          assertEqual(initialScrollTop, 0, 'Initial scrollTop should start at 0');

          const scrubberBox = await app.cdp.getBoundingBox('.date-scrubber[role="slider"]');
          const targetX = scrubberBox.x + scrubberBox.width / 2;
          const targetY = scrubberBox.y + scrubberBox.height * 0.78;

          await app.cdp.drag(targetX, scrubberBox.y + scrubberBox.height * 0.1, targetX, targetY, 8);
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="timeline-scroll"]')?.scrollTop ?? 0) > 300`,
            6_000,
            'DateScrubber jump scroll'
          );

          const jumpedScrollTop = await app.cdp.evaluate(
            () => document.querySelector('[data-testid="timeline-scroll"]')?.scrollTop ?? 0
          );
          assertGreaterThan(jumpedScrollTop, 300, 'Scrubbing down should scroll timeline past 300px');
          const mountedBuckets = await app.cdp.count('[data-bucket]');
          assertGreaterThan(mountedBuckets, 0, 'Mounted timeline buckets should exist after scrubber jump');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F2-05',
      tier: 1,
      section: 'photos',
      name: 'F2: Timeline multi-select bar supports batch Favorite persistence and Clear selection',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f2-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            favorites: 0,
            includeZeroFavorites: true,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const idA = seeded.photoIds[0];
          const idB = seeded.photoIds[1];
          await app.cdp.waitForSelector(`[data-testid="timeline-select-${idA}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-select-${idA}"]`);
          await app.cdp.waitForSelector('.selection-bar.show', 5_000);
          await app.cdp.click(`[data-testid="timeline-select-${idB}"]`);

          await app.cdp.waitForCondition(
            `((document.querySelector('.selection-bar.show')?.textContent) || '').includes('2 selected')`,
            5_000,
            'selection bar shows 2 selected'
          );
          const barText = await app.cdp.getText('.selection-bar.show');
          assertIncludes(barText, '2 selected', 'Selection bar should display 2 selected items');

          await app.cdp.click('[data-testid="batch-favorite-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('.selection-bar.show') === null`,
            5_000,
            'selection bar clears after batch favorite'
          );

          const persisted = await app.cdp.evaluate(async (a: string, b: string) => {
            const dA = await window.gphotos?.getMediaDetail(a);
            const dB = await window.gphotos?.getMediaDetail(b);
            return { favA: dA?.isFavorite ?? false, favB: dB?.isFavorite ?? false };
          }, idA, idB);
          assertEqual(persisted.favA, true, 'First selected photo should persist isFavorite=true');
          assertEqual(persisted.favB, true, 'Second selected photo should persist isFavorite=true');

          await app.cdp.click(`[data-testid="timeline-select-${idA}"]`);
          await app.cdp.waitForSelector('.selection-bar.show', 5_000);
          const clearSel = await waitForAnySelector(
            app,
            ['[data-testid="batch-clear-btn"]', '.selection-bar.show button:last-child'],
            4_000
          );
          await app.cdp.click(clearSel);
          await app.cdp.waitForCondition(
            `document.querySelector('.selection-bar.show') === null`,
            4_000,
            'Clear button hides selection bar'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
  ],
};

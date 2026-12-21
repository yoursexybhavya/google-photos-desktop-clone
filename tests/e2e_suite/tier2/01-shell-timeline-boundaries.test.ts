import path from 'node:path';
import Database from 'better-sqlite3';
import {
  assert,
  assertButtonsInlineAligned,
  assertElementsWithinBounds,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertNoHorizontalOverflow,
  assertNoOverlap,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

const THEME_TOGGLE_SELECTOR = '[data-testid="theme-toggle-btn"], button[aria-label="Toggle theme"]';
const EMPTY_STATE_SELECTOR = '[data-testid="timeline-empty"], .timeline-root .empty-state';
const EMPTY_DRIVES_BTN_SELECTOR =
  '[data-testid="timeline-empty-drives-btn"], .timeline-root .empty-state button';
const SELECTION_BAR_SELECTOR = '[data-testid="timeline-selection-bar"], .selection-bar.show';
const ZOOM_OUT_SELECTOR = '[data-testid="timeline-zoom-out"], .zoom-controls button[title*="Zoom out"]';
const ZOOM_LABEL_SELECTOR = '[data-testid="timeline-zoom-label"], .zoom-controls .zoom-label';
const ZOOM_IN_SELECTOR = '[data-testid="timeline-zoom-in"], .zoom-controls button[title*="Zoom in"]';

function parseMaxCssSeconds(raw: string): number {
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return 0;
  let maxSec = 0;
  for (const part of parts) {
    if (part.endsWith('ms')) {
      const n = parseFloat(part.slice(0, -2));
      if (Number.isFinite(n)) maxSec = Math.max(maxSec, n / 1000);
    } else if (part.endsWith('s')) {
      const n = parseFloat(part.slice(0, -1));
      if (Number.isFinite(n)) maxSec = Math.max(maxSec, n);
    }
  }
  return maxSec;
}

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
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function assertNoBounceOvershootTiming(timingFn: string, label: string): void {
  const matches = Array.from(
    timingFn.matchAll(/cubic-bezier\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)/gi)
  );
  for (const m of matches) {
    const y1 = Number(m[2]);
    const y2 = Number(m[4]);
    assert(
      Number.isFinite(y1) && Number.isFinite(y2) && y1 >= 0 && y1 <= 1 && y2 >= 0 && y2 <= 1,
      `${label} uses overshoot cubic-bezier(${m[1]}, ${m[2]}, ${m[3]}, ${m[4]})`
    );
  }
}

async function scrollTimelineUntilSelector(
  cdp: CdpClient,
  selector: string,
  timeoutMs = 10_000
): Promise<void> {
  await cdp.waitForSelector('[data-testid="timeline-scroll"]', timeoutMs);
  await cdp.waitForSelector('[data-testid^="timeline-tile-"]', timeoutMs);

  const deadline = Date.now() + timeoutMs;
  let wrapped = false;
  while (Date.now() <= deadline) {
    const state = await cdp.evaluate((sel: string) => {
      const target = document.querySelector(sel) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { found: true, atBottom: false };
      }
      const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
      if (!scroller) return { found: false, atBottom: false };
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const atBottom = scroller.scrollTop >= maxTop - 4;
      if (!atBottom) {
        const step = Math.max(240, Math.floor(scroller.clientHeight * 0.55));
        scroller.scrollTop = Math.min(maxTop, scroller.scrollTop + step);
      }
      return { found: false, atBottom };
    }, selector);
    if (state.found) return;
    if (state.atBottom) {
      if (!wrapped) {
        wrapped = true;
        await cdp.evaluate(() => {
          const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
          if (scroller) scroller.scrollTop = 0;
        });
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out scrolling timeline to find selector: ${selector}`);
}

export const suite: TestSuite = {
  id: 'tier2-shell-timeline-boundaries',
  tier: 2,
  cases: [
    {
      id: 'T2-SHELL-01',
      tier: 2,
      section: 'photos',
      name: 'Narrow viewport 960x720 renders shell & timeline without horizontal overflow or overlap',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-shell-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 8,
            videos: 1,
            screenshots: 1,
            documents: 1,
            monthsSpread: 4,
            offlineItems: 1,
            albums: 1,
            peopleClusters: 1,
            aiAnnotated: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            viewport: { width: 960, height: 720 },
          });

          await app.cdp.waitForSelector('[data-testid="nav-photos"]', 10_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });

          const innerWidth = await app.cdp.evaluate(() => window.innerWidth);
          assertEqual(innerWidth, 960, 'Window innerWidth should match narrow 960px viewport');

          await assertNoHorizontalOverflow(app.cdp);
          await assertNoOverlap(app.cdp, '.app-sidebar', '.app-main');
          await assertElementsWithinBounds(app.cdp, '.app-sidebar', '.nav-item');
          await assertNoOverlap(
            app.cdp,
            '[data-testid="global-search-input"]',
            '[data-testid="diagnostics-btn"]'
          );

          await app.setWindowBounds({ width: 960, height: 640 });
          await assertNoHorizontalOverflow(app.cdp);
          await assertNoOverlap(app.cdp, '.app-sidebar', '.app-main');
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-SHELL-02',
      tier: 2,
      section: 'photos',
      name: 'prefers-reduced-motion: reduce collapses animation/transition durations and disables hover transforms',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-shell-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            monthsSpread: 2,
            albums: 1,
            peopleClusters: 1,
            aiAnnotated: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });
          await app.cdp.setEmulatedMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);

          const matchesReduced = await app.cdp.evaluate(
            () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
          );
          assert(matchesReduced, 'Emulated prefers-reduced-motion: reduce should match media query');

          const tileStyles = await app.cdp.getComputedStyles('[data-testid^="timeline-tile-"]', [
            'animationDuration',
            'transitionDuration',
          ]);
          const navStyles = await app.cdp.getComputedStyles('[data-testid="nav-photos"]', [
            'animationDuration',
            'transitionDuration',
          ]);
          assert(
            parseMaxCssSeconds(tileStyles.animationDuration) <= 0.01,
            `Tile animationDuration should collapse under reduced motion, got ${tileStyles.animationDuration}`
          );
          assert(
            parseMaxCssSeconds(tileStyles.transitionDuration) <= 0.01,
            `Tile transitionDuration should collapse under reduced motion, got ${tileStyles.transitionDuration}`
          );
          assert(
            parseMaxCssSeconds(navStyles.animationDuration) <= 0.01 &&
              parseMaxCssSeconds(navStyles.transitionDuration) <= 0.01,
            `Nav durations should collapse under reduced motion, got ${JSON.stringify(navStyles)}`
          );

          await app.cdp.hover('[data-testid^="timeline-tile-"]');
          const hoverStyles = await app.cdp.getComputedStyles('[data-testid^="timeline-tile-"]', [
            'transform',
          ]);
          assertEqual(
            hoverStyles.transform,
            'none',
            'Tile hover transform should be disabled under prefers-reduced-motion: reduce'
          );

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"] .modal', 8_000, {
            visible: true,
          });
          const modalStyles = await app.cdp.getComputedStyles('.modal', ['animationDuration']);
          assert(
            parseMaxCssSeconds(modalStyles.animationDuration) <= 0.01,
            `Modal animationDuration should collapse under reduced motion, got ${modalStyles.animationDuration}`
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
      id: 'T2-SHELL-03',
      tier: 2,
      section: 'photos',
      name: 'Light theme toggle switches data-theme, applies bright paper/surface tokens, and preserves text contrast',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-shell-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            monthsSpread: 2,
            albums: 1,
            peopleClusters: 1,
            aiAnnotated: 1,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector(THEME_TOGGLE_SELECTOR, 8_000, { visible: true });
          const darkBody = await app.cdp.getComputedStyles('body', ['backgroundColor', 'color']);
          const darkSidebar = await app.cdp.getComputedStyles('.app-sidebar', ['backgroundColor']);

          await app.cdp.click(THEME_TOGGLE_SELECTOR);
          await app.cdp.waitForCondition(
            `document.documentElement.getAttribute('data-theme') === 'light'`,
            5_000,
            'data-theme="light"'
          );

          const lightBody = await app.cdp.getComputedStyles('body', ['backgroundColor', 'color']);
          const lightSidebar = await app.cdp.getComputedStyles('.app-sidebar', ['backgroundColor']);

          const bodyBg = parseRgb(lightBody.backgroundColor);
          const bodyFg = parseRgb(lightBody.color);
          assert(
            bodyBg.r >= 220 && bodyBg.g >= 220 && bodyBg.b >= 220,
            `Light theme body backgroundColor must have RGB >= 220, got ${lightBody.backgroundColor}`
          );
          assert(
            lightBody.backgroundColor !== darkBody.backgroundColor,
            `Light body background (${lightBody.backgroundColor}) must differ from dark theme (${darkBody.backgroundColor})`
          );

          const sidebarBg = parseRgb(lightSidebar.backgroundColor);
          if (sidebarBg.a > 0.1) {
            assert(
              sidebarBg.r >= 220 && sidebarBg.g >= 220 && sidebarBg.b >= 220,
              `Light theme sidebar surface must have RGB >= 220, got ${lightSidebar.backgroundColor}`
            );
            assert(
              lightSidebar.backgroundColor !== darkSidebar.backgroundColor,
              `Light sidebar (${lightSidebar.backgroundColor}) must differ from dark sidebar (${darkSidebar.backgroundColor})`
            );
          }

          const contrast = wcagContrast(bodyFg, bodyBg);
          assert(
            contrast >= 4.5,
            `Light theme body WCAG contrast must be >= 4.5, got ${contrast.toFixed(2)} (fg=${lightBody.color}, bg=${lightBody.backgroundColor})`
          );

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-tab-categories"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="nav-photos"]');
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 8_000, { visible: true });
          const persistedTheme = await app.cdp.evaluate(() =>
            document.documentElement.getAttribute('data-theme')
          );
          assertEqual(persistedTheme, 'light', 'Light theme should persist across view navigation');

          await app.cdp.click(THEME_TOGGLE_SELECTOR);
          await app.cdp.waitForCondition(
            `document.documentElement.getAttribute('data-theme') === 'dark'`,
            5_000,
            'data-theme="dark"'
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
      id: 'T2-SHELL-04',
      tier: 2,
      section: 'photos',
      name: 'Zero generic .stagger cascade delays or bounce-overshoot cubic-bezier timing',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-shell-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            monthsSpread: 2,
            albums: 2,
            peopleClusters: 2,
            aiAnnotated: 3,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector(`[data-testid="timeline-select-${seeded.photoIds[0]}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-select-${seeded.photoIds[0]}"]`);
          await app.cdp.waitForSelector(SELECTION_BAR_SELECTOR, 5_000, { visible: true });

          const barTiming = await app.cdp.getComputedStyles(SELECTION_BAR_SELECTOR, [
            'animationTimingFunction',
          ]);
          assertNoBounceOvershootTiming(barTiming.animationTimingFunction, '.selection-bar.show');

          const tileTiming = await app.cdp.getComputedStyles('[data-testid^="timeline-tile-"]', [
            'animationTimingFunction',
            'transitionTimingFunction',
          ]);
          assertNoBounceOvershootTiming(tileTiming.animationTimingFunction, '.photo-tile animation');
          assertNoBounceOvershootTiming(tileTiming.transitionTimingFunction, '.photo-tile transition');

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000, { visible: true });
          const exploreDelays = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('.cat-grid .cat-card')).map((el) => ({
              delay: window.getComputedStyle(el).animationDelay,
              hasStaggerParent: Boolean(el.closest('.stagger')),
            }))
          );
          assertGreaterThan(exploreDelays.length, 0, 'Explore category cards should render');
          for (const card of exploreDelays) {
            assertEqual(
              parseMaxCssSeconds(card.delay),
              0,
              `Explore card must not have stagger animationDelay (got ${card.delay}, staggerParent=${card.hasStaggerParent})`
            );
          }

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('.album-card', 8_000, { visible: true });
          const albumDelays = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('.album-card')).map((el) => ({
              delay: window.getComputedStyle(el).animationDelay,
              hasStaggerParent: Boolean(el.closest('.stagger')),
            }))
          );
          assertGreaterThan(albumDelays.length, 0, 'Album cards should render');
          for (const card of albumDelays) {
            assertEqual(
              parseMaxCssSeconds(card.delay),
              0,
              `Album card must not have stagger animationDelay (got ${card.delay}, staggerParent=${card.hasStaggerParent})`
            );
          }

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-SHELL-05',
      tier: 2,
      section: 'photos',
      name: 'Brand icon renders, / search focus & Escape blur boundaries, and input guard',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-shell-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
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

          const brandSelector = '[data-testid="app-brand-icon"], .app-brand .brand-mark';
          await app.cdp.waitForSelector(brandSelector, 8_000, { visible: true });
          const brandInfo = await app.cdp.evaluate(() => {
            const imgEl = document.querySelector('[data-testid="app-brand-icon"]');
            const markEl = document.querySelector('.app-brand .brand-mark');
            const target = imgEl ?? markEl;
            if (!target) return null;
            const rect = target.getBoundingClientRect();
            return {
              isImg: target instanceof HTMLImageElement,
              hasImgChild: Boolean(target.querySelector('img')),
              width: rect.width,
              height: rect.height,
            };
          });
          assert(brandInfo !== null, 'Brand icon element should exist');
          assert(
            brandInfo.width > 0 && brandInfo.height > 0,
            `Brand icon should have non-zero dimensions, got ${brandInfo.width}x${brandInfo.height}`
          );
          if (brandInfo.isImg) {
            await assertImageLoaded(app.cdp, '[data-testid="app-brand-icon"]');
          } else if (brandInfo.hasImgChild) {
            await assertImageLoaded(app.cdp, '[data-testid="app-brand-icon"] img');
          }

          await app.cdp.pressKey('/');
          await app.cdp.waitForCondition(
            `document.activeElement === document.querySelector('[data-testid="global-search-input"]')`,
            5_000,
            'search input focused on /'
          );
          await app.cdp.waitForSelector('.search-filters.show', 5_000, { visible: true });

          await app.cdp.pressKey('Escape');
          await app.cdp.waitForCondition(
            `document.activeElement !== document.querySelector('[data-testid="global-search-input"]') && !document.querySelector('.search-filters.show')`,
            5_000,
            'search input blurred and quick filters hidden on Escape'
          );

          await app.cdp.fill('[data-testid="global-search-input"]', 'test');
          await app.cdp.pressKey('/');
          const afterSlash = await app.cdp.evaluate(() => {
            const inp = document.querySelector('[data-testid="global-search-input"]') as HTMLInputElement | null;
            return {
              focused: document.activeElement === inp,
              value: inp?.value ?? '',
            };
          });
          assert(afterSlash.focused, 'Search input should remain focused when typing / inside input');
          assertEqual(
            afterSlash.value,
            'test/',
            'Input guard should let / type into search input rather than hijacking focus'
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
      id: 'T2-TIMELINE-01',
      tier: 2,
      section: 'photos',
      name: 'Empty library renders empty state CTA and navigates to Drives cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-tl-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 0,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            monthsSpread: 0,
            includeUndated: false,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            withRecentlyAddedSpread: false,
            preCacheOnlineThumbs: false,
            includeExifSample: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            sharedTagCount: 0,
            includeGridOnlyOfflineItem: false,
            includePeopleAuditEdges: false,
            includeZeroFavorites: true,
          });
          assertEqual(seeded.counts.visibleLibraryItems, 0, 'Empty library must have 0 visible items');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector(EMPTY_STATE_SELECTOR, 10_000, { visible: true });
          const tileCount = await app.cdp.count('[data-testid^="timeline-tile-"]');
          const scrollCount = await app.cdp.count('[data-testid="timeline-scroll"]');
          assertEqual(tileCount, 0, 'Empty timeline should render 0 tiles');
          assertEqual(scrollCount, 0, 'Empty timeline should not mount timeline-scroll');

          const emptyText = await app.cdp.getText(EMPTY_STATE_SELECTOR);
          assertIncludes(emptyText, 'No photos', 'Empty state should describe empty library');

          await app.cdp.click(EMPTY_DRIVES_BTN_SELECTOR);
          await app.cdp.waitForCondition(
            `Boolean(document.querySelector('[data-testid="drives-view"], .drive-card')) || (document.querySelector('.page-head h1')?.textContent ?? '').includes('Drives')`,
            8_000,
            'navigation to Drives view'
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
      id: 'T2-TIMELINE-02',
      tier: 2,
      section: 'photos',
      name: 'Dense month/day boundaries, undated bucket, and DateScrubber proportional jump',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-tl-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 16,
            videos: 2,
            screenshots: 2,
            documents: 1,
            geotagged: 4,
            monthsSpread: 156,
            includeUndated: true,
            offlineItems: 1,
            albums: 1,
            peopleClusters: 1,
            aiAnnotated: 2,
          });
          assert(seeded.undatedId !== null, 'Seed should include undatedId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });
          await app.cdp.waitForSelector('.date-scrubber .scrub-track.is-proportional', 8_000, {
            visible: true,
          });

          const tickCount = await app.cdp.count('.date-scrubber .scrub-tick');
          const dayHeaderCount = await app.cdp.count('.day-header');
          assertGreaterThan(tickCount, 3, 'Proportional DateScrubber should render > 3 year ticks');
          assertEqual(
            dayHeaderCount,
            0,
            'All Photos must keep continuous rows with zero day headers'
          );
          await assertNoHorizontalOverflow(app.cdp);

          const lastTickPoint = await app.cdp.evaluate(() => {
            const ticks = Array.from(document.querySelectorAll('.date-scrubber .scrub-tick'));
            const last = ticks[ticks.length - 1];
            if (!last) return null;
            const r = last.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          assert(lastTickPoint !== null, 'Last scrubber tick must have bounding box');
          await app.cdp.clickAt(lastTickPoint.x, lastTickPoint.y);

          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="timeline-scroll"]')?.scrollTop ?? 0) > 500)`,
            8_000,
            'timeline scrollTop > 500 after scrubber jump'
          );

          await app.cdp.evaluate(() => {
            const scroller = document.querySelector('[data-testid="timeline-scroll"]');
            if (scroller) scroller.scrollTop = scroller.scrollHeight;
          });
          await scrollTimelineUntilSelector(
            app.cdp,
            `[data-testid="timeline-tile-${seeded.undatedId}"]`,
            12_000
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
      id: 'T2-TIMELINE-03',
      tier: 2,
      section: 'photos',
      name: 'Video duration formatting (0:00, 61:01) and LIVE, Stack, Offline tile badge boundaries',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-tl-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 2,
            livePairs: 1,
            stacks: 1,
            offlineItems: 2,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
            includeGridOnlyOfflineItem: false,
            includeClassificationEdgeCases: false,
            includeEstimatedCandidates: false,
          });
          assert(seeded.videoIds.length >= 2, 'Expected at least 2 seeded videos');
          assert(seeded.liveStillIds.length >= 1, 'Expected at least 1 live still');
          assert(seeded.offlinePhotoId !== null, 'Expected offlinePhotoId');

          const db = new Database(path.join(env.appSupportDir, 'library.sqlite'));
          try {
            const stmt = db.prepare('UPDATE media_items SET duration_ms = ? WHERE media_id = ?');
            stmt.run(0, seeded.videoIds[0]);
            stmt.run(3661000, seeded.videoIds[1]);
          } finally {
            db.close();
          }

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000, { visible: true });

          const v0Sel = `[data-testid="timeline-tile-${seeded.videoIds[0]}"]`;
          const v1Sel = `[data-testid="timeline-tile-${seeded.videoIds[1]}"]`;
          const liveSel = `[data-testid="timeline-tile-${seeded.liveStillIds[0]}"]`;
          const stackTopSel = '[data-testid="timeline-tile-synth-stack-top-001"]';
          const offlineSel = `[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`;

          await scrollTimelineUntilSelector(app.cdp, v0Sel, 10_000);
          assertEqual(await app.cdp.getText(`${v0Sel} .tile-badge.video`), '0:00', 'Zero-duration video badge should format as 0:00');
          await assertElementsWithinBounds(app.cdp, v0Sel, '.tile-badge.video');

          await scrollTimelineUntilSelector(app.cdp, v1Sel, 10_000);
          assertEqual(await app.cdp.getText(`${v1Sel} .tile-badge.video`), '61:01', '3661000ms video badge should format as 61:01');
          await assertElementsWithinBounds(app.cdp, v1Sel, '.tile-badge.video');

          await scrollTimelineUntilSelector(app.cdp, liveSel, 10_000);
          assertEqual(await app.cdp.getText(`${liveSel} .tile-badge.live`), 'LIVE', 'Live photo tile should display LIVE badge');
          await assertElementsWithinBounds(app.cdp, liveSel, '.tile-badge.live');

          await scrollTimelineUntilSelector(app.cdp, stackTopSel, 10_000);
          assertIncludes(await app.cdp.getText(`${stackTopSel} .tile-badge.stack`), '2', 'Stacked top tile should display count 2 badge');
          await assertElementsWithinBounds(app.cdp, stackTopSel, '.tile-badge.stack');

          await scrollTimelineUntilSelector(app.cdp, offlineSel, 10_000);
          assertIncludes(await app.cdp.getText(`${offlineSel} [data-testid="tile-offline-badge"]`), 'Offline', 'Offline photo tile should display Offline badge');
          await assertElementsWithinBounds(app.cdp, offlineSel, '[data-testid="tile-offline-badge"]');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-TIMELINE-04',
      tier: 2,
      section: 'photos',
      name: 'Zero-selection hides bar, multi-select aligns bar, and batch-clear-btn resets selection',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-tl-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            monthsSpread: 2,
            albums: 1,
            peopleClusters: 0,
            aiAnnotated: 0,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });
          assertEqual(
            await app.cdp.count(SELECTION_BAR_SELECTOR),
            0,
            'Selection bar must be hidden when 0 items are selected'
          );

          await app.cdp.click(`[data-testid="timeline-select-${seeded.photoIds[0]}"]`);
          await app.cdp.waitForSelector(SELECTION_BAR_SELECTOR, 5_000, { visible: true });
          assertIncludes(
            await app.cdp.getText(`${SELECTION_BAR_SELECTOR} .sb-count`),
            '1 selected',
            'Selection bar should report 1 selected'
          );

          await app.cdp.click(`[data-testid="timeline-select-${seeded.photoIds[1]}"]`);
          assertIncludes(
            await app.cdp.getText(`${SELECTION_BAR_SELECTOR} .sb-count`),
            '2 selected',
            'Selection bar should report 2 selected'
          );

          await assertButtonsInlineAligned(app.cdp, SELECTION_BAR_SELECTOR, 'button');

          const clearExists = await app.cdp.count('[data-testid="batch-clear-btn"]');
          if (clearExists > 0) {
            await app.cdp.click('[data-testid="batch-clear-btn"]');
          } else {
            const clicked = await app.cdp.evaluate(() => {
              const bar = document.querySelector('.selection-bar.show');
              if (!bar) return false;
              const btn = Array.from(bar.querySelectorAll('button')).find((b) =>
                /\bclear\b/i.test(b.textContent ?? '')
              );
              if (!btn) return false;
              (btn as HTMLButtonElement).click();
              return true;
            });
            assert(clicked, 'Expected batch-clear-btn or Clear button inside selection bar');
          }

          await app.cdp.waitForCondition(
            `document.querySelectorAll('.selection-bar.show').length === 0 && document.querySelectorAll('.photo-tile.is-selected').length === 0`,
            5_000,
            'selection cleared'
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
      id: 'T2-TIMELINE-05',
      tier: 2,
      section: 'photos',
      name: 'Timeline zoom controls (-, Z cycle, +) clamp at [140px, 270px] without overflow',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-tl-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 10,
            monthsSpread: 3,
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

          const expectZoomLabel = async (expected: string, msg: string) => {
            await app!.cdp.waitForCondition(
              `(document.querySelector(${JSON.stringify(ZOOM_LABEL_SELECTOR)})?.textContent ?? '').includes(${JSON.stringify(expected)})`,
              3_000,
              msg
            );
          };

          await app.cdp.waitForSelector(ZOOM_LABEL_SELECTOR, 10_000, { visible: true });
          assertIncludes(await app.cdp.getText(ZOOM_LABEL_SELECTOR), '200px', 'Initial zoom should be 200px');
          await assertNoHorizontalOverflow(app.cdp);

          await app.cdp.click(ZOOM_OUT_SELECTOR);
          await expectZoomLabel('140px', 'Zoom out should step to 140px');
          await assertNoHorizontalOverflow(app.cdp);

          await app.cdp.click(ZOOM_OUT_SELECTOR);
          await expectZoomLabel('140px', 'Zoom out should clamp at 140px');

          await app.cdp.pressKey('+');
          await expectZoomLabel('200px', '+ key should step to 200px');
          await assertNoHorizontalOverflow(app.cdp);

          await app.cdp.pressKey('+');
          await expectZoomLabel('270px', '+ key should step to 270px');
          await assertNoHorizontalOverflow(app.cdp);

          await app.cdp.click(ZOOM_IN_SELECTOR);
          await expectZoomLabel('270px', 'Zoom in should clamp at 270px');

          await app.cdp.pressKey('z');
          await expectZoomLabel('140px', 'Z key should wrap zoom from 270px to 140px');
          await assertNoHorizontalOverflow(app.cdp);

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

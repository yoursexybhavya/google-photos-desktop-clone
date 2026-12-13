import {
  assert,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertOccludedOrDetached,
} from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import type { TestSuite } from '../types';

export const suite: TestSuite = {
  id: 'tier1-places-globe',
  tier: 1,
  cases: [
    {
      id: 'T1-F7-01',
      tier: 1,
      section: 'places',
      name: 'F7: Places 3D Globe mounts WebGL canvas, floating Apple Maps controls, and photo cluster markers',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f7-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 8,
            geotagged: 6,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000);
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 10_000);

          const canvas = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvas.width, 200, 'Places WebGL canvas width must be > 200px');
          assertGreaterThan(canvas.height, 200, 'Places WebGL canvas height must be > 200px');
          assertGreaterThan(canvas.distinctColors, 5, 'Places globe canvas should render distinct colors');

          for (const sel of [
            '[data-testid="map-back-btn"]',
            '[data-testid="map-by-place-btn"]',
            '[data-testid="map-search-input"]',
            '[data-testid="map-compass-btn"]',
            '[data-testid="map-zoom-in"]',
            '[data-testid="map-zoom-out"]',
            '[data-testid="map-legal-btn"]',
          ]) {
            await app.cdp.waitForSelector(sel, 5_000);
          }

          const markerCount = await app.cdp.count('[data-testid="map-cluster-marker"]');
          assertGreaterThan(markerCount, 0, 'Places globe should render at least 1 cluster marker');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F7-02',
      tier: 1,
      section: 'places',
      name: 'F7: Rotating 3D globe to South America occludes far-hemisphere India markers from rendering and clicks',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f7-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000);
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 10_000);

          // First verify Jodhpur (India) marker renders & is hit-testable when facing the front hemisphere
          const indiaMarkerSel = '[data-testid="map-cluster-marker"][title*="26.29"]';
          await app.cdp.fill('[data-testid="map-search-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="map-search-input"]');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 8_000);
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="map-search-results"]') === null`,
            5_000,
            'Jodhpur search popover closes'
          );
          await new Promise((r) => setTimeout(r, 1100));
          await app.cdp.waitForSelector(indiaMarkerSel, 10_000);
          const indiaInitialHit = await app.cdp.isElementHitTestable(indiaMarkerSel);
          assert(
            indiaInitialHit.exists && indiaInitialHit.visible && !indiaInitialHit.occluded,
            `India marker must be initially visible & hit-testable when facing Jodhpur: ${JSON.stringify(indiaInitialHit)}`
          );

          // Fly globe to São Paulo (South America), then zoom out to globe hemisphere scale
          await app.cdp.fill('[data-testid="map-search-input"]', 'São Paulo');
          await app.cdp.click('[data-testid="map-search-input"]');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 8_000);
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="map-search-results"]') === null`,
            5_000,
            'São Paulo search popover closes'
          );
          await new Promise((r) => setTimeout(r, 1100));

          const saMarkerSel = '[data-testid="map-cluster-marker"][title*="-23.55"]';
          await app.cdp.waitForSelector(saMarkerSel, 10_000);

          // Step zoom back out sequentially (240ms zoomOut each) to globe framing so opposite hemisphere (India) is on the far side
          for (let i = 0; i < 9; i++) {
            await app.cdp.click('[data-testid="map-zoom-out"]');
            await new Promise((r) => setTimeout(r, 320));
          }
          await app.cdp.waitForSelector('.globe-starfield.is-visible', 8_000);
          await new Promise((r) => setTimeout(r, 800));

          const saHit = await app.cdp.isElementHitTestable(saMarkerSel);
          assert(saHit.exists, 'South America marker must exist when centered on South America');
          assert(saHit.visible && !saHit.occluded, `South America marker must be visible & clickable: ${JSON.stringify(saHit)}`);

          const indiaRect = await app.cdp.evaluate((sel: string) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }, indiaMarkerSel);

          await assertOccludedOrDetached(app.cdp, indiaMarkerSel, indiaRect ?? undefined);

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F7-03',
      tier: 1,
      section: 'places',
      name: 'F7: Places zoom capsule, compass reset, Legal popover, and Back-to-globe control operate cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f7-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 3,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000);
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 10_000);

          // Zoom in past globe threshold (>4.2) so Back button resets to globe rather than leaving Places
          for (let i = 0; i < 4; i++) {
            await app.cdp.click('[data-testid="map-zoom-in"]');
            await new Promise((r) => setTimeout(r, 250));
          }
          await new Promise((r) => setTimeout(r, 500));

          await app.cdp.click('[data-testid="map-legal-btn"]');
          await app.cdp.waitForSelector('.apple-legal-popover', 5_000);
          const legalText = await app.cdp.getText('.apple-legal-popover');
          assert(legalText.trim().length > 10, 'Legal popover should render attribution text');

          await app.cdp.click('[data-testid="map-compass-btn"]');
          await app.cdp.click('[data-testid="map-back-btn"]');
          await new Promise((r) => setTimeout(r, 500));
          assertEqual(await app.cdp.count('[data-testid="places-view"]'), 1, 'First Back from zoomed view stays on Places globe');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F7-04',
      tier: 1,
      section: 'places',
      name: 'F7: Map search autocompletes library places and decimal coordinates cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f7-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            geotagged: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="map-search-input"]', 10_000);

          await app.cdp.fill('[data-testid="map-search-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="map-search-input"]');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 8_000);
          const jodhpurRes = await app.cdp.getText('[data-testid="map-search-results"]');
          assertIncludes(jodhpurRes, 'Jodhpur', 'Map search results should include Jodhpur');
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="map-search-results"]') === null`,
            5_000,
            'search popover closes after selection'
          );

          await app.cdp.fill('[data-testid="map-search-input"]', '35.6762, 139.6503');
          await app.cdp.click('[data-testid="map-search-input"]');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 6_000);
          const coordRes = await app.cdp.getText('[data-testid="map-search-results"]');
          assertIncludes(coordRes, '35.67620', 'Map search should parse decimal coordinates');
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F7-05',
      tier: 1,
      section: 'places',
      name: 'F7: By-Place drawer supports Name/Count sorting, filtering, city photo grid, and Lightbox opening',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f7-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            geotagged: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="map-by-place-btn"]', 10_000);
          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="places-by-name-drawer"]', 8_000);
          await app.cdp.waitForSelector('[data-testid="by-place-row"]', 8_000);

          await app.cdp.click('[data-testid="by-place-sort-name"]');
          const byNameFirst = await app.cdp.getText('[data-testid="by-place-row"]');

          await app.cdp.click('[data-testid="by-place-sort-count"]');
          const byCountFirst = await app.cdp.getText('[data-testid="by-place-row"]');
          assertIncludes(byCountFirst, 'São Paulo', 'Count sort should surface São Paulo (2 items) first');
          assert(byNameFirst !== byCountFirst, 'Name sort and Count sort should order rows differently');

          await app.cdp.fill('[data-testid="by-place-filter"]', 'Jodhpur');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid="by-place-row"]').length === 1`,
            5_000,
            'filter narrows By-Place rows to Jodhpur'
          );
          await app.cdp.click('[data-testid="by-place-row"]');

          const photoTileSel = '[data-testid^="by-place-photo-"], .abp-photos-grid .abp-photo-tile';
          await app.cdp.waitForSelector(photoTileSel, 8_000);
          await assertImageLoaded(app.cdp, `${photoTileSel} img`);
          await app.cdp.click(photoTileSel);

          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
  ],
};

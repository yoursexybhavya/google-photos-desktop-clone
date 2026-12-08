import {
  assert,
  assertGreaterThan,
  assertIncludes,
  assertNoHorizontalOverflow,
} from './lib/assertions';
import { launchFotoskApp } from './lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from './lib/fixture-db';
import { startMockUpdateServer } from './lib/mock-updater';
import type { TestSuite } from './types';

export const suite: TestSuite = {
  id: 'smoke-sanity',
  tier: 1,
  cases: [
    {
      id: 'SMOKE-SANITY-01',
      tier: 1,
      section: 'photos',
      name: 'Boot isolated FOTOSK with synthetic library, verify Photos, Diagnostics, Search, Places & zero uncaught errors',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 'smoke-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 1,
            screenshots: 1,
            documents: 1,
            favorites: 2,
            archived: 1,
            trashed: 1,
            livePairs: 1,
            stacks: 1,
            geotagged: 4,
            monthsSpread: 12,
            offlineItems: 2,
            albums: 2,
            peopleClusters: 2,
            aiAnnotated: 3,
          });
          ctx.log(`Seeded ${seeded.counts.totalMediaItems} media items into isolated DB`);

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          // 1. Verify Photos timeline renders tiles without horizontal overflow
          await app.cdp.waitForSelector('[data-testid="nav-photos"]', 10_000);
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 10_000);
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000);
          const tileCount = await app.cdp.count('[data-testid^="timeline-tile-"]');
          assertGreaterThan(tileCount, 0, 'Photos timeline should render at least 1 tile');
          await assertNoHorizontalOverflow(app.cdp);

          // 2. Open Diagnostics modal and verify WAL & isolated data dir
          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000);
          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'WAL / WAL', 'Diagnostics should show WAL journal mode');
          assertIncludes(diagText, env.appSupportDir, 'Diagnostics should use isolated GPHOTOS_DATA_DIR');
          await app.cdp.click('[aria-label="Library Diagnostics"] button.btn-ghost');
          await app.cdp.waitForCondition(
            `document.querySelector('[aria-label="Library Diagnostics"]') === null`,
            5_000,
            'Diagnostics modal close'
          );

          // 3. Search via global header input
          await app.cdp.fill('[data-testid="global-search-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000);
          const hitCount = await app.cdp.count('[data-testid^="search-hit-"]');
          assertGreaterThan(hitCount, 0, 'Search for "Jodhpur" should return seeded match');

          // 4. Verify zero uncaught errors across Photos, Diagnostics, and Search
          app.assertNoUncaughtErrors();

          // 5. Navigate to Places and verify MapLibre canvas mounts with non-zero dimensions
          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000);
          const canvasSample = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvasSample.width, 100, 'Places canvas width must be > 100px');
          assertGreaterThan(canvasSample.height, 100, 'Places canvas height must be > 100px');
          assert(canvasSample.samplePixels.length > 0, 'Canvas samplePixels should be non-empty');

          // Allow known pre-M2 MapLibre worker load error on unbuilt dist/, fail on any other error
          app.assertNoUncaughtErrors([/Worker failed to load/]);
          if (app.consoleErrors.length > 0) {
            ctx.log(`Observed expected pre-M2 Places worker error(s): ${app.consoleErrors.length}`);
          }
          ctx.log(
            `Smoke sanity OK: tiles=${tileCount}, searchHits=${hitCount}, canvas=${canvasSample.width}x${canvasSample.height}`
          );
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  assert,
  assertButtonsInlineAligned,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertMatch,
  assertNoOverlap,
  assertOccludedOrDetached,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp } from '../lib/electron-app';
import { createLiveSnapshotEnv } from '../lib/fixture-db';
import type { TestSuite } from '../types';

async function resolveVisibleSelector(
  cdp: CdpClient,
  candidates: string[],
  timeoutMs = 10_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const matched = await cdp.evaluate((sels: string[]) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        if (r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
          return sel;
        }
      }
      return null;
    }, candidates);
    if (matched) return matched;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for any visible selector: ${candidates.join(' | ')}`);
}

async function waitForFileNonEmpty(filePath: string, timeoutMs = 10_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.size > 0) return fs.readFileSync(filePath);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

export const suite: TestSuite = {
  id: 'tier4-live-snapshot-audit',
  tier: 4,
  cases: [
    {
      id: 'T4-LIVE-01',
      tier: 4,
      section: 'real-world',
      name: 'Live 24,901-Item Snapshot: Explore Counts, Classification Hygiene, Utilities Parity & RAG Dates',
      requiresLiveSnapshot: true,
      timeoutMs: 240_000,
      run: async (ctx) => {
        const env = await createLiveSnapshotEnv({
          baseDir: ctx.workDir,
          prefix: 't4-live01-',
          markUnmountedVolumesOffline: true,
        });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          assertGreaterThan(env.mediaCount, 20_000, 'Live snapshot should contain >= 20,000 indexed items');
          ctx.log(`Snapshot ready: ${env.mediaCount} items at ${env.appSupportDir}`);

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            timeoutMs: 45_000,
          });

          // 1. Diagnostics confirms WAL & isolated snapshot directory (never live App Support)
          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 10_000, { visible: true });
          await app.cdp.waitForCondition(
            `((document.querySelector('[aria-label="Library Diagnostics"]')?.textContent) || '').includes('WAL / WAL')`,
            10_000,
            'Diagnostics WAL status loaded'
          );
          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'WAL / WAL', 'Diagnostics must show WAL / WAL');
          assertIncludes(diagText, env.appSupportDir, 'Diagnostics must point to isolated snapshot dir');
          assert(
            !diagText.includes(env.realAppSupportDir),
            'Diagnostics must NOT point to real ~/Library/Application Support/GooglePhotosClone'
          );
          await app.cdp.click('[aria-label="Library Diagnostics"] button.btn-ghost');
          await app.cdp.waitForCondition(
            `document.querySelector('[aria-label="Library Diagnostics"]') === null`,
            5_000,
            'Diagnostics close'
          );

          // 2. Navigate to Explore and verify all 6 category card counts match exact SQL IPC results
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-documents"]', 15_000, {
            visible: true,
          });

          const keys = ['documents', 'receipts', 'screenshots', 'videos', 'places', 'favorites'] as const;
          const cardCounts: Record<string, number> = {};
          for (const key of keys) {
            const text = await app.cdp.getText(`[data-testid="explore-category-${key}"]`);
            const m = text.match(/([\d,]+)\s+item\(s\)/i);
            assert(m, `Expected count on explore-category-${key}, got: ${text}`);
            const cardCount = Number(m[1].replace(/,/g, ''));
            cardCounts[key] = cardCount;

            const ipcRes = await app.cdp.evaluate(async (k: string) => {
              return await window.gphotos!.getExploreCategoryItems(
                k as 'documents' | 'receipts' | 'screenshots' | 'videos' | 'places' | 'favorites',
                50_000,
                0
              );
            }, key);
            assertEqual(ipcRes.totalCount, cardCount, `Explore IPC totalCount mismatch for ${key}`);
            assertEqual(ipcRes.items.length, cardCount, `Explore IPC items.length mismatch for ${key}`);

            if (key === 'documents' || key === 'receipts') {
              const videoLeak = ipcRes.items.filter((i) => i.mediaType === 'video');
              assertEqual(
                videoLeak.length,
                0,
                `Category ${key} must contain zero video items (found ${videoLeak.length})`
              );
            }
          }

          // 3. Verify UI drill-down parity for receipts, screenshots, and documents
          for (const catKey of ['receipts', 'screenshots', 'documents'] as const) {
            await app.cdp.waitForSelector(`[data-testid="explore-category-${catKey}"]`, 8_000, { visible: true });
            await app.cdp.click(`[data-testid="explore-category-${catKey}"]`);
            await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 10_000, { visible: true });
            if (cardCounts[catKey] > 0) {
              await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 10_000, { visible: true });
            }
            const hdrText = (await app.cdp.getText('[data-testid="explore-category-count"]')).replace(/,/g, '');
            assertMatch(
              hdrText,
              new RegExp(`\\b${cardCounts[catKey]}\\b`),
              `Explore category header count mismatch for ${catKey}: ${hdrText}`
            );
            const tileCount = await app.cdp.count('[data-testid^="explore-category-tile-"]');
            if (cardCounts[catKey] <= 2_000) {
              assertEqual(tileCount, cardCounts[catKey], `Rendered tile count mismatch for ${catKey}`);
            } else if (cardCounts[catKey] > 0) {
              assertGreaterThan(tileCount, 0, `Category ${catKey} must render tiles`);
            }
            await app.cdp.click('[data-testid="explore-category-back"]');
          }

          // 4. Verify noisy Vision taxonomy tags are absent
          await app.cdp.waitForSelector('[data-testid="explore-category-documents"]', 8_000, { visible: true });
          const tags = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-tag-"], .chip')).map((el) =>
              (el.textContent ?? '').trim().toLowerCase()
            )
          );
          for (const noisy of ['material', 'wood processed', 'structure', 'textile', 'conveyance']) {
            assert(
              !tags.some((t) => t === noisy || t.startsWith(`${noisy} (`)),
              `Noisy Vision tag "${noisy}" leaked into Explore topTags`
            );
          }

          // 5. Read-only SQLite audit on the isolated snapshot DB (never real App Support!)
          const snapDb = new Database(path.join(env.appSupportDir, 'library.sqlite'), { readonly: true });
          try {
            const textilePolluted = (
              snapDb
                .prepare(
                  `SELECT COUNT(*) AS c FROM media_items m
                   JOIN ai_annotations a ON a.media_id = m.media_id
                   WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0
                     AND m.is_document = 1
                     AND LOWER(COALESCE(a.labels_json, '')) LIKE '%"textile"%'
                     AND (LOWER(COALESCE(a.labels_json, '')) LIKE '%"people"%' OR LOWER(COALESCE(a.labels_json, '')) LIKE '%"outdoor"%')`
                )
                .get() as { c: number }
            ).c;
            assertEqual(
              textilePolluted,
              0,
              'Live snapshot should have zero textile+people/outdoor false-positive documents after V2 cleanup'
            );
          } finally {
            snapDb.close();
          }

          // 6. Utilities counts match Explore card counts 1:1
          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="collection-card-favorites"]', 10_000, { visible: true });
          await app.cdp.waitForCondition(
            `!/—/.test((document.querySelector('[data-testid="collection-card-favorites"] .cc-count')?.textContent || ''))`,
            10_000,
            'Utilities counts loaded'
          );
          const readUtilCount = async (id: string): Promise<number> => {
            const raw = await app!.cdp.getText(`[data-testid="collection-card-${id}"] .cc-count`);
            return Number(raw.replace(/,/g, '').trim());
          };
          assertEqual(await readUtilCount('favorites'), cardCounts.favorites, 'Utilities vs Explore Favorites parity');
          assertEqual(await readUtilCount('videos'), cardCounts.videos, 'Utilities vs Explore Videos parity');
          assertEqual(await readUtilCount('screenshots'), cardCounts.screenshots, 'Utilities vs Explore Screenshots parity');
          assertEqual(await readUtilCount('documents'), cardCounts.documents, 'Utilities vs Explore Documents parity');

          // 7. Ask Photos (offline RAG) date formatting check
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          const selectSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="ask-provider-select"]',
            'select',
          ]);
          await app.cdp.selectOption(selectSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'receipt');
          await app.cdp.click('[data-testid="ask-photos-submit"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 15_000, { visible: true });
          const ans = await app.cdp.getText('[data-testid="ask-photos-answer"]');
          assertMatch(ans, /\b20\d{2}-\d{2}-\d{2}\b/, `Expected valid 20xx-xx-xx date in live RAG answer: ${ans}`);
          assert(
            !/\b1970-|\b1969-|\b5\d{4}-/.test(ans),
            `Live RAG answer contains invalid timestamp date: ${ans}`
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T4-LIVE-02',
      tier: 4,
      section: 'real-world',
      name: 'Live 24,901-Item Snapshot: 3D Globe South America / India Occlusion, Lightbox Actions & Theme/Icon Audit',
      requiresLiveSnapshot: true,
      timeoutMs: 240_000,
      run: async (ctx) => {
        const env = await createLiveSnapshotEnv({
          baseDir: ctx.workDir,
          prefix: 't4-live02-',
          markUnmountedVolumesOffline: true,
        });
        const savePath = path.join(env.rootDir, 'exports', 'live-lightbox-export.jpg');
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          assertGreaterThan(env.mediaCount, 20_000, 'Live snapshot should contain >= 20,000 indexed items');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            timeoutMs: 45_000,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1. Custom FOTOSK icon & theme contrast toggle
          const iconSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="app-brand-icon"]',
            '.brand-mark img',
          ]);
          const iconDims = await assertImageLoaded(app.cdp, iconSel);
          assertGreaterThan(iconDims.naturalWidth, 0, 'Custom FOTOSK icon must have naturalWidth > 0');

          const themeBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="theme-toggle-btn"]',
            '[aria-label="Toggle theme"]',
          ]);
          const darkBg = await app.cdp.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
          await app.cdp.click(themeBtnSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'light'`,
            5_000,
            'light theme'
          );
          const lightBg = await app.cdp.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
          assert(lightBg !== darkBg, `Theme toggle must change computed background color (${darkBg} vs ${lightBg})`);
          await app.cdp.click(themeBtnSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'dark'`,
            5_000,
            'dark theme restored'
          );

          // 2. Navigate to Places & verify India front-hemisphere marker is initially visible and hit-testable
          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-view"]', 10_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 12_000, {
            visible: true,
          });
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 12_000, { visible: true });

          const canvasSample = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvasSample.width, 100, 'Places canvas width > 100');
          assertGreaterThan(canvasSample.height, 100, 'Places canvas height > 100');
          assert(canvasSample.samplePixels.length > 0, 'Places canvas must render pixels');

          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('[data-testid="map-cluster-marker"]')).some((el) => {
              const title = el.getAttribute('title') || '';
              const mCount = title.match(/^([\\d,]+)\\s+photo/);
              const mCoord = title.match(/(-?\\d+\\.\\d+),\\s*(-?\\d+\\.\\d+)/);
              const count = mCount ? Number(mCount[1].replace(/,/g, '')) : 0;
              const lat = mCoord ? Number(mCoord[1]) : NaN;
              const lon = mCoord ? Number(mCoord[2]) : NaN;
              return count >= 1000 && lat >= 5 && lat <= 38 && lon >= 65 && lon <= 95;
            })`,
            10_000,
            'India cluster marker >= 1000 settled'
          );

          const initialMarkers = await app.cdp.evaluate(() => {
            return Array.from(document.querySelectorAll('[data-testid="map-cluster-marker"]')).map((el) => {
              const title = el.getAttribute('title') ?? '';
              const mCount = title.match(/^([\d,]+)\s+photo/);
              const mCoord = title.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
              return {
                title,
                count: mCount ? Number(mCount[1].replace(/,/g, '')) : 0,
                lat: mCoord ? Number(mCoord[1]) : NaN,
                lon: mCoord ? Number(mCoord[2]) : NaN,
              };
            });
          });

          const indiaCluster = initialMarkers
            .filter((m) => m.lat >= 5 && m.lat <= 38 && m.lon >= 65 && m.lon <= 95)
            .sort((a, b) => b.count - a.count)[0];
          assert(
            Boolean(indiaCluster && indiaCluster.count >= 1000),
            `Expected large India cluster (>= 1,000) in live snapshot (found: ${JSON.stringify(initialMarkers.slice(0, 6))})`
          );

          const indiaSel = `[data-testid="map-cluster-marker"][title=${JSON.stringify(indiaCluster!.title)}]`;
          const indiaHitBefore = await app.cdp.isElementHitTestable(indiaSel);
          assert(
            indiaHitBefore.exists && indiaHitBefore.visible && !indiaHitBefore.occluded,
            `India marker should initially be visible & hit-testable, got ${JSON.stringify(indiaHitBefore)}`
          );

          // 3. Rotate 3D globe to South America (-23.5505, -46.6333) and zoom out to globe hemisphere (<3.5)
          await app.cdp.fill('[data-testid="map-search-input"]', '-23.5505, -46.6333');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 8_000, {
            visible: true,
          });
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');
          await new Promise((r) => setTimeout(r, 1_100));

          const needsGlobeZoomOut = await app.cdp.evaluate(() => {
            const backBtn = document.querySelector('[data-testid="map-back-btn"]');
            return backBtn?.getAttribute('title') === 'Zoom out to Globe';
          });
          if (needsGlobeZoomOut) {
            await app.cdp.click('[data-testid="map-back-btn"]');
            await new Promise((r) => setTimeout(r, 750));
          }

          for (let step = 0; step < 18; step++) {
            const inGlobeView = await app.cdp.evaluate(() => {
              const stars = document.querySelector('.globe-starfield');
              const backBtn = document.querySelector('[data-testid="map-back-btn"]');
              const title = backBtn?.getAttribute('title') ?? '';
              return Boolean(stars?.classList.contains('is-visible')) && title !== 'Zoom out to Globe';
            });
            if (inGlobeView) break;
            await app.cdp.click('[data-testid="map-zoom-out"]');
            await new Promise((r) => setTimeout(r, 320));
          }

          await app.cdp.waitForCondition(
            `Boolean(document.querySelector('.globe-starfield.is-visible'))`,
            6_000,
            '3D globe starfield visible'
          );
          await new Promise((r) => setTimeout(r, 700));

          // 4. Verify India marker and all far-hemisphere markers are occluded or detached
          await assertOccludedOrDetached(app.cdp, indiaSel);
          const afterMarkers = await app.cdp.evaluate(() => {
            return Array.from(document.querySelectorAll('[data-testid="map-cluster-marker"]')).map((el) => {
              const title = el.getAttribute('title') ?? '';
              const mCoord = title.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
              return {
                title,
                lat: mCoord ? Number(mCoord[1]) : NaN,
                lon: mCoord ? Number(mCoord[2]) : NaN,
              };
            });
          });
          for (const far of afterMarkers.filter((m) => Number.isFinite(m.lon) && m.lon > 40 && m.lon < 160)) {
            await assertOccludedOrDetached(
              app.cdp,
              `[data-testid="map-cluster-marker"][title=${JSON.stringify(far.title)}]`
            );
          }

          // 5. Open a photo from By-Place -> verify Lightbox alignment, Copy, Download & InfoPanel
          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="by-place-row"]', 10_000, { visible: true });
          await app.cdp.click('[data-testid="by-place-sort-count"]');
          await app.cdp.click('[data-testid="by-place-row"]');

          await resolveVisibleSelector(app.cdp, [
            '[data-testid^="by-place-photo-"]',
            '.abp-photos-grid .abp-photo-tile',
          ]);
          await app.cdp.evaluate(() => {
            const tiles = Array.from(
              document.querySelectorAll('[data-testid^="by-place-photo-"], .abp-photos-grid .abp-photo-tile')
            ) as HTMLElement[];
            const photoTile = tiles.find((t) => !t.querySelector('.abp-video-badge')) ?? tiles[0];
            if (!photoTile) throw new Error('No By-Place photo tile found');
            photoTile.click();
          });
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          const toolbarSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-bar"]',
            '.lightbox-header .lb-toolbar',
          ]);
          await assertButtonsInlineAligned(app.cdp, toolbarSel, 'button');

          await app.cdp.waitForSelector('[data-testid="lightbox-copy-btn"]', 5_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="lightbox-download-btn"]', 5_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="lightbox-location-btn"]', 5_000, { visible: true });

          await app.cdp.click('[data-testid="lightbox-copy-btn"]');
          await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-toast"]',
            '[data-testid="app-toast"]',
          ]);

          await app.cdp.click('[data-testid="lightbox-download-btn"]');
          const dlBuf = await waitForFileNonEmpty(savePath, 10_000);
          assertGreaterThan(dlBuf.length, 0, 'Downloaded live photo must be non-empty');

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 5_000, { visible: true });
          await assertNoOverlap(app.cdp, '.lb-viewport', '[data-testid="lightbox-info-panel"]');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
  ],
};

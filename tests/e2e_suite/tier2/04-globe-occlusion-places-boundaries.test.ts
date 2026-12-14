import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { computeS2Levels } from '../../../src/main/geo/s2-geometry';
import {
  assert,
  assertElementsWithinBounds,
  assertEqual,
  assertGreaterThan,
  assertIncludes,
  assertNoOverlap,
  assertOccludedOrDetached,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary, writeSampleJpeg } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

const JODHPUR_PIN_SELECTOR = '[data-testid="map-cluster-marker"][title*="26.29"]';
const SOUTH_AMERICA_PIN_SELECTOR = '[data-testid="map-cluster-marker"][title*="-23.55"]';

async function isPinFrontHitTestable(cdp: CdpClient, selector: string): Promise<boolean> {
  const hit = await cdp.isElementHitTestable(selector);
  return hit.exists && hit.visible && !hit.occluded && hit.pointerEvents !== 'none';
}

async function waitForPinFrontHitTestable(
  cdp: CdpClient,
  selector: string,
  timeoutMs: number,
  label = `pin ${selector} visible & hit-testable`
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await isPinFrontHitTestable(cdp, selector)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function assertWrapperOccludedOrDetached(
  cdp: CdpClient,
  selector: string,
  fallbackCoords?: { x: number; y: number }
): Promise<void> {
  await assertOccludedOrDetached(cdp, selector, fallbackCoords);
  const hit = await cdp.isElementHitTestable(selector);
  if (hit.exists) {
    assertEqual(
      hit.opacity,
      '0',
      `Occluded marker wrapper ${selector} should have opacity === "0" (got ${hit.opacity})`
    );
    assertEqual(
      hit.pointerEvents,
      'none',
      `Occluded marker wrapper ${selector} should have pointer-events === "none" (got ${hit.pointerEvents})`
    );
  }
}

async function dragGlobeUntilPinVisible(
  cdp: CdpClient,
  targetPinSelector: string,
  deltaX: number,
  deltaY: number,
  maxDrags = 10
): Promise<void> {
  for (let i = 0; i < maxDrags; i++) {
    if (await isPinFrontHitTestable(cdp, targetPinSelector)) {
      return;
    }
    await cdp.dragElement('[data-testid="places-map-container"]', deltaX, deltaY, 10);
    await new Promise((r) => setTimeout(r, 280));
  }
  await waitForPinFrontHitTestable(
    cdp,
    targetPinSelector,
    4_000,
    `pin ${targetPinSelector} visible & hit-testable after globe rotation`
  );
}

function insertExtraGeoPhoto(
  dbPath: string,
  sampleMediaDir: string,
  opts: {
    mediaId: string;
    filename: string;
    lat: number;
    lon: number;
    country: string;
    region: string;
    city: string;
    captureTsUtc: number;
    variantSeed: number;
  }
): void {
  const relPath = `places/${opts.filename}`;
  const absPath = path.join(sampleMediaDir, relPath);
  writeSampleJpeg(absPath, 160, 120, [90, 145, 190], opts.variantSeed);
  const sizeBytes = fs.statSync(absPath).size;
  const fullHash = crypto.createHash('sha256').update(opts.mediaId).digest('hex');
  const s2 = computeS2Levels(opts.lat, opts.lon);
  const now = Date.UTC(2026, 6, 15, 12, 0, 0);

  const db = new Database(dbPath);
  try {
    const res = db
      .prepare(
        `INSERT INTO media_items (
          media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
          media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, full_hash_sha256, phash_64,
          width, height, aspect_ratio, exif_orientation, duration_ms,
          capture_ts_utc, tz_offset_sec, date_source, date_confidence,
          gps_lat, gps_lon, gps_alt_m, geo_source, geo_confidence,
          place_country, place_region, place_city, s2_l4, s2_l8, s2_l12, s2_l15,
          camera_make, camera_model, exif_json, live_companion_id, stack_id,
          is_favorite, is_archived, is_trashed, is_screenshot, is_document, is_hidden_companion,
          presence_state, indexed_at
        ) VALUES (
          ?, 'vol-synth-online', 'root-synth-online', ?, ?, '.jpg', 'image/jpeg',
          'photo', ?, ?, ?, ?, ?, ?,
          160, 120, 1.3333333, 1, NULL,
          ?, 0, 'exif_dto', 1.0,
          ?, ?, NULL, 'exif', 1.0,
          ?, ?, ?, ?, ?, ?, ?,
          'Apple', 'iPhone 16 Pro', NULL, NULL, NULL,
          0, 0, 0, 0, 0, 0,
          'online', ?
        )`
      )
      .run(
        opts.mediaId,
        relPath,
        opts.filename,
        sizeBytes,
        now * 1_000_000,
        now * 1_000_000,
        `xxh3-${opts.mediaId}`,
        fullHash,
        BigInt(700000 + opts.variantSeed),
        opts.captureTsUtc,
        opts.lat,
        opts.lon,
        opts.country,
        opts.region,
        opts.city,
        s2.s2L4,
        s2.s2L8,
        s2.s2L12,
        s2.s2L15,
        now
      );

    const rowId = Number(res.lastInsertRowid);
    db.prepare(
      'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
    ).run(rowId, opts.lat, opts.lat, opts.lon, opts.lon);
  } finally {
    db.close();
  }
}

export const suite: TestSuite = {
  id: 'tier2-globe-occlusion-places-boundaries',
  tier: 2,
  cases: [
    {
      id: 'T2-PLACES-01',
      tier: 2,
      section: 'places',
      name: 'Rotating 3D globe to SOUTH_AMERICA hides & disables hit-testing on far-hemisphere Jodhpur/India pin',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-places-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 2,
            geotagged: 1,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 1,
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

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });

          // Center Jodhpur first at zoom 2.35 using By Place + Zoom out to Globe
          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="by-place-row"]', 8_000, { visible: true });
          const clickedJodhpur = await app.cdp.evaluate(() => {
            const rows = Array.from(document.querySelectorAll('[data-testid="by-place-row"]'));
            const jRow = rows.find((r) => (r.textContent ?? '').includes('Jodhpur'));
            if (!jRow) return false;
            (jRow as HTMLButtonElement).click();
            return true;
          });
          assert(clickedJodhpur, 'Expected Jodhpur row in By-Place drawer');

          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="map-back-btn"]')?.getAttribute('title') ?? '').includes('Globe'))`,
            8_000,
            'zoomed into Jodhpur'
          );
          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="places-by-name-drawer"]') === null`,
            5_000,
            'by-place drawer closed'
          );
          await app.cdp.click('[data-testid="map-back-btn"]');
          await app.cdp.waitForCondition(
            `!((document.querySelector('[data-testid="map-back-btn"]')?.getAttribute('title') ?? '').includes('Globe'))`,
            5_000,
            'zoomed back out to globe level'
          );
          await new Promise((r) => setTimeout(r, 700));
          await waitForPinFrontHitTestable(
            app.cdp,
            JODHPUR_PIN_SELECTOR,
            8_000,
            'Jodhpur pin visible & hit-testable at globe zoom'
          );

          const jodhpurBox = await app.cdp.getBoundingBox(JODHPUR_PIN_SELECTOR);
          const jodhpurCenter = {
            x: jodhpurBox.x + jodhpurBox.width / 2,
            y: jodhpurBox.y + jodhpurBox.height / 2,
          };

          // Rotate 3D globe from India (26.29, 73.00) westward & southward until centered on South America (-23.55, -46.63)
          await dragGlobeUntilPinVisible(app.cdp, SOUTH_AMERICA_PIN_SELECTOR, 180, -70, 10);
          for (let extra = 0; extra < 4; extra++) {
            const jHit = await app.cdp.isElementHitTestable(JODHPUR_PIN_SELECTOR);
            if (!jHit.exists || !jHit.visible || jHit.occluded) break;
            await app.cdp.dragElement('[data-testid="places-map-container"]', 180, -70, 10);
            await new Promise((r) => setTimeout(r, 280));
          }
          await waitForPinFrontHitTestable(
            app.cdp,
            SOUTH_AMERICA_PIN_SELECTOR,
            4_000,
            'South America pin stays visible after rotating far hemisphere away'
          );

          await assertWrapperOccludedOrDetached(app.cdp, JODHPUR_PIN_SELECTOR, jodhpurCenter);
          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-PLACES-02',
      tier: 2,
      section: 'places',
      name: 'Dragging 3D globe back from SOUTH_AMERICA restores front-side Jodhpur pin hit-testability',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-places-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 2,
            geotagged: 1,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 1,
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

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });
          await waitForPinFrontHitTestable(
            app.cdp,
            SOUTH_AMERICA_PIN_SELECTOR,
            8_000,
            'initial globe centers on South America cluster'
          );

          // Jodhpur on the far hemisphere must start occluded/detached
          await assertWrapperOccludedOrDetached(app.cdp, JODHPUR_PIN_SELECTOR);

          // Drag leftward & downward to rotate back from South America to India
          await dragGlobeUntilPinVisible(app.cdp, JODHPUR_PIN_SELECTOR, -180, 70, 10);

          const restoredHit = await app.cdp.isElementHitTestable(JODHPUR_PIN_SELECTOR);
          assert(
            restoredHit.exists &&
              restoredHit.visible &&
              !restoredHit.occluded &&
              restoredHit.pointerEvents !== 'none',
            `Expected Jodhpur pin to be front-side hit-testable after rotating back, got ${JSON.stringify(restoredHit)}`
          );

          await assertWrapperOccludedOrDetached(app.cdp, SOUTH_AMERICA_PIN_SELECTOR);

          // Click Jodhpur pin to verify live clickability
          await app.cdp.click(JODHPUR_PIN_SELECTOR);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-PLACES-03',
      tier: 2,
      section: 'places',
      name: 'Rapid wheel zoom in/out and compass reset maintain valid MapLibre canvas and stable pins',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-places-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 1,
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

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 8_000, { visible: true });

          for (let i = 0; i < 6; i++) {
            await app.cdp.wheel('[data-testid="places-map-container"]', 0, -240);
            await new Promise((r) => setTimeout(r, 35));
          }
          for (let i = 0; i < 6; i++) {
            await app.cdp.wheel('[data-testid="places-map-container"]', 0, 240);
            await new Promise((r) => setTimeout(r, 35));
          }

          await app.cdp.click('[data-testid="map-zoom-in"]');
          await app.cdp.click('[data-testid="map-zoom-in"]');
          await app.cdp.click('[data-testid="map-compass-btn"]');
          await new Promise((r) => setTimeout(r, 450));

          const canvasSample = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvasSample.width, 200, 'Places canvas width must stay > 200px');
          assertGreaterThan(canvasSample.height, 200, 'Places canvas height must stay > 200px');
          assertGreaterThan(
            canvasSample.nonBackgroundRatio,
            0.01,
            'Places canvas should remain visually rendered after rapid zoom/compass operations'
          );

          const pinCount = await app.cdp.count('[data-testid="map-cluster-marker"]');
          assertGreaterThan(pinCount, 0, 'At least one cluster marker should remain mounted');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-PLACES-04',
      tier: 2,
      section: 'places',
      name: '0-geotagged library renders empty Places globe and By-Place drawer empty state',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-places-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 0,
            geotagged: 0,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 1,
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

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });
          assertEqual(
            await app.cdp.count('[data-testid="map-cluster-marker"]'),
            0,
            '0-geotagged library should render 0 map cluster markers'
          );

          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="places-by-name-drawer"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid="by-place-row"]'),
            0,
            'By-Place drawer should have 0 rows when no items are geotagged'
          );
          assertIncludes(
            await app.cdp.getText('[data-testid="places-by-name-drawer"] .abp-empty'),
            'No geotagged places match.',
            'By-Place drawer should display empty places message'
          );

          await app.cdp.fill('[data-testid="by-place-filter"]', 'Jodhpur');
          assertEqual(
            await app.cdp.count('[data-testid="by-place-row"]'),
            0,
            'Filtering empty By-Place drawer should remain empty cleanly'
          );
          assertIncludes(
            await app.cdp.getText('[data-testid="places-by-name-drawer"] .abp-empty'),
            'No geotagged places match.',
            'Empty message should remain visible after filter input'
          );

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-PLACES-05',
      tier: 2,
      section: 'places',
      name: 'By-Place drawer region filtering, same-city/different-region disambiguation, and 960x720 bounds',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-places-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            geotagged: 5,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 1,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });

          const dbPath = path.join(env.appSupportDir, 'library.sqlite');
          insertExtraGeoPhoto(dbPath, env.sampleMediaDir, {
            mediaId: 'synth-springfield-il-01',
            filename: 'SPRINGFIELD_IL_01.jpg',
            lat: 39.7817,
            lon: -89.6501,
            country: 'United States',
            region: 'Illinois',
            city: 'Springfield',
            captureTsUtc: Date.UTC(2026, 4, 1, 10, 0, 0),
            variantSeed: 201,
          });
          insertExtraGeoPhoto(dbPath, env.sampleMediaDir, {
            mediaId: 'synth-springfield-il-02',
            filename: 'SPRINGFIELD_IL_02.jpg',
            lat: 39.7827,
            lon: -89.6511,
            country: 'United States',
            region: 'Illinois',
            city: 'Springfield',
            captureTsUtc: Date.UTC(2026, 4, 2, 10, 0, 0),
            variantSeed: 202,
          });
          insertExtraGeoPhoto(dbPath, env.sampleMediaDir, {
            mediaId: 'synth-springfield-or-01',
            filename: 'SPRINGFIELD_OR_01.jpg',
            lat: 44.0462,
            lon: -123.022,
            country: 'United States',
            region: 'Oregon',
            city: 'Springfield',
            captureTsUtc: Date.UTC(2026, 4, 3, 10, 0, 0),
            variantSeed: 203,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            viewport: { width: 960, height: 720 },
          });

          await app.cdp.click('[data-testid="nav-places"]');
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });

          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="places-by-name-drawer"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="by-place-row"]', 8_000, { visible: true });

          await assertElementsWithinBounds(
            app.cdp,
            '[data-testid="places-view"]',
            '[data-testid="places-by-name-drawer"]'
          );
          await assertElementsWithinBounds(
            app.cdp,
            '[data-testid="places-by-name-drawer"]',
            '[data-testid="by-place-row"]'
          );
          await assertNoOverlap(
            app.cdp,
            '[data-testid="places-by-name-drawer"]',
            '.apple-search-anchor'
          );

          await app.cdp.fill('[data-testid="by-place-filter"]', 'Rajasthan');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid="by-place-row"]').length === 1`,
            5_000,
            'Rajasthan filter narrows to 1 row'
          );
          assertIncludes(
            await app.cdp.getText('[data-testid="by-place-row"]'),
            'Jodhpur',
            'Rajasthan filter should match Jodhpur'
          );

          await app.cdp.fill('[data-testid="by-place-filter"]', 'Illinois');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid="by-place-row"]').length === 1`,
            5_000,
            'Illinois filter narrows to 1 Springfield row'
          );
          const ilRowText = await app.cdp.getText('[data-testid="by-place-row"]');
          assertIncludes(ilRowText, 'Springfield', 'Illinois filter should match Springfield');
          assertIncludes(ilRowText, '2', 'Illinois Springfield row should show count 2');

          await app.cdp.click('[data-testid="by-place-row"]');
          await app.cdp.waitForSelector('.abp-photos-grid .abp-photo-tile', 8_000, { visible: true });
          const gridCount = await app.cdp.count('.abp-photos-grid .abp-photo-tile');
          assertEqual(
            gridCount,
            2,
            'Clicking Springfield, Illinois should return exactly 2 items (disambiguated from Springfield, Oregon)'
          );

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};

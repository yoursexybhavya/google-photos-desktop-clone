import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { estimateMissingLocations } from '../src/main/geo/estimated-location';
import { OfflineGazetteer, populatePlaceMetadata } from '../src/main/geo/gazetteer';
import { computeS2Levels } from '../src/main/geo/s2-geometry';
import { getPlaceClusters, getPlacesDirectory } from '../src/main/ipc/places-ipc';

function testOfflineGazetteerJodhpur(gazPath: string): { jodhpur1Ms: number; jodhpur2Ms: number } {
  const gaz = new OfflineGazetteer(gazPath);
  try {
    // Warm prepared statement once, then benchmark two Jodhpur coordinates (< 2ms)
    gaz.reverseGeocode(28.6139, 77.209);

    const t0 = performance.now();
    const g1 = gaz.reverseGeocode(26.295592, 73.001197);
    const t1 = performance.now();
    const g2 = gaz.reverseGeocode(26.210853, 73.017897);
    const t2 = performance.now();

    assert.equal(g1?.country, 'India');
    assert.equal(g1?.region, 'Rajasthan');
    assert.equal(g1?.city, 'Jodhpur');

    assert.equal(g2?.country, 'India');
    assert.equal(g2?.region, 'Rajasthan');
    assert.equal(g2?.city, 'Jodhpur');

    assert.ok(t1 - t0 < 2.0, `Expected <2ms lookup, got ${(t1 - t0).toFixed(3)}ms`);
    assert.ok(t2 - t1 < 2.0, `Expected <2ms lookup, got ${(t2 - t1).toFixed(3)}ms`);

    return {
      jodhpur1Ms: Number((t1 - t0).toFixed(3)),
      jodhpur2Ms: Number((t2 - t1).toFixed(3)),
    };
  } finally {
    gaz.close();
  }
}

function test50kSpatialBenchmark(tempDir: string): { queryMs: number; clusterTotal: number } {
  const spatialDir = path.join(tempDir, 'spatial50k');
  const dbs = openDatabases(spatialDir);
  try {
    const { libraryDb } = dbs;
    const now = Date.now();
    libraryDb.prepare('INSERT INTO volumes (volume_id, display_name, fs_type, is_online, last_seen_at) VALUES (?, ?, ?, 1, ?)').run('v50', 'Mac', 'apfs', now);
    libraryDb.prepare('INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES (?, ?, ?, ?)').run('r50', 'v50', 'S50', 'S50');

    const insMedia = libraryDb.prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
        capture_ts_utc, date_source, date_confidence, gps_lat, gps_lon, geo_source, geo_confidence,
        s2_l4, s2_l8, s2_l12, s2_l15, indexed_at
      ) VALUES (?, 'v50', 'r50', ?, ?, '.jpg', 'image/jpeg', 'photo', 1000, 1, 'h', 100, 100, 1.0, ?, 'exif_dto', 1.0, ?, ?, 'exif', 1.0, ?, ?, ?, ?, ?)`
    );
    const insRtree = libraryDb.prepare(
      'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
    );

    const tx = libraryDb.transaction(() => {
      for (let i = 0; i < 50000; i++) {
        const lat = 20 + ((i % 200) * 0.05);
        const lon = 70 + ((Math.floor(i / 200) % 250) * 0.05);
        const s2 = computeS2Levels(lat, lon);
        const res = insMedia.run(
          `sp-${i}`,
          `S50/${i}.jpg`,
          `${i}.jpg`,
          now - i * 1000,
          lat,
          lon,
          s2.s2L4,
          s2.s2L8,
          s2.s2L12,
          s2.s2L15,
          now
        );
        insRtree.run(res.lastInsertRowid, lat, lat, lon, lon);
      }
    });
    tx();

    const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/${id}?tier=${tier}` };
    const globalBounds = { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 };
    const regionalBounds = { minLat: 24.5, maxLat: 27.0, minLon: 72.0, maxLon: 75.0 };

    // Warm page cache once, then benchmark regional R-Tree viewport + global cluster consistency
    getPlaceClusters(libraryDb, stubServer, regionalBounds, 8, false);
    const t0 = performance.now();
    const regionalClusters = getPlaceClusters(libraryDb, stubServer, regionalBounds, 8, false);
    const t1 = performance.now();

    const globalClusters = getPlaceClusters(libraryDb, stubServer, globalBounds, 2, false);
    const clusterTotal = globalClusters.reduce((s, c) => s + c.count, 0);
    assert.equal(clusterTotal, 50000);
    assert.ok(regionalClusters.length > 0);
    assert.ok(t1 - t0 < 15, `Expected 50k R-Tree viewport query <15ms, got ${(t1 - t0).toFixed(2)}ms`);

    return { queryMs: Number((t1 - t0).toFixed(2)), clusterTotal };
  } finally {
    dbs.close();
  }
}

async function testEstimatedAndElectronE2e(tempDir: string, realAppSupportDir: string): Promise<Record<string, unknown>> {
  const e2eDataDir = path.join(tempDir, 'e2ePhase5AppSupport');
  fs.mkdirSync(path.join(e2eDataDir, 'assets', 'glyphs', 'Open Sans Semibold'), { recursive: true });

  // Symlink offline geo assets built by build-geo-assets.py into isolated E2E AppSupport dir
  fs.symlinkSync(path.join(realAppSupportDir, 'gazetteer.sqlite'), path.join(e2eDataDir, 'gazetteer.sqlite'));
  fs.symlinkSync(
    path.join(realAppSupportDir, 'assets', 'basemap-z0-6.pmtiles'),
    path.join(e2eDataDir, 'assets', 'basemap-z0-6.pmtiles')
  );
  for (const f of fs.readdirSync(path.join(realAppSupportDir, 'assets', 'glyphs', 'Open Sans Semibold'))) {
    fs.symlinkSync(
      path.join(realAppSupportDir, 'assets', 'glyphs', 'Open Sans Semibold', f),
      path.join(e2eDataDir, 'assets', 'glyphs', 'Open Sans Semibold', f)
    );
  }

  const stageDir = path.join(tempDir, 'JodhpurStage');
  const eventFolder = path.join(stageDir, '2025-02-10 - Jodhpur Gathering');
  fs.mkdirSync(eventFolder, { recursive: true });

  const ntfsImgNoGps = '/Volumes/Photos/Google Photos Organized/Photos/2025/2025-02 (Feb)/2025-02-10 - Jodhpur Gathering/IMG_0004.HEIC';
  const iphoneGpsSample = path.join(os.homedir(), 'Pictures', 'iPhone Photos', 'IMG_2484.HEIC');

  if (fs.existsSync(ntfsImgNoGps)) {
    fs.copyFileSync(ntfsImgNoGps, path.join(eventFolder, 'IMG_0004.HEIC'));
  }
  fs.copyFileSync(iphoneGpsSample, path.join(stageDir, 'IMG_2484.HEIC'));

  const dbs = openDatabases(e2eDataDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, e2eDataDir);
  const gaz = new OfflineGazetteer(path.join(e2eDataDir, 'gazetteer.sqlite'));

  try {
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, stageDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
    populatePlaceMetadata(dbs.libraryDb, gaz, reg.rootId);

    const rows = dbs.libraryDb.prepare('SELECT media_id FROM media_items WHERE root_id = ?').all(reg.rootId) as Array<{ media_id: string }>;
    for (const r of rows) {
      await thumbCache.ensureThumbnail(r.media_id, 'grid');
    }

    const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/${id}?tier=${tier}` };
    const bounds = { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 };

    if (fs.existsSync(ntfsImgNoGps)) {
      const beforeDir = getPlacesDirectory(dbs.libraryDb, stubServer, false);
      const beforeClusters = getPlaceClusters(dbs.libraryDb, stubServer, bounds, 5, false);
      const beforeCount = beforeClusters.reduce((s, c) => s + c.count, 0);
      assert.ok(!beforeDir.some((d) => d.city === 'Jodhpur' && d.count > 0 && beforeCount > 1), 'IMG_0004.HEIC must stay excluded before estimate toggle');

      const est = estimateMissingLocations(dbs.libraryDb, gaz);
      assert.ok(est.folderCount + est.temporalCount >= 1);

      const img0004 = dbs.libraryDb
        .prepare("SELECT geo_source, place_country, place_region, place_city FROM media_items WHERE filename = 'IMG_0004.HEIC'")
        .get() as { geo_source: string; place_country: string; place_region: string; place_city: string };
      assert.equal(img0004.geo_source, 'estimated_folder');
      assert.equal(img0004.place_country, 'India');
      assert.equal(img0004.place_region, 'Rajasthan');
      assert.equal(img0004.place_city, 'Jodhpur');
    }
  } finally {
    gaz.close();
    await bridge.dispose();
    dbs.close();
  }

  const electronBin = path.resolve(process.cwd(), 'node_modules/.bin/electron');
  const rawOut = execFileSync(electronBin, ['.'], {
    env: {
      ...process.env,
      GPHOTOS_DATA_DIR: e2eDataDir,
      GPHOTOS_E2E_PHASE5: '1',
      ELECTRON_RUN_AS_NODE: undefined,
    },
    encoding: 'utf8',
    timeout: 30000,
  });

  const passLine = rawOut.split('\n').find((l) => l.includes('"phase5E2e":"PASS"'));
  assert.ok(passLine, `Expected phase5E2e PASS line in output:\n${rawOut}`);
  return JSON.parse(passLine) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const realAppSupportDir = getDefaultAppSupportDir();
  const gazPath = path.join(realAppSupportDir, 'gazetteer.sqlite');
  assert.ok(fs.existsSync(gazPath), `Run uv run scripts/build-geo-assets.py first to build ${gazPath}`);
  assert.ok(fs.existsSync(path.join(realAppSupportDir, 'assets', 'basemap-z0-6.pmtiles')));
  assert.ok(fs.existsSync(path.join(realAppSupportDir, 'assets', 'manifest.json')));

  const geocodeStats = testOfflineGazetteerJodhpur(gazPath);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase5-'));
  try {
    const bench50k = test50kSpatialBenchmark(tempDir);
    const e2e = await testEstimatedAndElectronE2e(tempDir, realAppSupportDir);
    console.log(JSON.stringify({ phase5Check: 'PASS', geocodeStats, bench50k, e2e }));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

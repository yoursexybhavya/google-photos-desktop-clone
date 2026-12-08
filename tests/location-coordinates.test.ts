import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { LocalMediaServer } from '../src/main/media-server';
import { OfflineGazetteer } from '../src/main/geo/gazetteer';
import {
  clearMediaLocation,
  extractLocationFromPhoto,
  parseDirectCoordinates,
  searchLocations,
  setMediaLocation,
} from '../src/main/geo/location-service';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { getPlaceClusters } from '../src/main/ipc/places-ipc';
import { getMediaDetail } from '../src/main/ipc/timeline-ipc';

async function main(): Promise<void> {
  // 1. Direct coordinate parsing across decimal, DMS, geo: URI, and Maps URLs
  const dec = parseDirectCoordinates('26.238900, 73.024300');
  assert.ok(dec && Math.abs(dec.lat - 26.2389) < 1e-6 && Math.abs(dec.lon - 73.0243) < 1e-6);

  const dms = parseDirectCoordinates(`26°14'20.0"N 73°01'27.5"E`);
  assert.ok(dms && Math.abs(dms.lat - 26.238889) < 1e-4 && Math.abs(dms.lon - 73.024306) < 1e-4);

  const geo = parseDirectCoordinates('geo:27.50003,75.17293');
  assert.ok(geo && Math.abs(geo.lat - 27.50003) < 1e-6 && Math.abs(geo.lon - 75.17293) < 1e-6);

  const gmaps = parseDirectCoordinates('https://www.google.com/maps/@27.50003,75.17293,16z');
  assert.ok(gmaps && Math.abs(gmaps.lat - 27.50003) < 1e-6 && Math.abs(gmaps.lon - 75.17293) < 1e-6);

  assert.equal(parseDirectCoordinates('95.0, 200.0'), null);
  assert.equal(parseDirectCoordinates('not coordinates'), null);

  // 2. End-to-end extract -> set -> sync R-Tree / FTS / Places -> clear -> verify + tile proxy check
  const realAppSupport = getDefaultAppSupportDir();
  const gazPath = path.join(realAppSupport, 'gazetteer.sqlite');
  assert.ok(fs.existsSync(gazPath), 'Missing gazetteer.sqlite');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-loc-'));
  const stageDir = path.join(tempDir, '2025-04-26 - Jodhpur Visit');
  fs.mkdirSync(stageDir, { recursive: true });
  const exifPhoto = path.join(stageDir, 'IMG_WITH_EXIF.JPG');
  const srcJpg = path.join(os.homedir(), 'Pictures', 'iPhone Photos', 'IMG_2378.JPG');
  assert.ok(fs.existsSync(srcJpg));
  fs.copyFileSync(srcJpg, exifPhoto);

  // Create a GPS-free valid PNG inside the Jodhpur folder to test folder/text extraction fallback
  const noGpsPng = path.join(stageDir, 'IMG_NO_GPS.PNG');
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
    'base64'
  );
  fs.writeFileSync(noGpsPng, tinyPng);

  const dbs = openDatabases(tempDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempDir);
  const server = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, tempDir);
  const gaz = new OfflineGazetteer(gazPath);

  try {
    await server.start();
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, stageDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
    const exifRow = dbs.libraryDb
      .prepare("SELECT media_id FROM media_items WHERE root_id = ? AND filename = 'IMG_WITH_EXIF.JPG'")
      .get(reg.rootId) as { media_id: string };
    const noGpsRow = dbs.libraryDb
      .prepare("SELECT media_id FROM media_items WHERE root_id = ? AND filename = 'IMG_NO_GPS.PNG'")
      .get(reg.rootId) as { media_id: string };

    // Strip DB GPS from exifRow -> Signal 1 extracts real embedded EXIF GPS from disk cleanly
    clearMediaLocation(dbs.libraryDb, exifRow.media_id);
    let detail = getMediaDetail(dbs.libraryDb, server, exifRow.media_id);
    assert.equal(detail?.gpsLat, null);

    // Search helper finds both direct coordinates and gazetteer places
    const coordSearch = searchLocations(dbs.libraryDb, gaz, '27.50003, 75.17293', 5);
    assert.equal(coordSearch[0]?.source, 'coordinates');
    const citySearch = searchLocations(dbs.libraryDb, gaz, 'Jodhpur', 5);
    assert.ok(citySearch.some((c) => c.name === 'Jodhpur'));

    // Signal 1: Extract real EXIF GPS from IMG_WITH_EXIF.JPG
    const extractedExif = await extractLocationFromPhoto(dbs.libraryDb, bridge, gaz, exifRow.media_id);
    assert.equal(extractedExif.found, true);
    assert.equal(extractedExif.candidate?.method, 'exif');
    assert.equal(extractedExif.candidate?.city, 'Rājsamand');

    // Signal 3: Extract folder clue 'Jodhpur' from IMG_NO_GPS.PNG (zero embedded EXIF)
    const extractedFolder = await extractLocationFromPhoto(dbs.libraryDb, bridge, gaz, noGpsRow.media_id);
    assert.equal(extractedFolder.found, true);
    assert.equal(extractedFolder.candidate?.method, 'folder');
    assert.equal(extractedFolder.candidate?.city, 'Jodhpur');

    // Direct coordinates assignment syncs Places clusters & FTS search
    setMediaLocation(dbs.libraryDb, gaz, noGpsRow.media_id, {
      lat: 27.50003,
      lon: 75.17293,
      placeLabel: 'Harsh Parvat',
      source: 'manual',
    });
    detail = getMediaDetail(dbs.libraryDb, server, noGpsRow.media_id);
    assert.ok(detail && Math.abs((detail.gpsLat ?? 0) - 27.50003) < 1e-6);
    assert.equal(detail?.geoSource, 'manual');
    assert.equal(detail?.placeCity, 'Harsh Parvat');

    const clusters = getPlaceClusters(
      dbs.libraryDb,
      server,
      { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 },
      5,
      false
    );
    assert.equal(clusters.length, 1, 'Manually assigned photo must appear on Satellite map immediately');

    // Verify 512x512 HD Retina satellite proxy endpoint (Apple MapKit or Google @2x fallback)
    const satUrl = server.getMapTileTemplate('satellite').replace('{z}', '5').replace('{x}', '22').replace('{y}', '13');
    const tileRes = await fetch(satUrl);
    assert.equal(tileRes.status, 200);
    const tileBuf = Buffer.from(await tileRes.arrayBuffer());
    assert.equal(tileBuf[0], 0xff);
    assert.equal(tileBuf[1], 0xd8);
    assert.ok(tileBuf.length > 5000, `Expected HD 512x512 JPEG tile >5KB, got ${tileBuf.length}`);

    // Clear location removes GPS & spatial entry cleanly
    clearMediaLocation(dbs.libraryDb, noGpsRow.media_id);
    detail = getMediaDetail(dbs.libraryDb, server, noGpsRow.media_id);
    assert.equal(detail?.gpsLat, null);
    const afterClearClusters = getPlaceClusters(
      dbs.libraryDb,
      server,
      { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 },
      5,
      false
    );
    assert.equal(afterClearClusters.length, 0);

    console.log(
      JSON.stringify({
        locationCoordinatesCheck: 'PASS',
        exifMethod: extractedExif.candidate?.method,
        exifCity: extractedExif.candidate?.city,
        folderMethod: extractedFolder.candidate?.method,
        folderCity: extractedFolder.candidate?.city,
        hdSatelliteTileBytes: tileBuf.length,
      })
    );
  } finally {
    gaz.close();
    await server.stop();
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

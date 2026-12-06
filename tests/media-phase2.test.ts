import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { runPairingPass } from '../src/main/indexer/pairing';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { probeVideoCodecs } from '../src/main/cache/video-transcoder';
import { LocalMediaServer } from '../src/main/media-server';

interface IndexedMediaRow {
  media_id: string;
  filename: string;
  relative_path: string;
  width: number;
  height: number;
  exif_orientation: number;
  sniffed_mime: string;
  media_type: string;
  live_companion_id: string | null;
  stack_id: string | null;
  is_hidden_companion: number;
}

async function main(): Promise<void> {
  const tempAppSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase2-'));
  const dbs = openDatabases(tempAppSupport);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempAppSupport);
  const server = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, tempAppSupport);

  try {
    const { libraryDb } = dbs;
    const { port } = await server.start();
    assert.ok(port > 0, 'Media server must listen on 127.0.0.1');

    const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
    const regIphone = await registerWatchRoot(libraryDb, bridge, iphoneDir);
    await scanWatchRoot(libraryDb, bridge, regIphone.rootId);

    const ntfsDir = '/Volumes/Photos/Google Photos Organized';
    const hasNtfs = fs.existsSync(ntfsDir);
    let regNtfsId: string | null = null;
    if (hasNtfs) {
      const regNtfs = await registerWatchRoot(libraryDb, bridge, ntfsDir);
      regNtfsId = regNtfs.rootId;
      await scanWatchRoot(libraryDb, bridge, regNtfs.rootId);
    }

    // --- Criterion 1: Thumbnails & Orientation Integrity across formats ---
    const rotated = libraryDb
      .prepare('SELECT * FROM media_items WHERE root_id = ? AND exif_orientation = 6 LIMIT 1')
      .get(regIphone.rootId) as IndexedMediaRow;
    const dng = libraryDb
      .prepare("SELECT * FROM media_items WHERE root_id = ? AND extension = '.dng' LIMIT 1")
      .get(regIphone.rootId) as IndexedMediaRow;
    const png = libraryDb
      .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'GEKS4864.PNG' LIMIT 1")
      .get(regIphone.rootId) as IndexedMediaRow;
    const mp4 = libraryDb
      .prepare("SELECT * FROM media_items WHERE root_id = ? AND extension = '.mp4' LIMIT 1")
      .get(regIphone.rootId) as IndexedMediaRow;
    const threeGp = libraryDb
      .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'UFFI5382.3GP' LIMIT 1")
      .get(regIphone.rootId) as IndexedMediaRow;
    const oldMov = libraryDb
      .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = '100_3575.MOV' LIMIT 1")
      .get(regIphone.rootId) as IndexedMediaRow;

    const thumbTargets: IndexedMediaRow[] = [rotated, dng, png, mp4, threeGp];

    if (hasNtfs && regNtfsId) {
      const badMagic1 = libraryDb
        .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'IMG_1654.HEIC' AND relative_path LIKE '%Documents/Undated/%' LIMIT 1")
        .get(regNtfsId) as IndexedMediaRow;
      const badMagic2 = libraryDb
        .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'IMG_1212.PNG' AND relative_path LIKE '%Screenshots/Undated/%' LIMIT 1")
        .get(regNtfsId) as IndexedMediaRow;
      thumbTargets.push(badMagic1, badMagic2);
    }

    for (const item of thumbTargets) {
      assert.ok(item, 'Expected thumbnail fixture item to exist');
      const thumbPath = await thumbCache.ensureThumbnail(item.media_id, 'grid');
      const stat = fs.statSync(thumbPath);
      assert.ok(stat.size > 500 && stat.size < 25 * 1024, `Unexpected grid thumb size ${stat.size} for ${item.filename}`);
      const magic = fs.readFileSync(thumbPath).subarray(0, 3);
      assert.equal(magic[0], 0xff);
      assert.equal(magic[1], 0xd8);
      assert.equal(magic[2], 0xff);

      const [thumbMeta] = await bridge.extractMetadataBatch([thumbPath]);
      assert.ok(thumbMeta.width > 0 && thumbMeta.height > 0);
      assert.ok(Math.max(thumbMeta.width, thumbMeta.height) <= 256);
      assert.equal(
        thumbMeta.width >= thumbMeta.height,
        item.width >= item.height,
        `Orientation parity mismatch for ${item.filename}: item=${item.width}x${item.height}, thumb=${thumbMeta.width}x${thumbMeta.height}`
      );
    }

    // --- Criterion 2: Token Auth (401), JPEG 200, Range 206 Transcoding, Offline Fallback ---
    const noTokenRes = await fetch(`http://127.0.0.1:${port}/media/${rotated.media_id}?tier=grid`);
    assert.equal(noTokenRes.status, 401);
    const badTokenRes = await fetch(`http://127.0.0.1:${port}/media/${rotated.media_id}?tier=grid&token=wrong`);
    assert.equal(badTokenRes.status, 401);

    const gridRes = await fetch(server.getMediaUrl(rotated.media_id, 'grid'));
    assert.equal(gridRes.status, 200);
    assert.equal(gridRes.headers.get('content-type'), 'image/jpeg');
    const gridBuf = Buffer.from(await gridRes.arrayBuffer());
    assert.ok(gridBuf.byteLength > 500 && gridBuf.byteLength < 25 * 1024);

    // Byte-range 206 streaming on native .mp4 + transcoded .3GP and non-web .MOV/.MP4
    const videoFixtures: Array<{ row: IndexedMediaRow; expectTranscode: boolean }> = [
      { row: mp4, expectTranscode: false },
      { row: threeGp, expectTranscode: true },
      { row: oldMov, expectTranscode: true },
    ];

    if (hasNtfs && regNtfsId) {
      const mov2068 = libraryDb
        .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'IMG_2068.MOV' AND relative_path LIKE '%Documents/2025-06/%' LIMIT 1")
        .get(regNtfsId) as IndexedMediaRow;
      const mp42068 = libraryDb
        .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'IMG_2068.MP4' AND relative_path LIKE '%Documents/2025-06/%' LIMIT 1")
        .get(regNtfsId) as IndexedMediaRow;
      videoFixtures.push({ row: mov2068, expectTranscode: true }, { row: mp42068, expectTranscode: true });
    }

    for (const vf of videoFixtures) {
      const rangeRes = await fetch(server.getMediaUrl(vf.row.media_id, 'original'), {
        headers: { Range: 'bytes=0-1023' },
      });
      assert.equal(rangeRes.status, 206, `Expected 206 Partial Content for ${vf.row.filename}, got ${rangeRes.status}`);
      assert.match(rangeRes.headers.get('content-range') ?? '', /^bytes 0-1023\/\d+$/);
      const chunk = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(chunk.byteLength, 1024);

      if (vf.expectTranscode) {
        const transcodedPath = thumbCache.getTranscodePath(vf.row.media_id);
        assert.ok(fs.existsSync(transcodedPath), `Expected cached transcode for ${vf.row.filename}`);
        const playability = await probeVideoCodecs(transcodedPath);
        assert.equal(playability.videoCodec, 'h264');
        assert.equal(playability.needsTranscode, false, `Transcoded ${vf.row.filename} must be web-playable`);
      }
    }

    // Offline cache resilience check
    if (hasNtfs && regNtfsId) {
      const offlineSample = libraryDb
        .prepare("SELECT * FROM media_items WHERE root_id = ? AND filename = 'IMG_0004.HEIC' LIMIT 1")
        .get(regNtfsId) as IndexedMediaRow;
      await server.start();
      const preGrid = await fetch(server.getMediaUrl(offlineSample.media_id, 'grid'));
      assert.equal(preGrid.status, 200);
      const prePrev = await fetch(server.getMediaUrl(offlineSample.media_id, 'preview'));
      assert.equal(prePrev.status, 200);

      markVolumeOffline(libraryDb, undefined, '/Volumes/Photos');
      const offGrid = await fetch(server.getMediaUrl(offlineSample.media_id, 'grid'));
      assert.equal(offGrid.status, 200);
      assert.equal(offGrid.headers.get('content-type'), 'image/jpeg');
      const offPrev = await fetch(server.getMediaUrl(offlineSample.media_id, 'preview'));
      assert.equal(offPrev.status, 200);
      assert.equal(offPrev.headers.get('content-type'), 'image/jpeg');
    }

    // --- Criterion 3: Live Photos, Edited Pairs, RAW Pairs, Stem Collision Guards ---
    const iphonePairing = runPairingPass(libraryDb, regIphone.rootId);
    // All 18 .heic+.mov stem matches in iPhone Photos are counter collisions (hours/months/year apart, no ContentIdentifier) -> guard rejects 0 false Live Photos
    assert.equal(iphonePairing.livePhotoPairs, 0, `Expected 0 false Live Photo matches on colliding iPhone stems, got ${iphonePairing.livePhotoPairs}`);
    assert.ok(iphonePairing.editedPairs >= 4, `Expected >=4 iPhone edited pairs, got ${iphonePairing.editedPairs}`);
    assert.equal(iphonePairing.rawPairs, 7, `Expected 7 RAW pairs (4 dng+jpg + 3 dng+heic), got ${iphonePairing.rawPairs}`);

    for (const [editedName, origName] of [
      ['IMG_E2484.HEIC', 'IMG_2484.HEIC'],
      ['AAHUE8683.JPG', 'AAHU8683.JPG'],
      ['ABTDE6438.JPG', 'ABTD6438.JPG'],
      ['IMG_E2434.HEIC', 'IMG_2434.HEIC'],
    ]) {
      const editedRow = libraryDb
        .prepare('SELECT media_id, stack_id, is_hidden_companion FROM media_items WHERE root_id = ? AND filename = ?')
        .get(regIphone.rootId, editedName) as IndexedMediaRow;
      const origRow = libraryDb
        .prepare('SELECT media_id, stack_id, is_hidden_companion FROM media_items WHERE root_id = ? AND filename = ?')
        .get(regIphone.rootId, origName) as IndexedMediaRow;
      assert.ok(editedRow.stack_id && editedRow.stack_id === origRow.stack_id, `Expected stack for ${editedName} + ${origName}`);
      assert.equal(editedRow.is_hidden_companion, 0);
      assert.equal(origRow.is_hidden_companion, 1);
    }

    // IMG_2293.HEIC vs IMG_2293.PNG must never create a false Live Photo
    const row2293 = libraryDb
      .prepare("SELECT live_companion_id FROM media_items WHERE root_id = ? AND filename = 'IMG_2293.HEIC'")
      .get(regIphone.rootId) as { live_companion_id: string | null };
    assert.equal(row2293.live_companion_id, null);

    let ntfsLivePairs = 0;
    if (hasNtfs && regNtfsId) {
      const ntfsPairing = runPairingPass(libraryDb, regNtfsId);
      ntfsLivePairs = ntfsPairing.livePhotoPairs;
      assert.ok(ntfsPairing.livePhotoPairs >= 271, `Expected >=271 NTFS Live Photos, got ${ntfsPairing.livePhotoPairs}`);

      const heic2068 = libraryDb
        .prepare("SELECT media_id, live_companion_id FROM media_items WHERE root_id = ? AND filename = 'IMG_2068.HEIC'")
        .get(regNtfsId) as { media_id: string; live_companion_id: string | null };
      const mp42068Row = libraryDb
        .prepare("SELECT media_id, is_hidden_companion FROM media_items WHERE root_id = ? AND filename = 'IMG_2068.MP4'")
        .get(regNtfsId) as { media_id: string; is_hidden_companion: number };
      const mov2068Row = libraryDb
        .prepare("SELECT media_id, is_hidden_companion FROM media_items WHERE root_id = ? AND filename = 'IMG_2068.MOV'")
        .get(regNtfsId) as { media_id: string; is_hidden_companion: number };

      assert.equal(heic2068.live_companion_id, mp42068Row.media_id);
      assert.equal(mp42068Row.is_hidden_companion, 1);
      assert.equal(mov2068Row.is_hidden_companion, 0, 'IMG_2068.MOV (5.69s, 4 months later) must stay standalone!');
    }

    console.log(
      JSON.stringify({
        phase2Check: 'PASS',
        thumbsVerified: thumbTargets.length,
        videoRangesVerified: videoFixtures.length,
        iphonePairing,
        ntfsLivePairs,
      })
    );
  } finally {
    await server.stop();
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempAppSupport, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

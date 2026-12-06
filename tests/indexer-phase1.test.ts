import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';

function countFilesSnapshot(dirPath: string): { fileCount: number; maxMtimeMs: number } {
  let fileCount = 0;
  let maxMtimeMs = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        fileCount++;
        const st = fs.statSync(full);
        if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
      }
    }
  }
  return { fileCount, maxMtimeMs };
}

async function main(): Promise<void> {
  const tempAppSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase1-'));
  const dbs = openDatabases(tempAppSupport);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());

  try {
    const { libraryDb } = dbs;

    // --- Criterion 1: ~/Pictures/iPhone Photos (read-only + RAW .dng + .3gp + EXIF/GPS + orientation swap) ---
    const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
    assert.ok(fs.existsSync(iphoneDir), `Missing sample directory: ${iphoneDir}`);
    const iphoneBefore = countFilesSnapshot(iphoneDir);

    const regIphone = await registerWatchRoot(libraryDb, bridge, iphoneDir);
    assert.ok(regIphone.volumeId.startsWith('CDF72B92-'), `Unexpected Data UUID: ${regIphone.volumeId}`);
    assert.equal(regIphone.relativeRootPath, 'Users/krishnajangid/Pictures/iPhone Photos');

    const scanIphone = await scanWatchRoot(libraryDb, bridge, regIphone.rootId);
    assert.equal(scanIphone.totalScanned, 2942, `Expected 2942 media files, got ${scanIphone.totalScanned}`);
    assert.equal(scanIphone.newlyIndexed, 2942);

    const iphoneAfter = countFilesSnapshot(iphoneDir);
    assert.deepEqual(iphoneAfter, iphoneBefore, 'Source directory ~/Pictures/iPhone Photos was modified!');

    const dngCount = (
      libraryDb.prepare("SELECT COUNT(*) AS c FROM media_items WHERE root_id = ? AND extension = '.dng'").get(regIphone.rootId) as { c: number }
    ).c;
    assert.equal(dngCount, 12, `Expected 12 .dng files, got ${dngCount}`);

    const threeGpCount = (
      libraryDb.prepare("SELECT COUNT(*) AS c FROM media_items WHERE root_id = ? AND extension = '.3gp'").get(regIphone.rootId) as { c: number }
    ).c;
    assert.equal(threeGpCount, 3, `Expected 3 .3gp files, got ${threeGpCount}`);

    const iphoneStats = libraryDb
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN capture_ts_utc IS NOT NULL THEN 1 ELSE 0 END) AS has_ts,
                SUM(CASE WHEN gps_lat IS NOT NULL AND gps_lon IS NOT NULL THEN 1 ELSE 0 END) AS has_gps,
                SUM(CASE WHEN exif_json IS NOT NULL THEN 1 ELSE 0 END) AS has_exif
         FROM media_items WHERE root_id = ?`
      )
      .get(regIphone.rootId) as { total: number; has_ts: number; has_gps: number; has_exif: number };

    const tsPct = iphoneStats.has_ts / iphoneStats.total;
    assert.ok(tsPct >= 0.85, `Expected >=85% capture_ts_utc coverage, got ${(tsPct * 100).toFixed(1)}%`);
    assert.ok(iphoneStats.has_exif > 1500, `Expected exif_json populated, got ${iphoneStats.has_exif}`);

    const camStats = libraryDb
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN gps_lat IS NOT NULL AND gps_lon IS NOT NULL THEN 1 ELSE 0 END) AS has_gps
         FROM media_items WHERE root_id = ? AND camera_make IS NOT NULL`
      )
      .get(regIphone.rootId) as { total: number; has_gps: number };
    const camGpsPct = camStats.has_gps / camStats.total;
    assert.ok(camGpsPct >= 0.70, `Expected >=70% GPS coverage on camera photos, got ${(camGpsPct * 100).toFixed(1)}%`);

    const rotatedItem = libraryDb
      .prepare('SELECT width, height, exif_orientation FROM media_items WHERE root_id = ? AND exif_orientation IN (6, 8) LIMIT 1')
      .get(regIphone.rootId) as { width: number; height: number; exif_orientation: number } | undefined;
    assert.ok(rotatedItem, 'Expected rotated EXIF orientation 6/8 items');
    assert.ok(rotatedItem.height >= rotatedItem.width, `Expected swapped width/height for portrait orientation ${rotatedItem.exif_orientation}`);

    // --- Criterion 2 & 3: /Volumes/Photos/Google Photos Organized (NTFS read-only, bad_magic, Undated/, <2s reconnect) ---
    const ntfsDir = '/Volumes/Photos/Google Photos Organized';
    let ntfsSummary: Record<string, unknown> = { skipped: true };

    if (fs.existsSync(ntfsDir)) {
      const regNtfs = await registerWatchRoot(libraryDb, bridge, ntfsDir);
      assert.equal(regNtfs.volumeId, '382F3044-6972-4A73-8B95-760E75ED3196');

      const volRow = libraryDb
        .prepare('SELECT is_external, is_read_only FROM volumes WHERE volume_id = ?')
        .get(regNtfs.volumeId) as { is_external: number; is_read_only: number };
      assert.equal(volRow.is_external, 1, 'USB NTFS volume must be classified is_external=1 via volumeIsInternal==false');
      assert.equal(volRow.is_read_only, 1);

      const scanNtfs = await scanWatchRoot(libraryDb, bridge, regNtfs.rootId);
      assert.equal(scanNtfs.totalScanned, 2502, `Expected 2502 media files on NTFS, got ${scanNtfs.totalScanned}`);

      const badMagicCount = (
        libraryDb
          .prepare(
            `SELECT COUNT(*) AS c FROM media_items
             WHERE root_id = ? AND extension IN ('.png', '.heic') AND sniffed_mime = 'image/jpeg' AND width > 0 AND height > 0`
          )
          .get(regNtfs.rootId) as { c: number }
      ).c;
      assert.equal(badMagicCount, 16, `Expected 16 decoded bad_magic JPEG files, got ${badMagicCount}`);

      const undatedStats = (
        libraryDb
          .prepare(
            `SELECT COUNT(*) AS c,
                    SUM(CASE WHEN capture_ts_utc IS NULL AND date_source = 'undated' THEN 1 ELSE 0 END) AS properly_undated,
                    SUM(CASE WHEN date_source = 'fs_mtime_optin' THEN 1 ELSE 0 END) AS used_mtime
             FROM media_items
             WHERE root_id = ? AND relative_path LIKE '%/Undated/%'`
          )
          .get(regNtfs.rootId) as { c: number; properly_undated: number; used_mtime: number }
      );
      assert.equal(undatedStats.c, 190, `Expected 190 Undated/ files, got ${undatedStats.c}`);
      assert.equal(undatedStats.used_mtime, 0, 'Undated/ files must NEVER fall back to NTFS st_mtime');
      assert.equal(
        undatedStats.properly_undated,
        188,
        `Expected all 188 non-metadata Undated/ files to stay undated (only IMG_2071.MOV quicktime + VIDEO-2025-09-05-20-03-51.mp4 filename have real dates), got ${undatedStats.properly_undated}`
      );

      // Fast-Reconnect Benchmark (< 2000ms, 0 re-hashed/re-parsed)
      const offlineChanged = markVolumeOffline(libraryDb, regNtfs.volumeId);
      assert.equal(offlineChanged, 2502);

      const reconnectScan = await scanWatchRoot(libraryDb, bridge, regNtfs.rootId);
      assert.equal(reconnectScan.statMatched, 2502);
      assert.equal(reconnectScan.movedMatched, 0);
      assert.equal(reconnectScan.newlyIndexed, 0);
      assert.ok(reconnectScan.elapsedMs < 2000, `Fast reconnect took ${reconnectScan.elapsedMs}ms (>= 2000ms)`);

      ntfsSummary = {
        totalScanned: scanNtfs.totalScanned,
        badMagicDecoded: badMagicCount,
        undatedProper: undatedStats.properly_undated,
        fastReconnectMs: reconnectScan.elapsedMs,
      };
    }

    // --- Criterion 3b: Move reconciliation via partial_hash_xxh3 + CHECK presence_state ---
    const moveFixtureDir = path.join(tempAppSupport, 'MoveFixture');
    fs.mkdirSync(moveFixtureDir, { recursive: true });
    const sampleFiles = fs
      .readdirSync(iphoneDir)
      .filter((f) => /\.(heic|jpg)$/i.test(f) && !f.startsWith('._'))
      .slice(0, 5);
    for (const f of sampleFiles) {
      fs.copyFileSync(path.join(iphoneDir, f), path.join(moveFixtureDir, f));
    }
    const regMove = await registerWatchRoot(libraryDb, bridge, moveFixtureDir);
    const firstMoveScan = await scanWatchRoot(libraryDb, bridge, regMove.rootId);
    assert.equal(firstMoveScan.newlyIndexed, 5);

    const beforeIds = libraryDb
      .prepare('SELECT filename, media_id FROM media_items WHERE root_id = ? ORDER BY filename')
      .all(regMove.rootId) as Array<{ filename: string; media_id: string }>;

    const movedSubdir = path.join(moveFixtureDir, 'Subfolder');
    fs.mkdirSync(movedSubdir, { recursive: true });
    for (const f of sampleFiles) {
      fs.renameSync(path.join(moveFixtureDir, f), path.join(movedSubdir, f));
    }

    const secondMoveScan = await scanWatchRoot(libraryDb, bridge, regMove.rootId);
    assert.equal(secondMoveScan.movedMatched, 5, `Expected 5 moved matches, got ${secondMoveScan.movedMatched}`);
    assert.equal(secondMoveScan.newlyIndexed, 0);

    const afterIds = libraryDb
      .prepare('SELECT filename, media_id FROM media_items WHERE root_id = ? ORDER BY filename')
      .all(regMove.rootId) as Array<{ filename: string; media_id: string }>;
    assert.deepEqual(afterIds, beforeIds, 'media_id must be preserved across file moves via partial_hash_xxh3');

    assert.throws(() => {
      libraryDb.prepare("UPDATE media_items SET presence_state = 'invalid' WHERE root_id = ?").run(regMove.rootId);
    }, /CHECK constraint failed/i);

    console.log(
      JSON.stringify({
        phase1Check: 'PASS',
        iphone: {
          totalScanned: scanIphone.totalScanned,
          dngCount,
          threeGpCount,
          tsCoveragePct: Number((tsPct * 100).toFixed(1)),
          camGpsCoveragePct: Number((camGpsPct * 100).toFixed(1)),
          exifPopulated: iphoneStats.has_exif,
        },
        ntfs: ntfsSummary,
        movePreservedIds: 5,
      })
    );
  } finally {
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempAppSupport, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

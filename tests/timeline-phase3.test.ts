import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { runPairingPass } from '../src/main/indexer/pairing';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { getMediaDetail, getTimelineBuckets, getTimelineRange } from '../src/main/ipc/timeline-ipc';
import {
  applyHeightDeltaScrollAdjustment,
  estimateBucketHeight,
  packDayGroups,
  packJustifiedRows,
} from '../src/renderer/features/timeline/justified-layout';
import type { TimelineItemDescriptor } from '../src/shared/platform-bridge';

function testJustifiedLayout(): void {
  const sampleAspects = [0.75, 1.33, 4.5, 1.0, 0.56, 1.77, 0.25, 1.5, 1.33, 0.75, 2.1, 1.0];
  const items: TimelineItemDescriptor[] = Array.from({ length: 60 }, (_, idx) => ({
    id: `m-${idx}`,
    ts: Date.UTC(2025, 1, 10 - (idx % 3), 12, idx % 60),
    tzOffsetSec: 19800,
    ar: sampleAspects[idx % sampleAspects.length],
    mediaType: 'photo',
    stackId: null,
    stackCount: 1,
    liveCompanionId: null,
    isFav: false,
    isOffline: false,
    durationMs: null,
    thumbUrl: `http://127.0.0.1:9999/media/m-${idx}?tier=grid&token=test`,
  }));

  for (const width of [380, 960, 1440, 1920]) {
    const packed = packJustifiedRows(items, width, 200, 4);
    assert.ok(packed.rows.length > 0);
    for (const row of packed.rows) {
      assert.ok(row.height >= 72, `Row height too small: ${row.height}`);
      for (const box of row.boxes) {
        assert.ok(box.x >= 0, 'Negative x');
        assert.ok(box.x + box.width <= width, `Overflow at width=${width}: ${box.x + box.width}`);
        assert.equal(box.height, row.height);
      }
    }
    const grouped = packDayGroups(items, width, 200, 4);
    assert.equal(grouped.groups.length, 3);
  }

  // Height-delta scroll anchoring never jumps negative
  assert.equal(applyHeightDeltaScrollAdjustment(500, 700, 400, 900), 500);
  assert.equal(applyHeightDeltaScrollAdjustment(500, 100, 400, 620), 720);
  assert.equal(applyHeightDeltaScrollAdjustment(50, 10, 800, 120), 0);
  assert.ok(estimateBucketHeight(100, 960, 200) > 0);
}

function test50kBenchmark(tempDir: string): { bucketsMs: number; rangeMs: number; totalBuckets: number } {
  const benchDir = path.join(tempDir, 'bench50k');
  const dbs = openDatabases(benchDir);
  try {
    const { libraryDb } = dbs;
    const now = Date.now();
    libraryDb
      .prepare('INSERT INTO volumes (volume_id, display_name, fs_type, is_online, last_seen_at) VALUES (?, ?, ?, 1, ?)')
      .run('vol-bench', 'BenchDrive', 'apfs', now);
    libraryDb
      .prepare('INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES (?, ?, ?, ?)')
      .run('root-bench', 'vol-bench', 'Bench', 'Bench');

    const ins = libraryDb.prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
        capture_ts_utc, tz_offset_sec, date_source, date_confidence, indexed_at
      ) VALUES (?, 'vol-bench', 'root-bench', ?, ?, '.jpg', 'image/jpeg', 'photo', 100000, 1, 'hash', 4000, 3000, 1.333, ?, 19800, 'exif_dto', 1.0, ?)`
    );

    const tx = libraryDb.transaction(() => {
      const baseTs = Date.UTC(2025, 0, 1, 10, 0, 0);
      for (let i = 0; i < 50000; i++) {
        const ts = i < 49800 ? baseTs - i * 3_200_000 : null;
        ins.run(`b-${i}`, `p/${i}.jpg`, `IMG_${i}.JPG`, ts, now);
      }
    });
    tx();

    const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/media/${id}?tier=${tier}` };
    const t0 = performance.now();
    const buckets = getTimelineBuckets(libraryDb, 'library');
    const t1 = performance.now();
    const range = getTimelineRange(libraryDb, stubServer, 25000, 250, 'library');
    const t2 = performance.now();

    assert.ok(buckets.length >= 40, `Expected >=40 buckets, got ${buckets.length}`);
    assert.equal(buckets[buckets.length - 1].bucketKey, 'undated');
    assert.equal(range.length, 250);
    assert.ok(t1 - t0 < 25, `getTimelineBuckets exceeded 25ms: ${(t1 - t0).toFixed(2)}ms`);
    assert.ok(t2 - t1 < 25, `getTimelineRange exceeded 25ms: ${(t2 - t1).toFixed(2)}ms`);

    return {
      bucketsMs: Number((t1 - t0).toFixed(2)),
      rangeMs: Number((t2 - t1).toFixed(2)),
      totalBuckets: buckets.length,
    };
  } finally {
    dbs.close();
  }
}

async function testElectronE2e(tempDir: string): Promise<Record<string, unknown>> {
  const e2eDataDir = path.join(tempDir, 'e2eAppSupport');
  const fixtureDir = path.join(tempDir, 'E2EFixture');
  fs.mkdirSync(fixtureDir, { recursive: true });

  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const sampleNames = ['IMG_2484.HEIC', 'IMG_E2484.HEIC', 'IMG_2378.JPG', 'IMG_2378.DNG'];
  for (const name of sampleNames) {
    fs.copyFileSync(path.join(iphoneDir, name), path.join(fixtureDir, name));
  }

  // Also stage a genuine Live Photo from NTFS collection if available
  const ntfsDir = '/Volumes/Photos/Google Photos Organized';
  const liveDir = path.join(ntfsDir, 'Photos/2025/2025-10 (Oct)/2025-10-27 to 2025-10-28 - Nainital & Ranikhet Trip');
  const liveHeic = path.join(liveDir, 'FullSizeRender(1).heic');
  const liveMp4 = path.join(liveDir, 'FullSizeRender(1).MP4');
  const offlineImg = path.join(ntfsDir, 'Photos/2025/2025-02 (Feb)/2025-02-10 - Jodhpur Gathering/IMG_0004.HEIC');

  if (fs.existsSync(liveHeic) && fs.existsSync(liveMp4)) {
    fs.copyFileSync(liveHeic, path.join(fixtureDir, 'FullSizeRender(1).heic'));
    fs.copyFileSync(liveMp4, path.join(fixtureDir, 'FullSizeRender(1).MP4'));
  }

  const offlineStageDir = path.join(tempDir, 'OfflineStage');
  fs.mkdirSync(offlineStageDir, { recursive: true });
  if (fs.existsSync(offlineImg)) {
    fs.copyFileSync(offlineImg, path.join(offlineStageDir, 'IMG_0004.HEIC'));
  } else {
    fs.copyFileSync(path.join(iphoneDir, 'IMG_2378.JPG'), path.join(offlineStageDir, 'OFF_SAMPLE.JPG'));
  }

  const dbs = openDatabases(e2eDataDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, e2eDataDir);

  let ntfsOfflineMediaId: string | null = null;
  try {
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, fixtureDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
    runPairingPass(dbs.libraryDb, reg.rootId);

    const visibleItems = dbs.libraryDb
      .prepare('SELECT media_id FROM media_items WHERE root_id = ? AND is_hidden_companion = 0')
      .all(reg.rootId) as Array<{ media_id: string }>;
    for (const row of visibleItems) {
      await thumbCache.ensureThumbnail(row.media_id, 'grid');
      await thumbCache.ensureThumbnail(row.media_id, 'preview');
    }

    // Index a real item in offlineStageDir, cache its thumbs, then detach its volume UUID to simulate a disconnected USB drive
    const regStage = await registerWatchRoot(dbs.libraryDb, bridge, offlineStageDir);
    await scanWatchRoot(dbs.libraryDb, bridge, regStage.rootId);
    const offRow = dbs.libraryDb
      .prepare('SELECT media_id FROM media_items WHERE root_id = ? LIMIT 1')
      .get(regStage.rootId) as { media_id: string };
    ntfsOfflineMediaId = offRow.media_id;
    await thumbCache.ensureThumbnail(ntfsOfflineMediaId, 'grid');
    await thumbCache.ensureThumbnail(ntfsOfflineMediaId, 'preview');

    const detachedVolId = '00000000-0000-4000-8000-OFFLINE00001';
    dbs.libraryDb
      .prepare("INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, is_online, last_seen_at) VALUES (?, 'DetachedUSB', 'ntfs', 1, 1, 0, ?)")
      .run(detachedVolId, Date.now());
    dbs.libraryDb.prepare('UPDATE watch_roots SET volume_id = ? WHERE root_id = ?').run(detachedVolId, regStage.rootId);
    dbs.libraryDb
      .prepare("UPDATE media_items SET volume_id = ?, presence_state = 'drive_offline' WHERE root_id = ?")
      .run(detachedVolId, regStage.rootId);
    markVolumeOffline(dbs.libraryDb, detachedVolId);

    const detailCheck = getMediaDetail(dbs.libraryDb, { getMediaUrl: (id, t = 'grid') => `http://127.0.0.1:1/${id}?tier=${t}` }, visibleItems[0].media_id);
    assert.ok(detailCheck);
  } finally {
    await bridge.dispose();
    dbs.close();
  }

  const electronBin = path.resolve(process.cwd(), 'node_modules/.bin/electron');
  const rawOut = execFileSync(electronBin, ['.'], {
    env: {
      ...process.env,
      GPHOTOS_DATA_DIR: e2eDataDir,
      GPHOTOS_E2E_PHASE3: '1',
      ELECTRON_RUN_AS_NODE: undefined,
    },
    encoding: 'utf8',
    timeout: 30000,
  });

  const passLine = rawOut
    .split('\n')
    .find((line) => line.includes('"phase3E2e":"PASS"'));
  assert.ok(passLine, `Expected phase3E2e PASS line in output:\n${rawOut}`);
  return JSON.parse(passLine) as Record<string, unknown>;
}

async function main(): Promise<void> {
  testJustifiedLayout();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase3-'));
  try {
    const bench = test50kBenchmark(tempDir);
    const e2e = await testElectronE2e(tempDir);
    console.log(JSON.stringify({ phase3Check: 'PASS', layoutUnit: 'PASS', bench50k: bench, e2e }));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

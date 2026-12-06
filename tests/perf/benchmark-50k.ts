import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { openDatabases } from '../../src/main/db/database';
import { rebuildFtsRow } from '../../src/main/db/fts-sync';
import { computeS2Levels } from '../../src/main/geo/s2-geometry';

const execFileAsync = promisify(execFile);

async function seed50kDatabase(tempDir: string): Promise<void> {
  const dbs = openDatabases(tempDir);
  const now = Date.now();
  const volId = 'vol-bench-50k';
  const rootId = 'root-bench-50k';

  dbs.libraryDb
    .prepare(
      `INSERT INTO volumes (volume_id, display_name, fs_type, last_mount_path, is_online, last_seen_at)
       VALUES (?, 'Bench50k', 'apfs', ?, 1, ?)`
    )
    .run(volId, tempDir, now);
  dbs.libraryDb
    .prepare(
      `INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label)
       VALUES (?, ?, '.', 'BenchRoot')`
    )
    .run(rootId, volId);

  const insMedia = dbs.libraryDb.prepare(
    `INSERT INTO media_items (
       media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime, media_type,
       size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio, capture_ts_utc,
       tz_offset_sec, date_source, date_confidence, gps_lat, gps_lon, geo_source,
       s2_l4, s2_l8, s2_l12, s2_l15, place_city, place_country, presence_state, indexed_at
     ) VALUES (?, ?, ?, ?, ?, '.jpg', 'image/jpeg', 'photo', 204800, 1700000000000000, '0011223344556677',
               4000, 3000, 1.3333, ?, 19800, 'exif', 1.0, ?, ?, 'exif', ?, ?, ?, ?, ?, 'India', 'online', ?)`
  );
  const insRtree = dbs.libraryDb.prepare(
    'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
  );

  const cities = [
    { name: 'Jodhpur', lat: 26.2389, lon: 73.0243 },
    { name: 'Jaipur', lat: 26.9124, lon: 75.7873 },
    { name: 'Mumbai', lat: 19.076, lon: 72.8777 },
    { name: 'Delhi', lat: 28.6139, lon: 77.209 },
  ];

  const baseTs = Date.UTC(2020, 0, 1);
  const tx = dbs.libraryDb.transaction(() => {
    for (let i = 0; i < 50_000; i++) {
      const c = cities[i % cities.length];
      const lat = c.lat + ((i % 97) - 48) * 0.002;
      const lon = c.lon + (((i * 7) % 97) - 48) * 0.002;
      const s2 = computeS2Levels(lat, lon);
      const id = `bench-${i.toString().padStart(5, '0')}`;
      const info = insMedia.run(
        id,
        volId,
        rootId,
        `IMG_${i}.JPG`,
        `IMG_${i}.JPG`,
        baseTs + i * 3_600_000,
        lat,
        lon,
        s2.s2L4,
        s2.s2L8,
        s2.s2L12,
        s2.s2L15,
        c.name,
        now
      );
      insRtree.run(info.lastInsertRowid, lat, lat, lon, lon);
    }
  });
  tx();
  // Spot-index first 50 rows into FTS5 for search readiness
  for (let i = 0; i < 50; i++) {
    rebuildFtsRow(dbs.libraryDb, `bench-${i.toString().padStart(5, '0')}`);
  }
  dbs.close();
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-bench50k-'));
  try {
    await seed50kDatabase(tempDir);

    const electronBin = path.resolve(process.cwd(), 'node_modules/.bin/electron');
    const appMain = path.resolve(process.cwd(), 'dist-electron/main/index.js');
    const env: NodeJS.ProcessEnv = { ...process.env, GPHOTOS_DATA_DIR: tempDir, GPHOTOS_BENCH_50K: '1' };
    delete env.ELECTRON_RUN_AS_NODE;

    const { stdout } = await execFileAsync(electronBin, [appMain], { env, timeout: 60_000 });
    const line = stdout
      .trim()
      .split('\n')
      .reverse()
      .find((l) => l.includes('bench50kE2e'));
    assert.ok(line, `Expected bench50kE2e output line, got:\n${stdout}`);

    const parsed = JSON.parse(line) as {
      bench50kE2e: string;
      afterWinMs?: number;
      didFinishLoadMs?: number;
      coldReadyMs: number;
      tileFound?: boolean;
      tileWaitMs?: number;
      bucketsCount: number;
      rangeCount: number;
      clusterCount: number;
      timelineQueryMs: number;
      mapClusterMs: number;
      rssMb: number;
      peakRssMb: number;
    };

    console.log(JSON.stringify(parsed));
    assert.equal(parsed.bench50kE2e, 'PASS');
    assert.ok(parsed.coldReadyMs < 1500, `Expected coldReadyMs < 1500ms, got ${parsed.coldReadyMs}ms`);
    assert.ok(parsed.timelineQueryMs < 25, `Expected timelineQueryMs < 25ms, got ${parsed.timelineQueryMs}ms`);
    assert.ok(parsed.mapClusterMs < 15, `Expected mapClusterMs < 15ms, got ${parsed.mapClusterMs}ms`);
    assert.ok(parsed.rssMb < 650, `Expected rssMb < 650MB, got ${parsed.rssMb}MB`);
    assert.ok(parsed.peakRssMb < 750, `Expected peakRssMb < 750MB, got ${parsed.peakRssMb}MB`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

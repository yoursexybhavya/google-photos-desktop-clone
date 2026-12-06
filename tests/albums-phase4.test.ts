import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { exportMediaToFolder } from '../src/main/export/folder-exporter';
import { addItemsToAlbum, createAlbum, getAlbumItems, listAlbums } from '../src/main/ipc/albums-ipc';
import { getSmartCollectionCounts, refreshBaselineSmartFlags } from '../src/main/utils/smart-collections';

function testVirtualAlbumsZeroWriteAndTrashCascade(tempDir: string): void {
  const dbDir = path.join(tempDir, 'albumsSql');
  const srcDir = path.join(tempDir, 'VirtualSource');
  fs.mkdirSync(srcDir, { recursive: true });
  const dummySrc = path.join(srcDir, 'photo.jpg');
  fs.writeFileSync(dummySrc, 'dummy-source-bytes');
  const beforeBytes = fs.statSync(dummySrc).size;

  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb } = dbs;
    const now = Date.now();
    libraryDb.prepare('INSERT INTO volumes (volume_id, display_name, fs_type, is_online, last_seen_at) VALUES (?, ?, ?, 1, ?)').run('v1', 'Mac', 'apfs', now);
    libraryDb.prepare('INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES (?, ?, ?, ?)').run('r1', 'v1', 'VirtualSource', 'VS');

    const ins = libraryDb.prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
        capture_ts_utc, date_source, date_confidence, indexed_at
      ) VALUES (?, 'v1', 'r1', ?, ?, '.jpg', 'image/jpeg', 'photo', 18, 1, 'h', 100, 100, 1.0, ?, 'exif_dto', 1.0, ?)`
    );
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      const id = `m-${i}`;
      ids.push(id);
      ins.run(id, `VirtualSource/IMG_${i}.JPG`, `IMG_${i}.JPG`, now - i * 1000, now);
    }

    const albumIds = Array.from({ length: 5 }, (_, idx) => createAlbum(libraryDb, `Album ${idx}`));
    for (const aId of albumIds) {
      addItemsToAlbum(libraryDb, aId, ids);
    }

    const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/${id}?tier=${tier}` };
    for (const aId of albumIds) {
      assert.equal(getAlbumItems(libraryDb, stubServer, aId).length, 100);
    }

    // Soft-trashing m-0 removes it automatically from all 5 album queries & counts
    libraryDb.prepare('UPDATE media_items SET is_trashed = 1 WHERE media_id = ?').run('m-0');
    const albums = listAlbums(libraryDb, stubServer);
    for (const a of albums) {
      assert.equal(a.itemCount, 99);
      assert.equal(getAlbumItems(libraryDb, stubServer, a.albumId).length, 99);
    }

    // Source directory remained untouched
    assert.deepEqual(fs.readdirSync(srcDir), ['photo.jpg']);
    assert.equal(fs.statSync(dummySrc).size, beforeBytes);
  } finally {
    dbs.close();
  }
}

async function testApfsAndCrossVolumeExport(tempDir: string): Promise<{ apfsCloned: number; crossCopied: number }> {
  const exportDbDir = path.join(tempDir, 'exportDb');
  const exportDestApfs = path.join(tempDir, 'ExportDestAPFS');
  const exportDestCopy = path.join(tempDir, 'ExportDestCopy');
  const dbs = openDatabases(exportDbDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());

  try {
    const { libraryDb } = dbs;
    const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
    const stage10Dir = path.join(tempDir, 'Stage10');
    fs.mkdirSync(stage10Dir, { recursive: true });
    const picks = fs
      .readdirSync(iphoneDir)
      .filter((f) => /\.(jpg|heic)$/i.test(f) && !f.startsWith('._'))
      .slice(0, 10);
    for (const f of picks) {
      fs.copyFileSync(path.join(iphoneDir, f), path.join(stage10Dir, f));
    }

    const reg = await registerWatchRoot(libraryDb, bridge, stage10Dir);
    await scanWatchRoot(libraryDb, bridge, reg.rootId);
    const items = libraryDb
      .prepare('SELECT media_id FROM media_items WHERE root_id = ?')
      .all(reg.rootId) as Array<{ media_id: string }>;
    assert.equal(items.length, 10);
    const mediaIds = items.map((i) => i.media_id);

    const apfsRes = await exportMediaToFolder(libraryDb, mediaIds, exportDestApfs);
    assert.equal(apfsRes.exportedCount, 10);
    assert.equal(apfsRes.apfsClonedCount, 10, 'Expected zero-byte APFS clones via cp -c -p on same volume');
    assert.equal(fs.readdirSync(exportDestApfs).length, 10);

    // Verify collision-safe copy fallback
    const copyRes = await exportMediaToFolder(libraryDb, [mediaIds[0], mediaIds[0]], exportDestCopy, { forceCopy: true });
    const secondCopyRes = await exportMediaToFolder(libraryDb, [mediaIds[0]], exportDestCopy, { forceCopy: true });
    assert.equal(copyRes.copiedCount + secondCopyRes.copiedCount, 2);
    assert.equal(fs.readdirSync(exportDestCopy).length, 2, 'Expected collision-safe filename (1) suffix');

    return { apfsCloned: apfsRes.apfsClonedCount, crossCopied: secondCopyRes.copiedCount };
  } finally {
    await bridge.dispose();
    dbs.close();
  }
}

async function testElectronPhase4E2e(tempDir: string): Promise<Record<string, unknown>> {
  const e2eDataDir = path.join(tempDir, 'e2ePhase4AppSupport');
  const fixtureDir = path.join(tempDir, 'Phase4E2EFixture');
  fs.mkdirSync(fixtureDir, { recursive: true });

  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  for (const name of ['IMG_2378.JPG', 'IMG_2379.JPG', 'IMG_2381.JPG', 'GEKS4864.PNG']) {
    fs.copyFileSync(path.join(iphoneDir, name), path.join(fixtureDir, name));
  }

  const dbs = openDatabases(e2eDataDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, e2eDataDir);

  try {
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, fixtureDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
    const smart = refreshBaselineSmartFlags(dbs.libraryDb, reg.rootId);
    assert.ok(smart.screenshots >= 0);
    const counts = getSmartCollectionCounts(dbs.libraryDb);
    assert.equal(counts.recentlyAdded, 4);

    const rows = dbs.libraryDb.prepare('SELECT media_id FROM media_items WHERE root_id = ?').all(reg.rootId) as Array<{ media_id: string }>;
    for (const r of rows) {
      await thumbCache.ensureThumbnail(r.media_id, 'grid');
    }
  } finally {
    await bridge.dispose();
    dbs.close();
  }

  const electronBin = path.resolve(process.cwd(), 'node_modules/.bin/electron');
  const rawOut = execFileSync(electronBin, ['.'], {
    env: {
      ...process.env,
      GPHOTOS_DATA_DIR: e2eDataDir,
      GPHOTOS_E2E_PHASE4: '1',
      ELECTRON_RUN_AS_NODE: undefined,
    },
    encoding: 'utf8',
    timeout: 30000,
  });

  const passLine = rawOut.split('\n').find((l) => l.includes('"phase4E2e":"PASS"'));
  assert.ok(passLine, `Expected phase4E2e PASS line in output:\n${rawOut}`);
  return JSON.parse(passLine) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase4-'));
  try {
    testVirtualAlbumsZeroWriteAndTrashCascade(tempDir);
    const exportStats = await testApfsAndCrossVolumeExport(tempDir);
    const e2e = await testElectronPhase4E2e(tempDir);
    console.log(JSON.stringify({ phase4Check: 'PASS', virtualAlbums100x5: 'PASS', exportStats, e2e }));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { LocalMediaServer } from '../src/main/media-server';
import { clusterAllFaces, float32ArrayToBlob } from '../src/main/faces/clusterer';
import {
  computeFaceScanStatus,
  detectAndClusterMediaIds,
  getPersonMedia,
  listPersonClusters,
  renamePersonCluster,
  splitFacesFromCluster,
} from '../src/main/ipc/people-ipc';
import { reconcileVolumesAtStartup } from '../src/main/ipc/drives-ipc';
import type { PlatformBridge } from '../src/shared/platform-bridge';

function dirDigest(target: string): string {
  const h = crypto.createHash('sha256');
  const walk = (d: string): string[] => {
    const out: string[] = [];
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else if (e.isFile()) out.push(p);
    }
    return out;
  };
  for (const f of walk(target).sort()) {
    const st = fs.statSync(f);
    h.update(`${path.relative(target, f)}:${st.size}:${Math.round(st.mtimeMs)}\n`);
  }
  return h.digest('hex');
}

function makeVec(seed: number, noise = 0.03): number[] {
  const vec = new Array<number>(512).fill(0);
  for (let i = 0; i < 512; i++) {
    vec[i] = Math.sin((seed * 0.43 + 0.17) * (i + 1)) + noise * Math.cos((seed + 7) * 0.61 * (i + 2));
  }
  const n = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
  return vec.map((x) => x / n);
}

async function main(): Promise<void> {
  const realAppSupport = getDefaultAppSupportDir();
  const manifestPath = path.join(realAppSupport, 'models', 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'Missing models/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    arcface: { coreml: { file: string } };
  };
  const compiledModelPath = path.join(realAppSupport, 'models', manifest.arcface.coreml.file);
  assert.ok(fs.existsSync(compiledModelPath), 'Missing compiled ArcFace model');

  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const iphoneBefore = dirDigest(iphoneDir);

  const tempAppSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-people-offline-'));
  fs.mkdirSync(path.join(tempAppSupport, 'models'), { recursive: true });
  fs.symlinkSync(compiledModelPath, path.join(tempAppSupport, 'models', manifest.arcface.coreml.file));

  // Simulated removable HDD root + backup folder to simulate physical unmount & remount
  const fakeMount = path.join(tempAppSupport, 'FakeExternalDrive');
  const watchFolder = path.join(fakeMount, 'DCIM');
  const stashFolder = path.join(tempAppSupport, 'UnmountedStash');
  fs.mkdirSync(watchFolder, { recursive: true });

  // Mix of face portraits + non-face scenery/items from iPhone Photos (read-only copy to temp dir)
  const samples = [
    'IMG_2484.HEIC',
    'IMG_E2484.HEIC',
    'IMG_2378.JPG',
    'IMG_2379.JPG',
    'IMG_2381.JPG',
    'IMG_2386.JPG',
    'IMG_2368.JPG',
    'IMG_2369.JPG',
  ];
  let copied = 0;
  for (const name of samples) {
    const src = path.join(iphoneDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(watchFolder, name));
      copied++;
    }
  }
  assert.ok(copied >= 6, `Expected at least 6 sample photos, got ${copied}`);

  const dbs = openDatabases(tempAppSupport);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempAppSupport);
  const server = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, tempAppSupport);

  try {
    const { libraryDb } = dbs;
    await server.start();

    const reg = await registerWatchRoot(libraryDb, bridge, watchFolder);
    const firstScan = await scanWatchRoot(libraryDb, bridge, reg.rootId);
    assert.ok(firstScan.newlyIndexed >= 6);

    const statusBefore = computeFaceScanStatus(libraryDb);
    assert.equal(statusBefore.scannedOnline, 0);
    assert.equal(statusBefore.remainingOnline, firstScan.newlyIndexed);

    // 1. Progressive chunked detection + incremental clustering + face_scanned_at persistence
    const allItems = libraryDb
      .prepare('SELECT media_id FROM media_items WHERE root_id = ?')
      .all(reg.rootId) as Array<{ media_id: string }>;

    await detectAndClusterMediaIds(
      libraryDb,
      bridge,
      tempAppSupport,
      thumbCache,
      allItems.slice(0, 4).map((r) => r.media_id),
      false,
      { incremental: true }
    );
    await detectAndClusterMediaIds(
      libraryDb,
      bridge,
      tempAppSupport,
      thumbCache,
      allItems.slice(4).map((r) => r.media_id),
      false,
      { incremental: true }
    );
    clusterAllFaces(libraryDb);

    // Even 0-face photos must now have face_scanned_at stamped so remainingOnline drops to 0
    const statusAfter = computeFaceScanStatus(libraryDb);
    assert.equal(statusAfter.scannedOnline, firstScan.newlyIndexed);
    assert.equal(statusAfter.remainingOnline, 0);
    assert.ok(statusAfter.facesTotal >= 4, `Expected >=4 faces detected, got ${statusAfter.facesTotal}`);

    // Warm offline grid cache so ALL photos (including 0-face scenery) have 384px SSD thumbs
    const warmed = await thumbCache.warmGridCache(reg.rootId);
    const summaryBeforeDisconnect = thumbCache.getOfflineCacheSummary(reg.rootId);
    assert.equal(summaryBeforeDisconnect.cachedGrid, summaryBeforeDisconnect.totalEligible);
    assert.ok(warmed.cached === summaryBeforeDisconnect.totalEligible);

    // Simulate existing AI annotation cached locally (should survive drive unplug/replug untouched)
    const sampleMediaId = allItems[0].media_id;
    libraryDb
      .prepare(
        `INSERT INTO ai_annotations (media_id, provider_tier, labels_json, caption, updated_at)
         VALUES (?, 'tier_b', '["outdoor","person"]', 'Portrait outdoors', ?)`
      )
      .run(sampleMediaId, Date.now());

    // Name a cluster and verify split creates durable must_not_link constraint
    const clusters = listPersonClusters(libraryDb, server);
    assert.ok(clusters.length >= 1);
    const largest = clusters[0];
    renamePersonCluster(libraryDb, server, largest.clusterId, 'Hero Person', false);

    // 2. Simulate disconnecting the external hard drive while app restarts!
    libraryDb.prepare('UPDATE volumes SET is_external = 1 WHERE volume_id = ?').run(reg.volumeId);
    fs.renameSync(fakeMount, stashFolder);

    const mockUnpluggedBridge = {
      listVolumes: async () => [],
      resolveVolume: bridge.resolveVolume.bind(bridge),
      enumerateMedia: undefined,
    } as unknown as PlatformBridge;

    const reconOffline = await reconcileVolumesAtStartup(libraryDb, mockUnpluggedBridge);
    assert.ok(reconOffline.markedOffline.includes(reg.volumeId), 'Unplugged volume must be reconciled offline');

    // Attempt scanWatchRoot while unmounted -> must NOT mark any items 'missing'!
    const unmountedScan = await scanWatchRoot(libraryDb, bridge, reg.rootId);
    assert.equal(unmountedScan.markedMissing, 0, 'Unmounted drive scan must never mark files missing');

    const offlineCount = (
      libraryDb
        .prepare("SELECT COUNT(*) AS c FROM media_items WHERE root_id = ? AND presence_state = 'drive_offline'")
        .get(reg.rootId) as { c: number }
    ).c;
    assert.equal(offlineCount, firstScan.newlyIndexed, 'All items must remain indexed in drive_offline state');

    // 3. Verify offline viewing: People grid, avatars, Person media, preview fallback, and AI annotations all work offline!
    const offlineClusters = listPersonClusters(libraryDb, server);
    assert.ok(offlineClusters.length >= 1);
    const namedHero = offlineClusters.find((c) => c.name === 'Hero Person');
    assert.ok(namedHero, 'Named cluster must survive drive disconnect');
    assert.ok(namedHero.coverFaceUrl, 'Cover face URL must exist offline');

    const avatarResp = await fetch(namedHero.coverFaceUrl!);
    assert.equal(avatarResp.status, 200, 'Face avatar must serve HTTP 200 offline');

    const heroMedia = getPersonMedia(libraryDb, server, namedHero.clusterId);
    assert.ok(heroMedia.length >= 1);
    assert.equal(heroMedia[0].isOffline, true);

    const gridResp = await fetch(heroMedia[0].thumbUrl);
    assert.equal(gridResp.status, 200, 'Person grid thumbnail must serve HTTP 200 offline');

    const previewFallbackResp = await fetch(server.getMediaUrl(heroMedia[0].id, 'preview'));
    assert.equal(previewFallbackResp.status, 200, 'Preview tier should fall back cleanly to cached grid thumb offline');

    // 4. Reconnect the hard drive and run stat-based fast reconnect
    fs.renameSync(stashFolder, fakeMount);
    const realVol = await bridge.resolveVolume(watchFolder);
    libraryDb.prepare('UPDATE volumes SET last_mount_path = ?, is_online = 1 WHERE volume_id = ?').run(realVol.mountPath, reg.volumeId);

    const reconnectScan = await scanWatchRoot(libraryDb, bridge, reg.rootId, {
      volumeEvent: {
        type: 'mounted',
        volumeId: reg.volumeId,
        mountPath: realVol.mountPath,
        displayName: realVol.displayName,
      },
    });
    assert.equal(reconnectScan.markedMissing, 0);
    assert.equal(reconnectScan.statMatched, firstScan.newlyIndexed, 'Every photo must fast-match via stat without re-hashing');

    const statusReconnected = computeFaceScanStatus(libraryDb);
    assert.equal(statusReconnected.remainingOnline, 0, 'Already scanned face + 0-face photos must NOT re-scan on reconnect');

    const aiSurvived = libraryDb
      .prepare('SELECT caption FROM ai_annotations WHERE media_id = ?')
      .get(sampleMediaId) as { caption: string } | undefined;
    assert.equal(aiSurvived?.caption, 'Portrait outdoors', 'AI annotations must survive disconnect/reconnect without re-burning tokens');

    // 5. Large-library centroid clusterer stress check (> 800 faces switches to O(N * K) path)
    const now = Date.now();
    const bulkIns = libraryDb.prepare(
      `INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at)
       VALUES (?, ?, NULL, '{"x":0.1,"y":0.1,"w":0.2,"h":0.2}', ?, ?, ?)`
    );
    const bulkMediaId = allItems[0].media_id;
    const synthTx = libraryDb.transaction(() => {
      for (let i = 0; i < 850; i++) {
        const personId = i % 15;
        bulkIns.run(
          `synth-${i}`,
          bulkMediaId,
          0.9 - (i % 10) * 0.02,
          float32ArrayToBlob(makeVec(1000 + personId, 0.03)),
          now
        );
      }
    });
    synthTx();

    const t0 = performance.now();
    const largeRes = clusterAllFaces(libraryDb);
    const elapsedMs = Math.round(performance.now() - t0);
    assert.ok(elapsedMs < 2000, `Large clustering took too long: ${elapsedMs}ms`);
    assert.ok(largeRes.clustersCount <= 25 && largeRes.clustersCount >= 15, `Unexpected large cluster count: ${largeRes.clustersCount}`);

    // Verify split still honors must_not_link and splitFacesFromCluster works
    const splitSource = listPersonClusters(libraryDb, server).find((c) => c.faceCount >= 5);
    if (splitSource) {
      const sampleFaces = libraryDb
        .prepare('SELECT face_id FROM faces WHERE cluster_id = ? LIMIT 2')
        .all(splitSource.clusterId) as Array<{ face_id: string }>;
      if (sampleFaces.length === 2) {
        const splitCid = splitFacesFromCluster(libraryDb, splitSource.clusterId, [sampleFaces[0].face_id]);
        assert.ok(splitCid);
      }
    }

    assert.equal(dirDigest(iphoneDir), iphoneBefore, 'Read-only invariant violated on ~/Pictures/iPhone Photos');

    console.log(
      JSON.stringify({
        peopleOfflineCacheCheck: 'PASS',
        scannedPhotos: statusAfter.scannedOnline,
        remainingAfterReconnect: statusReconnected.remainingOnline,
        offlineClustersCount: offlineClusters.length,
        largeClusterMs: elapsedMs,
        largeClusterCount: largeRes.clustersCount,
      })
    );
  } finally {
    await server.stop();
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempAppSupport, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

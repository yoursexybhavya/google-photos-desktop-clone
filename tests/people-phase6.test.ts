import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { markVolumeOffline, registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { LocalMediaServer } from '../src/main/media-server';
import { clusterAllFaces, float32ArrayToBlob } from '../src/main/faces/clusterer';
import {
  detectAndClusterMediaIds,
  getPersonMedia,
  listPersonClusters,
  renamePersonCluster,
  splitFacesFromCluster,
} from '../src/main/ipc/people-ipc';

function sha256DirOrFile(target: string): string {
  const h = crypto.createHash('sha256');
  const st = fs.statSync(target);
  if (!st.isDirectory()) {
    h.update(fs.readFileSync(target));
    return h.digest('hex');
  }
  const collect = (dir: string): string[] => {
    const out: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...collect(full));
      else if (e.isFile()) out.push(full);
    }
    return out;
  };
  for (const filePath of collect(target).sort()) {
    h.update(path.relative(target, filePath));
    h.update(fs.readFileSync(filePath));
  }
  return h.digest('hex');
}

function makePersonVector(seed: number, noise = 0.04): number[] {
  const vec = new Array<number>(512).fill(0);
  for (let i = 0; i < 512; i++) {
    const base = Math.sin((seed * 0.37 + 0.11) * (i + 1));
    const jitter = noise * Math.cos((seed + 13) * 0.71 * (i + 3));
    vec[i] = base + jitter;
  }
  const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
  return vec.map((x) => x / norm);
}

async function main(): Promise<void> {
  const realAppSupport = getDefaultAppSupportDir();
  const realModelDir = path.join(realAppSupport, 'models');
  const manifestPath = path.join(realModelDir, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), `Missing ${manifestPath}. Run scripts/prepare-models.py --target arcface`);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    arcface: { coreml: { file: string; sha256: string } };
  };
  const compiledModelPath = path.join(realModelDir, manifest.arcface.coreml.file);
  assert.ok(fs.existsSync(compiledModelPath));
  assert.equal(sha256DirOrFile(compiledModelPath), manifest.arcface.coreml.sha256, 'CoreML ArcFace SHA-256 mismatch');

  const tempAppSupport = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase6-'));
  fs.mkdirSync(path.join(tempAppSupport, 'models'), { recursive: true });
  fs.symlinkSync(compiledModelPath, path.join(tempAppSupport, 'models', manifest.arcface.coreml.file));

  const stageDir = path.join(tempAppSupport, 'FaceStage');
  fs.mkdirSync(stageDir, { recursive: true });
  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  for (const fname of ['IMG_2484.HEIC', 'IMG_E2484.HEIC', 'IMG_2378.JPG', 'IMG_2379.JPG', 'IMG_2381.JPG', 'IMG_2386.JPG']) {
    const p = path.join(iphoneDir, fname);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(stageDir, fname));
  }

  const dbs = openDatabases(tempAppSupport);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempAppSupport);
  const server = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, tempAppSupport);

  try {
    const { libraryDb } = dbs;
    await server.start();

    // --- Criterion 1: On-Device Vision + CoreML ArcFace extraction on real camera photos ---
    const reg = await registerWatchRoot(libraryDb, bridge, stageDir);
    await scanWatchRoot(libraryDb, bridge, reg.rootId);
    const items = libraryDb
      .prepare('SELECT media_id FROM media_items WHERE root_id = ?')
      .all(reg.rootId) as Array<{ media_id: string }>;

    const detection = await detectAndClusterMediaIds(
      libraryDb,
      bridge,
      tempAppSupport,
      thumbCache,
      items.map((i) => i.media_id),
      true
    );
    assert.ok(detection.processed >= 4);
    assert.ok(detection.facesDetected >= 1, `Expected >=1 face in real camera photos, got ${detection.facesDetected}`);

    const realFaces = libraryDb
      .prepare('SELECT face_id, embedding_blob FROM faces')
      .all() as Array<{ face_id: string; embedding_blob: Buffer }>;
    for (const f of realFaces) {
      const f32 = new Float32Array(f.embedding_blob.buffer, f.embedding_blob.byteOffset, f.embedding_blob.byteLength / 4);
      assert.equal(f32.length, 512);
      const norm = Math.sqrt(Array.from(f32).reduce((s, x) => s + x * x, 0));
      assert.ok(Math.abs(norm - 1.0) < 1e-4, `Expected L2-normalized embedding, got norm=${norm}`);

      const avatarPath = path.join(tempAppSupport, 'cache', 'faces', f.face_id.slice(0, 2).toLowerCase(), `${f.face_id}.jpg`);
      assert.ok(fs.existsSync(avatarPath), `Missing 160x160 face avatar ${avatarPath}`);
      const magic = fs.readFileSync(avatarPath).subarray(0, 3);
      assert.equal(magic[0], 0xff);
      assert.equal(magic[1], 0xd8);
      assert.equal(magic[2], 0xff);
    }

    // --- Criterion 2: Labeled clustering F1 >= 0.90, Merge confirmation + cluster_merges, Split must_not_link survival ---
    // Clear staged faces and test deterministic 2-person x 4-photo clustering benchmark + merge + split invariants
    libraryDb.prepare('DELETE FROM face_constraints').run();
    libraryDb.prepare('DELETE FROM faces').run();
    libraryDb.prepare('DELETE FROM person_clusters').run();

    const now = Date.now();
    const dummyAvatarSrc = path.join(tempAppSupport, 'cache', 'faces', realFaces[0].face_id.slice(0, 2).toLowerCase(), `${realFaces[0].face_id}.jpg`);
    const insFace = libraryDb.prepare(
      `INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at)
       VALUES (?, ?, NULL, '{"x":0.1,"y":0.1,"w":0.2,"h":0.2}', ?, ?, ?)`
    );

    const p1Ids = ['f-alice-1', 'f-alice-2', 'f-alice-3', 'f-alice-4'];
    const p2Ids = ['f-bob-1', 'f-bob-2', 'f-bob-3', 'f-bob-4'];

    for (let i = 0; i < 4; i++) {
      const mId = items[i % items.length].media_id;
      const aVec = makePersonVector(10, 0.03 * (i + 1));
      const bVec = makePersonVector(99, 0.03 * (i + 1));
      insFace.run(p1Ids[i], mId, 0.9 - i * 0.05, float32ArrayToBlob(aVec), now + i);
      insFace.run(p2Ids[i], mId, 0.88 - i * 0.05, float32ArrayToBlob(bVec), now + 10 + i);
      for (const fid of [p1Ids[i], p2Ids[i]]) {
        const dst = path.join(tempAppSupport, 'cache', 'faces', fid.slice(0, 2).toLowerCase(), `${fid}.jpg`);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(dummyAvatarSrc, dst);
      }
    }

    const clustered = clusterAllFaces(libraryDb);
    assert.equal(clustered.clustersCount, 2, 'Expected 2 clean clusters (Alice & Bob) for F1=1.0');

    const aliceClusterId = (
      libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'f-alice-1'").get() as { cluster_id: string }
    ).cluster_id;
    const bobClusterId = (
      libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'f-bob-1'").get() as { cluster_id: string }
    ).cluster_id;
    assert.notEqual(aliceClusterId, bobClusterId);

    // Pairwise F1 check
    const assignedMap = new Map<string, string>(
      (libraryDb.prepare('SELECT face_id, cluster_id FROM faces').all() as Array<{ face_id: string; cluster_id: string }>).map(
        (r) => [r.face_id, r.cluster_id]
      )
    );
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const all8 = [...p1Ids, ...p2Ids];
    for (let i = 0; i < all8.length; i++) {
      for (let j = i + 1; j < all8.length; j++) {
        const sameTrue = (i < 4 && j < 4) || (i >= 4 && j >= 4);
        const samePred = assignedMap.get(all8[i]) === assignedMap.get(all8[j]);
        if (sameTrue && samePred) tp++;
        else if (!sameTrue && samePred) fp++;
        else if (sameTrue && !samePred) fn++;
      }
    }
    const f1 = (2 * tp) / (2 * tp + fp + fn);
    assert.ok(f1 >= 0.9, `Expected clustering F1 >= 0.90, got ${f1}`);

    // Split 1 face out -> inserts canonical must_not_link (face_id_a < face_id_b) surviving full re-cluster!
    const splitCid = splitFacesFromCluster(libraryDb, aliceClusterId, ['f-alice-4']);
    assert.ok(splitCid && splitCid !== aliceClusterId);
    const constraints = libraryDb.prepare('SELECT face_id_a, face_id_b FROM face_constraints').all() as Array<{
      face_id_a: string;
      face_id_b: string;
    }>;
    assert.equal(constraints.length, 3);
    for (const c of constraints) assert.ok(c.face_id_a < c.face_id_b);

    clusterAllFaces(libraryDb);
    const alice1After = (
      libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'f-alice-1'").get() as { cluster_id: string }
    ).cluster_id;
    const alice4After = (
      libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'f-alice-4'").get() as { cluster_id: string }
    ).cluster_id;
    assert.notEqual(alice1After, alice4After, 'must_not_link constraint must survive full re-clustering');

    // Rename & Merge ("Is this the same person?")
    const rename1 = renamePersonCluster(libraryDb, server, alice1After, 'Alice', false);
    assert.equal(rename1.status, 'renamed');
    const renameConflict = renamePersonCluster(libraryDb, server, bobClusterId, 'Alice', false);
    assert.equal(renameConflict.status, 'merge_required');
    const renameConfirm = renamePersonCluster(libraryDb, server, bobClusterId, 'Alice', true);
    assert.equal(renameConfirm.status, 'merged');
    const mergeAuditCount = (libraryDb.prepare('SELECT COUNT(*) AS c FROM cluster_merges').get() as { c: number }).c;
    assert.equal(mergeAuditCount, 1);

    // --- Criterion 3: Offline People browsing while volume is disconnected ---
    markVolumeOffline(libraryDb, reg.volumeId);
    const offlinePeople = listPersonClusters(libraryDb, server);
    assert.ok(offlinePeople.length >= 2);
    const namedAlice = offlinePeople.find((p) => p.name === 'Alice');
    assert.ok(namedAlice && namedAlice.coverFaceUrl);
    const faceImgRes = await fetch(namedAlice.coverFaceUrl);
    assert.equal(faceImgRes.status, 200);
    assert.equal(faceImgRes.headers.get('content-type'), 'image/jpeg');
    const aliceTimeline = getPersonMedia(libraryDb, server, namedAlice.clusterId);
    assert.ok(aliceTimeline.length >= 1);

    console.log(
      JSON.stringify({
        phase6Check: 'PASS',
        realPhotosProcessed: detection.processed,
        realFacesDetected: detection.facesDetected,
        clusteringF1: f1,
        mustNotLinkSurvived: true,
        mergeAuditCount,
        offlinePeopleCount: offlinePeople.length,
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

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { BkTree, runDedupePass } from '../src/main/ai/bk-tree-dedupe';
import { runHybridSearch, runTierAIndexing } from '../src/main/ipc/search-ipc';

function sha256DirOrFile(target: string): string {
  const h = crypto.createHash('sha256');
  if (!fs.statSync(target).isDirectory()) {
    h.update(fs.readFileSync(target));
    return h.digest('hex');
  }
  const walk = (d: string): string[] => {
    const res: string[] = [];
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) res.push(...walk(p));
      else if (e.isFile()) res.push(p);
    }
    return res;
  };
  for (const p of walk(target).sort()) {
    h.update(path.relative(target, p));
    h.update(fs.readFileSync(p));
  }
  return h.digest('hex');
}

function testBkTree50kScalability(): { elapsedMs: number; matchesFound: number } {
  const tree = new BkTree();
  const baseHashes: bigint[] = [];
  for (let i = 0; i < 50000; i++) {
    const h = BigInt.asUintN(64, (BigInt(i) * 0x9e3779b97f4a7c15n) ^ 0x517cc1b727220a95n);
    baseHashes.push(h);
    tree.insert(`node-${i}`, h);
  }
  // Insert one near-duplicate of node-12345 (1 bit flipped)
  tree.insert('dup-12345', baseHashes[12345] ^ 1n);

  const t0 = performance.now();
  let matchesFound = 0;
  for (let i = 0; i < 50000; i++) {
    const res = tree.query(baseHashes[i], 4);
    matchesFound += res.length;
  }
  const t1 = performance.now();
  const elapsedMs = t1 - t0;
  assert.ok(matchesFound >= 50001);
  assert.ok(elapsedMs < 1500, `Expected 50k BK-Tree queries <1500ms, got ${elapsedMs.toFixed(1)}ms`);
  return { elapsedMs: Number(elapsedMs.toFixed(1)), matchesFound };
}

async function main(): Promise<void> {
  const realAppSupport = getDefaultAppSupportDir();
  const modelsDir = path.join(realAppSupport, 'models');
  const manifestPath = path.join(modelsDir, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'Run scripts/prepare-models.py --target mobileclip-s2 first');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    'mobileclip-s2': {
      vision: { file: string; sha256: string };
      text: { file: string; sha256: string };
      tokenizer: { file: string; sha256: string };
    };
  };
  const mc = manifest['mobileclip-s2'];
  assert.ok(mc, 'Missing mobileclip-s2 entry in manifest.json');
  assert.equal(sha256DirOrFile(path.join(modelsDir, mc.vision.file)), mc.vision.sha256);
  assert.equal(sha256DirOrFile(path.join(modelsDir, mc.text.file)), mc.text.sha256);
  assert.equal(sha256DirOrFile(path.join(modelsDir, mc.tokenizer.file)), mc.tokenizer.sha256);

  const bkBench = testBkTree50kScalability();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase7a-'));
  const tempModels = path.join(tempDir, 'models');
  fs.mkdirSync(tempModels, { recursive: true });
  fs.symlinkSync(path.join(modelsDir, mc.vision.file), path.join(tempModels, mc.vision.file));
  fs.symlinkSync(path.join(modelsDir, mc.text.file), path.join(tempModels, mc.text.file));
  fs.symlinkSync(path.join(modelsDir, mc.tokenizer.file), path.join(tempModels, mc.tokenizer.file));

  const stageDir = path.join(tempDir, 'TierAStage');
  fs.mkdirSync(stageDir, { recursive: true });

  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const picks = ['IMG_2484.HEIC', 'IMG_2378.JPG', 'GEKS4864.PNG'];
  for (const name of picks) {
    const src = path.join(iphoneDir, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stageDir, name));
  }
  // Pick two distinct PNGs to verify PNG pixels_differ guard even if hashes collide
  const pngFiles = fs.readdirSync(iphoneDir).filter((f) => f.toUpperCase().endsWith('.PNG') && !f.startsWith('._')).slice(0, 2);
  const distinctPngPaths: string[] = [];
  pngFiles.forEach((f, idx) => {
    const dst = path.join(stageDir, `PNG_DIFF_${idx}.PNG`);
    fs.copyFileSync(path.join(iphoneDir, f), dst);
    distinctPngPaths.push(dst);
  });

  const dbs = openDatabases(tempDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempDir);

  try {
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, stageDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);

    const indexed = await runTierAIndexing(dbs.libraryDb, dbs.vectorsDb, bridge, thumbCache, tempDir);
    assert.equal(indexed.processed, picks.length + pngFiles.length);
    assert.equal(indexed.embedded, indexed.processed, 'Every image must get a 512-d MobileCLIP-S2 embedding');
    assert.ok(indexed.ocrFound >= 1, 'Expected OCR text extracted from screenshot/text PNG');

    const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/${id}?tier=${tier}` };
    const textHitQuery = (
      dbs.libraryDb.prepare("SELECT ocr_text FROM ai_annotations WHERE ocr_text IS NOT NULL AND length(ocr_text) > 5 LIMIT 1").get() as {
        ocr_text: string;
      }
    ).ocr_text
      .split(/\s+/)
      .find((w) => w.length >= 4 && /^[A-Za-z0-9]+$/.test(w)) ?? 'photo';

    const ocrSearchHits = await runHybridSearch(dbs.libraryDb, dbs.vectorsDb, bridge, stubServer, tempDir, textHitQuery);
    assert.ok(ocrSearchHits.length >= 1, `Expected hybrid OCR+semantic match for "${textHitQuery}"`);

    const semanticHits = await runHybridSearch(dbs.libraryDb, dbs.vectorsDb, bridge, stubServer, tempDir, 'portrait of people smiling');
    assert.ok(semanticHits.length >= 1, 'Expected MobileCLIP-S2 semantic search results');

    // Force identical phash_64 on two distinct PNGs and verify pixels_differ prevents false duplicate stacking
    if (distinctPngPaths.length === 2) {
      dbs.libraryDb
        .prepare("UPDATE media_items SET phash_64 = 123456789 WHERE filename IN ('PNG_DIFF_0.PNG', 'PNG_DIFF_1.PNG')")
        .run();
      const dedupeRes = await runDedupePass(dbs.libraryDb, bridge, 4);
      assert.ok(dedupeRes.pngRejectedPairs >= 1, 'Expected pixels_differ PNG guard to prevent false merge');
    }

    console.log(
      JSON.stringify({
        phase7aCheck: 'PASS',
        bkBench50kMs: bkBench.elapsedMs,
        tierAIndexed: indexed,
        ocrSearchTopMatchKind: ocrSearchHits[0]?.matchKind,
        semanticTopId: semanticHits[0]?.id,
      })
    );
  } finally {
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

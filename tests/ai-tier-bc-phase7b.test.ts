import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { buildContactSheets } from '../src/main/ai/contact-sheets';
import { probeCliProviders, runTierBEnrichment } from '../src/main/ai/cli-adapters';
import {
  CostConfirmationRequiredError,
  deleteKeychainApiKey,
  estimateEnrichmentCost,
  getKeychainApiKey,
  setKeychainApiKey,
  runTierCEnrichment,
} from '../src/main/ai/paid-api-adapter';
import { answerAskPhotos, buildExploreSummary } from '../src/main/ipc/ai-org-ipc';
import { runHybridSearch, runTierAIndexing } from '../src/main/ipc/search-ipc';

async function main(): Promise<void> {
  const realModels = path.join(getDefaultAppSupportDir(), 'models');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase7b-'));
  const tempModels = path.join(tempDir, 'models');
  fs.mkdirSync(tempModels, { recursive: true });
  for (const name of ['mobileclip_s2_vision.mlmodelc', 'mobileclip_s2_text.mlmodelc', 'tokenizer.json']) {
    const src = path.join(realModels, name);
    if (fs.existsSync(src)) fs.symlinkSync(src, path.join(tempModels, name));
  }

  const stageDir = path.join(tempDir, 'StagePhotos');
  fs.mkdirSync(stageDir, { recursive: true });
  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const samples = fs
    .readdirSync(iphoneDir)
    .filter((f) => /\.(jpe?g|heic|png)$/i.test(f) && !f.startsWith('._'))
    .slice(0, 6);
  assert.ok(samples.length >= 4, 'Expected sample photos in ~/Pictures/iPhone Photos');
  for (const f of samples) {
    fs.copyFileSync(path.join(iphoneDir, f), path.join(stageDir, f));
  }

  const dbs = openDatabases(tempDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempDir);
  const stubServer = { getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/${id}?tier=${tier}` };
  const testKeychainService = `GooglePhotosDesktopClone.Phase7bTest.${process.pid}`;

  try {
    const reg = await registerWatchRoot(dbs.libraryDb, bridge, stageDir);
    await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
    await runTierAIndexing(dbs.libraryDb, dbs.vectorsDb, bridge, thumbCache, tempDir);

    // 1. Compose 6x5 (1380x1150) contact sheet + SQLite hints
    const sheets = await buildContactSheets(dbs.libraryDb, bridge, thumbCache, tempDir, { limit: 30 });
    assert.equal(sheets.length, 1);
    const sheetMeta = await bridge.composeContactSheet(
      sheets[0].items.map((it) => ({ index: it.tileIndex, path: thumbCache.getCachedPath(it.mediaId, 'grid') })),
      sheets[0].sheetPath
    );
    assert.equal(sheetMeta.width, 1380);
    assert.equal(sheetMeta.height, 1150);
    assert.ok(fs.statSync(sheets[0].sheetPath).size > 10_000, 'Contact sheet JPEG should be non-trivial');
    assert.ok(sheets[0].promptText.includes('[0] file='), 'Prompt should include metadata hints');

    // 2. Real CLI auth probes + graceful handling when claude is logged out
    const probes = await probeCliProviders();
    assert.equal(probes.length, 3);
    const claudeProbe = probes.find((p) => p.id === 'claude')!;
    if (!claudeProbe.authenticated) {
      const blocked = await runTierBEnrichment(dbs.libraryDb, 'claude', sheets, { probesOverride: probes });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.authRequired, true);
    }

    // 3. Mocked Tier B JSON response persistence + immediate FTS5 sync
    const syntheticJson = JSON.stringify({
      items: sheets[0].items.map((it) => ({
        tile_index: it.tileIndex,
        tags: ['sunset', 'jodhpur_fort'],
        scene_caption: 'Warm evening sandstone courtyard portrait',
        doc_type: null,
        suggested_album: 'Rajasthan Weekend',
        quality_flag: 'ok',
      })),
    });
    const tierBRes = await runTierBEnrichment(dbs.libraryDb, 'codex', sheets, {
      probesOverride: probes.map((p) => (p.id === 'codex' ? { ...p, available: true, authenticated: true } : p)),
      runnerOverride: async () => syntheticJson,
    });
    assert.equal(tierBRes.ok, true);
    assert.equal(tierBRes.updated, sheets[0].items.length);
    assert.deepEqual(tierBRes.suggestedAlbums, ['Rajasthan Weekend']);

    const ftsHits = await runHybridSearch(dbs.libraryDb, dbs.vectorsDb, bridge, stubServer, tempDir, 'sandstone courtyard');
    assert.ok(ftsHits.length >= 1, 'Tier B caption should sync immediately into fts_media');

    // 4. Explore summary + Ask Photos offline RAG + citations
    const explore = buildExploreSummary(dbs.libraryDb, stubServer);
    assert.ok(explore.suggestedAlbums.some((a) => a.title.toLowerCase().includes('sunset') || a.count >= 2));

    const askRes = await answerAskPhotos(
      dbs.libraryDb,
      dbs.vectorsDb,
      bridge,
      stubServer,
      tempDir,
      'sandstone courtyard sunset',
      'offline'
    );
    assert.equal(askRes.mode, 'offline_rag');
    assert.ok(askRes.citations.length >= 1);
    const topFile = (
      dbs.libraryDb.prepare('SELECT filename FROM media_items WHERE media_id = ?').get(askRes.citations[0].id) as {
        filename: string;
      }
    ).filename;
    assert.ok(askRes.answer.includes(topFile));

    // 5. Tier C macOS Keychain + mandatory --estimate cost confirmation gate
    setKeychainApiKey('gemini', 'test-phase7b-dummy-key', testKeychainService);
    assert.equal(getKeychainApiKey('gemini', testKeychainService), 'test-phase7b-dummy-key');

    const est = estimateEnrichmentCost('gemini', 60);
    assert.equal(est.requiresUserConfirmation, true);
    assert.ok(est.estimatedUsd > 0 && est.sheetCount === 2);

    await assert.rejects(
      () => runTierCEnrichment(dbs.libraryDb, 'gemini', sheets, { confirmed: false, serviceName: testKeychainService }),
      CostConfirmationRequiredError
    );

    deleteKeychainApiKey('gemini', testKeychainService);
    assert.equal(getKeychainApiKey('gemini', testKeychainService), null);

    console.log(
      JSON.stringify({
        phase7bCheck: 'PASS',
        sheetDims: `${sheetMeta.width}x${sheetMeta.height}`,
        probes: probes.map((p) => ({ id: p.id, available: p.available, auth: p.authenticated })),
        tierBUpdated: tierBRes.updated,
        askCitations: askRes.citations.length,
        costGateVerified: true,
        keychainRoundtrip: true,
      })
    );
  } finally {
    deleteKeychainApiKey('gemini', testKeychainService);
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

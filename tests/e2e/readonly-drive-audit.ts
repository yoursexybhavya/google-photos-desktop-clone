import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir, openDatabases } from '../../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../../src/main/index';
import { registerWatchRoot, scanWatchRoot } from '../../src/main/indexer/fast-reconnect';
import { ThumbCacheManager } from '../../src/main/cache/thumb-cache';
import { OfflineGazetteer, populatePlaceMetadata } from '../../src/main/geo/gazetteer';
import { runTierAIndexing } from '../../src/main/ipc/search-ipc';

interface FileSnap {
  rel: string;
  size: number;
  mtimeMs: number;
}

function snapshotTree(rootDir: string): FileSnap[] {
  const snaps: FileSnap[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const st = fs.lstatSync(full);
        snaps.push({
          rel: path.relative(rootDir, full),
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
        });
      }
    }
  };
  walk(rootDir);
  return snaps.sort((a, b) => a.rel.localeCompare(b.rel));
}

async function main(): Promise<void> {
  const realSupport = getDefaultAppSupportDir();
  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const ntfsDir = '/Volumes/Photos/Google Photos Organized';
  const targets = [iphoneDir, ...(fs.existsSync(ntfsDir) ? [ntfsDir] : [])];

  const before = new Map<string, FileSnap[]>();
  for (const dir of targets) {
    before.set(dir, snapshotTree(dir));
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-readonly-audit-'));
  const tempModels = path.join(tempDir, 'models');
  fs.mkdirSync(tempModels, { recursive: true });
  for (const name of ['mobileclip_s2_vision.mlmodelc', 'mobileclip_s2_text.mlmodelc', 'tokenizer.json']) {
    const src = path.join(realSupport, 'models', name);
    if (fs.existsSync(src)) fs.symlinkSync(src, path.join(tempModels, name));
  }

  const dbs = openDatabases(tempDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, tempDir);
  const gazPath = path.join(realSupport, 'gazetteer.sqlite');
  const gaz = fs.existsSync(gazPath) ? new OfflineGazetteer(gazPath) : null;

  try {
    const counts: Record<string, number> = {};
    for (const dir of targets) {
      const reg = await registerWatchRoot(dbs.libraryDb, bridge, dir);
      const scan = await scanWatchRoot(dbs.libraryDb, bridge, reg.rootId);
      counts[dir] = scan.totalScanned;
    }
    populatePlaceMetadata(dbs.libraryDb, gaz);

    const sampleMedia = (
      dbs.libraryDb
        .prepare("SELECT media_id FROM media_items WHERE media_type = 'photo' LIMIT 12")
        .all() as Array<{ media_id: string }>
    ).map((r) => r.media_id);

    for (const id of sampleMedia) {
      await thumbCache.ensureThumbnail(id, 'grid');
    }
    await runTierAIndexing(dbs.libraryDb, dbs.vectorsDb, bridge, thumbCache, tempDir, sampleMedia);

    const diffs: string[] = [];
    for (const dir of targets) {
      const b = before.get(dir)!;
      const a = snapshotTree(dir);
      if (b.length !== a.length) {
        diffs.push(`${dir}: file count changed ${b.length} -> ${a.length}`);
        continue;
      }
      for (let i = 0; i < b.length; i++) {
        if (b[i].rel !== a[i].rel || b[i].size !== a[i].size || b[i].mtimeMs !== a[i].mtimeMs) {
          diffs.push(`${dir}: mismatch on ${b[i].rel}`);
        }
      }
    }

    assert.deepEqual(diffs, [], `Source directory mutation detected: ${diffs.join('; ')}`);
    console.log(
      JSON.stringify({
        readonlyAudit: 'PASS',
        auditedDirs: targets,
        scannedCounts: counts,
        thumbsAndAiTested: sampleMedia.length,
        sourceMutations: 0,
      })
    );
  } finally {
    gaz?.close();
    await bridge.dispose();
    dbs.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

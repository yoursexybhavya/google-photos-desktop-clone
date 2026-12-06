import fs from 'node:fs';
import path from 'node:path';
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type { PlatformBridge, SearchHit } from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import { resolveAppResource } from '../db/database';
import type { ThumbCacheManager } from '../cache/thumb-cache';
import type { LocalMediaServer } from '../media-server';
import { listDuplicateGroups, runDedupePass } from '../ai/bk-tree-dedupe';
import { hybridSearch, upsertMediaEmbedding } from '../ai/vector-search';

export async function runTierAIndexing(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  thumbCache: ThumbCacheManager,
  appSupportDir: string,
  targetMediaIds?: string[]
): Promise<{ processed: number; embedded: number; ocrFound: number }> {
  const visionModelPath = resolveAppResource(appSupportDir, path.join('models', 'mobileclip_s2_vision.mlmodelc'));
  const hasVisionModel = fs.existsSync(visionModelPath);

  const rows = (
    targetMediaIds && targetMediaIds.length > 0
      ? libraryDb
          .prepare(
            `SELECT m.rowid, m.media_id, m.relative_path, m.media_type, m.sniffed_mime, v.last_mount_path, v.is_online
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.media_id IN (${targetMediaIds.map(() => '?').join(',')}) AND m.is_trashed = 0`
          )
          .all(...targetMediaIds)
      : libraryDb
          .prepare(
            `SELECT m.rowid, m.media_id, m.relative_path, m.media_type, m.sniffed_mime, v.last_mount_path, v.is_online
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.media_type IN ('photo', 'raw')
               AND m.media_id NOT IN (SELECT media_id FROM ai_annotations)`
          )
          .all()
  ) as Array<{
    rowid: number;
    media_id: string;
    relative_path: string;
    media_type: string;
    sniffed_mime: string;
    last_mount_path: string | null;
    is_online: number;
  }>;

  let processed = 0;
  let embedded = 0;
  let ocrFound = 0;

  const upsertAi = libraryDb.prepare(
    `INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at)
     VALUES (?, 'tier_a_vision', ?, ?, ?, ?)
     ON CONFLICT(media_id) DO UPDATE SET
       ocr_text = COALESCE(excluded.ocr_text, ai_annotations.ocr_text),
       labels_json = COALESCE(excluded.labels_json, ai_annotations.labels_json),
       doc_type = COALESCE(excluded.doc_type, ai_annotations.doc_type),
       updated_at = excluded.updated_at`
  );
  const setDocFlag = libraryDb.prepare('UPDATE media_items SET is_document = 1 WHERE media_id = ?');

  for (const r of rows) {
    let inputPath = thumbCache.getCachedPath(r.media_id, 'preview');
    if (!fs.existsSync(inputPath)) {
      inputPath = thumbCache.getCachedPath(r.media_id, 'grid');
    }
    if (!fs.existsSync(inputPath) && r.is_online && r.last_mount_path) {
      inputPath = r.last_mount_path === '/' ? `/${r.relative_path}` : path.join(r.last_mount_path, r.relative_path);
    }
    if (!fs.existsSync(inputPath)) continue;

    const [ocrRes, clsRes] = await Promise.all([
      bridge.ocr(inputPath, r.sniffed_mime),
      bridge.classify(inputPath, r.sniffed_mime),
    ]);

    let embedding: number[] | null = null;
    if (hasVisionModel) {
      const embRes = await bridge.embedImage(inputPath, visionModelPath, r.sniffed_mime);
      embedding = embRes.embedding;
    }

    const ocrClean = ocrRes.ocrText.trim();
    if (ocrClean.length > 0) ocrFound++;

    const labelStrings = clsRes.labels.map((l) => l.label);
    const now = Date.now();
    libraryDb.transaction(() => {
      upsertAi.run(r.media_id, ocrClean || null, JSON.stringify(labelStrings), clsRes.docType, now);
      if (clsRes.isDocument) setDocFlag.run(r.media_id);
      rebuildFtsRow(libraryDb, r.media_id);
    })();

    if (embedding) {
      upsertMediaEmbedding(vectorsDb, r.rowid, embedding);
      embedded++;
    }
    processed++;
  }

  return { processed, embedded, ocrFound };
}

export async function runHybridSearch(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  appSupportDir: string,
  query: string
): Promise<SearchHit[]> {
  const textModelPath = resolveAppResource(appSupportDir, path.join('models', 'mobileclip_s2_text.mlmodelc'));
  const tokenizerPath = resolveAppResource(appSupportDir, path.join('models', 'tokenizer.json'));

  let textEmbedding: number[] | null = null;
  if (query.trim().length > 0 && fs.existsSync(textModelPath) && fs.existsSync(tokenizerPath)) {
    try {
      const res = await bridge.textEmbed({ text: query, modelPath: textModelPath, tokenizerPath });
      textEmbedding = res.embedding;
    } catch {
      textEmbedding = null;
    }
  }
  return hybridSearch(libraryDb, vectorsDb, mediaServer, query, textEmbedding, 80);
}

export function registerSearchAndDedupeIpc(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: LocalMediaServer,
  thumbCache: ThumbCacheManager,
  appSupportDir: string
): void {
  ipcMain.handle('ai:index-tier-a', () =>
    runTierAIndexing(libraryDb, vectorsDb, bridge, thumbCache, appSupportDir)
  );
  ipcMain.handle('ai:search', (_ev, query: string) =>
    runHybridSearch(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, query)
  );
  ipcMain.handle('dupes:run-scan', () => runDedupePass(libraryDb, bridge, 4));
  ipcMain.handle('dupes:list-groups', () => listDuplicateGroups(libraryDb, mediaServer));
  ipcMain.handle('dupes:keep-pick', (_ev, stackId: string, keeperId: string) => {
    const tx = libraryDb.transaction(() => {
      libraryDb.prepare('UPDATE media_stacks SET top_pick_media_id = ? WHERE stack_id = ?').run(keeperId, stackId);
      libraryDb.prepare('UPDATE media_items SET is_hidden_companion = CASE WHEN media_id = ? THEN 0 ELSE 1 END WHERE stack_id = ?').run(
        keeperId,
        stackId
      );
    });
    tx();
  });
}

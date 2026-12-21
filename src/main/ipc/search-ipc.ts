import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type { PlatformBridge, SearchHit, TierAProgress } from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import { resolveAppResource, resolveModelPath } from '../db/database';
import type { ThumbCacheManager } from '../cache/thumb-cache';
import type { LocalMediaServer } from '../media-server';
import { listDuplicateGroups, runDedupePass } from '../ai/bk-tree-dedupe';
import { cleanSearchFreeText, hybridSearch, parseStructuredSearchQuery, upsertMediaEmbedding } from '../ai/vector-search';
import {
  hasStrongScreenshotEvidence,
  isDocumentFilename,
  isDocumentRelativePath,
} from '../utils/smart-collections';
import { syncAffectedPersonClusterCounts } from './timeline-ipc';

export async function runTierAIndexing(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  thumbCache: ThumbCacheManager,
  appSupportDir: string,
  targetMediaIds?: string[],
  options: {
    batchLimit?: number;
    onProgress?: (p: TierAProgress) => void;
    signal?: { cancelled: boolean };
  } = {}
): Promise<{ processed: number; embedded: number; ocrFound: number }> {
  const visionModelPath = resolveModelPath(appSupportDir, 'mobileclip_s2_vision');
  const hasVisionModel = fs.existsSync(visionModelPath);

  const rows = (
    targetMediaIds && targetMediaIds.length > 0
      ? libraryDb
          .prepare(
            `SELECT m.rowid, m.media_id, m.filename, m.relative_path, m.extension, m.media_type,
                    m.width, m.height, m.camera_make, m.camera_model,
                    m.sniffed_mime, v.last_mount_path, v.is_online
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.media_id IN (${targetMediaIds.map(() => '?').join(',')}) AND m.is_trashed = 0`
          )
          .all(...targetMediaIds)
      : libraryDb
          .prepare(
            `SELECT m.rowid, m.media_id, m.filename, m.relative_path, m.extension, m.media_type,
                    m.width, m.height, m.camera_make, m.camera_model,
                    m.sniffed_mime, v.last_mount_path, v.is_online
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.media_type IN ('photo', 'raw')
               AND m.media_id NOT IN (SELECT media_id FROM ai_annotations)
             ORDER BY v.is_online DESC, m.capture_ts_utc DESC NULLS LAST`
          )
          .all()
  ) as Array<{
    rowid: number;
    media_id: string;
    filename: string;
    relative_path: string;
    extension: string;
    media_type: string;
    width: number;
    height: number;
    camera_make: string | null;
    camera_model: string | null;
    sniffed_mime: string;
    last_mount_path: string | null;
    is_online: number;
  }>;

  let processed = 0;
  let embedded = 0;
  let ocrFound = 0;

  const GENUINE_DOC_LABELS = new Set([
    'receipt',
    'invoice',
    'tax_form',
    'bank_statement',
    'document',
    'printed_page',
    'handwriting',
    'newspaper',
    'form',
    'boarding_pass',
    'id_card',
  ]);
  const SUPPRESS_DOC_LABELS = new Set([
    'people',
    'person',
    'human',
    'adult',
    'child',
    'baby',
    'toddler',
    'teenager',
    'portrait',
    'selfie',
    'crowd',
    'outdoor',
    'landscape',
    'mountain',
    'beach',
    'ocean',
    'sea',
    'sky',
    'tree',
    'forest',
    'grass',
    'plant',
    'flower',
    'garden',
    'park',
    'street',
    'road',
    'animal',
    'dog',
    'cat',
    'bird',
    'pet',
    'wildlife',
    'clothing',
    'apparel',
    'textile',
    'fabric',
    'shirt',
    'jacket',
    'dress',
    'sari',
    'jeans',
    'footwear',
    'shoes',
    'furniture',
    'cabinet',
    'bed',
    'bedroom',
    'sofa',
    'curtain',
    'pillow',
    'cake',
    'birthday_cake',
    'food',
    'dessert',
    'celebration',
  ]);
  const DOC_OCR_CUE_RE = /\b(receipt|invoice|subtotal|total|tax|amount|bill|statement|form|newspaper|boarding\s+pass|balance\s+due|qty)\b/i;

  const upsertAi = libraryDb.prepare(
    `INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at)
     VALUES (?, 'tier_a_vision', ?, ?, ?, ?)
     ON CONFLICT(media_id) DO UPDATE SET
       ocr_text = COALESCE(excluded.ocr_text, ai_annotations.ocr_text),
       labels_json = COALESCE(excluded.labels_json, ai_annotations.labels_json),
       doc_type = excluded.doc_type,
       updated_at = excluded.updated_at`
  );
  const setSmartFlags = libraryDb.prepare('UPDATE media_items SET is_screenshot = ?, is_document = ? WHERE media_id = ?');
  const hasFaceStmt = libraryDb.prepare('SELECT 1 FROM faces WHERE media_id = ? LIMIT 1');

  const totalEligible =
    typeof options.batchLimit === 'number' && options.batchLimit > 0
      ? Math.min(rows.length, options.batchLimit)
      : rows.length;
  const limitedRows = totalEligible < rows.length ? rows.slice(0, totalEligible) : rows;
  options.onProgress?.({
    running: totalEligible > 0,
    processed: 0,
    total: totalEligible,
    embedded: 0,
    ocrFound: 0,
    done: totalEligible === 0,
  });

  for (const r of limitedRows) {
    if (options.signal?.cancelled) break;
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
    const lowerLabels = labelStrings.map((l) => l.toLowerCase());
    const hasFaces = Boolean(hasFaceStmt.get(r.media_id));
    const hasSuppress = lowerLabels.some((l) => SUPPRESS_DOC_LABELS.has(l));
    const hasGenuineDoc = lowerLabels.some((l) => GENUINE_DOC_LABELS.has(l));

    const hasStrongDocEvidence = isDocumentRelativePath(r.relative_path) || isDocumentFilename(r.filename);
    const hasBaselineScreen =
      r.media_type !== 'video' && hasStrongScreenshotEvidence({ ...r, doc_type: null });

    let verifiedDocType: string | null = null;
    let shouldSetDoc = false;
    let shouldSetScreen = false;

    if (r.media_type !== 'video' && clsRes.docType === 'screenshot') {
      verifiedDocType = 'screenshot';
      shouldSetScreen = true;
    } else if (r.media_type !== 'video' && (clsRes.isDocument || clsRes.docType === 'receipt' || clsRes.docType === 'document')) {
      const candidateType = clsRes.docType === 'receipt' ? 'receipt' : 'document';
      const suppressed =
        !hasGenuineDoc ||
        (hasBaselineScreen && candidateType !== 'receipt' && !hasStrongDocEvidence) ||
        ((hasFaces || hasSuppress) &&
          (ocrClean.length < 30 || (candidateType !== 'receipt' && !DOC_OCR_CUE_RE.test(ocrClean))));
      if (!suppressed) {
        verifiedDocType = candidateType;
        shouldSetDoc = true;
      }
    }

    const hasStrongScreen =
      r.media_type !== 'video' && hasStrongScreenshotEvidence({ ...r, doc_type: verifiedDocType });
    const nextScreen = r.media_type !== 'video' && (shouldSetScreen || hasStrongScreen) ? 1 : 0;
    const nextDoc = r.media_type !== 'video' && (shouldSetDoc || hasStrongDocEvidence) ? 1 : 0;

    const now = Date.now();
    libraryDb.transaction(() => {
      upsertAi.run(r.media_id, ocrClean || null, JSON.stringify(labelStrings), verifiedDocType, now);
      setSmartFlags.run(nextScreen, nextDoc, r.media_id);
      rebuildFtsRow(libraryDb, r.media_id);
    })();

    if (embedding) {
      upsertMediaEmbedding(vectorsDb, r.rowid, embedding);
      embedded++;
    }
    processed++;
    if (processed % 5 === 0 || processed === totalEligible) {
      options.onProgress?.({
        running: !options.signal?.cancelled && processed < totalEligible,
        processed,
        total: totalEligible,
        embedded,
        ocrFound,
        done: false,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  options.onProgress?.({
    running: false,
    processed,
    total: totalEligible,
    embedded,
    ocrFound,
    done: true,
    cancelled: Boolean(options.signal?.cancelled),
  });
  return { processed, embedded, ocrFound };
}

export async function runHybridSearch(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  appSupportDir: string,
  query: string,
  limit = 300
): Promise<SearchHit[]> {
  const parsed = parseStructuredSearchQuery(query);
  const textModelPath = resolveModelPath(appSupportDir, 'mobileclip_s2_text');
  const tokenizerPath = resolveAppResource(appSupportDir, path.join('models', 'tokenizer.json'));

  const cleanText = cleanSearchFreeText(parsed.freeText);
  let textEmbedding: number[] | null = null;
  if (cleanText.length > 0 && fs.existsSync(textModelPath) && fs.existsSync(tokenizerPath)) {
    try {
      const res = await bridge.textEmbed({ text: cleanText, modelPath: textModelPath, tokenizerPath });
      textEmbedding = res.embedding;
    } catch {
      textEmbedding = null;
    }
  }
  return hybridSearch(libraryDb, vectorsDb, mediaServer, query, textEmbedding, limit);
}

export function keepDuplicatePick(libraryDb: Database.Database, stackId: string, keeperId: string): void {
  const tx = libraryDb.transaction(() => {
    const stackMediaIds = (
      libraryDb.prepare('SELECT media_id FROM media_items WHERE stack_id = ?').all(stackId) as Array<{ media_id: string }>
    ).map((r) => r.media_id);
    libraryDb.prepare('UPDATE media_stacks SET top_pick_media_id = ? WHERE stack_id = ?').run(keeperId, stackId);
    libraryDb.prepare('UPDATE media_items SET is_hidden_companion = CASE WHEN media_id = ? THEN 0 ELSE 1 END WHERE stack_id = ?').run(
      keeperId,
      stackId
    );
    syncAffectedPersonClusterCounts(libraryDb, stackMediaIds);
  });
  tx();
}

export function registerSearchAndDedupeIpc(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: LocalMediaServer,
  thumbCache: ThumbCacheManager,
  appSupportDir: string
): void {
  let activeTierASignal: { cancelled: boolean } | null = null;
  let activeTierAPromise: Promise<{ processed: number; embedded: number; ocrFound: number }> | null = null;

  const broadcastTierA = (p: TierAProgress) => {
    if (typeof BrowserWindow?.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('ai:tier-a-progress', p);
      }
    }
  };

  ipcMain.handle('ai:index-tier-a', () => {
    if (activeTierAPromise) return activeTierAPromise;
    const signal = { cancelled: false };
    activeTierASignal = signal;
    activeTierAPromise = runTierAIndexing(libraryDb, vectorsDb, bridge, thumbCache, appSupportDir, undefined, {
      onProgress: broadcastTierA,
      signal,
    }).finally(() => {
      activeTierASignal = null;
      activeTierAPromise = null;
    });
    return activeTierAPromise;
  });
  ipcMain.handle('ai:stop-tier-a', () => {
    if (activeTierASignal) activeTierASignal.cancelled = true;
  });
  ipcMain.handle('ai:search', (_ev, query: string) =>
    runHybridSearch(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, query)
  );
  ipcMain.handle('dupes:run-scan', () => runDedupePass(libraryDb, bridge, 4));
  ipcMain.handle('dupes:list-groups', () => listDuplicateGroups(libraryDb, mediaServer));
  ipcMain.handle('dupes:keep-pick', (_ev, stackId: string, keeperId: string) => {
    keepDuplicatePick(libraryDb, stackId, keeperId);
  });
}

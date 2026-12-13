import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { PlatformBridge } from '../../shared/platform-bridge';
import type { ThumbCacheManager } from '../cache/thumb-cache';

export interface SheetTileMeta {
  tileIndex: number;
  mediaId: string;
  filename: string;
  dateIso: string;
  placeLabel: string;
  peopleNames: string;
  ocrSnippet: string;
}

export interface BuiltContactSheet {
  sheetPath: string;
  items: SheetTileMeta[];
  promptText: string;
}

interface CandidateRow {
  media_id: string;
  filename: string;
  capture_ts_utc: number | null;
  place_city: string | null;
  place_country: string | null;
  ocr_text: string | null;
}

/**
 * Generates 6x5 (1380x1150) JPEG contact sheets paired with SQLite date/city/people/OCR metadata hints,
 * allowing Tier B/C multimodal models to label 30 images per API/CLI call.
 */
export async function buildContactSheets(
  db: Database.Database,
  bridge: PlatformBridge,
  thumbCache: ThumbCacheManager,
  appSupportDir: string,
  options: { limit?: number; mediaIds?: string[]; includeAlreadyAnnotated?: boolean } = {}
): Promise<BuiltContactSheet[]> {
  const limit = Math.max(1, Math.min(300, options.limit ?? 60));
  const whereIds =
    options.mediaIds && options.mediaIds.length > 0
      ? `AND m.media_id IN (${options.mediaIds.map(() => '?').join(',')})`
      : '';
  const whereTierB = options.includeAlreadyAnnotated
    ? ''
    : `AND (a.provider_tier IS NULL OR a.provider_tier = 'tier_a_vision')`;

  const rows = db
    .prepare(
      `SELECT m.media_id, m.filename, m.capture_ts_utc, m.place_city, m.place_country, a.ocr_text
       FROM media_items m
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.media_type IN ('photo', 'raw')
         ${whereIds} ${whereTierB}
       ORDER BY COALESCE(m.capture_ts_utc, 0) DESC, m.rowid DESC
       LIMIT ?`
    )
    .all(...(options.mediaIds ?? []), limit) as CandidateRow[];

  if (rows.length === 0) return [];

  const getPeopleStmt = db.prepare(
    `SELECT DISTINCT c.name FROM faces f JOIN person_clusters c ON c.cluster_id = f.cluster_id
     WHERE f.media_id = ? AND c.name IS NOT NULL AND c.hide_mode != 'blocked'`
  );

  const resolved: Array<{ meta: Omit<SheetTileMeta, 'tileIndex'>; thumbPath: string }> = [];
  for (const r of rows) {
    let thumbPath = thumbCache.getCachedPath(r.media_id, 'grid');
    if (!fs.existsSync(thumbPath)) {
      try {
        thumbPath = await thumbCache.ensureThumbnail(r.media_id, 'grid');
      } catch {
        continue;
      }
    }
    if (!fs.existsSync(thumbPath)) continue;

    const people = (getPeopleStmt.all(r.media_id) as Array<{ name: string }>).map((p) => p.name).join(', ');
    const d = r.capture_ts_utc ? new Date(r.capture_ts_utc) : null;
    const dateIso = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : 'undated';
    const placeLabel = [r.place_city, r.place_country].filter(Boolean).join(', ');
    const ocrSnippet = (r.ocr_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);

    resolved.push({
      meta: { mediaId: r.media_id, filename: r.filename, dateIso, placeLabel, peopleNames: people, ocrSnippet },
      thumbPath,
    });
  }

  const sheetsDir = path.join(appSupportDir, 'cache', 'sheets');
  fs.mkdirSync(sheetsDir, { recursive: true });

  const sheets: BuiltContactSheet[] = [];
  for (let start = 0; start < resolved.length; start += 30) {
    const chunk = resolved.slice(start, start + 30);
    const tileInputs = chunk.map((item, idx) => ({ index: idx, path: item.thumbPath }));
    const sheetPath = path.join(sheetsDir, `sheet-${crypto.randomUUID()}.jpg`);
    await bridge.composeContactSheet(tileInputs, sheetPath);

    const items: SheetTileMeta[] = chunk.map((item, idx) => ({ tileIndex: idx, ...item.meta }));
    const lines = items.map(
      (it) =>
        `[${it.tileIndex}] file=${it.filename} date=${it.dateIso}` +
        (it.placeLabel ? ` place="${it.placeLabel}"` : '') +
        (it.peopleNames ? ` people="${it.peopleNames}"` : '') +
        (it.ocrSnippet ? ` ocr="${it.ocrSnippet}"` : '')
    );

    const promptText = [
      'Analyze each numbered tile [0..N] in the 6x5 contact sheet image.',
      'Return ONLY a JSON object: {"items":[{"tile_index":0,"tags":["tag1","tag2"],"scene_caption":"short factual description","doc_type":null|"receipt"|"document"|"screenshot","suggested_album":null|"Trip or Theme Name","quality_flag":"ok"|"blurry"|"dark"}]}.',
      'Use only visual evidence plus metadata hints below:',
      ...lines,
    ].join('\n');

    sheets.push({ sheetPath, items, promptText });
  }
  return sheets;
}

import type Database from 'better-sqlite3';
import type { MediaType, SearchHit } from '../../shared/platform-bridge';
import type { LocalMediaServer } from '../media-server';

export function upsertMediaEmbedding(vectorsDb: Database.Database, mediaRowId: number, embedding: number[]): void {
  const f32 = new Float32Array(embedding);
  vectorsDb
    .prepare('INSERT OR REPLACE INTO vec_media (media_rowid, embedding) VALUES (?, ?)')
    .run(BigInt(mediaRowId), Buffer.from(f32.buffer));
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^A-Za-z0-9\p{L}\p{N}_-]/gu, ''))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

/**
 * Reciprocal Rank Fusion (RRF) over FTS5 BM25 (OCR, filenames, places, people, AI tags)
 * and sqlite-vec MobileCLIP-S2 cosine similarity (zero API key, 100% offline).
 */
export function hybridSearch(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  queryText: string,
  textEmbedding: number[] | null,
  limit = 60
): SearchHit[] {
  const rrfK = 60;
  const scoreMap = new Map<number, { rrf: number; sources: Set<'fts' | 'semantic'>; distance?: number }>();

  const ftsQuery = sanitizeFtsQuery(queryText);
  if (ftsQuery) {
    try {
      const ftsRows = libraryDb
        .prepare(
          `SELECT f.rowid AS rowid
           FROM fts_media f
           JOIN media_items m ON m.rowid = f.rowid
           WHERE fts_media MATCH ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
           ORDER BY bm25(fts_media) ASC
           LIMIT 80`
        )
        .all(ftsQuery) as Array<{ rowid: number }>;

      ftsRows.forEach((r, idx) => {
        const entry = scoreMap.get(r.rowid) ?? { rrf: 0, sources: new Set() };
        entry.rrf += 1.0 / (rrfK + idx + 1);
        entry.sources.add('fts');
        scoreMap.set(r.rowid, entry);
      });
    } catch {
      // Malformed FTS syntax falls through to vector results cleanly
    }
  }

  if (textEmbedding && textEmbedding.length === 512) {
    const f32 = new Float32Array(textEmbedding);
    const vecRows = vectorsDb
      .prepare('SELECT media_rowid, distance FROM vec_media WHERE embedding MATCH ? ORDER BY distance LIMIT 80')
      .all(Buffer.from(f32.buffer)) as Array<{ media_rowid: number | bigint; distance: number }>;

    vecRows.forEach((r, idx) => {
      const rid = Number(r.media_rowid);
      const entry = scoreMap.get(rid) ?? { rrf: 0, sources: new Set() };
      entry.rrf += 1.0 / (rrfK + idx + 1);
      entry.sources.add('semantic');
      entry.distance = r.distance;
      scoreMap.set(rid, entry);
    });
  }

  if (scoreMap.size === 0) return [];

  const rankedRowIds = Array.from(scoreMap.entries())
    .sort((a, b) => b[1].rrf - a[1].rrf)
    .slice(0, limit);

  const placeholders = rankedRowIds.map(() => '?').join(',');
  const mediaRows = libraryDb
    .prepare(
      `SELECT m.rowid AS rowid, m.media_id, m.filename, m.capture_ts_utc, m.tz_offset_sec,
              m.aspect_ratio, m.media_type, m.stack_id, m.live_companion_id, m.is_favorite,
              m.presence_state, m.duration_ms, a.ocr_text, a.caption
       FROM media_items m
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.rowid IN (${placeholders}) AND m.is_trashed = 0 AND m.is_hidden_companion = 0`
    )
    .all(...rankedRowIds.map(([rid]) => rid)) as Array<Record<string, unknown>>;

  const byRowId = new Map(mediaRows.map((r) => [Number(r.rowid), r]));
  const hits: SearchHit[] = [];

  for (const [rid, meta] of rankedRowIds) {
    const r = byRowId.get(rid);
    if (!r) continue;
    const matchKind =
      meta.sources.has('fts') && meta.sources.has('semantic')
        ? 'hybrid'
        : meta.sources.has('fts')
          ? 'fts'
          : 'semantic';

    hits.push({
      id: String(r.media_id),
      ts: typeof r.capture_ts_utc === 'number' ? r.capture_ts_utc : null,
      tzOffsetSec: typeof r.tz_offset_sec === 'number' ? r.tz_offset_sec : null,
      ar: Number(r.aspect_ratio) > 0 ? Number(r.aspect_ratio) : 1,
      mediaType: r.media_type as MediaType,
      stackId: typeof r.stack_id === 'string' ? r.stack_id : null,
      stackCount: 1,
      liveCompanionId: typeof r.live_companion_id === 'string' ? r.live_companion_id : null,
      isFav: Boolean(r.is_favorite),
      isOffline: String(r.presence_state) !== 'online',
      durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      thumbUrl: mediaServer.getMediaUrl(String(r.media_id), 'grid'),
      score: Number(meta.rrf.toFixed(5)),
      matchKind,
      snippet: (typeof r.caption === 'string' && r.caption) || (typeof r.ocr_text === 'string' ? r.ocr_text.slice(0, 120) : null),
    });
  }

  return hits;
}

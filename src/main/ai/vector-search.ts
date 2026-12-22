import type Database from 'better-sqlite3';
import type { MediaType, SearchHit } from '../../shared/platform-bridge';
import type { LocalMediaServer } from '../media-server';
import { getRustNative } from '../rust-native';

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
  const terms = new Set<string>();
  for (const t of tokens) {
    terms.add(`"${t}"*`);
    if (t.length > 4 && /s$/i.test(t) && !/ss$/i.test(t)) {
      terms.add(`"${t.slice(0, -1)}"*`);
    }
  }
  return Array.from(terms).join(' OR ');
}

import {
  parseStructuredSearchQuery,
  type ParsedStructuredSearchQuery,
  type StructuredSearchMediaType,
} from '../../shared/search-query';

export {
  parseStructuredSearchQuery,
  type ParsedStructuredSearchQuery,
  type StructuredSearchMediaType,
};

const MIN_VALID_TS_MS = -62135596800000;
const MAX_VALID_TS_MS = 253402214400000;

function escapeLike(val: string): string {
  return val.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function buildStructuredWhereClause(parsed: ParsedStructuredSearchQuery): {
  whereSql: string;
  params: Array<string | number>;
} {
  const clauses: string[] = ['m.is_trashed = 0', 'm.is_hidden_companion = 0'];
  const params: Array<string | number> = [];

  for (const person of parsed.persons) {
    clauses.push(
      `EXISTS (
        SELECT 1 FROM faces f2
        JOIN person_clusters pc ON pc.cluster_id = f2.cluster_id
        WHERE f2.media_id = m.media_id
          AND pc.hide_mode != 'blocked'
          AND pc.name IS NOT NULL
          AND lower(pc.name) LIKE ? ESCAPE '\\'
      )`
    );
    params.push(`%${escapeLike(person.toLowerCase())}%`);
  }

  for (const place of parsed.places) {
    const pattern = `%${escapeLike(place.toLowerCase())}%`;
    clauses.push(
      `(
        lower(COALESCE(m.place_city, '')) LIKE ? ESCAPE '\\'
        OR lower(COALESCE(m.place_region, '')) LIKE ? ESCAPE '\\'
        OR lower(COALESCE(m.place_country, '')) LIKE ? ESCAPE '\\'
      )`
    );
    params.push(pattern, pattern, pattern);
  }

  if (parsed.types.length > 0) {
    const typeClauses: string[] = [];
    for (const t of parsed.types) {
      if (t === 'video') {
        typeClauses.push("m.media_type = 'video'");
      } else if (t === 'photo') {
        typeClauses.push("m.media_type IN ('photo', 'raw', 'gif')");
      } else if (t === 'screenshot') {
        typeClauses.push(
          "(m.is_screenshot = 1 OR EXISTS (SELECT 1 FROM ai_annotations a2 WHERE a2.media_id = m.media_id AND a2.doc_type = 'screenshot'))"
        );
      } else if (t === 'receipt') {
        typeClauses.push(
          "(m.media_type != 'video' AND EXISTS (SELECT 1 FROM ai_annotations a2 WHERE a2.media_id = m.media_id AND (a2.doc_type = 'receipt' OR lower(COALESCE(a2.ocr_text, '')) LIKE '%receipt%' OR lower(COALESCE(a2.labels_json, '')) LIKE '%receipt%')))"
        );
      }
    }
    clauses.push(`(${typeClauses.join(' OR ')})`);
  }

  if (parsed.years.length > 0) {
    const yearPlaceholders = parsed.years.map(() => '?').join(',');
    clauses.push(
      `(
        m.capture_ts_utc IS NOT NULL
        AND m.capture_ts_utc BETWEEN ${MIN_VALID_TS_MS} AND ${MAX_VALID_TS_MS}
        AND strftime(
          '%Y',
          (m.capture_ts_utc + (CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END) * 1000) / 1000.0,
          'unixepoch'
        ) IN (${yearPlaceholders})
      )`
    );
    for (const y of parsed.years) {
      params.push(String(y).padStart(4, '0'));
    }
  }

  return { whereSql: clauses.join(' AND '), params };
}

function pickSearchSnippet(r: Record<string, unknown>): string | null {
  if (typeof r.custom_caption === 'string' && r.custom_caption.trim().length > 0) {
    return r.custom_caption;
  }
  if (typeof r.custom_title === 'string' && r.custom_title.trim().length > 0) {
    return r.custom_title;
  }
  if (typeof r.caption === 'string' && r.caption.trim().length > 0) {
    return r.caption;
  }
  if (typeof r.ocr_text === 'string' && r.ocr_text.trim().length > 0) {
    return r.ocr_text.slice(0, 120);
  }
  return null;
}

function rowToSearchHit(
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  r: Record<string, unknown>,
  score: number,
  matchKind: 'fts' | 'semantic' | 'hybrid'
): SearchHit {
  return {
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
    score,
    matchKind,
    snippet: pickSearchSnippet(r),
  };
}

const FILLER_QUERY_WORDS = new Set([
  'show', 'me', 'all', 'find', 'search', 'photos', 'photo', 'pictures', 'picture',
  'images', 'image', 'pics', 'pic', 'of', 'the', 'a', 'an', 'with', 'for', 'please',
  'my', 'in', 'on', 'at', 'from', 'from?', 'shots', 'shot',
]);

export function cleanSearchFreeText(raw: string): string {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return raw.trim();
  const kept = tokens.filter((t) => !FILLER_QUERY_WORDS.has(t.toLowerCase().replace(/[^a-z0-9]/g, '')));
  return kept.length > 0 ? kept.join(' ') : raw.trim();
}

/**
 * Reciprocal Rank Fusion (RRF) over FTS5 BM25 (OCR, filenames, places, people, AI tags, user metadata)
 * and sqlite-vec MobileCLIP-S2 cosine similarity (zero API key, 100% offline),
 * with stack companion roll-up so searches match even when AI ran on a paired original/companion.
 */
export function hybridSearch(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  queryText: string,
  textEmbedding: number[] | null,
  limit = 300
): SearchHit[] {
  const parsed = parseStructuredSearchQuery(queryText);
  const { whereSql, params } = buildStructuredWhereClause(parsed);

  if (parsed.hasStructuredFilters && parsed.freeText.length === 0) {
    const rows = libraryDb
      .prepare(
        `SELECT m.rowid AS rowid, m.media_id, m.filename, m.custom_title, m.custom_caption,
                m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type, m.stack_id,
                m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
                a.ocr_text, a.caption
         FROM media_items m
         LEFT JOIN ai_annotations a ON a.media_id = m.media_id
         WHERE ${whereSql}
         ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC, m.media_id DESC
         LIMIT ?`
      )
      .all(...params, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => rowToSearchHit(mediaServer, r, 1, 'fts'));
  }

  let allowedRowIds: Set<number> | null = null;
  if (parsed.hasStructuredFilters) {
    const allowedRows = libraryDb
      .prepare(`SELECT m.rowid AS rowid FROM media_items m WHERE ${whereSql}`)
      .all(...params) as Array<{ rowid: number }>;
    allowedRowIds = new Set(allowedRows.map((r) => r.rowid));
    if (allowedRowIds.size === 0) return [];
  }

  const rrfK = 60;
  const ftsRowIds: number[] = [];
  const semRowIds: number[] = [];
  const scoreMap = new Map<number, { rrf: number; sources: Set<'fts' | 'semantic'>; distance?: number }>();
  const cleanedFree = cleanSearchFreeText(parsed.freeText);
  const ftsQuery = sanitizeFtsQuery(cleanedFree);
  const poolLimit = Math.max(400, limit);

  let ftsHitCount = 0;
  if (ftsQuery) {
    try {
      const ftsRows = libraryDb
        .prepare(
          `SELECT COALESCE(tp.rowid, m.rowid) AS vis_rowid, m.is_hidden_companion AS orig_hidden, tp.rowid AS tp_rowid
           FROM fts_media f
           JOIN media_items m ON m.rowid = f.rowid
           LEFT JOIN media_stacks s ON s.stack_id = m.stack_id
           LEFT JOIN media_items tp ON tp.media_id = s.top_pick_media_id AND tp.is_trashed = 0 AND tp.is_hidden_companion = 0
           WHERE fts_media MATCH ? AND m.is_trashed = 0
           ORDER BY bm25(fts_media) ASC
           LIMIT ?`
        )
        .all(ftsQuery, poolLimit) as Array<{ vis_rowid: number; orig_hidden: number; tp_rowid: number | null }>;

      let rankIdx = 0;
      const seenFts = new Set<number>();
      for (const r of ftsRows) {
        if (r.orig_hidden === 1 && r.tp_rowid === null) continue;
        const visId = Number(r.vis_rowid);
        if (allowedRowIds && !allowedRowIds.has(visId)) continue;
        if (!seenFts.has(visId)) {
          seenFts.add(visId);
          ftsRowIds.push(visId);
          const entry = scoreMap.get(visId) ?? { rrf: 0, sources: new Set() };
          entry.rrf += 2.5 / (rrfK + rankIdx + 1);
          entry.sources.add('fts');
          scoreMap.set(visId, entry);
          rankIdx++;
        }
      }
      ftsHitCount = rankIdx;
    } catch {
      // Malformed FTS syntax falls through to vector results cleanly
    }
  }

  if (textEmbedding && textEmbedding.length === 512) {
    // Reject weak noise matches while preserving strong visual matches
    const maxDist = ftsHitCount > 0 ? 0.78 : 0.82;
    const f32 = new Float32Array(textEmbedding);
    const vecLimit = allowedRowIds ? Math.min(1200, poolLimit * 2) : poolLimit;
    const rawVecRows = (
      vectorsDb
        .prepare('SELECT media_rowid, distance FROM vec_media WHERE embedding MATCH ? ORDER BY distance LIMIT ?')
        .all(Buffer.from(f32.buffer), vecLimit) as Array<{ media_rowid: number | bigint; distance: number }>
    ).filter((r) => Number.isFinite(r.distance) && r.distance <= maxDist);

    if (rawVecRows.length > 0) {
      const vecRowIds = rawVecRows.map((r) => Number(r.media_rowid));
      const visRows = libraryDb
        .prepare(
          `SELECT m.rowid AS orig_rowid, COALESCE(tp.rowid, m.rowid) AS vis_rowid,
                  m.is_hidden_companion AS orig_hidden, tp.rowid AS tp_rowid
           FROM media_items m
           LEFT JOIN media_stacks s ON s.stack_id = m.stack_id
           LEFT JOIN media_items tp ON tp.media_id = s.top_pick_media_id AND tp.is_trashed = 0 AND tp.is_hidden_companion = 0
           WHERE m.rowid IN (${vecRowIds.map(() => '?').join(',')}) AND m.is_trashed = 0`
        )
        .all(...vecRowIds) as Array<{ orig_rowid: number; vis_rowid: number; orig_hidden: number; tp_rowid: number | null }>;

      const origToVis = new Map<number, number>();
      for (const vr of visRows) {
        if (vr.orig_hidden === 1 && vr.tp_rowid === null) continue;
        origToVis.set(Number(vr.orig_rowid), Number(vr.vis_rowid));
      }

      let vIdx = 0;
      const seenSem = new Set<number>();
      for (const r of rawVecRows) {
        const visId = origToVis.get(Number(r.media_rowid));
        if (!visId) continue;
        if (allowedRowIds && !allowedRowIds.has(visId)) continue;
        if (!seenSem.has(visId)) {
          seenSem.add(visId);
          semRowIds.push(visId);
          const entry = scoreMap.get(visId) ?? { rrf: 0, sources: new Set() };
          entry.rrf += 1.0 / (rrfK + vIdx + 1);
          entry.sources.add('semantic');
          entry.distance = r.distance;
          scoreMap.set(visId, entry);
          vIdx++;
        }
      }
    }
  }

  if (ftsRowIds.length === 0 && semRowIds.length === 0) return [];

  const rust = getRustNative();
  const rankedRowIds: Array<[number, { rrf: number; sources: Set<'fts' | 'semantic'> }]> = rust?.fuseHybridRanksFast
    ? rust.fuseHybridRanksFast(ftsRowIds, semRowIds, limit).map((e) => {
        const sources = new Set<'fts' | 'semantic'>();
        if (e.hasFts) sources.add('fts');
        if (e.hasSemantic) sources.add('semantic');
        return [e.rowid, { rrf: e.rrf, sources }];
      })
    : Array.from(scoreMap.entries())
        .sort((a, b) => b[1].rrf - a[1].rrf)
        .slice(0, limit);

  const placeholders = rankedRowIds.map(() => '?').join(',');
  const mediaRows = libraryDb
    .prepare(
      `SELECT m.rowid AS rowid, m.media_id, m.filename, m.custom_title, m.custom_caption,
              m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type, m.stack_id,
              m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
              a.ocr_text, a.caption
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

    hits.push(rowToSearchHit(mediaServer, r, Number(meta.rrf.toFixed(5)), matchKind));
  }

  return hits;
}

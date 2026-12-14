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
  const terms = new Set<string>();
  for (const t of tokens) {
    terms.add(`"${t}"*`);
    if (t.length > 4 && /s$/i.test(t) && !/ss$/i.test(t)) {
      terms.add(`"${t.slice(0, -1)}"*`);
    }
  }
  return Array.from(terms).join(' OR ');
}

export type StructuredSearchMediaType = 'video' | 'photo' | 'screenshot' | 'receipt';

export interface ParsedStructuredSearchQuery {
  persons: string[];
  places: string[];
  types: StructuredSearchMediaType[];
  years: number[];
  freeText: string;
  hasStructuredFilters: boolean;
}

const MIN_VALID_TS_MS = -62135596800000;
const MAX_VALID_TS_MS = 253402214400000;

export function parseStructuredSearchQuery(rawQuery: string): ParsedStructuredSearchQuery {
  const persons: string[] = [];
  const places: string[] = [];
  const types: StructuredSearchMediaType[] = [];
  const years: number[] = [];
  const freeTokens: string[] = [];

  const tokens = rawQuery.trim().match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? [];
  for (const token of tokens) {
    const match = token.match(/^(person|place|type|year):(.*)$/i);
    if (!match) {
      freeTokens.push(token);
      continue;
    }

    const key = match[1].toLowerCase();
    let val = match[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }

    if (val.length === 0) {
      continue;
    }

    if (key === 'person') {
      persons.push(val);
      continue;
    }
    if (key === 'place') {
      places.push(val);
      continue;
    }
    if (key === 'type') {
      const lower = val.toLowerCase();
      const normalized: StructuredSearchMediaType | null =
        lower === 'video' || lower === 'videos'
          ? 'video'
          : lower === 'photo' || lower === 'photos'
            ? 'photo'
            : lower === 'screenshot' || lower === 'screenshots'
              ? 'screenshot'
              : lower === 'receipt' || lower === 'receipts'
                ? 'receipt'
                : null;
      if (normalized) {
        if (!types.includes(normalized)) types.push(normalized);
        continue;
      }
    }
    if (key === 'year' && /^\d{4}$/.test(val)) {
      const yr = Number(val);
      if (!years.includes(yr)) years.push(yr);
      continue;
    }

    freeTokens.push(token);
  }

  const freeText = freeTokens.join(' ').trim();
  const hasStructuredFilters =
    persons.length > 0 || places.length > 0 || types.length > 0 || years.length > 0;

  return { persons, places, types, years, freeText, hasStructuredFilters };
}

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

/**
 * Reciprocal Rank Fusion (RRF) over FTS5 BM25 (OCR, filenames, places, people, AI tags, user metadata)
 * and sqlite-vec MobileCLIP-S2 cosine similarity (zero API key, 100% offline),
 * with strict pre-fusion SQL structured-prefix filtering.
 */
export function hybridSearch(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  queryText: string,
  textEmbedding: number[] | null,
  limit = 60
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
  const scoreMap = new Map<number, { rrf: number; sources: Set<'fts' | 'semantic'>; distance?: number }>();

  const ftsQuery = sanitizeFtsQuery(parsed.freeText);
  if (ftsQuery) {
    try {
      const ftsRows = libraryDb
        .prepare(
          `SELECT f.rowid AS rowid
           FROM fts_media f
           JOIN media_items m ON m.rowid = f.rowid
           WHERE fts_media MATCH ? AND ${whereSql}
           ORDER BY bm25(fts_media) ASC
           LIMIT 80`
        )
        .all(ftsQuery, ...params) as Array<{ rowid: number }>;

      ftsRows.forEach((r, idx) => {
        if (allowedRowIds && !allowedRowIds.has(r.rowid)) return;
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
    // Reject unrelated noise matches (vec_media uses cosine distance = 1 - cosine_similarity)
    const MAX_SEMANTIC_COSINE_DISTANCE = 0.84;
    const f32 = new Float32Array(textEmbedding);
    const vecLimit = allowedRowIds ? Math.min(1000, Math.max(80, limit * 8)) : 80;
    const vecRows = (
      vectorsDb
        .prepare('SELECT media_rowid, distance FROM vec_media WHERE embedding MATCH ? ORDER BY distance LIMIT ?')
        .all(Buffer.from(f32.buffer), vecLimit) as Array<{ media_rowid: number | bigint; distance: number }>
    ).filter((r) => Number.isFinite(r.distance) && r.distance <= MAX_SEMANTIC_COSINE_DISTANCE);

    const filteredVecRows = allowedRowIds
      ? vecRows.filter((r) => allowedRowIds!.has(Number(r.media_rowid)))
      : vecRows;

    filteredVecRows.slice(0, 80).forEach((r, idx) => {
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

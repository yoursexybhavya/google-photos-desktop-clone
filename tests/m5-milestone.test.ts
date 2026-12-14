import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { PlatformBridge } from '../src/shared/platform-bridge';
import { hybridSearch, parseStructuredSearchQuery, upsertMediaEmbedding } from '../src/main/ai/vector-search';
import { openDatabases } from '../src/main/db/database';
import { rebuildFtsRow } from '../src/main/db/fts-sync';
import { registerWatchRoot, scanWatchRoot } from '../src/main/indexer/fast-reconnect';
import { createAlbum, listAlbums, renameAlbum } from '../src/main/ipc/albums-ipc';
import { runHybridSearch } from '../src/main/ipc/search-ipc';
import {
  getMediaDetail,
  getTimelineBuckets,
  getTimelineLevelSummaries,
  getTimelineRange,
  updateMediaMetadata,
} from '../src/main/ipc/timeline-ipc';

const stubServer = {
  getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/media/${id}?tier=${tier}`,
};

function makeUnitVec(hotDim: number, secondaryDim?: number): number[] {
  const vec = new Array<number>(512).fill(0);
  vec[hotDim % 512] = 1.0;
  if (secondaryDim !== undefined) vec[secondaryDim % 512] = 0.25;
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => v / norm);
}

function seedVolumeAndRoot(db: ReturnType<typeof openDatabases>['libraryDb'], mountPath: string): void {
  const now = Date.now();
  db.prepare(
    'INSERT INTO volumes (volume_id, display_name, fs_type, is_online, last_mount_path, last_seen_at) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('v1', 'TestVol', 'apfs', mountPath, now);
  db.prepare('INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES (?, ?, ?, ?)').run(
    'r1',
    'v1',
    'Photos',
    'Photos'
  );
}

function insertMedia(
  db: ReturnType<typeof openDatabases>['libraryDb'],
  opts: {
    id: string;
    filename: string;
    relPath?: string;
    mediaType?: 'photo' | 'video' | 'raw' | 'gif';
    ts?: number | null;
    tzOffsetSec?: number | null;
    isFav?: number;
    isArchived?: number;
    isTrashed?: number;
    isScreen?: number;
    isDoc?: number;
    isHidden?: number;
    country?: string | null;
    region?: string | null;
    city?: string | null;
  }
): number {
  const now = Date.now();
  const res = db
    .prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
        exif_orientation, capture_ts_utc, tz_offset_sec, date_source, date_confidence,
        place_country, place_region, place_city,
        is_favorite, is_archived, is_trashed, is_screenshot, is_document, is_hidden_companion, indexed_at
      ) VALUES (?, 'v1', 'r1', ?, ?, '.jpg', 'image/jpeg', ?, 2048, 1, ?, 1200, 900, 1.3333, 1, ?, ?, 'exif_dto', 1.0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      opts.id,
      opts.relPath ?? `Photos/${opts.filename}`,
      opts.filename,
      opts.mediaType ?? 'photo',
      `xxh3-${opts.id}`,
      opts.ts === undefined ? now : opts.ts,
      opts.tzOffsetSec ?? 0,
      opts.country ?? null,
      opts.region ?? null,
      opts.city ?? null,
      opts.isFav ?? 0,
      opts.isArchived ?? 0,
      opts.isTrashed ?? 0,
      opts.isScreen ?? 0,
      opts.isDoc ?? 0,
      opts.isHidden ?? 0,
      now
    );
  return Number(res.lastInsertRowid);
}

function testSchemaV4AndIdempotentMigration(tempDir: string): void {
  // 1. Fresh creation includes V4 columns and schema_migrations version 4
  const freshDir = path.join(tempDir, 'db-v4-fresh');
  const fresh = openDatabases(freshDir);
  try {
    const cols = fresh.libraryDb.prepare('PRAGMA table_info(media_items)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    for (const expectedCol of ['custom_title', 'custom_caption', 'custom_keywords_json', 'date_offset_sec']) {
      assert.ok(colNames.has(expectedCol), `Fresh V4 schema missing column ${expectedCol}`);
    }
    const v4Row = fresh.libraryDb.prepare('SELECT version FROM schema_migrations WHERE version = 4').get() as
      | { version: number }
      | undefined;
    assert.equal(v4Row?.version, 4);
  } finally {
    fresh.close();
  }

  // 2. Simulate pre-V4 (V3) database without the 4 columns, then migrate twice idempotently
  const v3Dir = path.join(tempDir, 'db-v3-upgrade');
  fs.mkdirSync(v3Dir, { recursive: true });
  const schemaPath = path.resolve(process.cwd(), 'src/main/db/schema.sql');
  const rawSchema = fs.readFileSync(schemaPath, 'utf8');
  const v3Schema = rawSchema
    .replace(/^\s*custom_title\s+TEXT,\s*$/gm, '')
    .replace(/^\s*custom_caption\s+TEXT,\s*$/gm, '')
    .replace(/^\s*custom_keywords_json\s+TEXT,\s*$/gm, '')
    .replace(/^\s*date_offset_sec\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0,\s*$/gm, '');

  const v3Db = new Database(path.join(v3Dir, 'library.sqlite'));
  try {
    v3Db.exec(v3Schema);
    seedVolumeAndRoot(v3Db, path.join(tempDir, 'SrcV3'));
    insertMedia(v3Db, { id: 'v3-item', filename: 'V3_001.jpg', ts: Date.UTC(2023, 5, 1, 10, 0, 0) });
    v3Db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, 1), (3, 1)').run();

    const preCols = new Set(
      (v3Db.prepare('PRAGMA table_info(media_items)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    assert.equal(preCols.has('custom_title'), false);
    assert.equal(preCols.has('date_offset_sec'), false);
  } finally {
    v3Db.close();
  }

  const migrated1 = openDatabases(v3Dir);
  try {
    const row = migrated1.libraryDb
      .prepare(
        'SELECT filename, custom_title, custom_caption, custom_keywords_json, date_offset_sec FROM media_items WHERE media_id = ?'
      )
      .get('v3-item') as {
      filename: string;
      custom_title: string | null;
      custom_caption: string | null;
      custom_keywords_json: string | null;
      date_offset_sec: number;
    };
    assert.equal(row.filename, 'V3_001.jpg');
    assert.equal(row.custom_title, null);
    assert.equal(row.custom_caption, null);
    assert.equal(row.custom_keywords_json, null);
    assert.equal(row.date_offset_sec, 0);
    const v4 = migrated1.libraryDb.prepare('SELECT version FROM schema_migrations WHERE version = 4').get() as
      | { version: number }
      | undefined;
    assert.equal(v4?.version, 4);
  } finally {
    migrated1.close();
  }

  // Second openDatabases call must remain idempotent
  const migrated2 = openDatabases(v3Dir);
  try {
    const detail = getMediaDetail(migrated2.libraryDb, stubServer, 'v3-item');
    assert.ok(detail);
    assert.equal(detail.dateOffsetSec, 0);
    assert.deepEqual(detail.keywords, []);
  } finally {
    migrated2.close();
  }
}

function testMetadataUpdateReversibleOffsetAndFts(tempDir: string): void {
  const dbs = openDatabases(path.join(tempDir, 'db-metadata'));
  try {
    const { libraryDb } = dbs;
    seedVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcMeta'));

    const origTs = Date.UTC(2024, 4, 10, 12, 0, 0);
    insertMedia(libraryDb, { id: 'm-edit', filename: 'IMG_EDIT.jpg', ts: origTs });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, updated_at) VALUES (?, 'tier_b_cli', ?, ?, ?, ?)"
      )
      .run('m-edit', 'BOARDING PASS 42', JSON.stringify(['airport']), 'AI Sunset Terminal', Date.now());
    rebuildFtsRow(libraryDb, 'm-edit');

    const updated = updateMediaMetadata(libraryDb, stubServer, 'm-edit', {
      title: '  Kyoto Shrine  ',
      caption: 'Evening lantern walk',
      keywords: ['temple', 'lantern', 'temple', '   '],
      dateOffsetSec: 3600,
    });
    assert.ok(updated);
    assert.equal(updated.title, 'Kyoto Shrine');
    assert.equal(updated.caption, 'Evening lantern walk');
    assert.equal(updated.aiCaption, 'AI Sunset Terminal');
    assert.deepEqual(updated.keywords, ['temple', 'lantern']);
    assert.equal(updated.dateOffsetSec, 3600);
    assert.equal(updated.captureTsUtc, origTs + 3600 * 1000);

    // ai_annotations.caption must remain intact
    const aiRow = libraryDb.prepare('SELECT caption FROM ai_annotations WHERE media_id = ?').get('m-edit') as {
      caption: string;
    };
    assert.equal(aiRow.caption, 'AI Sunset Terminal');

    // FTS5 search matches custom title, custom caption, custom keywords, AND preserved AI text
    for (const term of ['Kyoto', 'lantern', 'walk', 'temple', 'Terminal', 'BOARDING']) {
      const hit = libraryDb
        .prepare('SELECT rowid FROM fts_media WHERE fts_media MATCH ?')
        .all(`"${term}"*`) as Array<{ rowid: number }>;
      assert.equal(hit.length, 1, `Expected FTS5 match for "${term}"`);
    }

    // Revert dateOffsetSec back to 0 -> exact restoration of capture_ts_utc
    const reverted = updateMediaMetadata(libraryDb, stubServer, 'm-edit', { dateOffsetSec: 0 });
    assert.ok(reverted);
    assert.equal(reverted.dateOffsetSec, 0);
    assert.equal(reverted.captureTsUtc, origTs);
    assert.equal(reverted.title, 'Kyoto Shrine');

    // Clear custom fields -> AI caption remains searchable, custom terms removed from FTS5
    const cleared = updateMediaMetadata(libraryDb, stubServer, 'm-edit', {
      title: '   ',
      caption: null,
      keywords: [],
    });
    assert.ok(cleared);
    assert.equal(cleared.title, null);
    assert.equal(cleared.caption, null);
    assert.equal(cleared.aiCaption, 'AI Sunset Terminal');
    assert.deepEqual(cleared.keywords, []);

    assert.equal(
      (libraryDb.prepare('SELECT rowid FROM fts_media WHERE fts_media MATCH ?').all('"Kyoto"*') as unknown[]).length,
      0
    );
    assert.equal(
      (libraryDb.prepare('SELECT rowid FROM fts_media WHERE fts_media MATCH ?').all('"Terminal"*') as unknown[]).length,
      1
    );

    assert.equal(updateMediaMetadata(libraryDb, stubServer, 'does-not-exist', { title: 'Nope' }), null);
  } finally {
    dbs.close();
  }
}

async function testFastReconnectPreservesDateOffset(tempDir: string): Promise<void> {
  const srcRoot = path.join(tempDir, 'SrcReconnect');
  const photoPath = path.join(srcRoot, 'IMG_RESCAN.jpg');
  fs.mkdirSync(srcRoot, { recursive: true });
  fs.writeFileSync(photoPath, 'initial-jpeg-payload');

  const rawExifTs = Date.UTC(2025, 1, 20, 8, 30, 0);
  const mockBridge = {
    resolveVolume: async (folderPath: string) => ({
      volumeId: 'vol-reconnect-1',
      displayName: 'ReconnectVol',
      fsType: 'apfs',
      isExternal: false,
      isReadOnly: false,
      mountPath: folderPath,
      relativeRootPath: '',
      totalBytes: 1_000_000_000,
    }),
    hashFiles: async (paths: string[]) =>
      paths.map((p) => ({ path: p, partialHashXxh3: `hash-${fs.statSync(p).size}` })),
    extractMetadataBatch: async (paths: string[]) =>
      paths.map((p) => ({
        path: p,
        sniffedMime: 'image/jpeg',
        mediaType: 'photo' as const,
        partialHashXxh3: `hash-${fs.statSync(p).size}`,
        width: 800,
        height: 600,
        exifOrientation: 1,
        durationMs: null,
        rawDates: {
          dateTimeOriginal: '2025:02:20 08:30:00',
          offsetTimeOriginal: 'Z',
        },
        gpsLat: null,
        gpsLon: null,
        gpsAltM: null,
        geoSource: null,
        cameraMake: 'Apple',
        cameraModel: 'iPhone',
        exifJson: null,
        contentIdentifier: null,
      })),
  } as unknown as PlatformBridge;

  const dbs = openDatabases(path.join(tempDir, 'db-reconnect'));
  try {
    const { libraryDb } = dbs;
    const reg = await registerWatchRoot(libraryDb, mockBridge, srcRoot);
    const scan1 = await scanWatchRoot(libraryDb, mockBridge, reg.rootId);
    assert.equal(scan1.newlyIndexed, 1);

    const item = libraryDb.prepare('SELECT media_id, capture_ts_utc, date_offset_sec FROM media_items').get() as {
      media_id: string;
      capture_ts_utc: number;
      date_offset_sec: number;
    };
    assert.equal(item.capture_ts_utc, rawExifTs);
    assert.equal(item.date_offset_sec, 0);

    // Apply +7200s offset (+2 hours)
    updateMediaMetadata(libraryDb, stubServer, item.media_id, { dateOffsetSec: 7200 });

    // Modify file size + mtime to force Step 4 ON CONFLICT(volume_id, relative_path) DO UPDATE
    fs.writeFileSync(photoPath, 'modified-jpeg-payload-with-extra-bytes');
    const futureTime = new Date(Date.now() + 10_000);
    fs.utimesSync(photoPath, futureTime, futureTime);

    const scan2 = await scanWatchRoot(libraryDb, mockBridge, reg.rootId);
    assert.equal(scan2.newlyIndexed, 1);

    const afterRescan = libraryDb
      .prepare('SELECT capture_ts_utc, date_offset_sec FROM media_items WHERE media_id = ?')
      .get(item.media_id) as { capture_ts_utc: number; date_offset_sec: number };
    assert.equal(afterRescan.date_offset_sec, 7200);
    assert.equal(afterRescan.capture_ts_utc, rawExifTs + 7200 * 1000);
  } finally {
    dbs.close();
  }
}

function testTimelineSummariesAndPhotosFilter(tempDir: string): void {
  const dbs = openDatabases(path.join(tempDir, 'db-timeline'));
  try {
    const { libraryDb } = dbs;
    seedVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcTl'));

    insertMedia(libraryDb, { id: 'p-26-jun-1', filename: 'J1.jpg', mediaType: 'photo', ts: Date.UTC(2026, 5, 12, 10) });
    insertMedia(libraryDb, { id: 'p-26-jun-2', filename: 'J2.dng', mediaType: 'raw', ts: Date.UTC(2026, 5, 10, 10) });
    insertMedia(libraryDb, { id: 'v-26-jun', filename: 'V1.mp4', mediaType: 'video', ts: Date.UTC(2026, 5, 11, 10) });
    insertMedia(libraryDb, { id: 'g-26-may', filename: 'G1.gif', mediaType: 'gif', ts: Date.UTC(2026, 4, 8, 10) });
    insertMedia(libraryDb, { id: 'p-25-nov', filename: 'N1.jpg', mediaType: 'photo', ts: Date.UTC(2025, 10, 3, 10) });
    insertMedia(libraryDb, { id: 'p-undated', filename: 'U1.jpg', mediaType: 'photo', ts: null });
    // Excluded items
    insertMedia(libraryDb, { id: 'p-trashed', filename: 'T1.jpg', mediaType: 'photo', ts: Date.UTC(2026, 5, 15, 10), isTrashed: 1 });
    insertMedia(libraryDb, { id: 'p-arch', filename: 'A1.jpg', mediaType: 'photo', ts: Date.UTC(2026, 5, 16, 10), isArchived: 1 });
    insertMedia(libraryDb, { id: 'p-hidden', filename: 'H1.jpg', mediaType: 'photo', ts: Date.UTC(2026, 5, 17, 10), isHidden: 1 });

    // 'photos' filter includes photo + raw + gif, excludes video & trashed/archived/hidden
    const photoBuckets = getTimelineBuckets(libraryDb, 'photos');
    const photoItems = getTimelineRange(libraryDb, stubServer, 0, 100, 'photos');
    assert.deepEqual(
      photoItems.map((i) => i.id),
      ['p-26-jun-1', 'p-26-jun-2', 'g-26-may', 'p-25-nov', 'p-undated']
    );
    assert.equal(
      photoBuckets.reduce((acc, b) => acc + b.count, 0),
      5
    );

    const libYears = getTimelineLevelSummaries(libraryDb, stubServer, 'years', 'library');
    assert.deepEqual(
      libYears.map((y) => ({ key: y.key, count: y.count, startOffset: y.startOffset, firstMonthKey: y.firstMonthKey })),
      [
        { key: '2026', count: 4, startOffset: 0, firstMonthKey: '2026-06' },
        { key: '2025', count: 1, startOffset: 4, firstMonthKey: '2025-11' },
        { key: 'undated', count: 1, startOffset: 5, firstMonthKey: 'undated' },
      ]
    );
    assert.equal(libYears[0].coverThumbUrl, stubServer.getMediaUrl('p-26-jun-1', 'grid'));

    const libMonths = getTimelineLevelSummaries(libraryDb, stubServer, 'months', 'library');
    const libBuckets = getTimelineBuckets(libraryDb, 'library');
    assert.deepEqual(
      libMonths.map((m) => ({ key: m.key, count: m.count, startOffset: m.startOffset })),
      libBuckets.map((b) => ({ key: b.bucketKey, count: b.count, startOffset: b.startOffset }))
    );

    const photosYears = getTimelineLevelSummaries(libraryDb, stubServer, 'years', 'photos');
    assert.equal(photosYears.find((y) => y.key === '2026')?.count, 3);
  } finally {
    dbs.close();
  }
}

async function testStructuredSearchParserAndHybridSearch(tempDir: string): Promise<void> {
  // 1. Table-driven parser cases
  const parserCases: Array<{
    query: string;
    expected: ReturnType<typeof parseStructuredSearchQuery>;
  }> = [
    {
      query: 'person:Alice',
      expected: { persons: ['Alice'], places: [], types: [], years: [], freeText: '', hasStructuredFilters: true },
    },
    {
      query: 'place:"San Francisco" TYPE:Videos year:2024',
      expected: {
        persons: [],
        places: ['San Francisco'],
        types: ['video'],
        years: [2024],
        freeText: '',
        hasStructuredFilters: true,
      },
    },
    {
      query: "PERSON:'Bob Smith' type:screenshot type:receipt golden gate",
      expected: {
        persons: ['Bob Smith'],
        places: [],
        types: ['screenshot', 'receipt'],
        years: [],
        freeText: 'golden gate',
        hasStructuredFilters: true,
      },
    },
    {
      query: 'year:24 type:unknown plain text',
      expected: {
        persons: [],
        places: [],
        types: [],
        years: [],
        freeText: 'year:24 type:unknown plain text',
        hasStructuredFilters: false,
      },
    },
    {
      query: 'person:',
      expected: { persons: [], places: [], types: [], years: [], freeText: '', hasStructuredFilters: false },
    },
    {
      query: 'person:""',
      expected: { persons: [], places: [], types: [], years: [], freeText: '', hasStructuredFilters: false },
    },
    {
      query: 'place:""',
      expected: { persons: [], places: [], types: [], years: [], freeText: '', hasStructuredFilters: false },
    },
  ];
  for (const tc of parserCases) {
    assert.deepEqual(parseStructuredSearchQuery(tc.query), tc.expected, `Failed parseStructuredSearchQuery for "${tc.query}"`);
  }

  // 2. Hybrid search + pre-fusion filtering + runHybridSearch textEmbed skip
  const dbDir = path.join(tempDir, 'db-search');
  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb, vectorsDb } = dbs;
    seedVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcSearch'));

    // Create dummy text model files so runHybridSearch would call textEmbed if freeText !== ''
    const modelsDir = path.join(dbDir, 'models');
    fs.mkdirSync(path.join(modelsDir, 'mobileclip_s2_text.mlmodelc'), { recursive: true });
    fs.writeFileSync(path.join(modelsDir, 'tokenizer.json'), '{}');

    const sfPhotoRid = insertMedia(libraryDb, {
      id: 'sf-alice-2024',
      filename: 'SF_01.jpg',
      mediaType: 'photo',
      ts: Date.UTC(2024, 6, 4, 15, 0, 0),
      country: 'United States',
      region: 'California',
      city: 'San Francisco',
    });
    const tokyoVidRid = insertMedia(libraryDb, {
      id: 'tokyo-vid-2025',
      filename: 'TK_VID.mov',
      mediaType: 'video',
      ts: Date.UTC(2025, 2, 10, 10, 0, 0),
      country: 'Japan',
      region: 'Tokyo',
      city: 'Tokyo',
    });
    const screenRid = insertMedia(libraryDb, {
      id: 'screen-2024',
      filename: 'Screen.png',
      mediaType: 'photo',
      ts: Date.UTC(2024, 1, 1, 10, 0, 0),
      isScreen: 1,
    });
    const receiptRid = insertMedia(libraryDb, {
      id: 'receipt-2024',
      filename: 'Receipt.jpg',
      mediaType: 'photo',
      ts: Date.UTC(2024, 3, 5, 10, 0, 0),
      isDoc: 1,
    });
    const blockedRid = insertMedia(libraryDb, {
      id: 'blocked-only',
      filename: 'Blocked.jpg',
      mediaType: 'photo',
      ts: Date.UTC(2024, 8, 1, 10, 0, 0),
    });

    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, ?, ?, ?)"
      )
      .run('receipt-2024', 'COFFEE RECEIPT TOTAL $9.50', JSON.stringify(['receipt']), 'Coffee receipt', 'receipt', Date.now());
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, ?, ?, ?)"
      )
      .run('tokyo-vid-2025', null, JSON.stringify(['beach']), 'AI Tokyo beach video', null, Date.now());
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, ?, ?, ?)"
      )
      .run('sf-alice-2024', null, JSON.stringify(['bridge']), 'AI bridge view', null, Date.now());

    // Custom metadata on sf-alice-2024 to test snippet priority (custom_caption > custom_title > ai_caption)
    updateMediaMetadata(libraryDb, stubServer, 'sf-alice-2024', {
      title: 'Custom Golden Gate Title',
      caption: 'Custom Foggy Bridge Caption',
    });

    const zeroBlob = Buffer.alloc(512 * 4);
    libraryDb
      .prepare(
        "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cl-alice', 'Alice', 'f-a', 'human', 'none', ?, 1, 1), ('cl-mallory', 'Mallory', 'f-m', 'human', 'blocked', ?, 1, 1)"
      )
      .run(zeroBlob, zeroBlob);
    libraryDb
      .prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-a', 'sf-alice-2024', 'cl-alice', '{}', 0.9, ?, 1), ('f-m', 'blocked-only', 'cl-mallory', '{}', 0.9, ?, 1)"
      )
      .run(zeroBlob, zeroBlob);

    for (const id of ['sf-alice-2024', 'tokyo-vid-2025', 'screen-2024', 'receipt-2024', 'blocked-only']) {
      rebuildFtsRow(libraryDb, id);
    }

    // Vector embeddings: tokyoVidRid is an EXACT match for beachVec, sfPhotoRid is a partial match
    const beachVec = makeUnitVec(7);
    upsertMediaEmbedding(vectorsDb, tokyoVidRid, beachVec);
    upsertMediaEmbedding(vectorsDb, sfPhotoRid, makeUnitVec(7, 15));
    upsertMediaEmbedding(vectorsDb, screenRid, makeUnitVec(90));
    upsertMediaEmbedding(vectorsDb, receiptRid, makeUnitVec(120));
    upsertMediaEmbedding(vectorsDb, blockedRid, makeUnitVec(200));

    const textEmbedCalls: string[] = [];
    const spyBridge = {
      textEmbed: async (req: { text: string }) => {
        textEmbedCalls.push(req.text);
        return { embedding: beachVec };
      },
    } as unknown as PlatformBridge;

    // Structured-only queries MUST skip textEmbed and return accurate SQL matches
    const aliceHits = await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'person:Alice');
    assert.deepEqual(aliceHits.map((h) => h.id), ['sf-alice-2024']);
    assert.equal(aliceHits[0].snippet, 'Custom Foggy Bridge Caption');

    assert.deepEqual(
      (await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'place:"San Francisco"')).map((h) => h.id),
      ['sf-alice-2024']
    );
    assert.deepEqual(
      (await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'type:video')).map((h) => h.id),
      ['tokyo-vid-2025']
    );
    assert.deepEqual(
      (await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'type:screenshot')).map((h) => h.id),
      ['screen-2024']
    );
    assert.deepEqual(
      (await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'type:receipt')).map((h) => h.id),
      ['receipt-2024']
    );
    const yr2024Hits = await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'year:2024');
    assert.deepEqual(new Set(yr2024Hits.map((h) => h.id)), new Set(['sf-alice-2024', 'screen-2024', 'receipt-2024', 'blocked-only']));
    assert.deepEqual(
      (await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'person:Mallory')),
      [],
      'Blocked person clusters must be excluded from person: search'
    );
    for (const noMatchQuery of [
      'person:',
      'person:""',
      'place:""',
      'person:a%b_c',
      'person:a%e',
      'person:a_ice',
      'place:a\\b',
      'place:san%co',
    ]) {
      assert.deepEqual(
        await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, noMatchQuery),
        [],
        `Query "${noMatchQuery}" must return [] without matching unrelated items`
      );
    }
    assert.equal(textEmbedCalls.length, 0, 'Empty prefix and structured-only queries must NOT call bridge.textEmbed');

    // Combined structured + freeText: embeds ONLY freeText ('beach'), pre-fusion filters out tokyo-vid-2025!
    const sfBeachHits = await runHybridSearch(
      libraryDb,
      vectorsDb,
      spyBridge,
      stubServer,
      dbDir,
      'place:"San Francisco" beach'
    );
    assert.deepEqual(textEmbedCalls, ['beach']);
    assert.deepEqual(sfBeachHits.map((h) => h.id), ['sf-alice-2024']);

    // Impossible structured filter short-circuits without returning vector hits
    const noHits = hybridSearch(libraryDb, vectorsDb, stubServer, 'place:"Atlantis" beach', beachVec, 20);
    assert.deepEqual(noHits, []);

    // Year-boundary tz_offset_sec rollover: 2023-12-31T23:30:00Z +05:30 (19800s) -> 2024-01-01 05:00 local -> year:2024, NOT year:2023
    insertMedia(libraryDb, {
      id: 'ist-rollover-2024',
      filename: 'IST_NYE.jpg',
      mediaType: 'photo',
      ts: Date.UTC(2023, 11, 31, 23, 30, 0),
      tzOffsetSec: 19800,
    });
    rebuildFtsRow(libraryDb, 'ist-rollover-2024');
    const yr2024WithRollover = await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'year:2024');
    assert.ok(
      yr2024WithRollover.some((h) => h.id === 'ist-rollover-2024'),
      '2023-12-31T23:30:00Z with tzOffsetSec=19800 must match year:2024'
    );
    const yr2023Hits = await runHybridSearch(libraryDb, vectorsDb, spyBridge, stubServer, dbDir, 'year:2023');
    assert.equal(
      yr2023Hits.some((h) => h.id === 'ist-rollover-2024'),
      false,
      '2023-12-31T23:30:00Z with tzOffsetSec=19800 must NOT match year:2023'
    );
    assert.deepEqual(textEmbedCalls, ['beach']);
  } finally {
    dbs.close();
  }
}

function testAlbumBlankRenamePreservation(tempDir: string): void {
  const dbs = openDatabases(path.join(tempDir, 'db-albums'));
  try {
    const { libraryDb } = dbs;
    const albumId = createAlbum(libraryDb, 'Summer Trip', 'Initial notes');

    renameAlbum(libraryDb, albumId, '   ');
    renameAlbum(libraryDb, albumId, '');
    let album = listAlbums(libraryDb, stubServer).find((a) => a.albumId === albumId);
    assert.equal(album?.title, 'Summer Trip');
    assert.equal(album?.description, 'Initial notes');

    renameAlbum(libraryDb, albumId, '   ', 'Updated notes');
    album = listAlbums(libraryDb, stubServer).find((a) => a.albumId === albumId);
    assert.equal(album?.title, 'Summer Trip');
    assert.equal(album?.description, 'Updated notes');

    renameAlbum(libraryDb, albumId, '  Autumn Trip  ', 'Updated notes');
    album = listAlbums(libraryDb, stubServer).find((a) => a.albumId === albumId);
    assert.equal(album?.title, 'Autumn Trip');
  } finally {
    dbs.close();
  }
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-m5-'));
  try {
    testSchemaV4AndIdempotentMigration(tempDir);
    testMetadataUpdateReversibleOffsetAndFts(tempDir);
    await testFastReconnectPreservesDateOffset(tempDir);
    testTimelineSummariesAndPhotosFilter(tempDir);
    await testStructuredSearchParserAndHybridSearch(tempDir);
    testAlbumBlankRenamePreservation(tempDir);
    console.log(JSON.stringify({ m5MilestoneCheck: 'PASS' }));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

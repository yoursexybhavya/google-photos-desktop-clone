import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlatformBridge } from '../src/shared/platform-bridge';
import { runDedupePass } from '../src/main/ai/bk-tree-dedupe';
import { ThumbCacheManager } from '../src/main/cache/thumb-cache';
import { applyV2DocumentCleanupMigration, openDatabases } from '../src/main/db/database';
import { rebuildFtsRow } from '../src/main/db/fts-sync';
import { copySingleMediaFile } from '../src/main/export/folder-exporter';
import { assignIncrementalFaces, clusterAllFaces, float32ArrayToBlob } from '../src/main/faces/clusterer';
import { runPairingPass } from '../src/main/indexer/pairing';
import { answerAskPhotos, buildExploreSummary, getExploreCategoryItems } from '../src/main/ipc/ai-org-ipc';
import { pickExportDestination } from '../src/main/ipc/albums-ipc';
import { getPersonFaces, getPersonMedia, listPersonClusters, mergePersonClusters, mergePersonClustersBatch } from '../src/main/ipc/people-ipc';
import { getCityItems, getViewportPlacesItems } from '../src/main/ipc/places-ipc';
import { keepDuplicatePick, runTierAIndexing } from '../src/main/ipc/search-ipc';
import {
  getMediaDetail,
  getTimelineBuckets,
  getTimelineRange,
  performDownloadItem,
  prepareCopyImageFile,
  resolveDownloadSource,
  resolveRevealPath,
  revertMediaEdit,
  saveMediaEdit,
  syncAffectedPersonClusterCounts,
  syncAllPersonClusterCounts,
} from '../src/main/ipc/timeline-ipc';
import { LocalMediaServer } from '../src/main/media-server';
import { createDefaultEditState } from '../src/shared/photo-editor';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/platform/platform-factory';
import { getSmartCollectionCounts, refreshBaselineSmartFlags } from '../src/main/utils/smart-collections';

const stubServer = {
  getMediaUrl: (id: string, tier = 'grid') => `http://127.0.0.1:1/media/${id}?tier=${tier}`,
  getFaceUrl: (faceId: string) => `http://127.0.0.1:1/face/${faceId}`,
};

function seedBaseVolumeAndRoot(db: ReturnType<typeof openDatabases>['libraryDb'], mountPath: string): void {
  const now = Date.now();
  db.prepare(
    'INSERT INTO volumes (volume_id, display_name, fs_type, is_online, last_mount_path, last_seen_at) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('v1', 'TestVol', 'apfs', mountPath, now);
  db.prepare(
    'INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES (?, ?, ?, ?)'
  ).run('r1', 'v1', 'Photos', 'Photos');
}

function insertMedia(
  db: ReturnType<typeof openDatabases>['libraryDb'],
  opts: {
    id: string;
    relPath: string;
    filename: string;
    ext?: string;
    mime?: string;
    mediaType?: 'photo' | 'video' | 'raw' | 'gif';
    orientation?: number;
    ts?: number | null;
    tzOffsetSec?: number | null;
    indexedAt?: number;
    sizeBytes?: number;
    sha256?: string | null;
    width?: number;
    height?: number;
    durationMs?: number | null;
    isFav?: number;
    isArchived?: number;
    isTrashed?: number;
    isScreen?: number;
    isDoc?: number;
    isHidden?: number;
    stackId?: string | null;
    lat?: number | null;
    lon?: number | null;
    country?: string | null;
    region?: string | null;
    city?: string | null;
    geoSource?: string | null;
  }
): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO media_items (
      media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
      media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, full_hash_sha256, width, height, aspect_ratio,
      exif_orientation, duration_ms, capture_ts_utc, tz_offset_sec, date_source, date_confidence,
      gps_lat, gps_lon, geo_source, place_country, place_region, place_city,
      stack_id, is_favorite, is_archived, is_trashed, is_screenshot, is_document, is_hidden_companion, indexed_at
    ) VALUES (?, 'v1', 'r1', ?, ?, ?, ?, ?, ?, 1, 'h', ?, ?, ?, 1.0, ?, ?, ?, ?, 'exif_dto', 1.0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    opts.id,
    opts.relPath,
    opts.filename,
    opts.ext ?? '.jpg',
    opts.mime ?? 'image/jpeg',
    opts.mediaType ?? 'photo',
    opts.sizeBytes ?? 1024,
    opts.sha256 ?? null,
    opts.width ?? 1000,
    opts.height ?? 1000,
    opts.orientation ?? 1,
    opts.durationMs ?? null,
    opts.ts === undefined ? now : opts.ts,
    opts.tzOffsetSec ?? null,
    opts.lat ?? null,
    opts.lon ?? null,
    opts.geoSource ?? (opts.lat !== undefined && opts.lat !== null ? 'exif' : null),
    opts.country ?? null,
    opts.region ?? null,
    opts.city ?? null,
    opts.stackId ?? null,
    opts.isFav ?? 0,
    opts.isArchived ?? 0,
    opts.isTrashed ?? 0,
    opts.isScreen ?? 0,
    opts.isDoc ?? 0,
    opts.isHidden ?? 0,
    opts.indexedAt ?? now
  );
}

function testV2MigrationAndSmartCollections(tempDir: string): void {
  const dbDir = path.join(tempDir, 'db-v2');
  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'Src'));

    // Check face indices exist
    const idxRows = libraryDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_faces_cluster', 'idx_faces_media')")
      .all() as Array<{ name: string }>;
    assert.equal(idxRows.length, 2, 'Expected idx_faces_cluster and idx_faces_media indices');

    // Pollute DB simulating pre-V2 rows
    insertMedia(libraryDb, {
      id: 'vid-doc',
      relPath: 'Photos/Documents/clip.mov',
      filename: 'clip.mov',
      ext: '.mov',
      mime: 'video/quicktime',
      mediaType: 'video',
      isDoc: 1,
    });
    insertMedia(libraryDb, {
      id: 'textile-face',
      relPath: 'Photos/IMG_001.jpg',
      filename: 'IMG_001.jpg',
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, 'document', ?)"
      )
      .run('textile-face', JSON.stringify(['textile', 'people', 'clothing']), Date.now());
    libraryDb
      .prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f1', 'textile-face', NULL, '{}', 0.9, X'00', 1)"
      )
      .run();

    insertMedia(libraryDb, {
      id: 'screen-polluted',
      relPath: 'Photos/FB_IMG_123.jpg',
      filename: 'FB_IMG_123.jpg',
      isDoc: 1,
      isScreen: 0,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, 'screenshot', ?)"
      )
      .run('screen-polluted', JSON.stringify(['screenshot']), Date.now());

    insertMedia(libraryDb, {
      id: 'real-receipt',
      relPath: 'Photos/IMG_002.jpg',
      filename: 'IMG_002.jpg',
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, 'receipt', ?)"
      )
      .run(
        'real-receipt',
        'ACME COFFEE SHOP RECEIPT\nSUBTOTAL $12.00\nTAX $1.20\nTOTAL $13.20',
        JSON.stringify(['document', 'receipt', 'printed_page']),
        Date.now()
      );

    insertMedia(libraryDb, {
      id: 'real-doc',
      relPath: 'Photos/IMG_003.jpg',
      filename: 'IMG_003.jpg',
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, 'document', ?)"
      )
      .run(
        'real-doc',
        'Software License Agreement Section 1.1 Terms and Conditions apply to all users.',
        JSON.stringify(['document', 'printed_page']),
        Date.now()
      );

    insertMedia(libraryDb, {
      id: 'folder-doc',
      relPath: 'Photos/Documents/scan.jpg',
      filename: 'scan.jpg',
      isDoc: 1,
    });

    insertMedia(libraryDb, {
      id: 'stray-null-ann-doc',
      relPath: 'Photos/IMG_999.jpg',
      filename: 'IMG_999.jpg',
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, NULL, ?)"
      )
      .run('stray-null-ann-doc', JSON.stringify(['outdoor', 'sky']), Date.now());

    // Iteration 2 boundary cases: root-relative Documents/, underscore filenames, .pdf, empty polluted receipt, sticky textile screenshot
    insertMedia(libraryDb, {
      id: 'top-docs-folder',
      relPath: 'Documents/scan_001.jpg',
      filename: 'scan_001.jpg',
      isDoc: 1,
    });
    insertMedia(libraryDb, {
      id: 'underscore-receipt',
      relPath: 'Photos/receipt_2025.jpg',
      filename: 'receipt_2025.jpg',
      isDoc: 1,
    });
    insertMedia(libraryDb, {
      id: 'underscore-invoice-pdf',
      relPath: 'Photos/invoice_123.pdf',
      filename: 'invoice_123.pdf',
      ext: '.pdf',
      mime: 'application/pdf',
      isDoc: 1,
    });
    insertMedia(libraryDb, {
      id: 'pdf-tax-return',
      relPath: 'Photos/tax_return_2025.pdf',
      filename: 'tax_return_2025.pdf',
      ext: '.pdf',
      mime: 'application/pdf',
      isDoc: 1,
    });
    insertMedia(libraryDb, {
      id: 'polluted-empty-receipt',
      relPath: 'Photos/IMG_100.jpg',
      filename: 'IMG_100.jpg',
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', '[]', 'receipt', ?)"
      )
      .run('polluted-empty-receipt', Date.now());

    insertMedia(libraryDb, {
      id: 'sticky-screen-textile',
      relPath: 'Photos/IMG_TEXTILE_SCREEN.jpg',
      filename: 'IMG_TEXTILE_SCREEN.jpg',
      isScreen: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, NULL, ?)"
      )
      .run('sticky-screen-textile', JSON.stringify(['textile', 'clothing', 'furniture']), Date.now());

    insertMedia(libraryDb, {
      id: 'vid-screen',
      relPath: 'Photos/VID_SCREEN.mov',
      filename: 'VID_SCREEN.mov',
      ext: '.mov',
      mime: 'video/quicktime',
      mediaType: 'video',
      isScreen: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, 'screenshot', ?)"
      )
      .run('vid-screen', JSON.stringify(['screenshot']), Date.now());

    insertMedia(libraryDb, {
      id: 'real-screen-name',
      relPath: 'Photos/Screenshot_2025.png',
      filename: 'Screenshot_2025.png',
      ext: '.png',
      mime: 'image/png',
      isScreen: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, NULL, ?)"
      )
      .run('real-screen-name', JSON.stringify(['indoor']), Date.now());

    // Run V2 migration twice to prove idempotency
    applyV2DocumentCleanupMigration(libraryDb);
    applyV2DocumentCleanupMigration(libraryDb);

    const getFlags = (id: string) =>
      libraryDb
        .prepare(
          'SELECT m.is_document, m.is_screenshot, a.doc_type FROM media_items m LEFT JOIN ai_annotations a ON a.media_id = m.media_id WHERE m.media_id = ?'
        )
        .get(id) as { is_document: number; is_screenshot: number; doc_type: string | null };

    assert.equal(getFlags('vid-doc').is_document, 0);
    assert.equal(getFlags('vid-screen').is_screenshot, 0);
    assert.equal(getFlags('vid-screen').doc_type, null);
    assert.equal(getFlags('sticky-screen-textile').is_screenshot, 0);
    assert.equal(getFlags('real-screen-name').is_screenshot, 1);
    assert.equal(getFlags('textile-face').is_document, 0);
    assert.equal(getFlags('textile-face').doc_type, null);
    assert.equal(getFlags('screen-polluted').is_screenshot, 1);
    assert.equal(getFlags('screen-polluted').is_document, 0);
    assert.equal(getFlags('real-receipt').is_document, 1);
    assert.equal(getFlags('real-receipt').doc_type, 'receipt');
    assert.equal(getFlags('real-doc').is_document, 1);
    assert.equal(getFlags('real-doc').doc_type, 'document');
    assert.equal(getFlags('folder-doc').is_document, 1);
    assert.equal(getFlags('stray-null-ann-doc').is_document, 0);
    assert.equal(getFlags('top-docs-folder').is_document, 1);
    assert.equal(getFlags('underscore-receipt').is_document, 1);
    assert.equal(getFlags('underscore-invoice-pdf').is_document, 1);
    assert.equal(getFlags('pdf-tax-return').is_document, 1);
    assert.equal(getFlags('polluted-empty-receipt').is_document, 0);
    assert.equal(getFlags('polluted-empty-receipt').doc_type, null);

    // Smart collection baseline flags must not make polluted rows sticky (has_ai=1 or has_faces=1) or mark videos as docs
    insertMedia(libraryDb, {
      id: 'sticky-has-ai',
      relPath: 'Photos/IMG_AI_SCREEN.jpg',
      filename: 'IMG_AI_SCREEN.jpg',
      isScreen: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', '', ?, NULL, ?)"
      )
      .run('sticky-has-ai', JSON.stringify(['indoor']), Date.now());

    insertMedia(libraryDb, {
      id: 'sticky-has-faces',
      relPath: 'Photos/IMG_FACE_SCREEN.jpg',
      filename: 'IMG_FACE_SCREEN.jpg',
      isScreen: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-sticky-screen', 'sticky-has-faces', NULL, '{}', 0.9, X'00', 1)"
      )
      .run();

    libraryDb.prepare('UPDATE media_items SET is_document = 1 WHERE media_id = ?').run('textile-face');
    libraryDb.prepare('UPDATE media_items SET is_screenshot = 1 WHERE media_id = ?').run('textile-face');
    refreshBaselineSmartFlags(libraryDb);
    assert.equal(getFlags('vid-doc').is_document, 0);
    assert.equal(getFlags('textile-face').is_document, 0);
    assert.equal(getFlags('textile-face').is_screenshot, 0);
    assert.equal(getFlags('sticky-screen-textile').is_screenshot, 0);
    assert.equal(getFlags('sticky-has-ai').is_screenshot, 0);
    assert.equal(getFlags('sticky-has-faces').is_screenshot, 0);
    assert.equal(getFlags('real-screen-name').is_screenshot, 1);
    assert.equal(getFlags('top-docs-folder').is_document, 1);
    assert.equal(getFlags('underscore-receipt').is_document, 1);
    assert.equal(getFlags('underscore-invoice-pdf').is_document, 1);
    assert.equal(getFlags('pdf-tax-return').is_document, 1);

    const counts = getSmartCollectionCounts(libraryDb);
    assert.equal(counts.documents, 7);
    assert.equal(counts.screenshots, 2); // screen-polluted + real-screen-name
  } finally {
    dbs.close();
  }
}

async function testExploreCategoriesAlbumsAndRag(tempDir: string): Promise<void> {
  const dbDir = path.join(tempDir, 'db-explore');
  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb, vectorsDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'Src2'));

    const nov14Ts = Date.UTC(2023, 10, 14, 12, 0, 0); // 1700000000-ish ms
    for (let i = 0; i < 45; i++) {
      const id = `sun-${i}`;
      insertMedia(libraryDb, {
        id,
        relPath: `Photos/SUN_${i}.jpg`,
        filename: `SUN_${i}.jpg`,
        ts: nov14Ts + i * 1000,
        isFav: i < 3 ? 1 : 0,
        isDoc: i === 0 ? 1 : 0,
        isScreen: i === 1 ? 1 : 0,
        lat: i < 4 ? 26.9 : null,
        lon: i < 4 ? 75.8 : null,
      });
      libraryDb
        .prepare(
          "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES (?, 'tier_a_vision', ?, ?, ?, ?)"
        )
        .run(
          id,
          i === 0 ? 'INVOICE TOTAL $55.00 RECEIPT NUMBER 9912' : null,
          JSON.stringify(['sunset', 'structure', 'material', 'wood_processed', 'textile', 'conveyance', 'portal', 'people', 'adult', 'clothing']),
          i === 0 ? 'receipt' : i === 2 ? 'screenshot' : null,
          Date.now()
        );
      rebuildFtsRow(libraryDb, id);
    }

    // Add archived, trashed, and hidden companion items that MUST be excluded
    insertMedia(libraryDb, {
      id: 'archived-fav',
      relPath: 'Photos/ARCH.jpg',
      filename: 'ARCH.jpg',
      isFav: 1,
      isArchived: 1,
    });
    insertMedia(libraryDb, {
      id: 'trashed-vid',
      relPath: 'Photos/TRASH.mov',
      filename: 'TRASH.mov',
      mediaType: 'video',
      isTrashed: 1,
    });
    insertMedia(libraryDb, {
      id: 'hidden-vid',
      relPath: 'Photos/HID.mov',
      filename: 'HID.mov',
      mediaType: 'video',
      isHidden: 1,
    });
    insertMedia(libraryDb, {
      id: 'live-vid',
      relPath: 'Photos/VID.mov',
      filename: 'VID.mov',
      mediaType: 'video',
    });

    const summary = buildExploreSummary(libraryDb, stubServer);
    for (const cat of summary.categories) {
      const catRes = getExploreCategoryItems(libraryDb, stubServer, cat.key);
      assert.equal(cat.count, catRes.totalCount, `totalCount mismatch for ${cat.key}`);
      assert.equal(cat.count, catRes.items.length, `items.length mismatch for ${cat.key}`);
    }

    const byKey = new Map(summary.categories.map((c) => [c.key, c.count]));
    assert.equal(byKey.get('favorites'), 3);
    assert.equal(byKey.get('videos'), 1);
    assert.equal(byKey.get('screenshots'), 2); // sun-1 (is_screenshot=1) + sun-2 (doc_type='screenshot')
    assert.equal(byKey.get('receipts'), 1);
    assert.equal(byKey.get('documents'), 1);
    assert.equal(byKey.get('places'), 4);

    // Utilities SmartCollectionCounts Screenshots must match Explore Screenshots
    const smartCounts = getSmartCollectionCounts(libraryDb);
    assert.equal(smartCounts.screenshots, byKey.get('screenshots'));
    assert.equal(smartCounts.documents, byKey.get('documents'));

    // Timeline filter buckets & ranges for 'screenshots' and 'documents' must also match Explore/SmartCounts
    const screenBuckets = getTimelineBuckets(libraryDb, 'screenshots');
    const screenTotal = screenBuckets.reduce((acc, b) => acc + b.count, 0);
    const screenItems = getTimelineRange(libraryDb, stubServer, 0, 100, 'screenshots');
    assert.equal(screenTotal, byKey.get('screenshots'));
    assert.equal(screenItems.length, byKey.get('screenshots'));

    const docBuckets = getTimelineBuckets(libraryDb, 'documents');
    const docTotal = docBuckets.reduce((acc, b) => acc + b.count, 0);
    const docItems = getTimelineRange(libraryDb, stubServer, 0, 100, 'documents');
    assert.equal(docTotal, byKey.get('documents'));
    assert.equal(docItems.length, byKey.get('documents'));

    // Noisy Vision tags must be excluded; sunset must be preserved with ALL 45 IDs (no 40 cap!)
    const tagNames = summary.topTags.map((t) => t.tag.toLowerCase());
    assert.ok(tagNames.includes('sunset'));
    for (const noisy of ['structure', 'material', 'wood processed', 'textile', 'conveyance', 'portal', 'people', 'adult', 'clothing']) {
      assert.ok(!tagNames.includes(noisy), `Noisy tag "${noisy}" should be filtered`);
    }
    const sunsetAlbum = summary.suggestedAlbums.find((a) => a.title.toLowerCase() === 'sunset');
    assert.ok(sunsetAlbum);
    assert.equal(sunsetAlbum.count, 45);
    assert.equal(sunsetAlbum.mediaIds.length, 45, 'Suggested album mediaIds must not be capped at 40');

    // Offline RAG date formatting must treat capture_ts_utc as milliseconds (2023-11-14, NOT year +57000)
    const noopBridge = {} as unknown as PlatformBridge;
    const rag = await answerAskPhotos(libraryDb, vectorsDb, noopBridge, stubServer, dbDir, 'sunset', 'offline');
    assert.ok(rag.answer.includes('2023-11-14'), `Expected 2023-11-14 date in RAG answer, got: ${rag.answer}`);

    // Boundary checks: non-finite limit/offset in getExploreCategoryItems & out-of-range capture_ts_utc in getTimelineBuckets
    const nanPlaces = getExploreCategoryItems(libraryDb, stubServer, 'places', Number.NaN, -5);
    assert.equal(nanPlaces.totalCount, 4);
    assert.equal(nanPlaces.items.length, 4);
    const infPlaces = getExploreCategoryItems(libraryDb, stubServer, 'places', Number.POSITIVE_INFINITY, Number.NaN);
    assert.equal(infPlaces.items.length, 4);

    insertMedia(libraryDb, {
      id: 'out-of-range-ts',
      relPath: 'Photos/OUT_OF_RANGE.jpg',
      filename: 'OUT_OF_RANGE.jpg',
      ts: 1e16,
    });
    const bucketsWithHugeTs = getTimelineBuckets(libraryDb, 'library');
    assert.ok(bucketsWithHugeTs.length > 0);
    const totalFromBuckets = bucketsWithHugeTs.reduce((acc, b) => acc + b.count, 0);
    assert.equal(totalFromBuckets, 47); // 45 sun + live-vid + out-of-range-ts
  } finally {
    dbs.close();
  }
}

function testPlacesAndPeopleAuditFixes(tempDir: string): void {
  const dbDir = path.join(tempDir, 'db-audit');
  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'Src3'));

    // Create a stack with 2 non-trashed members
    insertMedia(libraryDb, {
      id: 'sp-il-1',
      relPath: 'Photos/SP1.jpg',
      filename: 'SP1.jpg',
      lat: 39.78,
      lon: -89.65,
      country: 'US',
      region: 'IL',
      city: 'Springfield',
    });
    libraryDb
      .prepare("INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES ('st1', 'burst', 'sp-il-1', 1)")
      .run();
    libraryDb.prepare("UPDATE media_items SET stack_id = 'st1' WHERE media_id = 'sp-il-1'").run();

    insertMedia(libraryDb, {
      id: 'sp-il-2-hidden',
      relPath: 'Photos/SP2.jpg',
      filename: 'SP2.jpg',
      lat: 39.78,
      lon: -89.65,
      country: 'US',
      region: 'IL',
      city: 'Springfield',
      stackId: 'st1',
      isHidden: 1,
    });
    insertMedia(libraryDb, {
      id: 'sp-or-1',
      relPath: 'Photos/SP_OR.jpg',
      filename: 'SP_OR.jpg',
      lat: 44.04,
      lon: -123.02,
      country: 'US',
      region: 'OR',
      city: 'Springfield',
    });

    const ilItems = getCityItems(libraryDb, stubServer, 'US', 'Springfield', false, 'IL');
    assert.equal(ilItems.length, 1);
    assert.equal(ilItems[0].id, 'sp-il-1');
    assert.equal(ilItems[0].stackCount, 2);

    const orItems = getCityItems(libraryDb, stubServer, 'US', 'Springfield', false, 'OR');
    assert.equal(orItems.length, 1);
    assert.equal(orItems[0].id, 'sp-or-1');

    // People audit fixes: hidden companion excluded, trashed face_count synced
    const zeroVec = Buffer.alloc(512 * 4);
    libraryDb
      .prepare(
        "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c1', 'Alice', 'f-vis', 'human', 'none', ?, 3, 1)"
      )
      .run(zeroVec);
    libraryDb
      .prepare(
        "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c2', NULL, 'f-trashed', 'human', 'none', ?, 1, 1)"
      )
      .run(zeroVec);

    insertMedia(libraryDb, { id: 'p-trashed', relPath: 'Photos/PT.jpg', filename: 'PT.jpg', isTrashed: 0 });
    libraryDb
      .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-vis', 'sp-il-1', 'c1', '{}', 0.9, ?, 1)")
      .run(zeroVec);
    libraryDb
      .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-hid', 'sp-il-2-hidden', 'c1', '{}', 0.9, ?, 1)")
      .run(zeroVec);
    libraryDb
      .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-trashed', 'p-trashed', 'c2', '{}', 0.8, ?, 1)")
      .run(zeroVec);

    const personMedia = getPersonMedia(libraryDb, stubServer, 'c1');
    assert.equal(personMedia.length, 1);
    assert.equal(personMedia[0].id, 'sp-il-1');
    assert.equal(personMedia[0].stackCount, 2);
    const personFaces = getPersonFaces(libraryDb, stubServer, 'c1');
    assert.equal(personFaces.length, 1);
    assert.equal(personFaces[0].faceId, 'f-vis');

    // Trash p-trashed and sync face counts; then merge c2 -> c1 and ensure trashed & hidden faces are excluded from face_count
    libraryDb.prepare("UPDATE media_items SET is_trashed = 1 WHERE media_id = 'p-trashed'").run();
    syncAffectedPersonClusterCounts(libraryDb, ['p-trashed']);
    const c2AfterTrash = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c2') as {
      face_count: number;
      cover_face_id: string | null;
    };
    assert.equal(c2AfterTrash.face_count, 0);
    assert.equal(c2AfterTrash.cover_face_id, null);

    mergePersonClusters(libraryDb, 'c2', 'c1');
    const c1AfterMerge = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c1') as {
      face_count: number;
      cover_face_id: string | null;
    };
    assert.equal(c1AfterMerge.face_count, 1); // f-vis only; excludes f-hid (hidden companion) and f-trashed (trashed)
    assert.equal(c1AfterMerge.cover_face_id, 'f-vis');

    // Restore p-trashed and verify face_count increments to 2
    libraryDb.prepare("UPDATE media_items SET is_trashed = 0 WHERE media_id = 'p-trashed'").run();
    syncAffectedPersonClusterCounts(libraryDb, ['p-trashed']);
    const c1AfterRestore = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c1') as {
      face_count: number;
      cover_face_id: string | null;
    };
    assert.equal(c1AfterRestore.face_count, 2);

    // Trash the cover photo (sp-il-1) while p-trashed is active -> cover_face_id must rotate to f-trashed, face_count -> 1
    libraryDb.prepare("UPDATE media_items SET is_trashed = 1 WHERE media_id = 'sp-il-1'").run();
    syncAffectedPersonClusterCounts(libraryDb, ['sp-il-1']);
    const c1AfterCoverTrash = libraryDb
      .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
      .get('c1') as { face_count: number; cover_face_id: string | null };
    assert.equal(c1AfterCoverTrash.face_count, 1);
    assert.equal(c1AfterCoverTrash.cover_face_id, 'f-trashed');

    // Trash remaining active photo (p-trashed) while hidden companion face f-hid still exists -> cluster disappears from listPersonClusters
    libraryDb.prepare("UPDATE media_items SET is_trashed = 1 WHERE media_id = 'p-trashed'").run();
    syncAffectedPersonClusterCounts(libraryDb, ['p-trashed']);
    const c1AfterAllVisTrash = libraryDb
      .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
      .get('c1') as { face_count: number; cover_face_id: string | null };
    assert.equal(c1AfterAllVisTrash.face_count, 0);
    assert.equal(c1AfterAllVisTrash.cover_face_id, null);
    assert.equal(listPersonClusters(libraryDb, stubServer).some((c) => c.clusterId === 'c1'), false);
    assert.equal(getPersonMedia(libraryDb, stubServer, 'c1').length, 0);
    assert.equal(getPersonFaces(libraryDb, stubServer, 'c1').length, 0);

    // Batch merge c3 & c4 (plus duplicate/self target id) into c1 -> sources removed, faces consolidated, counts synced
    insertMedia(libraryDb, { id: 'p-batch-3', relPath: 'Photos/B3.jpg', filename: 'B3.jpg', isTrashed: 0 });
    insertMedia(libraryDb, { id: 'p-batch-4', relPath: 'Photos/B4.jpg', filename: 'B4.jpg', isTrashed: 0 });
    libraryDb
      .prepare(
        "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c3', NULL, 'f-b3', 'human', 'none', ?, 1, 1), ('c4', NULL, 'f-b4', 'human', 'none', ?, 1, 1)"
      )
      .run(zeroVec, zeroVec);
    libraryDb
      .prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-b3', 'p-batch-3', 'c3', '{}', 0.9, ?, 1), ('f-b4', 'p-batch-4', 'c4', '{}', 0.85, ?, 1)"
      )
      .run(zeroVec, zeroVec);
    mergePersonClustersBatch(libraryDb, ['c3', 'c4', 'c1', 'c3'], 'c1');
    const remainingSources = libraryDb
      .prepare("SELECT COUNT(*) AS n FROM person_clusters WHERE cluster_id IN ('c3', 'c4')")
      .get() as { n: number };
    assert.equal(remainingSources.n, 0);
    const c1AfterBatch = libraryDb
      .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
      .get('c1') as { face_count: number; cover_face_id: string | null };
    assert.equal(c1AfterBatch.face_count, 2);
    assert.equal(c1AfterBatch.cover_face_id, 'f-b3');
    const mergeLogRows = libraryDb
      .prepare('SELECT COUNT(*) AS n FROM cluster_merges WHERE target_cluster_id = ?')
      .get('c1') as { n: number };
    assert.equal(mergeLogRows.n, 3); // c2->c1 plus c3->c1, c4->c1
  } finally {
    dbs.close();
  }
}

async function testCopyDownloadAndRevealHelpers(tempDir: string): Promise<void> {
  const dbDir = path.join(tempDir, 'db-io');
  const srcRoot = path.join(tempDir, 'SourceDrive');
  const photosDir = path.join(srcRoot, 'Photos');
  fs.mkdirSync(photosDir, { recursive: true });

  const jpgSrc = path.join(photosDir, 'pic.jpg');
  const heicSrc = path.join(photosDir, 'pic.heic');
  fs.writeFileSync(jpgSrc, 'jpeg-original-bytes');
  fs.writeFileSync(heicSrc, 'heic-original-bytes');

  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, srcRoot);

    insertMedia(libraryDb, {
      id: 'online-jpg',
      relPath: 'Photos/pic.jpg',
      filename: 'pic.jpg',
      ext: '.jpg',
      mime: 'image/jpeg',
      orientation: 1,
    });
    insertMedia(libraryDb, {
      id: 'online-heic',
      relPath: 'Photos/pic.heic',
      filename: 'pic.heic',
      ext: '.heic',
      mime: 'image/heic',
      orientation: 6,
    });
    insertMedia(libraryDb, {
      id: 'offline-heic',
      relPath: 'Photos/missing.heic',
      filename: 'missing.heic',
      ext: '.heic',
      mime: 'image/heic',
    });

    // Seed offline preview cache
    const offPreview = path.join(dbDir, 'cache', 'preview', 'of', 'offline-heic.jpg');
    fs.mkdirSync(path.dirname(offPreview), { recursive: true });
    fs.writeFileSync(offPreview, 'cached-preview-bytes');

    const mockBridge = {
      thumb: async (req: { outputPath: string }) => {
        fs.mkdirSync(path.dirname(req.outputPath), { recursive: true });
        fs.writeFileSync(req.outputPath, 'converted-fullview-jpg');
        return { outputPath: req.outputPath, width: 100, height: 100, bytesWritten: 22 };
      },
    } as unknown as PlatformBridge;

    // prepareCopyImageFile
    const prepJpg = await prepareCopyImageFile(libraryDb, null, mockBridge, dbDir, 'online-jpg');
    assert.equal(prepJpg.ok, true);
    assert.equal(prepJpg.source, 'original');
    assert.equal(prepJpg.filePath, jpgSrc);

    const prepHeic = await prepareCopyImageFile(libraryDb, null, mockBridge, dbDir, 'online-heic');
    assert.equal(prepHeic.ok, true);
    assert.equal(prepHeic.source, 'original');
    assert.ok(prepHeic.filePath?.endsWith(`${path.sep}fullview${path.sep}online-heic.jpg`));
    assert.equal(fs.readFileSync(prepHeic.filePath!, 'utf8'), 'converted-fullview-jpg');

    const prepOffline = await prepareCopyImageFile(libraryDb, null, mockBridge, dbDir, 'offline-heic');
    assert.equal(prepOffline.ok, true);
    assert.equal(prepOffline.source, 'cached_preview');
    assert.equal(prepOffline.filePath, offPreview);

    // prepareCopyImageFile when bridge.thumb rejects must return { ok: false, source: 'error', message } instead of throwing
    const corruptHeicSrc = path.join(photosDir, 'corrupt.heic');
    fs.writeFileSync(corruptHeicSrc, 'corrupt-heic-bytes');
    insertMedia(libraryDb, {
      id: 'online-corrupt-heic',
      relPath: 'Photos/corrupt.heic',
      filename: 'corrupt.heic',
      ext: '.heic',
      mime: 'image/heic',
      orientation: 6,
    });
    const failingBridge = {
      thumb: async () => {
        throw new Error('corrupted video frame');
      },
    } as unknown as PlatformBridge;
    const prepFailed = await prepareCopyImageFile(libraryDb, null, failingBridge, dbDir, 'online-corrupt-heic');
    assert.equal(prepFailed.ok, false);
    assert.equal(prepFailed.source, 'error');
    assert.ok(prepFailed.message?.includes('corrupted video frame'));

    // Self-overwrite guard: copySingleMediaFile & performDownloadItem MUST refuse to overwrite source file with itself
    await assert.rejects(
      () => copySingleMediaFile(jpgSrc, jpgSrc, 'apfs', { overwrite: true }),
      /same/i
    );
    assert.equal(fs.readFileSync(jpgSrc, 'utf8'), 'jpeg-original-bytes');

    // Symlink / relative-segment self-overwrite guard
    const symlinkTarget = path.join(tempDir, 'pic-link.jpg');
    fs.symlinkSync(jpgSrc, symlinkTarget);
    await assert.rejects(
      () => copySingleMediaFile(jpgSrc, symlinkTarget, 'apfs', { overwrite: true }),
      /same/i
    );
    assert.equal(fs.readFileSync(jpgSrc, 'utf8'), 'jpeg-original-bytes');

    // Case-insensitive self-overwrite guard (darwin): differently-cased path & symlinked parent dir
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const casedSameDirTarget = path.join(photosDir, 'PIC.JPG');
      await assert.rejects(
        () => copySingleMediaFile(jpgSrc, casedSameDirTarget, 'apfs', { overwrite: true }),
        /same/i
      );
      const symlinkDir = path.join(tempDir, 'PhotosDirLink');
      fs.symlinkSync(photosDir, symlinkDir);
      const casedSymlinkDirTarget = path.join(symlinkDir, 'PIC.JPG');
      await assert.rejects(
        () => copySingleMediaFile(jpgSrc, casedSymlinkDirTarget, 'apfs', { overwrite: true }),
        /same/i
      );
      assert.equal(fs.readFileSync(jpgSrc, 'utf8'), 'jpeg-original-bytes');
    }

    // resolveDownloadSource + copySingleMediaFile with overwrite
    const dlOnline = resolveDownloadSource(libraryDb, null, dbDir, 'online-heic');
    assert.equal(dlOnline.ok, true);
    assert.equal(dlOnline.source, 'original');
    assert.equal(dlOnline.defaultFilename, 'pic.heic');

    const outDownload = path.join(tempDir, 'Downloads', 'pic.heic');
    fs.mkdirSync(path.dirname(outDownload), { recursive: true });
    fs.writeFileSync(outDownload, 'stale-target');
    await copySingleMediaFile(dlOnline.srcPath!, outDownload, dlOnline.fsType!, { overwrite: true });
    assert.equal(fs.readFileSync(outDownload, 'utf8'), 'heic-original-bytes');
    assert.equal(fs.readFileSync(heicSrc, 'utf8'), 'heic-original-bytes'); // untouched source

    // Dangling symlink at dstPath with overwrite: true must unlink symlink rather than writing through to missing target
    const danglingTarget = path.join(tempDir, 'never-created-target.jpg');
    const danglingLink = path.join(tempDir, 'dangling-dst.jpg');
    fs.symlinkSync(danglingTarget, danglingLink);
    await copySingleMediaFile(jpgSrc, danglingLink, 'apfs', { overwrite: true });
    assert.equal(fs.existsSync(danglingTarget), false, 'Must not write through dangling symlink to missing target');
    assert.equal(fs.lstatSync(danglingLink).isSymbolicLink(), false, 'Dangling symlink must be replaced with regular file');
    assert.equal(fs.readFileSync(danglingLink, 'utf8'), 'jpeg-original-bytes');

    const dlOffline = resolveDownloadSource(libraryDb, null, dbDir, 'offline-heic');
    assert.equal(dlOffline.ok, true);
    assert.equal(dlOffline.source, 'cached_preview');
    assert.equal(dlOffline.defaultFilename, 'missing.jpg');

    // resolveRevealPath
    assert.deepEqual(resolveRevealPath(libraryDb, 'online-jpg'), { ok: true, srcPath: jpgSrc });
    assert.equal(resolveRevealPath(libraryDb, 'offline-heic').ok, false);

    // E2E test hooks: FOTOSK_E2E_SAVE_PATH and FOTOSK_E2E_EXPORT_DIR must bypass native dialogs
    const prevSavePath = process.env.FOTOSK_E2E_SAVE_PATH;
    const prevExportDir = process.env.FOTOSK_E2E_EXPORT_DIR;
    try {
      // Self-overwrite via FOTOSK_E2E_SAVE_PATH must return { ok: false } and preserve source bytes
      process.env.FOTOSK_E2E_SAVE_PATH = jpgSrc;
      const dlSelfRes = await performDownloadItem(libraryDb, null, dbDir, 'online-jpg', async () => ({ canceled: true }));
      assert.equal(dlSelfRes.ok, false);
      assert.ok(dlSelfRes.message);
      assert.equal(fs.readFileSync(jpgSrc, 'utf8'), 'jpeg-original-bytes');

      if (process.platform === 'darwin' || process.platform === 'win32') {
        process.env.FOTOSK_E2E_SAVE_PATH = path.join(photosDir, 'PIC.JPG');
        const dlCasedSelfRes = await performDownloadItem(libraryDb, null, dbDir, 'online-jpg', async () => ({ canceled: true }));
        assert.equal(dlCasedSelfRes.ok, false);
        assert.ok(dlCasedSelfRes.message);
        assert.equal(fs.readFileSync(jpgSrc, 'utf8'), 'jpeg-original-bytes');
      }

      const e2eOutFile = path.join(tempDir, 'E2E', 'saved-heic.heic');
      process.env.FOTOSK_E2E_SAVE_PATH = e2eOutFile;
      let saveDialogInvoked = false;
      const dlHookRes = await performDownloadItem(libraryDb, null, dbDir, 'online-heic', async () => {
        saveDialogInvoked = true;
        return { canceled: true };
      });
      assert.equal(saveDialogInvoked, false, 'FOTOSK_E2E_SAVE_PATH must bypass showSaveDialog');
      assert.equal(dlHookRes.ok, true);
      assert.equal(dlHookRes.savedPath, e2eOutFile);
      assert.equal(dlHookRes.source, 'original');
      assert.equal(fs.readFileSync(e2eOutFile, 'utf8'), 'heic-original-bytes');

      const e2eOfflineFile = path.join(tempDir, 'E2E', 'saved-offline.jpg');
      process.env.FOTOSK_E2E_SAVE_PATH = e2eOfflineFile;
      const dlOfflineHookRes = await performDownloadItem(libraryDb, null, dbDir, 'offline-heic', async () => {
        saveDialogInvoked = true;
        return { canceled: true };
      });
      assert.equal(dlOfflineHookRes.ok, true);
      assert.equal(dlOfflineHookRes.source, 'cached_preview');
      assert.equal(fs.readFileSync(e2eOfflineFile, 'utf8'), 'cached-preview-bytes');

      const e2eExportFolder = path.join(tempDir, 'E2E', 'export-dest');
      process.env.FOTOSK_E2E_EXPORT_DIR = e2eExportFolder;
      let openDialogInvoked = false;
      const pickedDir = await pickExportDestination(async () => {
        openDialogInvoked = true;
        return { canceled: true, filePaths: [] };
      });
      assert.equal(openDialogInvoked, false, 'FOTOSK_E2E_EXPORT_DIR must bypass showOpenDialog');
      assert.equal(pickedDir, e2eExportFolder);
      assert.equal(fs.existsSync(e2eExportFolder), true);
    } finally {
      if (prevSavePath === undefined) delete process.env.FOTOSK_E2E_SAVE_PATH;
      else process.env.FOTOSK_E2E_SAVE_PATH = prevSavePath;
      if (prevExportDir === undefined) delete process.env.FOTOSK_E2E_EXPORT_DIR;
      else process.env.FOTOSK_E2E_EXPORT_DIR = prevExportDir;
    }
  } finally {
    dbs.close();
  }
}

async function testSwiftVisionClassification(tempDir: string): Promise<void> {
  const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
  const sampleJpg = path.join(iphoneDir, 'IMG_2378.JPG');
  const screenshotSampleJpg = path.join(iphoneDir, 'BGFC3535.JPG');
  const docSampleJpg = '/Volumes/Photos/Google Photos Organized/Documents/Undated/IMG_1803.JPG';

  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  try {
    if (fs.existsSync(sampleJpg)) {
      // Copy sample into tempDir (read-only on source) and classify via compiled Swift helper
      const staged = path.join(tempDir, 'vision_sample.jpg');
      fs.copyFileSync(sampleJpg, staged);
      const res = await bridge.classify(staged, 'image/jpeg');
      assert.ok(Array.isArray(res.labels));
      // Verify normal photo is not classified as document due to "textile" substring bug
      const hasTextile = res.labels.some((l) => l.label.toLowerCase() === 'textile');
      if (hasTextile) {
        assert.equal(res.isDocument, false, 'Textile label must not trigger isDocument=true');
      }
    }

    if (fs.existsSync(screenshotSampleJpg)) {
      const stagedScreen = path.join(tempDir, 'vision_screen_bgfc3535.jpg');
      fs.copyFileSync(screenshotSampleJpg, stagedScreen);
      const screenRes = await bridge.classify(stagedScreen, 'image/jpeg');
      assert.equal(screenRes.isDocument, false, `Expected BGFC3535.JPG isDocument=false, got ${JSON.stringify(screenRes)}`);
      assert.equal(screenRes.docType, 'screenshot', `Expected BGFC3535.JPG docType=screenshot, got ${JSON.stringify(screenRes)}`);
    }

    if (fs.existsSync(docSampleJpg)) {
      const stagedDoc = path.join(tempDir, 'vision_doc_1803.jpg');
      fs.copyFileSync(docSampleJpg, stagedDoc);
      const docRes = await bridge.classify(stagedDoc, 'image/jpeg');
      assert.equal(docRes.isDocument, true, `Expected IMG_1803.JPG to classify as document, got ${JSON.stringify(docRes)}`);
      assert.equal(docRes.docType, 'document');
    }
  } finally {
    await bridge.dispose();
  }
}

function makeUnitVecBlob(axis: number): Buffer {
  const vec = new Array<number>(512).fill(0);
  vec[axis % 512] = 1;
  return float32ArrayToBlob(vec);
}

async function testPeopleEdgeCasesSync(tempDir: string): Promise<void> {
  // (1) applyV2DocumentCleanupMigration heals stale person_clusters.face_count & cover_face_id
  {
    const dbs = openDatabases(path.join(tempDir, 'db-people-v2-heal'));
    try {
      const { libraryDb } = dbs;
      seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcPeopleHeal'));
      const vec0 = makeUnitVecBlob(0);
      insertMedia(libraryDb, { id: 'mh-active', relPath: 'Photos/H1.jpg', filename: 'H1.jpg' });
      insertMedia(libraryDb, { id: 'mh-trashed', relPath: 'Photos/H2.jpg', filename: 'H2.jpg', isTrashed: 1 });
      insertMedia(libraryDb, { id: 'mh-hidden', relPath: 'Photos/H3.jpg', filename: 'H3.jpg', isHidden: 1 });

      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c-rot', 'Bob', 'f-rot-tr', 'human', 'none', ?, 99, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c-zero', NULL, 'f-zero-hid', 'human', 'none', ?, 5, 1)"
        )
        .run(vec0);

      const insFace = libraryDb.prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES (?, ?, ?, '{}', ?, ?, 1)"
      );
      insFace.run('f-rot-tr', 'mh-trashed', 'c-rot', 0.99, vec0);
      insFace.run('f-rot-hid', 'mh-hidden', 'c-rot', 0.95, vec0);
      insFace.run('f-rot-act', 'mh-active', 'c-rot', 0.7, vec0);
      insFace.run('f-zero-hid', 'mh-hidden', 'c-zero', 0.9, vec0);

      applyV2DocumentCleanupMigration(libraryDb);

      const cRot = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c-rot') as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cRot.face_count, 1);
      assert.equal(cRot.cover_face_id, 'f-rot-act');

      const cZero = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c-zero') as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cZero.face_count, 0);
      assert.equal(cZero.cover_face_id, null);
    } finally {
      dbs.close();
    }
  }

  // (2) clusterAllFaces & assignIncrementalFaces exclude trashed and is_hidden_companion = 1 faces
  {
    const dbs = openDatabases(path.join(tempDir, 'db-people-cluster'));
    try {
      const { libraryDb } = dbs;
      seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcPeopleCluster'));
      const vec0 = makeUnitVecBlob(0);
      const vec1 = makeUnitVecBlob(1);
      const vec2 = makeUnitVecBlob(2);

      insertMedia(libraryDb, { id: 'mc-act', relPath: 'Photos/C1.jpg', filename: 'C1.jpg' });
      insertMedia(libraryDb, { id: 'mc-tr', relPath: 'Photos/C2.jpg', filename: 'C2.jpg', isTrashed: 1 });
      insertMedia(libraryDb, { id: 'mc-hid', relPath: 'Photos/C3.jpg', filename: 'C3.jpg', isHidden: 1 });
      insertMedia(libraryDb, { id: 'mc-hid-only', relPath: 'Photos/C4.jpg', filename: 'C4.jpg', isHidden: 1 });

      const insFace = libraryDb.prepare(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES (?, ?, NULL, '{\"x\":0.2,\"y\":0.2,\"w\":0.2,\"h\":0.2}', ?, ?, ?)"
      );
      insFace.run('fc-tr', 'mc-tr', 0.99, vec0, 1);
      insFace.run('fc-hid', 'mc-hid', 0.98, vec0, 2);
      insFace.run('fc-act', 'mc-act', 0.72, vec0, 3);
      insFace.run('fc-hid-only', 'mc-hid-only', 0.95, vec1, 4);

      const clustered = clusterAllFaces(libraryDb);
      assert.equal(clustered.clustersCount, 1);

      const actClusterId = (libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'fc-act'").get() as { cluster_id: string }).cluster_id;
      const actCluster = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get(actClusterId) as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(actCluster.face_count, 1);
      assert.equal(actCluster.cover_face_id, 'fc-act');

      const hidOnlyClusterId = (
        libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'fc-hid-only'").get() as { cluster_id: string }
      ).cluster_id;
      const hidOnlyCluster = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get(hidOnlyClusterId) as { face_count: number; cover_face_id: string | null };
      assert.equal(hidOnlyCluster.face_count, 0);
      assert.equal(hidOnlyCluster.cover_face_id, null);

      // Incremental assignment: hidden/trashed faces must not increment face_count or become cover
      insertMedia(libraryDb, { id: 'mc-inc-hid', relPath: 'Photos/C5.jpg', filename: 'C5.jpg', isHidden: 1 });
      insertMedia(libraryDb, { id: 'mc-inc-hid-new', relPath: 'Photos/C6.jpg', filename: 'C6.jpg', isHidden: 1 });
      insertMedia(libraryDb, { id: 'mc-inc-act', relPath: 'Photos/C7.jpg', filename: 'C7.jpg' });

      insFace.run('fc-inc-hid', 'mc-inc-hid', 0.99, vec0, 5);
      insFace.run('fc-inc-hid-new', 'mc-inc-hid-new', 0.95, vec2, 6);
      insFace.run('fc-inc-act', 'mc-inc-act', 0.88, vec0, 7);

      assignIncrementalFaces(libraryDb, ['fc-inc-hid', 'fc-inc-hid-new']);
      const afterIncHid = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get(actClusterId) as { face_count: number; cover_face_id: string | null };
      assert.equal(afterIncHid.face_count, 1);
      assert.equal(afterIncHid.cover_face_id, 'fc-act');

      const newHidClusterId = (
        libraryDb.prepare("SELECT cluster_id FROM faces WHERE face_id = 'fc-inc-hid-new'").get() as { cluster_id: string }
      ).cluster_id;
      const newHidCluster = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get(newHidClusterId) as { face_count: number; cover_face_id: string | null };
      assert.equal(newHidCluster.face_count, 0);
      assert.equal(newHidCluster.cover_face_id, null);

      assignIncrementalFaces(libraryDb, ['fc-inc-act']);
      const afterIncAct = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get(actClusterId) as { face_count: number; cover_face_id: string | null };
      assert.equal(afterIncAct.face_count, 2);
      assert.equal(afterIncAct.cover_face_id, 'fc-inc-act');
    } finally {
      dbs.close();
    }
  }

  // (3) runPairingPass (0->1 and 1->0), runDedupePass, keepDuplicatePick, and >500-id syncAffectedPersonClusterCounts
  {
    const dbs = openDatabases(path.join(tempDir, 'db-people-sync'));
    try {
      const { libraryDb } = dbs;
      seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcPeopleSync'));
      const vec0 = makeUnitVecBlob(0);
      const ts = Date.UTC(2024, 4, 1, 10, 0, 0);

      // Pairing pass setup
      insertMedia(libraryDb, { id: 'p-orig', relPath: 'Photos/IMG_1001.jpg', filename: 'IMG_1001.jpg', ts });
      insertMedia(libraryDb, { id: 'p-edit', relPath: 'Photos/IMG_E1001.jpg', filename: 'IMG_E1001.jpg', ts });

      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cp-orig', 'Orig', 'fp-orig', 'human', 'none', ?, 1, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cp-edit', 'Edit', 'fp-edit', 'human', 'none', ?, 1, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fp-orig', 'p-orig', 'cp-orig', '{}', 0.9, ?, 1)")
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fp-edit', 'p-edit', 'cp-edit', '{}', 0.9, ?, 1)")
        .run(vec0);

      const pair1 = runPairingPass(libraryDb);
      assert.equal(pair1.editedPairs, 1);
      const cpOrigHidden = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('cp-orig') as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cpOrigHidden.face_count, 0);
      assert.equal(cpOrigHidden.cover_face_id, null);

      // Unpair by renaming edited file so p-orig flips 1 -> 0
      libraryDb.prepare("UPDATE media_items SET filename = 'UNPAIRED_9999.jpg' WHERE media_id = 'p-edit'").run();
      const pair2 = runPairingPass(libraryDb);
      assert.equal(pair2.editedPairs, 0);
      const cpOrigRestored = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('cp-orig') as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cpOrigRestored.face_count, 1);
      assert.equal(cpOrigRestored.cover_face_id, 'fp-orig');

      // Dedupe pass + keepDuplicatePick setup
      insertMedia(libraryDb, {
        id: 'dup-large',
        relPath: 'Photos/D1.jpg',
        filename: 'D1.jpg',
        sizeBytes: 2000,
        sha256: 'deadbeef',
      });
      insertMedia(libraryDb, {
        id: 'dup-small',
        relPath: 'Photos/D2.jpg',
        filename: 'D2.jpg',
        sizeBytes: 1000,
        sha256: 'deadbeef',
      });
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cd-shared', 'Shared', 'fd-small', 'human', 'none', ?, 2, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fd-large', 'dup-large', 'cd-shared', '{}', 0.7, ?, 1)")
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fd-small', 'dup-small', 'cd-shared', '{}', 0.99, ?, 1)")
        .run(vec0);

      insertMedia(libraryDb, {
        id: 'dup2-large',
        relPath: 'Photos/D3.jpg',
        filename: 'D3.jpg',
        sizeBytes: 3000,
        sha256: 'cafebabe',
      });
      insertMedia(libraryDb, {
        id: 'dup2-small',
        relPath: 'Photos/D4.jpg',
        filename: 'D4.jpg',
        sizeBytes: 1500,
        sha256: 'cafebabe',
      });
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cd2-large', 'Large', 'fd2-large', 'human', 'none', ?, 1, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('cd2-small', 'Small', 'fd2-small', 'human', 'none', ?, 1, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fd2-large', 'dup2-large', 'cd2-large', '{}', 0.9, ?, 1)")
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('fd2-small', 'dup2-small', 'cd2-small', '{}', 0.9, ?, 1)")
        .run(vec0);

      const dedupeRes = await runDedupePass(libraryDb, {} as unknown as PlatformBridge);
      assert.equal(dedupeRes.exactGroups, 2);

      const cdSharedAfterDedupe = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get('cd-shared') as { face_count: number; cover_face_id: string | null };
      assert.equal(cdSharedAfterDedupe.face_count, 1);
      assert.equal(cdSharedAfterDedupe.cover_face_id, 'fd-large');

      const cd2SmallAfterDedupe = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get('cd2-small') as { face_count: number; cover_face_id: string | null };
      assert.equal(cd2SmallAfterDedupe.face_count, 0);
      assert.equal(cd2SmallAfterDedupe.cover_face_id, null);

      const dup2StackId = (
        libraryDb.prepare("SELECT stack_id FROM media_items WHERE media_id = 'dup2-large'").get() as { stack_id: string }
      ).stack_id;
      keepDuplicatePick(libraryDb, dup2StackId, 'dup2-small');

      const cd2LargeAfterPick = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get('cd2-large') as { face_count: number; cover_face_id: string | null };
      const cd2SmallAfterPick = libraryDb
        .prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?')
        .get('cd2-small') as { face_count: number; cover_face_id: string | null };
      assert.equal(cd2LargeAfterPick.face_count, 0);
      assert.equal(cd2LargeAfterPick.cover_face_id, null);
      assert.equal(cd2SmallAfterPick.face_count, 1);
      assert.equal(cd2SmallAfterPick.cover_face_id, 'fd2-small');

      // runPairingPass must preserve is_hidden_companion = 1 on exact_dup/near_dup/burst stacks
      insertMedia(libraryDb, { id: 'burst-top', relPath: 'Photos/B1.jpg', filename: 'B1.jpg' });
      insertMedia(libraryDb, { id: 'burst-hid', relPath: 'Photos/B2.jpg', filename: 'B2.jpg', isHidden: 1 });
      libraryDb
        .prepare("INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES ('st-burst', 'burst', 'burst-top', 1)")
        .run();
      libraryDb.prepare("UPDATE media_items SET stack_id = 'st-burst' WHERE media_id IN ('burst-top', 'burst-hid')").run();

      runPairingPass(libraryDb);
      const hiddenStatesAfterPairing = libraryDb
        .prepare("SELECT media_id, is_hidden_companion, stack_id FROM media_items WHERE media_id IN ('dup-small', 'dup2-large', 'burst-hid') ORDER BY media_id")
        .all() as Array<{ media_id: string; is_hidden_companion: number; stack_id: string | null }>;
      assert.equal(hiddenStatesAfterPairing.length, 3);
      for (const st of hiddenStatesAfterPairing) {
        assert.equal(st.is_hidden_companion, 1, `${st.media_id} must remain hidden across runPairingPass`);
        assert.ok(st.stack_id, `${st.media_id} must retain stack_id across runPairingPass`);
      }

      // Cross-root watch root removal resets is_hidden_companion=0 & stack_id=NULL on surviving stack members and resyncs person_clusters
      libraryDb.prepare("INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r2', 'v1', 'Root2', 'Root2')").run();
      insertMedia(libraryDb, { id: 'cr-r1-top', relPath: 'Photos/CR1.jpg', filename: 'CR1.jpg' });
      libraryDb
        .prepare(
          `INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, is_hidden_companion, indexed_at
          ) VALUES ('cr-r2-surv', 'v1', 'r2', 'Root2/CR2.jpg', 'CR2.jpg', '.jpg', 'image/jpeg', 'photo', 1024, 1, 'h', 1000, 1000, 1.0, 'exif_dto', 1.0, 1, ?)`
        )
        .run(Date.now());
      libraryDb
        .prepare("INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES ('st-cross', 'exact_dup', 'cr-r1-top', 1)")
        .run();
      libraryDb.prepare("UPDATE media_items SET stack_id = 'st-cross' WHERE media_id IN ('cr-r1-top', 'cr-r2-surv')").run();
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c-cr-r1', 'CR1', 'f-cr-r1', 'human', 'none', ?, 1, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c-cr-r2', 'CR2', NULL, 'human', 'none', ?, 0, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-cr-r1', 'cr-r1-top', 'c-cr-r1', '{}', 0.9, ?, 1)")
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-cr-r2', 'cr-r2-surv', 'c-cr-r2', '{}', 0.9, ?, 1)")
        .run(vec0);

      // Execute drives:remove-watch-root transaction for r1
      libraryDb.transaction(() => {
        libraryDb
          .prepare(
            `UPDATE media_items
             SET stack_id = NULL, is_hidden_companion = 0
             WHERE stack_id IN (
               SELECT stack_id FROM media_stacks
               WHERE top_pick_media_id IN (SELECT media_id FROM media_items WHERE root_id = ?)
             )`
          )
          .run('r1');
        libraryDb
          .prepare(
            `DELETE FROM media_stacks
             WHERE top_pick_media_id IN (SELECT media_id FROM media_items WHERE root_id = ?)`
          )
          .run('r1');
        libraryDb.prepare('DELETE FROM watch_roots WHERE root_id = ?').run('r1');
        syncAllPersonClusterCounts(libraryDb);
      })();

      const survivingCross = libraryDb
        .prepare("SELECT stack_id, is_hidden_companion FROM media_items WHERE media_id = 'cr-r2-surv'")
        .get() as { stack_id: string | null; is_hidden_companion: number };
      assert.equal(survivingCross.stack_id, null);
      assert.equal(survivingCross.is_hidden_companion, 0);
      const cr1Cluster = libraryDb.prepare("SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = 'c-cr-r1'").get() as {
        face_count: number;
        cover_face_id: string | null;
      };
      const cr2Cluster = libraryDb.prepare("SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = 'c-cr-r2'").get() as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cr1Cluster.face_count, 0);
      assert.equal(cr1Cluster.cover_face_id, null);
      assert.equal(cr2Cluster.face_count, 1);
      assert.equal(cr2Cluster.cover_face_id, 'f-cr-r2');

      // Re-seed r1 for remaining bulk test
      libraryDb.prepare("INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', 'Photos', 'Photos')").run();

      // > 500 mediaIds chunking in syncAffectedPersonClusterCounts
      const bulkIds: string[] = [];
      for (let i = 0; i < 650; i++) {
        const id = `bulk-${i}`;
        insertMedia(libraryDb, { id, relPath: `Photos/BULK_${i}.jpg`, filename: `BULK_${i}.jpg` });
        bulkIds.push(id);
      }
      for (let i = 0; i < 600; i++) {
        bulkIds.push(`missing-${i}`); // total 1250 > SQLite 999 bind limit
      }
      libraryDb
        .prepare(
          "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES ('c-bulk', 'Bulk', 'f-bulk-1', 'human', 'none', ?, 2, 1)"
        )
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-bulk-0', 'bulk-0', 'c-bulk', '{}', 0.8, ?, 1)")
        .run(vec0);
      libraryDb
        .prepare("INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES ('f-bulk-1', 'bulk-649', 'c-bulk', '{}', 0.95, ?, 1)")
        .run(vec0);

      libraryDb.prepare("UPDATE media_items SET is_trashed = 1 WHERE media_id = 'bulk-649'").run();
      syncAffectedPersonClusterCounts(libraryDb, bulkIds);
      const cBulk = libraryDb.prepare('SELECT face_count, cover_face_id FROM person_clusters WHERE cluster_id = ?').get('c-bulk') as {
        face_count: number;
        cover_face_id: string | null;
      };
      assert.equal(cBulk.face_count, 1);
      assert.equal(cBulk.cover_face_id, 'f-bulk-0');
    } finally {
      dbs.close();
    }
  }
}

async function testTierAReclassificationCleansStickyFlags(tempDir: string): Promise<void> {
  const dbDir = path.join(tempDir, 'db-tiera-reclass');
  const srcRoot = path.join(tempDir, 'SrcTierA');
  const photosDir = path.join(srcRoot, 'Photos');
  fs.mkdirSync(photosDir, { recursive: true });
  fs.writeFileSync(path.join(photosDir, 'reclass1.jpg'), 'img1');
  fs.writeFileSync(path.join(photosDir, 'reclass2.jpg'), 'img2');
  fs.writeFileSync(path.join(photosDir, 'IMG_2532.png'), 'pngscreen');

  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb, vectorsDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, srcRoot);

    insertMedia(libraryDb, {
      id: 'reclass-1',
      relPath: 'Photos/reclass1.jpg',
      filename: 'reclass1.jpg',
      isScreen: 1,
      isDoc: 1,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES ('reclass-1', 'tier_a_vision', '', '[\"document\"]', 'document', 1)"
      )
      .run();

    insertMedia(libraryDb, {
      id: 'reclass-2',
      relPath: 'Photos/reclass2.jpg',
      filename: 'reclass2.jpg',
      isScreen: 1,
      isDoc: 0,
    });
    libraryDb
      .prepare(
        "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at) VALUES ('reclass-2', 'tier_a_vision', '', '[\"screenshot\"]', 'screenshot', 1)"
      )
      .run();

    insertMedia(libraryDb, {
      id: 'img-2532',
      relPath: 'Photos/IMG_2532.png',
      filename: 'IMG_2532.png',
      ext: '.png',
      mime: 'image/png',
      width: 1170,
      height: 2532,
      isScreen: 1,
      isDoc: 0,
    });

    const mockBridge = {
      ocr: async (p: string) => ({
        ocrText: p.endsWith('reclass2.jpg')
          ? 'INVOICE TOTAL $42.00 SUBTOTAL $38.00 TAX $4.00'
          : p.endsWith('IMG_2532.png')
            ? 'App Screen Settings General About'
            : '',
        lines: [],
      }),
      classify: async (p: string) =>
        p.endsWith('reclass2.jpg')
          ? {
              labels: [
                { label: 'document', confidence: 0.95 },
                { label: 'printed_page', confidence: 0.9 },
              ],
              isDocument: true,
              docType: 'document' as const,
            }
          : p.endsWith('IMG_2532.png')
            ? {
                labels: [
                  { label: 'document', confidence: 0.9 },
                  { label: 'printed_page', confidence: 0.85 },
                ],
                isDocument: true,
                docType: 'document' as const,
              }
            : {
                labels: [
                  { label: 'people', confidence: 0.92 },
                  { label: 'outdoor', confidence: 0.88 },
                ],
                isDocument: true,
                docType: 'document' as const,
              },
    } as unknown as PlatformBridge;

    const thumbCache = new ThumbCacheManager(libraryDb, mockBridge, dbDir);
    const res = await runTierAIndexing(libraryDb, vectorsDb, mockBridge, thumbCache, dbDir, ['reclass-1', 'reclass-2', 'img-2532']);
    assert.equal(res.processed, 3);

    const r1 = libraryDb
      .prepare('SELECT m.is_document, m.is_screenshot, a.doc_type FROM media_items m JOIN ai_annotations a ON a.media_id = m.media_id WHERE m.media_id = ?')
      .get('reclass-1') as { is_document: number; is_screenshot: number; doc_type: string | null };
    assert.equal(r1.doc_type, null, 'Re-classification must overwrite stale doc_type instead of keeping COALESCE sticky value');
    assert.equal(r1.is_document, 0);
    assert.equal(r1.is_screenshot, 0);

    const r2 = libraryDb
      .prepare('SELECT m.is_document, m.is_screenshot, a.doc_type FROM media_items m JOIN ai_annotations a ON a.media_id = m.media_id WHERE m.media_id = ?')
      .get('reclass-2') as { is_document: number; is_screenshot: number; doc_type: string | null };
    assert.equal(r2.doc_type, 'document');
    assert.equal(r2.is_document, 1);
    assert.equal(r2.is_screenshot, 0, 'Genuine document re-classification must clear stale is_screenshot flag');

    // Camera-less PNG with known screenshot dimensions + docType='document' aligns across Tier A, refreshBaselineSmartFlags, and V2 migration
    const checkImg2532 = () =>
      libraryDb
        .prepare('SELECT m.is_document, m.is_screenshot, a.doc_type FROM media_items m JOIN ai_annotations a ON a.media_id = m.media_id WHERE m.media_id = ?')
        .get('img-2532') as { is_document: number; is_screenshot: number; doc_type: string | null };
    assert.deepEqual(checkImg2532(), { is_document: 0, is_screenshot: 1, doc_type: null });
    refreshBaselineSmartFlags(libraryDb);
    assert.deepEqual(checkImg2532(), { is_document: 0, is_screenshot: 1, doc_type: null });
    applyV2DocumentCleanupMigration(libraryDb);
    assert.deepEqual(checkImg2532(), { is_document: 0, is_screenshot: 1, doc_type: null });
  } finally {
    dbs.close();
  }
}

function testTimelineBoundsAndOffsetParity(tempDir: string): void {
  const dbDir = path.join(tempDir, 'db-timeline-bounds');
  const dbs = openDatabases(dbDir);
  try {
    const { libraryDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, path.join(tempDir, 'SrcBounds'));

    const may10 = Date.UTC(2024, 4, 10, 12, 0, 0);
    const may02 = Date.UTC(2024, 4, 2, 12, 0, 0);
    const nov14 = Date.UTC(2023, 10, 14, 12, 0, 0);
    const addMar = Date.UTC(2024, 2, 1, 12, 0, 0);
    const addFeb = Date.UTC(2024, 1, 1, 12, 0, 0);

    insertMedia(libraryDb, { id: 'tl-v1', relPath: 'Photos/T1.jpg', filename: 'T1.jpg', ts: may10, indexedAt: addMar, lat: 26.9, lon: 75.8 });
    insertMedia(libraryDb, { id: 'tl-v2', relPath: 'Photos/T2.jpg', filename: 'T2.jpg', ts: may02, indexedAt: addMar - 1000 });
    insertMedia(libraryDb, { id: 'tl-v3', relPath: 'Photos/T3.jpg', filename: 'T3.jpg', ts: nov14, indexedAt: addFeb });
    insertMedia(libraryDb, { id: 'tl-extreme-tz', relPath: 'Photos/T8.jpg', filename: 'T8.jpg', ts: may10 - 1000, tzOffsetSec: 1e12, indexedAt: addMar - 2000 });
    insertMedia(libraryDb, { id: 'tl-oor-hi', relPath: 'Photos/T4.jpg', filename: 'T4.jpg', ts: 1e16, indexedAt: 1e16 });
    insertMedia(libraryDb, { id: 'tl-oor-lo', relPath: 'Photos/T5.jpg', filename: 'T5.jpg', ts: -1e17, indexedAt: -1e17 });
    insertMedia(libraryDb, { id: 'tl-null-1', relPath: 'Photos/T6.jpg', filename: 'T6.jpg', ts: null, indexedAt: addFeb - 1000 });
    insertMedia(libraryDb, { id: 'tl-null-2', relPath: 'Photos/T7.jpg', filename: 'T7.jpg', ts: null, indexedAt: addFeb - 2000 });

    // Populate media_rtree for tl-v1 to verify getViewportPlacesItems NaN/negative bounds
    const v1Rowid = (libraryDb.prepare("SELECT rowid FROM media_items WHERE media_id = 'tl-v1'").get() as { rowid: number }).rowid;
    libraryDb.prepare('INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, 26.9, 26.9, 75.8, 75.8)').run(v1Rowid);

    const MIN_VALID = -62135596800000;
    const MAX_VALID = 253402214400000;

    // 1. library mode: 1:1 startOffset/count parity for EVERY bucket (including extreme tz_offset_sec clamping) & seamless pagination
    const libBuckets = getTimelineBuckets(libraryDb, 'library');
    assert.ok(libBuckets.some((b) => b.bucketKey === '2024-05' && b.count === 3));
    assert.ok(libBuckets.some((b) => b.bucketKey === 'unknown-date' && b.count === 2));
    assert.ok(libBuckets.some((b) => b.bucketKey === 'undated' && b.count === 2));
    const totalLib = libBuckets.reduce((acc, b) => acc + b.count, 0);
    assert.equal(totalLib, 8);

    let expectedOffset = 0;
    for (const b of libBuckets) {
      assert.equal(b.startOffset, expectedOffset, `Unexpected startOffset for bucket ${b.bucketKey}`);
      const slice = getTimelineRange(libraryDb, stubServer, b.startOffset, b.count, 'library');
      assert.equal(slice.length, b.count, `Slice length mismatch for bucket ${b.bucketKey}`);
      for (const item of slice) {
        if (b.bucketKey === 'unknown-date') {
          assert.ok(item.ts !== null && (item.ts < MIN_VALID || item.ts > MAX_VALID));
        } else if (b.bucketKey === 'undated') {
          assert.equal(item.ts, null);
        } else {
          assert.ok(item.ts !== null && item.ts >= MIN_VALID && item.ts <= MAX_VALID);
        }
      }
      expectedOffset += b.count;
    }

    const fullLibIds = getTimelineRange(libraryDb, stubServer, 0, 100, 'library').map((i) => i.id);
    const pagedLibIds: string[] = [];
    for (let off = 0; off < totalLib; off += 2) {
      pagedLibIds.push(...getTimelineRange(libraryDb, stubServer, off, 2, 'library').map((i) => i.id));
    }
    assert.deepEqual(pagedLibIds, fullLibIds);
    assert.equal(new Set(pagedLibIds).size, totalLib);

    // 2. recently_added mode: 1:1 startOffset/count parity & seamless pagination across valid -> out-of-range
    const recentBuckets = getTimelineBuckets(libraryDb, 'recently_added');
    assert.ok(recentBuckets.some((b) => b.bucketKey === 'unknown-date' && b.count === 2));
    const totalRecent = recentBuckets.reduce((acc, b) => acc + b.count, 0);
    assert.equal(totalRecent, 8);

    let expectedRecentOffset = 0;
    for (const b of recentBuckets) {
      assert.equal(b.startOffset, expectedRecentOffset, `Unexpected startOffset for recently_added bucket ${b.bucketKey}`);
      const slice = getTimelineRange(libraryDb, stubServer, b.startOffset, b.count, 'recently_added');
      assert.equal(slice.length, b.count, `Slice length mismatch for recently_added bucket ${b.bucketKey}`);
      for (const item of slice) {
        if (b.bucketKey === 'unknown-date') {
          assert.ok(item.ts !== null && (item.ts < MIN_VALID || item.ts > MAX_VALID));
        } else {
          assert.ok(item.ts !== null && item.ts >= MIN_VALID && item.ts <= MAX_VALID);
        }
      }
      expectedRecentOffset += b.count;
    }

    const fullRecentIds = getTimelineRange(libraryDb, stubServer, 0, 100, 'recently_added').map((i) => i.id);
    const pagedRecentIds: string[] = [];
    for (let off = 0; off < totalRecent; off += 2) {
      pagedRecentIds.push(...getTimelineRange(libraryDb, stubServer, off, 2, 'recently_added').map((i) => i.id));
    }
    assert.deepEqual(pagedRecentIds, fullRecentIds);
    assert.equal(new Set(pagedRecentIds).size, totalRecent);

    // 3. getViewportPlacesItems defensive NaN / negative / Infinity bounds & huge finite offset (1e20) across all 3 paginated IPCs
    const bounds = { minLat: 20, maxLat: 30, minLon: 70, maxLon: 80 };
    const vpNan = getViewportPlacesItems(libraryDb, stubServer, bounds, false, Number.NaN, -10);
    assert.equal(vpNan.length, 1);
    assert.equal(vpNan[0].id, 'tl-v1');
    const vpInf = getViewportPlacesItems(libraryDb, stubServer, bounds, false, Number.POSITIVE_INFINITY, Number.NaN);
    assert.equal(vpInf.length, 1);
    const vpNegLimit = getViewportPlacesItems(libraryDb, stubServer, bounds, false, -5, 0);
    assert.equal(vpNegLimit.length, 1);

    assert.deepEqual(getTimelineRange(libraryDb, stubServer, 1e20, 50, 'library'), []);
    assert.deepEqual(getTimelineRange(libraryDb, stubServer, 1e20, 50, 'recently_added'), []);
    assert.deepEqual(getExploreCategoryItems(libraryDb, stubServer, 'places', 50, 1e20).items, []);
    assert.deepEqual(getViewportPlacesItems(libraryDb, stubServer, bounds, false, 50, 1e20), []);
  } finally {
    dbs.close();
  }
}

async function testNonDestructivePhotoEditing(tempDir: string): Promise<void> {
  const dbDir = path.join(tempDir, 'db-edit-flow');
  const mountDir = path.join(tempDir, 'EditVol');
  const photosDir = path.join(mountDir, 'Photos');
  fs.mkdirSync(photosDir, { recursive: true });
  // Minimal valid 1x1 PNG bytes for original file on drive
  const originalPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
    'base64'
  );
  const originalPath = path.join(photosDir, 'sample.png');
  fs.writeFileSync(originalPath, originalPng);

  // Distinct "edited" JPEG-tagged payload for renderedDataUrl
  const editedBytes = Buffer.from('FAKE_EDITED_JPEG_PAYLOAD_V1', 'utf8');
  const renderedDataUrl = `data:image/jpeg;base64,${editedBytes.toString('base64')}`;

  const dbs = openDatabases(dbDir);
  const dummyBridge = {
    platform: 'darwin',
    thumb: async (opts: { outputPath: string }) => {
      fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
      fs.writeFileSync(opts.outputPath, originalPng);
      return { outputPath: opts.outputPath, thumbWidth: 1, thumbHeight: 1, bytes: originalPng.length };
    },
  } as unknown as PlatformBridge;
  const thumbCache = new ThumbCacheManager(dbs.libraryDb, dummyBridge, dbDir);
  const mediaServer = new LocalMediaServer(dbs.libraryDb, thumbCache, dummyBridge, dbDir);
  await mediaServer.start();
  try {
    const { libraryDb } = dbs;
    seedBaseVolumeAndRoot(libraryDb, mountDir);
    insertMedia(libraryDb, {
      id: 'edit-1',
      relPath: 'Photos/sample.png',
      filename: 'sample.png',
      ext: '.png',
      mime: 'image/png',
      ts: 1700000000000,
    });

    const editState = createDefaultEditState();
    editState.light.enabled = true;
    editState.light.master = 0.45;
    editState.filter.preset = 'vivid';
    const editStateJson = JSON.stringify(editState);

    const savedDetail = saveMediaEdit(libraryDb, dbDir, mediaServer, 'edit-1', editStateJson, renderedDataUrl);
    assert.ok(savedDetail);
    assert.equal(savedDetail.hasEdits, true);
    assert.ok(typeof savedDetail.lastEditedAt === 'number' && savedDetail.lastEditedAt > 0);
    assert.ok(savedDetail.previewUrl.includes(`v=${savedDetail.lastEditedAt}`));
    assert.ok(savedDetail.uneditedPreviewUrl?.includes('unedited=1'));

    // Original file on disk must remain completely untouched
    assert.deepEqual(fs.readFileSync(originalPath), originalPng);

    // HTTP server should return edited render for normal previewUrl, and original bytes for uneditedPreviewUrl
    const editedRes = await fetch(savedDetail.previewUrl);
    assert.equal(editedRes.status, 200);
    assert.equal(editedRes.headers.get('access-control-allow-origin'), '*');
    const servedEdited = Buffer.from(await editedRes.arrayBuffer());
    assert.deepEqual(servedEdited, editedBytes);

    const uneditedRes = await fetch(savedDetail.uneditedPreviewUrl!);
    assert.equal(uneditedRes.status, 200);
    const servedUnedited = Buffer.from(await uneditedRes.arrayBuffer());
    assert.deepEqual(servedUnedited, originalPng);

    // Timeline recently_edited filter includes the edited item, and copy helper serves edited output
    const editedRange = getTimelineRange(libraryDb, mediaServer, 0, 10, 'recently_edited');
    assert.equal(editedRange.length, 1);
    assert.equal(editedRange[0].id, 'edit-1');

    const copyPrepared = await prepareCopyImageFile(libraryDb, thumbCache, dummyBridge, dbDir, 'edit-1');
    assert.equal(copyPrepared.ok, true);
    assert.equal(copyPrepared.source, 'cached_preview');
    assert.ok(copyPrepared.filePath);
    assert.deepEqual(fs.readFileSync(copyPrepared.filePath), editedBytes);

    // Revert to original cleans DB flags & file while leaving original intact
    const reverted = revertMediaEdit(libraryDb, mediaServer, 'edit-1');
    assert.ok(reverted);
    assert.equal(reverted.hasEdits, false);
    assert.equal(reverted.editStateJson, null);
    assert.equal(reverted.lastEditedAt, null);

    const editedAfterRevert = getTimelineRange(libraryDb, mediaServer, 0, 10, 'recently_edited');
    assert.equal(editedAfterRevert.length, 0);
    const reloadedDetail = getMediaDetail(libraryDb, mediaServer, 'edit-1');
    assert.equal(reloadedDetail?.hasEdits, false);
    assert.deepEqual(fs.readFileSync(originalPath), originalPng);
  } finally {
    await mediaServer.stop();
    dbs.close();
  }
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-m1-'));
  try {
    testV2MigrationAndSmartCollections(tempDir);
    await testExploreCategoriesAlbumsAndRag(tempDir);
    testPlacesAndPeopleAuditFixes(tempDir);
    await testCopyDownloadAndRevealHelpers(tempDir);
    await testPeopleEdgeCasesSync(tempDir);
    await testTierAReclassificationCleansStickyFlags(tempDir);
    testTimelineBoundsAndOffsetParity(tempDir);
    await testSwiftVisionClassification(tempDir);
    await testNonDestructivePhotoEditing(tempDir);
    console.log(JSON.stringify({ m1FixesCheck: 'PASS' }));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { rebuildFtsRow } from '../src/main/db/fts-sync';

function run(): void {
  const outerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase0-'));
  const appSupportDir = path.join(outerTemp, 'AppSupport');
  const beforeOuterEntries = fs.readdirSync(outerTemp);

  const dbs = openDatabases(appSupportDir);
  try {
    const { libraryDb, vectorsDb } = dbs;

    assert.equal(libraryDb.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(vectorsDb.pragma('journal_mode', { simple: true }), 'wal');

    const now = Date.now();
    libraryDb
      .prepare(
        `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('vol-1', 'Photos', 'ntfs', 1, 1, '/Volumes/Photos', 1, now);

    libraryDb
      .prepare(
        `INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label)
         VALUES (?, ?, ?, ?)`
      )
      .run('root-1', 'vol-1', 'Google Photos Organized', 'External Photos');

    const mediaId = 'media-uuid-1';
    const insertMedia = libraryDb.prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
        capture_ts_utc, date_source, date_confidence, gps_lat, gps_lon, place_country, place_region, place_city, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const mediaInfo = insertMedia.run(
      mediaId,
      'vol-1',
      'root-1',
      'Photos/2025/IMG_0001.HEIC',
      'IMG_0001.HEIC',
      '.heic',
      'image/heic',
      'photo',
      102400,
      now * 1_000_000,
      '00112233445566778899aabbccddeeff',
      4032,
      3024,
      4032 / 3024,
      now,
      'exif_dto',
      1.0,
      26.295592,
      73.001197,
      'India',
      'Rajasthan',
      'Jodhpur',
      now
    );

    const mediaRowId = Number(mediaInfo.lastInsertRowid);
    assert.ok(mediaRowId > 0);

    // R-Tree spatial insert & bbox query
    libraryDb
      .prepare('INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)')
      .run(mediaRowId, 26.295592, 26.295592, 73.001197, 73.001197);
    const rtreeHit = libraryDb
      .prepare('SELECT rowid_ref FROM media_rtree WHERE min_lat >= 26.0 AND max_lat <= 27.0 AND min_lon >= 72.5 AND max_lon <= 73.5')
      .get() as { rowid_ref: number } | undefined;
    assert.equal(rtreeHit?.rowid_ref, mediaRowId);

    // Stacks, Albums, People, Faces, Constraints, Merges, AI Annotations
    libraryDb
      .prepare('INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?, ?, ?, ?)')
      .run('stack-1', 'burst', mediaId, now);

    libraryDb
      .prepare('INSERT INTO albums (album_id, title, cover_media_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('album-1', 'Jodhpur Trip', mediaId, now, now);
    libraryDb
      .prepare('INSERT INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?, ?, ?, ?)')
      .run('album-1', mediaId, 0, now);

    libraryDb
      .prepare('INSERT INTO person_clusters (cluster_id, name, entity_type, face_count, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('cluster-a', 'Krishna', 'human', 1, now);

    const dummyBlob = Buffer.from(new Float32Array(512).fill(0.04419417).buffer);
    libraryDb
      .prepare('INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('face-a', mediaId, 'cluster-a', '{"x":0.1,"y":0.1,"w":0.2,"h":0.2}', 0.95, dummyBlob, now);
    libraryDb
      .prepare('INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('face-b', mediaId, null, '{"x":0.5,"y":0.1,"w":0.2,"h":0.2}', 0.91, dummyBlob, now);

    libraryDb
      .prepare('INSERT INTO face_constraints (face_id_a, face_id_b, constraint_type) VALUES (?, ?, ?)')
      .run('face-a', 'face-b', 'must_not_link');

    assert.throws(
      () => {
        libraryDb
          .prepare('INSERT INTO face_constraints (face_id_a, face_id_b, constraint_type) VALUES (?, ?, ?)')
          .run('face-b', 'face-a', 'must_not_link');
      },
      /CHECK constraint failed/i,
      'face_constraints must enforce face_id_a < face_id_b'
    );

    libraryDb
      .prepare('INSERT INTO cluster_merges (merge_id, source_cluster_id, target_cluster_id, merged_at) VALUES (?, ?, ?, ?)')
      .run('merge-1', 'cluster-old', 'cluster-a', now);

    libraryDb
      .prepare('INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(mediaId, 'tier_a_vision', 'Mehrangarh Fort', '["fort","sunset"]', 'Evening view in Jodhpur', now);

    assert.equal(rebuildFtsRow(libraryDb, mediaId), true);
    const ftsHit = libraryDb
      .prepare("SELECT rowid FROM fts_media WHERE fts_media MATCH 'Jodhpur AND Krishna'")
      .get() as { rowid: number } | undefined;
    assert.equal(ftsHit?.rowid, mediaRowId);

    const eqp = libraryDb
      .prepare('EXPLAIN QUERY PLAN DELETE FROM fts_media WHERE rowid = ?')
      .all(mediaRowId) as Array<{ detail: string }>;
    assert.ok(
      eqp.some((row) => row.detail.includes('VIRTUAL TABLE INDEX 0')),
      `Expected VIRTUAL TABLE INDEX 0 in EXPLAIN QUERY PLAN, got ${JSON.stringify(eqp)}`
    );

    // vectors.sqlite vec0 insert & query
    const vec = new Float32Array(512);
    vec[0] = 1.0;
    vectorsDb
      .prepare('INSERT INTO vec_media (media_rowid, embedding) VALUES (?, ?)')
      .run(BigInt(mediaRowId), Buffer.from(vec.buffer));

    const vecHit = vectorsDb
      .prepare('SELECT media_rowid, distance FROM vec_media WHERE embedding MATCH ? ORDER BY distance LIMIT 1')
      .get(Buffer.from(vec.buffer)) as { media_rowid: number; distance: number } | undefined;
    assert.equal(Number(vecHit?.media_rowid), mediaRowId);
    assert.ok((vecHit?.distance ?? 1) < 1e-5);

    const afterOuterEntries = fs.readdirSync(outerTemp);
    assert.deepEqual(afterOuterEntries, [...beforeOuterEntries, 'AppSupport']);

    console.log(
      JSON.stringify({
        phase0DbCheck: 'PASS',
        libraryJournalMode: 'wal',
        vectorsJournalMode: 'wal',
        eqpDetail: eqp.map((r) => r.detail),
        vecDistance: vecHit?.distance,
      })
    );
  } finally {
    dbs.close();
    fs.rmSync(outerTemp, { recursive: true, force: true });
  }
}

run();

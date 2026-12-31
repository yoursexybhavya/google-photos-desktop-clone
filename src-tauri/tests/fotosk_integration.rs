use fotosk_lib::{
    cache_manager,
    commands_timeline::{build_filter_where, rebuild_fts_row},
    db::{load_ai_settings, open_library_db, save_ai_settings},
    models::AiModelSettings,
};
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn temp_test_dir(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("fotosk_test_{name}_{nanos}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn schema_init_wal_fts5_and_ai_settings_roundtrip() {
    let dir = temp_test_dir("db_schema");
    {
        let conn = open_library_db(&dir).expect("open_library_db");
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .expect("journal_mode");
        assert_eq!(mode.to_lowercase(), "wal");

        let fts_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='media_fts'",
                [],
                |r| r.get(0),
            )
            .expect("media_fts table check");
        assert_eq!(fts_exists, 1);

        let rtree_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='media_rtree'",
                [],
                |r| r.get(0),
            )
            .expect("media_rtree table check");
        assert_eq!(rtree_exists, 1);

        let mut cfg = AiModelSettings::default();
        cfg.default_ask_provider = "gemini".to_string();
        cfg.selected_gemini_model = "gemini-2.5-flash".to_string();
        save_ai_settings(&conn, &cfg).expect("save_ai_settings");

        let loaded = load_ai_settings(&conn);
        assert_eq!(loaded.default_ask_provider, "gemini");
        assert_eq!(loaded.selected_gemini_model, "gemini-2.5-flash");
    }
    // Second open takes fast path via schema_migrations >= 4
    {
        let conn = open_library_db(&dir).expect("reopen_library_db");
        let loaded = load_ai_settings(&conn);
        assert_eq!(loaded.default_ask_provider, "gemini");
    }
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn timeline_filters_and_fts5_rebuild_work() {
    let dir = temp_test_dir("fts_timeline");
    let conn = open_library_db(&dir).expect("open_library_db");

    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Test', 'apfs', 0, 0, '/tmp', 1, 1000)",
        [],
    )
    .expect("insert volume");
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label)
         VALUES ('r1', 'v1', '', 'TestRoot')",
        [],
    )
    .expect("insert root");
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, place_city, is_favorite, is_trashed, is_archived,
            is_hidden_companion, indexed_at
         ) VALUES (
            'm1', 'v1', 'r1', 'sunset.jpg', 'sunset.jpg', '.jpg', 'image/jpeg',
            'photo', 1024, 1000, 'abc123', 1920, 1080, 1.77,
            'exif', 1.0, 'Jaipur', 1, 0, 0,
            0, 1000
         )",
        [],
    )
    .expect("insert media");
    conn.execute(
        "INSERT INTO ai_annotations (media_id, provider_tier, labels_json, caption, ocr_text, updated_at)
         VALUES ('m1', 'tier_a', '[\"sunset\",\"camel\"]', 'Desert golden hour', '', 1000)",
        [],
    )
    .expect("insert ai_annotations");

    rebuild_fts_row(&conn, "m1");

    let hit_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_fts WHERE media_fts MATCH 'Jaipur'",
            [],
            |r| r.get(0),
        )
        .expect("query media_fts");
    assert_eq!(hit_count, 1);

    assert!(build_filter_where("favorites").contains("is_favorite = 1"));
    assert!(build_filter_where("videos").contains("media_type = 'video'"));
    assert!(build_filter_where("documents").contains("is_document = 1"));
    assert!(build_filter_where("all").contains("is_trashed = 0"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn lru_cache_pruning_enforces_strict_size_budget() {
    let dir = temp_test_dir("lru_cache");
    let sub_root = dir.join("e5rt_sim");
    fs::create_dir_all(&sub_root).unwrap();

    // Create 5 subdirectories of 40 KB each (total ~200 KB)
    for i in 0..5u64 {
        let bundle = sub_root.join("model_a").join(format!("bundle_{i}"));
        fs::create_dir_all(&bundle).unwrap();
        let fpath = bundle.join("weights.bin");
        let mut f = File::create(&fpath).unwrap();
        f.write_all(&vec![0xAB; 40 * 1024]).unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }

    // Budget: max 100 KB, target 85 KB -> must prune at least 3 oldest bundles
    let freed = cache_manager::prune_lru_entries(&sub_root, 100 * 1024, 85 * 1024, true);
    assert!(freed >= 120 * 1024, "expected >=120KB freed, got {freed}");

    let remaining: usize = (0..5)
        .filter(|i| sub_root.join("model_a").join(format!("bundle_{i}")).exists())
        .count();
    assert!(remaining <= 2, "expected <=2 remaining bundles, got {remaining}");

    // Also test flat file eviction (prune_subdirs = false)
    let tile_root = dir.join("maptiles-v5");
    fs::create_dir_all(tile_root.join("12/100")).unwrap();
    for i in 0..4u64 {
        let mut f = File::create(tile_root.join(format!("12/100/{i}.jpg"))).unwrap();
        f.write_all(&vec![0xCD; 20 * 1024]).unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    let tile_freed = cache_manager::prune_lru_entries(&tile_root, 50 * 1024, 40 * 1024, false);
    assert!(tile_freed >= 40 * 1024);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn fotosk_core_hash_walk_geo_vector_and_verified_copy() {
    let dir = temp_test_dir("core_suite");
    let src_dir = dir.join("src");
    let dst_dir = dir.join("dst");
    fs::create_dir_all(&src_dir).unwrap();
    fs::create_dir_all(&dst_dir).unwrap();

    let img_path = src_dir.join("IMG_0001.jpg");
    fs::write(&img_path, b"JPEG_MOCK_BYTES_FOR_FOTOSK_VERIFICATION_0123456789").unwrap();

    // 1. Walk & classify
    let walked = fotosk_core::walk_watch_root(&src_dir.to_string_lossy(), &src_dir.to_string_lossy());
    assert_eq!(walked.len(), 1);
    assert_eq!(walked[0].media_type, "photo");

    // 2. XXH3 hashing (consistent deterministic output)
    let h1 = fotosk_core::xxh3_128_hex_str(b"hello fotosk");
    let h2 = fotosk_core::xxh3_128_hex_str(b"hello fotosk");
    assert_eq!(h1.len(), 32);
    assert_eq!(h1, h2);
    let partial = fotosk_core::compute_partial_xxh3(&img_path.to_string_lossy()).expect("partial xxh3");
    assert_eq!(partial.len(), 32);

    // 3. Verified copy (uses APFS clonefile on macOS + SHA-256 verification)
    let dst_img = dst_dir.join("IMG_0001.jpg");
    let res = fotosk_core::copy_and_verify_sha256(
        &img_path.to_string_lossy(),
        &dst_img.to_string_lossy(),
    )
    .expect("copy_and_verify_sha256");
    assert_eq!(res.bytes, fs::metadata(&img_path).unwrap().len());
    assert!(
        (res.cloned_apfs && res.sha256.is_empty()) || (!res.cloned_apfs && res.sha256.len() == 64),
        "unexpected copy result: cloned_apfs={}, sha256_len={}",
        res.cloned_apfs,
        res.sha256.len()
    );
    assert_eq!(fs::read(&dst_img).unwrap(), fs::read(&img_path).unwrap());

    // 4. S2 geo cells
    let s2 = fotosk_core::compute_s2_levels(26.9124, 75.7873);
    assert_ne!(s2.s2_l4, 0);
    assert_ne!(s2.s2_l15, 0);

    // 5. Vector cosine search + hybrid RRF fusion
    let mut vecs = Vec::new();
    let v1: [f32; 4] = [1.0, 0.0, 0.0, 0.0];
    let v2: [f32; 4] = [0.0, 1.0, 0.0, 0.0];
    for f in v1.iter().chain(v2.iter()) {
        vecs.extend_from_slice(&f.to_le_bytes());
    }
    let q = [1.0f32, 0.0, 0.0, 0.0];
    let hits = fotosk_core::search_top_k_f32_bytes(&q, &vecs, 2);
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].index, 0);
    assert!(hits[0].score > 0.99);

    let fused = fotosk_core::fuse_hybrid_ranks(&[10, 42], &[42], 10);
    assert_eq!(fused[0].rowid, 42);
    assert!(fused[0].has_fts && fused[0].has_semantic);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn discover_folder_albums_surfaces_takeout_and_weddings() {
    let dir = temp_test_dir("folder_albums");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'ntfs', 1, 1, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();
    for i in 1..=3 {
        conn.execute(
            "INSERT INTO media_items (
                media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
                media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
                date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
             ) VALUES (?1, 'v1', 'r1', ?2, 'a.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'h', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 1000)",
            rusqlite::params![format!("w{i}"), format!("Weddings/Trinkle Bhua/p{i}.jpg")],
        )
        .unwrap();
    }
    let albums = fotosk_lib::commands_timeline::discover_folder_albums_conn(&conn, 1234, "tok");
    assert_eq!(albums.len(), 1);
    assert_eq!(albums[0].title, "Trinkle Bhua");
    assert_eq!(albums[0].item_count, 3);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn pure_rust_metadata_phash_dupes_and_thumb_pipeline() {
    let dir = temp_test_dir("rust_pipeline");
    let p1 = dir.join("Screenshot_20250601_142030.png");
    let p2 = dir.join("photo_a.jpg");
    let t1 = dir.join("thumb1.jpg");

    let mut png_bytes = Vec::new();
    let img = image::ImageBuffer::from_fn(128, 96, |x, y| {
        image::Rgb([((x * 2) % 256) as u8, ((y * 3) % 256) as u8, 90])
    });
    image::DynamicImage::ImageRgb8(img.clone())
        .save(&p1)
        .expect("save png");
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Jpeg)
        .expect("encode jpg");
    fs::write(&p2, &png_bytes).expect("write jpg");

    let metas = fotosk_core::extract_fast_metadata_batch(&[
        p1.to_string_lossy().to_string(),
        p2.to_string_lossy().to_string(),
    ]);
    assert_eq!(metas[0].width, 128);
    assert_eq!(metas[0].height, 96);
    assert!(metas[0].is_screenshot);
    assert_eq!(metas[0].date_source, "filename");
    assert_eq!(metas[1].width, 128);
    assert_eq!(metas[1].height, 96);

    let th = fotosk_core::generate_fast_thumbnail(
        &p2.to_string_lossy(),
        &t1.to_string_lossy(),
        64,
        82,
        1,
    )
    .expect("thumb");
    assert_ne!(th.phash64, 0);

    let pairs = fotosk_core::find_phash_pairs(
        &[
            fotosk_core::PhashItem { id: "a".to_string(), hash: th.phash64 as u64 },
            fotosk_core::PhashItem { id: "b".to_string(), hash: (th.phash64 as u64) ^ 1 },
        ],
        5,
    );
    assert_eq!(pairs.len(), 1);
    assert_eq!(pairs[0].distance, 1);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn recluster_all_works_with_canonical_faces_schema_and_restores_scan_ts() {
    let dir = temp_test_dir("recluster_schema");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'ntfs', 1, 0, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Photos')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at, face_scanned_at
         ) VALUES ('m1', 'v1', 'r1', 'a.jpg', 'a.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'h1', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 5555, NULL)",
        [],
    )
    .unwrap();

    let mut emb = vec![0u8; 512 * 4];
    emb[..4].copy_from_slice(&1.0f32.to_le_bytes());
    conn.execute(
        "INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, is_manual_override, created_at)
         VALUES ('f1', 'm1', NULL, '{\"x\":0.1,\"y\":0.1,\"w\":0.2,\"h\":0.2}', 0.9, ?1, 0, 1000)",
        rusqlite::params![emb],
    )
    .unwrap();

    let (clusters, assigned) = fotosk_lib::commands_people::recluster_all_conn(&conn);
    assert_eq!(clusters, 1);
    assert_eq!(assigned, 1);
    let restored_ts: Option<i64> = conn
        .query_row("SELECT face_scanned_at FROM media_items WHERE media_id = 'm1'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(restored_ts, Some(5555));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn fts_strict_and_prevents_good_morning_matching_baked_goods() {
    let dir = temp_test_dir("fts_good_morning");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'apfs', 0, 0, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('m_cake', 'v1', 'r1', 'bday.jpg', 'IMG_0656.HEIC', '.heic', 'image/heic', 'photo', 100, 1, 'h', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO ai_annotations (media_id, provider_tier, labels_json, caption, ocr_text, updated_at)
         VALUES ('m_cake', 'tier_a_vision', '[\"people\",\"food\",\"baked_goods\",\"cake\"]', '', 'Happy Birthday', 1000)",
        [],
    )
    .unwrap();
    rebuild_fts_row(&conn, "m_cake");

    let (exact_gm, prefix_gm) = fotosk_core::build_fts_match_queries("good morning");
    let gm_exact_cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_fts WHERE media_fts MATCH ?1", [exact_gm.as_deref().unwrap()], |r| r.get(0))
        .unwrap();
    let gm_prefix_cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_fts WHERE media_fts MATCH ?1", [prefix_gm.as_deref().unwrap()], |r| r.get(0))
        .unwrap();
    assert_eq!(gm_exact_cnt, 0);
    assert_eq!(gm_prefix_cnt, 0);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dupes_list_groups_single_join_groups_cleanly_and_excludes_singletons() {
    let dir = temp_test_dir("dupes_single_join");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'apfs', 0, 0, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();

    // Insert 200 duplicate stacks (2 members each), 1 singleton stack (trashed partner), and 1 burst stack (excluded).
    conn.execute_batch("BEGIN IMMEDIATE;").unwrap();
    for g in 0..200 {
        let sid = format!("s_{g:04}");
        let top = format!("m_{g:04}_a");
        for suffix in ["a", "b"] {
            let mid = format!("m_{g:04}_{suffix}");
            conn.execute(
                "INSERT INTO media_items (
                    media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
                    media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
                    date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
                 ) VALUES (?1, 'v1', 'r1', ?2, ?2, '.jpg', 'image/jpeg', 'photo', 2048, 1, ?1, 100, 100, 1.0, 'exif', 1.0, 0, 0, 'online', 1000)",
                rusqlite::params![mid, format!("{mid}.jpg")],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?1, 'near_dup', ?2, ?3)",
            rusqlite::params![sid, top, 10_000i64 - g as i64],
        )
        .unwrap();
        conn.execute(
            "UPDATE media_items SET stack_id = ?1 WHERE media_id IN (?2, ?3)",
            rusqlite::params![sid, format!("m_{g:04}_a"), format!("m_{g:04}_b")],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('m_sing_1', 'v1', 'r1', 'sing1.jpg', 'sing1.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'h', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 1000),
                  ('m_sing_2', 'v1', 'r1', 'sing2.jpg', 'sing2.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'h', 10, 10, 1.0, 'exif', 1.0, 1, 0, 'online', 1000),
                  ('m_b1', 'v1', 'r1', 'b1.jpg', 'b1.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'hb', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 1000),
                  ('m_b2', 'v1', 'r1', 'b2.jpg', 'b2.jpg', '.jpg', 'image/jpeg', 'photo', 100, 1, 'hb2', 10, 10, 1.0, 'exif', 1.0, 0, 0, 'online', 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES ('s_singleton', 'exact_dup', 'm_sing_1', 99999), ('s_burst', 'burst', 'm_b1', 99999)",
        [],
    )
    .unwrap();
    conn.execute("UPDATE media_items SET stack_id = 's_singleton' WHERE media_id IN ('m_sing_1', 'm_sing_2')", []).unwrap();
    conn.execute("UPDATE media_items SET stack_id = 's_burst' WHERE media_id IN ('m_b1', 'm_b2')", []).unwrap();
    conn.execute_batch("COMMIT;").unwrap();

    let groups = fotosk_lib::commands_drives::dupes_list_groups_conn(&conn, 41234, "tok")
        .expect("dupes_list_groups_conn");
    assert_eq!(groups.len(), 200);
    assert_eq!(groups[0].stack_id, "s_0000");
    assert_eq!(groups[0].members.len(), 2);
    assert!(groups[0].members[0].thumb_url.contains("41234/media/m_0000_a"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn timeline_sort_subfilter_batch_shift_and_quick_rotate_work() {
    let dir = temp_test_dir("timeline_parity_ops");
    let conn = open_library_db(&dir).expect("open_library_db");
    let src_dir = dir.join("photos");
    fs::create_dir_all(&src_dir).unwrap();
    let img_path = src_dir.join("rect.jpg");
    // Create a non-square 40x20 RGB JPEG so 90-degree rotation visibly swaps width/height to 20x40.
    let img = image::RgbImage::from_fn(40, 20, |x, _| {
        if x < 20 { image::Rgb([220, 40, 40]) } else { image::Rgb([40, 40, 220]) }
    });
    img.save(&img_path).unwrap();

    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'apfs', 0, 0, ?1, 1, 1000)",
        [src_dir.to_string_lossy().to_string()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            capture_ts_utc, date_source, date_confidence, is_favorite, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('m_rot', 'v1', 'r1', 'rect.jpg', 'rect.jpg', '.jpg', 'image/jpeg', 'photo', 512, 1, 'h1', 40, 20, 2.0, 1700000000000, 'exif', 1.0, 1, 0, 0, 'online', 1000)",
        [],
    )
    .unwrap();

    let w_fav = fotosk_lib::commands_timeline::build_timeline_where_sql("library", Some("favorites"));
    assert!(w_fav.contains("m.is_favorite = 1"));
    let w_ed = fotosk_lib::commands_timeline::build_timeline_where_sql("library", Some("edited"));
    assert!(w_ed.contains("m.last_edited_at IS NOT NULL"));
    assert!(fotosk_lib::commands_timeline::build_timeline_order_sql(Some("oldest"), "m.capture_ts_utc").contains("ASC"));
    assert!(fotosk_lib::commands_timeline::build_timeline_order_sql(Some("filename"), "m.capture_ts_utc").contains("LOWER(m.filename)"));

    let shifted = fotosk_lib::commands_timeline::batch_shift_date_conn(&conn, &["m_rot".to_string()], 3600).unwrap();
    assert_eq!(shifted, 1);
    let (new_ts, off): (i64, i64) = conn
        .query_row("SELECT capture_ts_utc, date_offset_sec FROM media_items WHERE media_id = 'm_rot'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(new_ts, 1700003600000);
    assert_eq!(off, 3600);

    let rotated_path = fotosk_lib::commands_timeline::quick_rotate_conn(&conn, &dir, "m_rot", -90).unwrap();
    assert!(rotated_path.exists());
    let (rw, rh) = image::image_dimensions(&rotated_path).unwrap();
    assert_eq!((rw, rh), (20, 40));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dupes_set_top_pick_is_non_destructive_and_prune_removes_excluded_cache_rows() {
    let dir = temp_test_dir("dupes_top_pick_and_prune");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos (NTFS)', 'ntfs', 1, 0, '/Volumes/Photos', 1, 1000),
                ('v2', 'Movies (NTFS)', 'ntfs', 1, 0, '/Volumes/Movies', 0, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label)
         VALUES ('r1', 'v1', '', 'Photos'), ('r2', 'v2', '', 'Movies')",
        [],
    )
    .unwrap();

    // Real duplicate pair across two drives + 1 missing _Exact Duplicates Archive item + 1 hidden companion item in same stack + 1 orphaned excluded-only stack
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES
            ('m_real_1', 'v1', 'r1', 'DCIM/IMG_5183.PNG', 'IMG_5183.PNG', '.png', 'image/png', 'photo', 4096, 1, 'h5183', 100, 100, 1.0, 'exif', 1.0, 0, 0, 'online', 1000),
            ('m_real_2', 'v2', 'r2', 'Backup/IMG_5183.PNG', 'IMG_5183.PNG', '.png', 'image/png', 'photo', 4096, 1, 'h5183', 100, 100, 1.0, 'exif', 1.0, 0, 0, 'drive_offline', 1000),
            ('m_arch_cache', 'v1', 'r1', '_Exact Duplicates Archive/IMG_5183.PNG', 'IMG_5183.PNG', '.png', 'image/png', 'photo', 4096, 1, 'h5183', 100, 100, 1.0, 'exif', 1.0, 0, 0, 'missing', 1000),
            ('m_comp', 'v1', 'r1', 'DCIM/IMG_5183.MOV', 'IMG_5183.MOV', '.mov', 'video/quicktime', 'video', 4096, 1, 'hmv', 100, 100, 1.0, 'exif', 1.0, 0, 1, 'online', 1000),
            ('m_only_arch_1', 'v1', 'r1', '_Exact Duplicates Archive/100_0987.jpg', '100_0987.jpg', '.jpg', 'image/jpeg', 'photo', 2048, 1, 'h987', 100, 100, 1.0, 'exif', 1.0, 0, 0, 'missing', 1000),
            ('m_only_arch_2', 'v1', 'r1', '.fotosk-cache/100_0987.jpg', '100_0987.jpg', '.jpg', 'image/jpeg', 'photo', 2048, 1, 'h987', 100, 100, 1.0, 'exif', 1.0, 0, 0, 'online', 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at)
         VALUES ('s_real', 'near_dup', 'm_arch_cache', 2000),
                ('s_arch_only', 'exact_dup', 'm_only_arch_1', 1000)",
        [],
    )
    .unwrap();
    conn.execute("UPDATE media_items SET stack_id = 's_real' WHERE media_id IN ('m_real_1', 'm_real_2', 'm_arch_cache', 'm_comp')", []).unwrap();
    conn.execute("UPDATE media_items SET stack_id = 's_arch_only' WHERE media_id IN ('m_only_arch_1', 'm_only_arch_2')", []).unwrap();

    // Even before pruning, dupes_list_groups_conn filters out missing, companion, and excluded paths
    let pre = fotosk_lib::commands_drives::dupes_list_groups_conn(&conn, 41234, "tok").unwrap();
    assert_eq!(pre.len(), 1);
    assert_eq!(pre[0].members.len(), 2);
    assert_eq!(pre[0].members[0].volume_name, "Photos (NTFS)");
    assert!(!pre[0].members[0].is_offline);
    assert!(pre[0].members[1].is_offline);
    assert_ne!(pre[0].top_pick_media_id, "m_arch_cache");

    // Pruning deletes excluded index rows and orphaned s_arch_only stack, and repairs s_real top_pick
    let pruned = fotosk_lib::commands_drives::prune_excluded_and_orphan_stacks_conn(&conn).unwrap();
    assert_eq!(pruned, 3);
    let remaining_excluded: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE media_id IN ('m_arch_cache','m_only_arch_1','m_only_arch_2')", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining_excluded, 0);
    let arch_only_exists: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_stacks WHERE stack_id = 's_arch_only'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(arch_only_exists, 0);

    // Non-destructive Set Top Pick must NOT trash m_real_1 and must keep s_real intact
    fotosk_lib::commands_drives::dupes_set_top_pick_conn(&conn, "s_real", "m_real_2").unwrap();
    let active_cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE media_id IN ('m_real_1','m_real_2') AND is_trashed = 0", [], |r| r.get(0))
        .unwrap();
    assert_eq!(active_cnt, 2);
    let after_pick = fotosk_lib::commands_drives::dupes_list_groups_conn(&conn, 41234, "tok").unwrap();
    assert_eq!(after_pick.len(), 1);
    assert_eq!(after_pick[0].top_pick_media_id, "m_real_2");

    // Explicit Keep Top Pick trashes only m_real_1 and unstacks m_real_2
    let trashed = fotosk_lib::commands_drives::dupes_keep_pick_conn(&conn, "s_real", "m_real_2").unwrap();
    assert_eq!(trashed, 1);
    let t1: i64 = conn.query_row("SELECT is_trashed FROM media_items WHERE media_id = 'm_real_1'", [], |r| r.get(0)).unwrap();
    let t2: i64 = conn.query_row("SELECT is_trashed FROM media_items WHERE media_id = 'm_real_2'", [], |r| r.get(0)).unwrap();
    assert_eq!((t1, t2), (1, 0));

    // Verify Dismiss Group keeps all members untouched
    conn.execute("UPDATE media_items SET is_trashed = 0, stack_id = NULL WHERE media_id IN ('m_real_1','m_real_2')", []).unwrap();
    conn.execute("INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES ('s_dis', 'exact_dup', 'm_real_1', 3000)", []).unwrap();
    conn.execute("UPDATE media_items SET stack_id = 's_dis' WHERE media_id IN ('m_real_1','m_real_2')", []).unwrap();
    fotosk_lib::commands_drives::dupes_dismiss_group_conn(&conn, "s_dis").unwrap();
    let both_alive: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE media_id IN ('m_real_1','m_real_2') AND is_trashed = 0 AND stack_id IS NULL", [], |r| r.get(0))
        .unwrap();
    assert_eq!(both_alive, 2);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hidden_passcode_stores_salted_hash_and_not_plaintext() {
    let dir = temp_test_dir("hidden_vault_security");
    let conn = open_library_db(&dir).expect("open_library_db");
    let rec = fotosk_lib::commands_security::set_passcode_conn(&conn, None, "MySecret99", Some(true)).unwrap();
    assert!(rec.has_passcode);
    assert!(!rec.hash_hex.contains("MySecret99"));
    assert_eq!(rec.hash_hex.len(), 64);
    assert!(fotosk_lib::commands_security::verify_passcode_conn(&conn, "MySecret99").unwrap());
    assert!(!fotosk_lib::commands_security::verify_passcode_conn(&conn, "wrong").unwrap());
    let raw_json: String = conn
        .query_row("SELECT value_json FROM app_preferences WHERE pref_key = 'hidden_vault_auth'", [], |r| r.get(0))
        .unwrap();
    assert!(!raw_json.contains("MySecret99"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn smart_scan_pct_progresses_cleanly_across_stages() {
    use fotosk_lib::commands_drives::compute_smart_scan_pct;
    assert_eq!(compute_smart_scan_pct(1, 4, 0, 10), 1);
    assert_eq!(compute_smart_scan_pct(1, 4, 10, 10), 25);
    assert_eq!(compute_smart_scan_pct(2, 4, 50, 100), 38);
    assert_eq!(compute_smart_scan_pct(3, 4, 0, 0), 75);
    assert_eq!(compute_smart_scan_pct(4, 4, 100, 100), 99);
}

#[test]
fn cloud_remote_ingestion_indexes_media_and_toggles_presence() {
    use fotosk_lib::commands_cloud::{
        cloud_volume_id, ingest_cloud_entries_conn, parse_rclone_lsjson_media,
        read_cloud_quota_free_conn,
    };

    let dir = temp_test_dir("cloud_remote");
    let conn = open_library_db(&dir).expect("open_library_db");
    let raw = r#"[
      {"Path":"Vacation/IMG_101.JPG","Name":"IMG_101.JPG","Size":22000,"MimeType":"image/jpeg","ModTime":"2025-07-12T10:15:00Z","IsDir":false},
      {"Path":"Vacation/clip.mp4","Name":"clip.mp4","Size":950000,"ModTime":"2025-07-13T11:00:00Z","IsDir":false}
    ]"#;
    let entries = parse_rclone_lsjson_media(raw);
    assert_eq!(entries.len(), 2);

    let sm = ingest_cloud_entries_conn(
        &conn,
        "personal-gdrive",
        "drive",
        "Photos",
        "Personal Drive",
        &entries,
        Some((15_000_000_000, 9_500_000_000)),
    )
    .expect("ingest_cloud_entries_conn");
    assert_eq!(sm.total_scanned, 2);
    assert_eq!(sm.newly_indexed, 2);

    let vid = cloud_volume_id("personal-gdrive");
    assert_eq!(read_cloud_quota_free_conn(&conn, &vid), Some(9_500_000_000));
    let mp: String = conn
        .query_row("SELECT last_mount_path FROM volumes WHERE volume_id = ?1", [&vid], |r| r.get(0))
        .unwrap();
    assert_eq!(mp, "rclone://personal-gdrive");

    let count_online: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE volume_id = ?1 AND presence_state = 'online'", [&vid], |r| r.get(0))
        .unwrap();
    assert_eq!(count_online, 2);

    // Pause / disconnect preserves media as drive_offline cleanly
    conn.execute("UPDATE volumes SET is_online = 0 WHERE volume_id = ?1", [&vid]).unwrap();
    conn.execute("UPDATE media_items SET presence_state = 'drive_offline' WHERE volume_id = ?1", [&vid]).unwrap();
    let count_off: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE volume_id = ?1 AND presence_state = 'drive_offline'", [&vid], |r| r.get(0))
        .unwrap();
    assert_eq!(count_off, 2);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn vectors_db_falls_back_cleanly_without_vec0_extension() {
    let dir = temp_test_dir("vectors_fallback");
    let vconn = fotosk_lib::db::open_vectors_db(&dir, None).expect("open_vectors_db");
    let mut vec = vec![0.0f32; 512];
    vec[0] = 1.0;
    let mut bytes = Vec::with_capacity(512 * 4);
    for f in &vec {
        bytes.extend_from_slice(&f.to_le_bytes());
    }
    vconn
        .execute(
            "INSERT OR REPLACE INTO vec_media (media_rowid, embedding) VALUES (?1, ?2)",
            rusqlite::params![42i64, bytes],
        )
        .expect("insert into fallback vec_media");

    let mut stmt = vconn.prepare("SELECT media_rowid, embedding FROM vec_media").unwrap();
    let rows: Vec<(i64, Vec<u8>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .filter_map(Result::ok)
        .collect();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, 42);
    assert_eq!(rows[0].1.len(), 512 * 4);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn backfill_undated_items_uses_filename_edited_or_filesystem_dates() {
    let dir = temp_test_dir("backfill_undated");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'ntfs', 1, 0, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();

    // 1. WhatsApp dated filename, no EXIF
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            capture_ts_utc, date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('u1', 'v1', 'r1', 'WhatsApp/IMG-20190921-WA0080.jpg', 'IMG-20190921-WA0080.jpg', '.jpg', 'image/jpeg',
                   'photo', 100, 1770000000000000000, NULL, 'h1', 100, 100, 1.0,
                   NULL, 'undated', 0.0, 0, 0, 'online', 1770000000000)",
        [],
    )
    .unwrap();

    // 2. macOS Screenshot filename, no EXIF
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            capture_ts_utc, date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('u2', 'v1', 'r1', 'Screenshots/Screenshot 2026-08-15 at 14.22.10.png', 'Screenshot 2026-08-15 at 14.22.10.png', '.png', 'image/png',
                   'photo', 200, 1790000000000000000, NULL, 'h2', 100, 100, 1.0,
                   NULL, 'undated', 0.0, 0, 0, 'online', 1790000000000)",
        [],
    )
    .unwrap();

    // 3. Undated AI PNG relying on earliest of fs_birthtime_ns / fs_mtime_ns
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            capture_ts_utc, date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('u3', 'v1', 'r1', 'Exports/IMG_9359.PNG', 'IMG_9359.PNG', '.PNG', 'image/png',
                   'photo', 300, 1770000000000000000, 1768478400000000000, 'h3', 100, 100, 1.0,
                   NULL, 'undated', 0.0, 0, 0, 'online', 1775000000000)",
        [],
    )
    .unwrap();

    // 4. Edited item with last_edited_at and zero fs_mtime_ns
    conn.execute(
        "INSERT INTO media_items (
            media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
            media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
            capture_ts_utc, date_source, date_confidence, last_edited_at, is_trashed, is_hidden_companion, presence_state, indexed_at
         ) VALUES ('u4', 'v1', 'r1', 'AI/ai_edit_output.webp', 'ai_edit_output.webp', '.webp', 'image/webp',
                   'photo', 400, 0, NULL, 'h4', 100, 100, 1.0,
                   NULL, 'undated', 0.0, 1769000000000, 0, 0, 'online', 1775000000000)",
        [],
    )
    .unwrap();

    let updated = fotosk_lib::db::backfill_undated_media_dates(&conn).expect("backfill");
    assert_eq!(updated, 4);

    let remaining_null: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_items WHERE capture_ts_utc IS NULL", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining_null, 0);

    let (ts1, src1): (i64, String) = conn
        .query_row("SELECT capture_ts_utc, date_source FROM media_items WHERE media_id = 'u1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(src1, "filename");
    assert!(ts1 >= 1_569_024_000_000 && ts1 < 1_569_110_400_000, "unexpected WA ts={ts1}");

    let (ts2, src2): (i64, String) = conn
        .query_row("SELECT capture_ts_utc, date_source FROM media_items WHERE media_id = 'u2'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(src2, "filename");
    assert!(ts2 > 1_786_700_000_000 && ts2 < 1_786_850_000_000, "unexpected screenshot ts={ts2}");

    let (ts3, src3): (i64, String) = conn
        .query_row("SELECT capture_ts_utc, date_source FROM media_items WHERE media_id = 'u3'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(src3, "fs_mtime");
    assert_eq!(ts3, 1_768_478_400_000);

    let (ts4, src4): (i64, String) = conn
        .query_row("SELECT capture_ts_utc, date_source FROM media_items WHERE media_id = 'u4'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(src4, "edited");
    assert_eq!(ts4, 1_769_000_000_000);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn timeline_year_month_filter_applies_to_photos_and_videos() {
    let dir = temp_test_dir("year_month_filter");
    let conn = open_library_db(&dir).expect("open_library_db");
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
         VALUES ('v1', 'Photos', 'ntfs', 1, 0, '/tmp', 1, 1000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label) VALUES ('r1', 'v1', '', 'Root')",
        [],
    )
    .unwrap();

    // 2026-01-10T12:00:00Z = 1768046400000
    // 2026-01-15T12:00:00Z = 1768478400000
    // 2026-02-05T12:00:00Z = 1770292800000
    // 2025-01-20T12:00:00Z = 1737374400000
    let items = [
        ("m1", "photo", 1_768_046_400_000i64),
        ("m2", "video", 1_768_478_400_000i64),
        ("m3", "photo", 1_770_292_800_000i64),
        ("m4", "video", 1_737_374_400_000i64),
    ];
    for (id, mt, ts) in items {
        conn.execute(
            "INSERT INTO media_items (
                media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
                media_type, size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
                capture_ts_utc, tz_offset_sec, date_source, date_confidence, is_trashed, is_hidden_companion, presence_state, indexed_at
             ) VALUES (?1, 'v1', 'r1', ?2, ?2, '.jpg', 'image/jpeg', ?3, 100, 1, ?1, 10, 10, 1.0, ?4, 0, 'exif', 1.0, 0, 0, 'online', 1000)",
            rusqlite::params![id, format!("{id}.dat"), mt, ts],
        )
        .unwrap();
    }

    let count_with = |sub: &str, yr: Option<&str>, mo: Option<&str>| -> i64 {
        let w = fotosk_lib::commands_timeline::build_timeline_where_with_date_sql(
            "library",
            Some(sub),
            yr,
            mo,
        );
        let sql = format!("SELECT COUNT(*) FROM media_items m WHERE {w}");
        conn.query_row(&sql, [], |r| r.get(0)).unwrap()
    };

    assert_eq!(count_with("all", Some("2026"), Some("01")), 2); // photo + video in Jan 2026
    assert_eq!(count_with("photos", Some("2026"), Some("01")), 1);
    assert_eq!(count_with("videos", Some("2026"), Some("01")), 1);
    assert_eq!(count_with("all", Some("all"), Some("01")), 3); // Jan across 2026 and 2025
    assert_eq!(count_with("all", Some("2026"), Some("all")), 3); // All 2026
    assert_eq!(count_with("videos", Some("2026"), None), 1);

    let _ = fs::remove_dir_all(&dir);
}

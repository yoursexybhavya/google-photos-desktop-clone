-- Google Photos Desktop Clone Canonical Schema (library.sqlite)
-- Requires PRAGMA foreign_keys = ON and PRAGMA journal_mode = WAL

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    applied_at  INTEGER NOT NULL
);

-- 1. Registered local folders & external volumes
CREATE TABLE IF NOT EXISTS volumes (
    volume_id           TEXT PRIMARY KEY,
    display_name        TEXT NOT NULL,
    fs_type             TEXT NOT NULL,
    is_external         INTEGER NOT NULL DEFAULT 0,
    is_read_only        INTEGER NOT NULL DEFAULT 0,
    last_mount_path     TEXT,
    total_bytes         INTEGER,
    is_online           INTEGER NOT NULL DEFAULT 1,
    last_seen_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watch_roots (
    root_id             TEXT PRIMARY KEY,
    volume_id           TEXT NOT NULL REFERENCES volumes(volume_id) ON DELETE CASCADE,
    relative_root_path  TEXT NOT NULL,
    label               TEXT NOT NULL,
    auto_scan           INTEGER NOT NULL DEFAULT 1,
    last_scan_at        INTEGER,
    UNIQUE(volume_id, relative_root_path)
);

-- 2. Primary media catalog (in-place references, never moving source files)
CREATE TABLE IF NOT EXISTS media_items (
    media_id            TEXT PRIMARY KEY,
    volume_id           TEXT NOT NULL REFERENCES volumes(volume_id),
    root_id             TEXT NOT NULL REFERENCES watch_roots(root_id) ON DELETE CASCADE,
    relative_path       TEXT NOT NULL,
    filename            TEXT NOT NULL,
    extension           TEXT NOT NULL,
    sniffed_mime        TEXT NOT NULL,
    media_type          TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'raw', 'gif')),
    size_bytes          INTEGER NOT NULL,
    fs_mtime_ns         INTEGER NOT NULL,
    fs_birthtime_ns     INTEGER,
    partial_hash_xxh3   TEXT NOT NULL,
    full_hash_sha256    TEXT,
    phash_64            INTEGER,
    width               INTEGER NOT NULL,
    height              INTEGER NOT NULL,
    aspect_ratio        REAL NOT NULL,
    exif_orientation    INTEGER NOT NULL DEFAULT 1,
    duration_ms         INTEGER,
    capture_ts_utc      INTEGER,
    tz_offset_sec       INTEGER,
    date_source         TEXT NOT NULL,
    date_confidence     REAL NOT NULL,
    gps_lat             REAL,
    gps_lon             REAL,
    gps_alt_m           REAL,
    geo_source          TEXT,
    geo_confidence      REAL,
    place_country       TEXT,
    place_region        TEXT,
    place_city          TEXT,
    s2_l4               INTEGER,
    s2_l8               INTEGER,
    s2_l12              INTEGER,
    s2_l15              INTEGER,
    camera_make         TEXT,
    camera_model        TEXT,
    exif_json           TEXT,
    live_companion_id   TEXT REFERENCES media_items(media_id) ON DELETE SET NULL,
    stack_id            TEXT REFERENCES media_stacks(stack_id) ON DELETE SET NULL,
    is_favorite         INTEGER NOT NULL DEFAULT 0,
    is_archived         INTEGER NOT NULL DEFAULT 0,
    is_trashed          INTEGER NOT NULL DEFAULT 0,
    is_screenshot       INTEGER NOT NULL DEFAULT 0,
    is_document         INTEGER NOT NULL DEFAULT 0,
    is_hidden_companion INTEGER NOT NULL DEFAULT 0,
    presence_state      TEXT NOT NULL DEFAULT 'online' CHECK (presence_state IN ('online', 'drive_offline', 'missing')),
    indexed_at          INTEGER NOT NULL,
    face_scanned_at     INTEGER,
    custom_title        TEXT,
    custom_caption      TEXT,
    custom_keywords_json TEXT,
    date_offset_sec     INTEGER NOT NULL DEFAULT 0,
    last_viewed_at      INTEGER,
    edit_adjustments_json TEXT,
    edited_preview_path TEXT,
    last_edited_at      INTEGER,
    UNIQUE(volume_id, relative_path)
);

CREATE INDEX IF NOT EXISTS idx_media_timeline ON media_items(is_trashed, is_archived, is_hidden_companion, capture_ts_utc DESC, tz_offset_sec, media_id);
CREATE INDEX IF NOT EXISTS idx_media_partial_hash ON media_items(partial_hash_xxh3, size_bytes);
CREATE INDEX IF NOT EXISTS idx_media_phash ON media_items(phash_64) WHERE phash_64 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_s2_l4 ON media_items(is_trashed, is_hidden_companion, s2_l4, geo_source, gps_lat, gps_lon, media_id) WHERE s2_l4 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_s2_l8 ON media_items(is_trashed, is_hidden_companion, s2_l8, geo_source, gps_lat, gps_lon, media_id) WHERE s2_l8 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_s2_l12 ON media_items(s2_l12) WHERE s2_l12 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_place ON media_items(place_country, place_city);
CREATE INDEX IF NOT EXISTS idx_media_stack ON media_items(stack_id) WHERE stack_id IS NOT NULL;

-- 3. R-Tree spatial index for instant map bounding-box queries
CREATE VIRTUAL TABLE IF NOT EXISTS media_rtree USING rtree(
    rowid_ref,
    min_lat, max_lat,
    min_lon, max_lon
);

-- 4. Photo Stacks, RAW/Edited pairs, and Duplicate Groups
CREATE TABLE IF NOT EXISTS media_stacks (
    stack_id            TEXT PRIMARY KEY,
    stack_type          TEXT NOT NULL CHECK (stack_type IN ('burst', 'edited_pair', 'raw_pair', 'exact_dup', 'near_dup')),
    top_pick_media_id   TEXT NOT NULL REFERENCES media_items(media_id),
    created_at          INTEGER NOT NULL
);

-- 5. Virtual Albums & Collections (zero source-drive mutations)
CREATE TABLE IF NOT EXISTS albums (
    album_id            TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    description         TEXT,
    cover_media_id      TEXT REFERENCES media_items(media_id) ON DELETE SET NULL,
    sort_mode           TEXT NOT NULL DEFAULT 'date_asc' CHECK (sort_mode IN ('date_asc', 'date_desc', 'custom')),
    is_smart            INTEGER NOT NULL DEFAULT 0,
    smart_rule_json     TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS album_items (
    album_id            TEXT NOT NULL REFERENCES albums(album_id) ON DELETE CASCADE,
    media_id            TEXT NOT NULL REFERENCES media_items(media_id) ON DELETE CASCADE,
    sort_order          INTEGER NOT NULL DEFAULT 0,
    added_at            INTEGER NOT NULL,
    PRIMARY KEY (album_id, media_id)
);

-- 6. People / Face Detection & Clustering
CREATE TABLE IF NOT EXISTS person_clusters (
    cluster_id          TEXT PRIMARY KEY,
    name                TEXT,
    cover_face_id       TEXT,
    entity_type         TEXT NOT NULL DEFAULT 'human' CHECK (entity_type IN ('human', 'pet')),
    hide_mode           TEXT NOT NULL DEFAULT 'none' CHECK (hide_mode IN ('none', 'show_less', 'blocked')),
    centroid_blob       BLOB,
    face_count          INTEGER NOT NULL DEFAULT 0,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS faces (
    face_id             TEXT PRIMARY KEY,
    media_id            TEXT NOT NULL REFERENCES media_items(media_id) ON DELETE CASCADE,
    cluster_id          TEXT REFERENCES person_clusters(cluster_id) ON DELETE SET NULL,
    bbox_norm_json      TEXT NOT NULL,
    quality_score       REAL NOT NULL,
    embedding_blob      BLOB NOT NULL,
    is_manual_override  INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_faces_cluster ON faces(cluster_id);
CREATE INDEX IF NOT EXISTS idx_faces_media ON faces(media_id);

CREATE TABLE IF NOT EXISTS face_constraints (
    face_id_a           TEXT NOT NULL REFERENCES faces(face_id) ON DELETE CASCADE,
    face_id_b           TEXT NOT NULL REFERENCES faces(face_id) ON DELETE CASCADE,
    constraint_type     TEXT NOT NULL CHECK (constraint_type IN ('must_not_link', 'must_link')),
    CHECK (face_id_a < face_id_b),
    PRIMARY KEY (face_id_a, face_id_b)
);

CREATE TABLE IF NOT EXISTS cluster_merges (
    merge_id            TEXT PRIMARY KEY,
    source_cluster_id   TEXT NOT NULL,
    target_cluster_id   TEXT NOT NULL REFERENCES person_clusters(cluster_id) ON DELETE CASCADE,
    merged_at           INTEGER NOT NULL,
    undone_at           INTEGER
);

-- 7. AI Annotations (Tier A / B / C) & FTS5 Search
CREATE TABLE IF NOT EXISTS ai_annotations (
    media_id            TEXT PRIMARY KEY REFERENCES media_items(media_id) ON DELETE CASCADE,
    provider_tier       TEXT NOT NULL,
    ocr_text            TEXT,
    labels_json         TEXT,
    caption             TEXT,
    doc_type            TEXT,
    quality_score       REAL,
    updated_at          INTEGER NOT NULL
);

-- FTS5 rowid is synchronized 1:1 to media_items.rowid via src-tauri/src/commands_timeline.rs
CREATE VIRTUAL TABLE IF NOT EXISTS fts_media USING fts5(
    filename,
    place_text,
    people_names,
    ocr_text,
    ai_labels,
    ai_caption,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
    media_id UNINDEXED,
    filename,
    ocr_text,
    labels_text,
    caption_text,
    person_names,
    location_text,
    camera_text,
    tokenize = 'unicode61 remove_diacritics 2'
);

-- 8. Connected Phone Import & Drive Organizer Jobs (Schema V3)
CREATE TABLE IF NOT EXISTS organize_jobs (
    job_id          TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('drive_arrange', 'phone_import')),
    mode            TEXT NOT NULL CHECK (mode IN ('copy', 'move')),
    source_label    TEXT NOT NULL,
    target_root     TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('completed', 'cancelled', 'failed', 'undone')),
    summary_json    TEXT NOT NULL,
    manifest_path   TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    undone_at       INTEGER
);

-- 9. App Preferences (AI Settings & First-Run Onboarding)
CREATE TABLE IF NOT EXISTS app_preferences (
    pref_key        TEXT PRIMARY KEY,
    value_json      TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);

-- 10. Dedicated Edit Studio Workspace (Photos & Videos explicitly imported by user)
CREATE TABLE IF NOT EXISTS studio_items (
    studio_id               TEXT PRIMARY KEY,
    source_media_id         TEXT,
    source_path             TEXT,
    filename                TEXT NOT NULL,
    extension               TEXT NOT NULL,
    sniffed_mime            TEXT NOT NULL,
    media_type              TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'raw', 'gif')),
    size_bytes              INTEGER NOT NULL DEFAULT 0,
    width                   INTEGER NOT NULL DEFAULT 1600,
    height                  INTEGER NOT NULL DEFAULT 1200,
    duration_ms             INTEGER,
    edit_adjustments_json   TEXT,
    edited_preview_path     TEXT,
    last_edited_at          INTEGER,
    added_at                INTEGER NOT NULL
);

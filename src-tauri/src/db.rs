use crate::models::AiModelSettings;
use rusqlite::{Connection, OpenFlags};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SCHEMA_SQL: &str = include_str!("schema.sql");

pub struct AppState {
    pub app_support_dir: PathBuf,
    pub resources_dir: Option<PathBuf>,
    pub media_port: u16,
    pub media_token: String,
    pub db: Mutex<Connection>,
    pub vectors_db: Mutex<Option<Connection>>,
    pub gazetteer_db: Mutex<Option<Connection>>,
    pub helper: crate::helper::HelperClient,
    pub realtime_status: Mutex<crate::models::RealtimeScanStatus>,
    pub drives_scan_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub face_scan_status: Mutex<crate::models::FaceScanStatus>,
    pub face_scan_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub tier_a_status: Mutex<crate::models::TierAProgress>,
    pub tier_a_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub ask_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub dedupe_status: Mutex<crate::models::DedupeScanStatus>,
    pub dedupe_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub smart_scan_status: Mutex<crate::models::SmartScanStatus>,
    pub smart_scan_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub auto_sync_seq: std::sync::Arc<std::sync::atomic::AtomicU64>,
    pub cache_warm_running: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub cache_warm_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub offline_cache_stats: Mutex<crate::models::OfflineCacheStats>,
    pub organize_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub update_status: Mutex<crate::models::UpdateStatus>,
    pub ai_settings: Mutex<AiModelSettings>,
    pub hidden_unlocked: Mutex<bool>,
}

impl AppState {
    pub fn is_hidden_unlocked(&self) -> bool {
        self.hidden_unlocked.lock().map(|g| *g).unwrap_or(false)
    }
}

pub fn default_app_support_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("GPHOTOS_DATA_DIR") {
        if !override_dir.trim().is_empty() {
            return PathBuf::from(override_dir.trim());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("GooglePhotosClone");
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("GooglePhotosClone");
        }
    }
    std::env::temp_dir().join("GooglePhotosClone")
}

pub fn resolve_resource(
    app_support_dir: &Path,
    resources_dir: Option<&Path>,
    rel_path: &str,
) -> PathBuf {
    let user_path = app_support_dir.join(rel_path);
    if user_path.exists() {
        return user_path;
    }
    if let Some(res) = resources_dir {
        let p = res.join(rel_path);
        if p.exists() {
            return p;
        }
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let dev_p = cwd.join(rel_path);
    if dev_p.exists() {
        return dev_p;
    }
    user_path
}

pub fn resolve_model_path(
    app_support_dir: &Path,
    resources_dir: Option<&Path>,
    base_name: &str,
) -> PathBuf {
    let preferred_ext = if cfg!(target_os = "macos") {
        ".mlmodelc"
    } else {
        ".onnx"
    };
    let fallback_ext = if cfg!(target_os = "macos") {
        ".onnx"
    } else {
        ".mlmodelc"
    };
    let pref = resolve_resource(
        app_support_dir,
        resources_dir,
        &format!("models/{base_name}{preferred_ext}"),
    );
    if pref.exists() {
        return pref;
    }
    let fb = resolve_resource(
        app_support_dir,
        resources_dir,
        &format!("models/{base_name}{fallback_ext}"),
    );
    if fb.exists() {
        return fb;
    }
    pref
}

pub fn configure_pragmas(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;
         PRAGMA busy_timeout = 5000;",
    )
}

/// Fast startup DB opener: skips redundant DDL when schema_migrations >= 4 is already present.
pub fn open_library_db(app_support_dir: &Path) -> rusqlite::Result<Connection> {
    fs::create_dir_all(app_support_dir).ok();
    let db_path = app_support_dir.join("library.sqlite");
    let conn = Connection::open(&db_path)?;
    configure_pragmas(&conn)?;

    let already_v4: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false)
        && conn
            .query_row(
                "SELECT 1 FROM schema_migrations WHERE version >= 4 LIMIT 1",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false);

    if !already_v4 {
        conn.execute_batch(SCHEMA_SQL)?;
        let _ = conn.execute_batch(
            "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, strftime('%s','now')*1000), (3, strftime('%s','now')*1000), (4, strftime('%s','now')*1000);"
        );
    }
    let _ = conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
            media_id UNINDEXED, filename, ocr_text, labels_text, caption_text,
            person_names, location_text, camera_text,
            tokenize = 'unicode61 remove_diacritics 2'
         );
         CREATE TABLE IF NOT EXISTS app_preferences (
            pref_key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS studio_items (
            studio_id TEXT PRIMARY KEY,
            source_media_id TEXT,
            source_path TEXT,
            filename TEXT NOT NULL,
            extension TEXT NOT NULL,
            sniffed_mime TEXT NOT NULL,
            media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'raw', 'gif')),
            size_bytes INTEGER NOT NULL DEFAULT 0,
            width INTEGER NOT NULL DEFAULT 1600,
            height INTEGER NOT NULL DEFAULT 1200,
            duration_ms INTEGER,
            edit_adjustments_json TEXT,
            edited_preview_path TEXT,
            last_edited_at INTEGER,
            added_at INTEGER NOT NULL
         );"
    );
    let _ = backfill_undated_media_dates(&conn);
    Ok(conn)
}

/// Ensures screenshots, AI-generated images, and edited items without EXIF capture dates
/// always sort by their saved/edited or filename date instead of falling into a "No Date" bucket.
pub fn backfill_undated_media_dates(conn: &Connection) -> rusqlite::Result<usize> {
    let has_undated: bool = conn
        .query_row(
            "SELECT 1 FROM media_items WHERE capture_ts_utc IS NULL LIMIT 1",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_undated {
        return Ok(0);
    }

    let mut rows = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT media_id, filename, fs_mtime_ns, fs_birthtime_ns, last_edited_at, indexed_at
             FROM media_items
             WHERE capture_ts_utc IS NULL",
        )?;
        let iter = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?;
        for row in iter.flatten() {
            rows.push(row);
        }
    }
    if rows.is_empty() {
        return Ok(0);
    }

    conn.execute_batch("BEGIN IMMEDIATE;")?;
    let mut updated = 0usize;
    {
        let mut upd = conn.prepare(
            "UPDATE media_items
             SET capture_ts_utc = ?1, date_source = ?2, date_confidence = ?3
             WHERE media_id = ?4",
        )?;
        for (mid, fname, mtime_ns, birth_ns, edited_at, indexed_at) in rows {
            let fn_ts = fotosk_core::parse_filename_timestamp(&fname);
            let m_ms = (mtime_ns > 0).then(|| mtime_ns / 1_000_000);
            let b_ms = birth_ns.filter(|&v| v > 0).map(|v| v / 1_000_000);
            let fs_ms = match (m_ms, b_ms) {
                (Some(m), Some(b)) => Some(m.min(b)),
                (Some(m), None) | (None, Some(m)) => Some(m),
                _ => None,
            };

            let (ts, src, conf) = if let Some(fts) = fn_ts {
                (fts, "filename", 0.8)
            } else if let Some(ed) = edited_at.filter(|&v| v > 0) {
                (ed, "edited", 0.65)
            } else if let Some(fs) = fs_ms {
                (fs, "fs_mtime", 0.6)
            } else if indexed_at > 0 {
                (indexed_at, "indexed", 0.4)
            } else {
                continue;
            };
            updated += upd.execute(rusqlite::params![ts, src, conf, mid]).unwrap_or(0);
        }
    }
    conn.execute_batch("COMMIT;")?;
    Ok(updated)
}

pub fn open_readonly_library_db(app_support_dir: &Path) -> rusqlite::Result<Connection> {
    let db_path = app_support_dir.join("library.sqlite");
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.execute_batch("PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 268435456; PRAGMA busy_timeout = 3000;")?;
    Ok(conn)
}

pub fn find_vec0_dylib(resources_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res) = resources_dir {
        candidates.push(res.join("bin/vec0.dylib"));
        candidates.push(res.join("bin/vec0.so"));
        candidates.push(res.join("bin/vec0.dll"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("vec0.dylib"));
            candidates.push(dir.join("vec0.dll"));
            candidates.push(dir.join("bin/vec0.dll"));
            candidates.push(dir.join("../Resources/bin/vec0.dylib"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("node_modules/sqlite-vec-darwin-arm64/vec0.dylib"));
        candidates.push(cwd.join("node_modules/sqlite-vec-darwin-x64/vec0.dylib"));
        candidates.push(cwd.join("node_modules/sqlite-vec-win32-x64/vec0.dll"));
        candidates.push(cwd.join("native/rust/bin/vec0.dylib"));
        candidates.push(cwd.join("native/rust/bin/vec0.dll"));
    }
    candidates.into_iter().find(|p| p.exists())
}

pub fn open_vectors_db(app_support_dir: &Path, resources_dir: Option<&Path>) -> Option<Connection> {
    let vec_path = app_support_dir.join("vectors.sqlite");
    let conn = Connection::open(&vec_path).ok()?;
    let _ = configure_pragmas(&conn);
    let mut vec0_ready = false;
    if let Some(ext) = find_vec0_dylib(resources_dir) {
        unsafe {
            let _ = conn.load_extension_enable();
            let res = conn.load_extension(&ext, None);
            let _ = conn.load_extension_disable();
            if res.is_ok() {
                vec0_ready = conn
                    .execute_batch(
                        "CREATE VIRTUAL TABLE IF NOT EXISTS vec_media USING vec0(
                            media_rowid INTEGER PRIMARY KEY,
                            embedding float[512] distance_metric=cosine
                        );",
                    )
                    .is_ok();
            }
        }
    }
    if !vec0_ready {
        let _ = conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS vec_media (
                media_rowid INTEGER PRIMARY KEY,
                embedding BLOB NOT NULL
            );",
        );
    }
    Some(conn)
}

pub fn open_gazetteer_db(app_support_dir: &Path, resources_dir: Option<&Path>) -> Option<Connection> {
    let gaz = resolve_resource(app_support_dir, resources_dir, "gazetteer.sqlite");
    if !gaz.exists() {
        return None;
    }
    Connection::open_with_flags(
        gaz,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()
}

pub fn load_ai_settings(conn: &Connection) -> AiModelSettings {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM app_preferences WHERE pref_key = 'ai_settings'",
            [],
            |r| r.get(0),
        )
        .ok();
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_ai_settings(conn: &Connection, settings: &AiModelSettings) -> rusqlite::Result<()> {
    let json = serde_json::to_string(settings).unwrap_or_else(|_| "{}".to_string());
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR REPLACE INTO app_preferences (pref_key, value_json, updated_at) VALUES ('ai_settings', ?1, ?2)",
        rusqlite::params![json, now],
    )?;
    Ok(())
}

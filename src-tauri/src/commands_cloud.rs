use crate::commands_timeline::rebuild_fts_row;
use crate::db::{open_library_db, open_readonly_library_db, AppState};
use crate::media_server::shard_for_id;
use crate::models::{
    CloudConnectRequest, CloudProviderInfo, CloudRemoteRecord, CloudStatusSnapshot, CloudSyncSummary,
};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone)]
pub struct CloudLsEntry {
    pub rel_path: String,
    pub filename: String,
    pub ext: String,
    pub media_type: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub mtime_ms: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawRcloneLsItem {
    path: String,
    name: String,
    #[serde(default)]
    size: i64,
    #[serde(default)]
    mime_type: Option<String>,
    #[serde(default)]
    mod_time: Option<String>,
    #[serde(default)]
    is_dir: bool,
}

pub fn parse_cloud_mount_path(mp: &str) -> Option<&str> {
    mp.strip_prefix("rclone://").map(|s| s.trim_matches('/')).filter(|s| !s.is_empty())
}

pub fn cloud_volume_id(remote_name: &str) -> String {
    format!("rclone:{remote_name}")
}

pub fn cloud_cache_path(app_support_dir: &Path, media_id: &str, ext: &str) -> PathBuf {
    let clean_ext = ext.trim_start_matches('.');
    let suffix = if clean_ext.is_empty() { "bin" } else { clean_ext };
    app_support_dir
        .join("cache")
        .join("cloud")
        .join(shard_for_id(media_id))
        .join(format!("{media_id}.{suffix}"))
}

pub fn rclone_config_path(app_support_dir: &Path) -> PathBuf {
    app_support_dir.join("rclone.conf")
}

pub fn sanitize_remote_name(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(40).collect()
    }
}

pub fn supported_providers() -> Vec<CloudProviderInfo> {
    vec![
        CloudProviderInfo {
            id: "drive".into(),
            label: "Google Drive".into(),
            auth_kind: "oauth".into(),
            summary: "Browser OAuth sign-in · reads photos & videos non-destructively.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "onedrive".into(),
            label: "Microsoft OneDrive".into(),
            auth_kind: "oauth".into(),
            summary: "Personal & Work OneDrive via Microsoft OAuth loopback.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "dropbox".into(),
            label: "Dropbox".into(),
            auth_kind: "oauth".into(),
            summary: "Connect Camera Uploads or shared Dropbox media folders.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "google photos".into(),
            label: "Google Photos".into(),
            auth_kind: "oauth".into(),
            summary: "Index & cache albums directly from your Google Photos account.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "box".into(),
            label: "Box".into(),
            auth_kind: "oauth".into(),
            summary: "Connect Box cloud folders via browser authorization.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "pcloud".into(),
            label: "pCloud".into(),
            auth_kind: "oauth".into(),
            summary: "Connect pCloud Drive archives without syncing full files to disk.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "s3".into(),
            label: "Amazon S3 / R2 / B2".into(),
            auth_kind: "credentials".into(),
            summary: "AWS S3, Cloudflare R2, or Backblaze B2 object storage buckets.".into(),
            needs_endpoint: true,
            needs_bucket: true,
        },
        CloudProviderInfo {
            id: "webdav".into(),
            label: "Nextcloud / WebDAV".into(),
            auth_kind: "credentials".into(),
            summary: "Self-hosted Nextcloud, ownCloud, Synology, or WebDAV servers.".into(),
            needs_endpoint: true,
            needs_bucket: false,
        },
        CloudProviderInfo {
            id: "mega".into(),
            label: "MEGA".into(),
            auth_kind: "credentials".into(),
            summary: "Connect encrypted MEGA cloud drives directly by account credentials.".into(),
            needs_endpoint: false,
            needs_bucket: false,
        },
    ]
}

fn rclone_exe_name() -> &'static str {
    if cfg!(windows) { "rclone.exe" } else { "rclone" }
}

pub fn find_rclone_binary(app_support_dir: &Path, resources_dir: Option<&Path>) -> Option<PathBuf> {
    let exe = rclone_exe_name();
    let app_bin = app_support_dir.join("bin").join(exe);
    if app_bin.is_file() {
        return Some(app_bin);
    }
    if let Some(res) = resources_dir {
        let rbin = res.join("bin").join(exe);
        if rbin.is_file() {
            return Some(rbin);
        }
    }
    #[cfg(not(windows))]
    for candidate in [
        "/opt/homebrew/bin/rclone",
        "/usr/local/bin/rclone",
        "/usr/bin/rclone",
    ] {
        let p = PathBuf::from(candidate);
        if p.is_file() {
            return Some(p);
        }
    }
    #[cfg(windows)]
    for candidate in [
        r"C:\Program Files\rclone\rclone.exe",
        r"C:\ProgramData\chocolatey\bin\rclone.exe",
    ] {
        let p = PathBuf::from(candidate);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let sep = if cfg!(windows) { ';' } else { ':' };
        for dir in path_env.split(sep).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(dir).join(exe);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn new_rclone_std_cmd(bin: &Path, cfg: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("--config").arg(cfg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

fn new_rclone_tokio_cmd(bin: &Path, cfg: &Path) -> tokio::process::Command {
    tokio::process::Command::from(new_rclone_std_cmd(bin, cfg))
}

pub fn parse_rclone_conf_types(conf_text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut current: Option<String> = None;
    for raw in conf_text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') && line.len() > 2 {
            current = Some(line[1..line.len() - 1].trim().to_string());
            continue;
        }
        if let Some(ref sec) = current {
            if let Some((k, v)) = line.split_once('=') {
                if k.trim() == "type" {
                    out.entry(sec.clone()).or_insert_with(|| v.trim().to_string());
                }
            }
        }
    }
    out
}

fn fallback_mime_for_ext(ext_lower: &str, mtype: &str) -> String {
    match ext_lower {
        ".jpg" | ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".heic" | ".heif" => "image/heic",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".bmp" => "image/bmp",
        ".tif" | ".tiff" => "image/tiff",
        ".mp4" | ".m4v" => "video/mp4",
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        _ if mtype == "video" => "video/mp4",
        _ => "image/jpeg",
    }
    .to_string()
}

pub fn parse_rclone_lsjson_media(json_str: &str) -> Vec<CloudLsEntry> {
    let Ok(items) = serde_json::from_str::<Vec<RawRcloneLsItem>>(json_str) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.is_dir
            || item.path.is_empty()
            || item.path.split(['/', '\\']).any(|seg| seg == "..")
            || fotosk_core::is_excluded_rel_path(&item.path)
        {
            continue;
        }
        let dot_ext = Path::new(&item.name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        let Some(mtype) = fotosk_core::classify_media_type(&dot_ext) else {
            continue;
        };
        let mime = item
            .mime_type
            .filter(|m| m.starts_with("image/") || m.starts_with("video/"))
            .unwrap_or_else(|| fallback_mime_for_ext(&dot_ext, mtype));
        let mtime_ms = item
            .mod_time
            .as_deref()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.timestamp_millis())
            .unwrap_or_else(|| Utc::now().timestamp_millis());
        out.push(CloudLsEntry {
            rel_path: item.path,
            filename: item.name,
            ext: dot_ext,
            media_type: mtype.to_string(),
            mime_type: mime,
            size_bytes: item.size.max(0),
            mtime_ms,
        });
    }
    out
}

pub fn read_cloud_quota_free_conn(conn: &Connection, volume_id: &str) -> Option<i64> {
    let key = format!("cloud_quota:{volume_id}");
    let raw: String = conn
        .query_row("SELECT value_json FROM app_preferences WHERE pref_key = ?1", [&key], |r| r.get(0))
        .ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    v.get("freeBytes").and_then(|x| x.as_i64())
}

fn store_cloud_meta_conn(
    conn: &Connection,
    volume_id: &str,
    backend_type: &str,
    subpath: &str,
    quota: Option<(i64, i64)>,
) {
    let now = Utc::now().timestamp_millis();
    let meta_key = format!("cloud_meta:{volume_id}");
    let meta_val = json!({ "backend": backend_type, "subpath": subpath }).to_string();
    let _ = conn.execute(
        "INSERT INTO app_preferences (pref_key, value_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(pref_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![meta_key, meta_val, now],
    );
    if let Some((total, free)) = quota {
        let qkey = format!("cloud_quota:{volume_id}");
        let qval = json!({ "totalBytes": total, "freeBytes": free }).to_string();
        let _ = conn.execute(
            "INSERT INTO app_preferences (pref_key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(pref_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![qkey, qval, now],
        );
    }
}

pub fn ingest_cloud_entries_conn(
    conn: &Connection,
    remote_name: &str,
    backend_type: &str,
    subpath: &str,
    label: &str,
    entries: &[CloudLsEntry],
    quota: Option<(i64, i64)>,
) -> Result<CloudSyncSummary, String> {
    let volume_id = cloud_volume_id(remote_name);
    let mount_path = format!("rclone://{remote_name}");
    let clean_sub = subpath.trim_matches('/');
    let root_id = format!("cloud-root:{remote_name}");
    let now = Utc::now().timestamp_millis();
    let total_b = quota.map(|q| q.0);

    conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
         VALUES (?1, ?2, 'rclone', 1, 1, ?3, ?4, 1, ?5)
         ON CONFLICT(volume_id) DO UPDATE SET
            display_name = excluded.display_name,
            fs_type = 'rclone',
            is_external = 1,
            is_read_only = 1,
            last_mount_path = excluded.last_mount_path,
            total_bytes = COALESCE(excluded.total_bytes, volumes.total_bytes),
            is_online = 1,
            last_seen_at = excluded.last_seen_at",
        params![&volume_id, label, &mount_path, total_b, now],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label, auto_scan, last_scan_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5)
         ON CONFLICT(volume_id, relative_root_path) DO UPDATE SET label = excluded.label, last_scan_at = excluded.last_scan_at",
        params![&root_id, &volume_id, clean_sub, label, now],
    )
    .map_err(|e| e.to_string())?;

    let actual_rid: String = conn
        .query_row(
            "SELECT root_id FROM watch_roots WHERE volume_id = ?1 AND relative_root_path = ?2",
            params![&volume_id, clean_sub],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;

    let mut existing: HashMap<String, (String, i64, i64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT media_id, relative_path, size_bytes, fs_mtime_ns FROM media_items WHERE root_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&actual_rid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        for (mid, rel, sz, mt) in rows.flatten() {
            existing.insert(rel, (mid, sz, mt));
        }
    }

    let mut seen_rels = HashSet::new();
    let mut newly_indexed = 0i64;
    for entry in entries {
        let full_rel = if clean_sub.is_empty() {
            entry.rel_path.clone()
        } else {
            format!("{}/{}", clean_sub, entry.rel_path.trim_start_matches('/'))
        };
        seen_rels.insert(full_rel.clone());
        let mtime_ns = entry.mtime_ms.saturating_mul(1_000_000);
        if let Some((mid, sz, _)) = existing.get(&full_rel) {
            if *sz == entry.size_bytes {
                let _ = conn.execute(
                    "UPDATE media_items SET presence_state = 'online' WHERE media_id = ?1 AND presence_state != 'online'",
                    [mid],
                );
                continue;
            }
        }
        let mid = uuid::Uuid::new_v4().to_string();
        let hash_tag = format!(
            "cloud:{}",
            fotosk_core::xxh3_128_hex_str(format!("{volume_id}/{full_rel}:{}", entry.size_bytes).as_bytes())
        );
        let _ = conn.execute(
            "INSERT OR IGNORE INTO media_items (
                media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime, media_type,
                size_bytes, fs_mtime_ns, partial_hash_xxh3, width, height, aspect_ratio, exif_orientation,
                capture_ts_utc, date_source, date_confidence, presence_state, indexed_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1600, 1200, 1.3333, 1, ?12, 'cloud_mtime', 0.7, 'online', ?13)",
            params![
                &mid,
                &volume_id,
                &actual_rid,
                &full_rel,
                &entry.filename,
                &entry.ext,
                &entry.mime_type,
                &entry.media_type,
                entry.size_bytes,
                mtime_ns,
                &hash_tag,
                entry.mtime_ms,
                now
            ],
        );
        rebuild_fts_row(conn, &mid);
        newly_indexed += 1;
    }

    let mut marked_missing = 0i64;
    for (rel, (mid, _, _)) in &existing {
        if !seen_rels.contains(rel) {
            marked_missing += conn
                .execute("UPDATE media_items SET presence_state = 'missing' WHERE media_id = ?1", [mid])
                .unwrap_or(0) as i64;
        }
    }

    store_cloud_meta_conn(conn, &volume_id, backend_type, clean_sub, quota);
    conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;

    Ok(CloudSyncSummary {
        remote_name: remote_name.to_string(),
        total_scanned: entries.len() as i64,
        newly_indexed,
        marked_missing,
    })
}

pub async fn materialize_cloud_source_if_needed(
    app_support_dir: &Path,
    resources_dir: Option<&Path>,
    media_id: &str,
    mount_path: &str,
    rel_path: &str,
) -> Option<PathBuf> {
    let remote = parse_cloud_mount_path(mount_path)?;
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    let dst = cloud_cache_path(app_support_dir, media_id, ext);
    if dst.is_file() {
        return Some(dst);
    }
    let bin = find_rclone_binary(app_support_dir, resources_dir)?;
    let cfg = rclone_config_path(app_support_dir);
    if !cfg.is_file() {
        return None;
    }
    if let Some(parent) = dst.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let part = dst.with_extension(format!("part.{ext}"));
    let remote_spec = format!("{remote}:{}", rel_path.trim_start_matches('/'));
    let out = new_rclone_tokio_cmd(&bin, &cfg)
        .arg("copyto")
        .arg(&remote_spec)
        .arg(&part)
        .output()
        .await
        .ok()?;
    if out.status.success() && part.is_file() {
        let _ = std::fs::rename(&part, &dst);
        if dst.is_file() {
            return Some(dst);
        }
    } else {
        let _ = std::fs::remove_file(&part);
    }
    None
}

fn read_cloud_meta_conn(conn: &Connection, volume_id: &str) -> (Option<String>, Option<String>) {
    let key = format!("cloud_meta:{volume_id}");
    let raw: Option<String> = conn
        .query_row("SELECT value_json FROM app_preferences WHERE pref_key = ?1", [&key], |r| r.get(0))
        .ok();
    let Some(s) = raw else {
        return (None, None);
    };
    let Ok(v) = serde_json::from_str::<Value>(&s) else {
        return (None, None);
    };
    (
        v.get("backend").and_then(|x| x.as_str()).map(String::from),
        v.get("subpath").and_then(|x| x.as_str()).map(String::from),
    )
}

fn build_cloud_status_snapshot(app_support_dir: &Path, resources_dir: Option<&Path>) -> CloudStatusSnapshot {
    let bin = find_rclone_binary(app_support_dir, resources_dir);
    let cfg = rclone_config_path(app_support_dir);
    let engine_version = bin.as_ref().and_then(|b| {
        let out = new_rclone_std_cmd(b, &cfg).arg("--version").output().ok()?;
        String::from_utf8_lossy(&out.stdout).lines().next().map(|s| s.trim().to_string())
    });

    let conf_types = std::fs::read_to_string(&cfg)
        .map(|s| parse_rclone_conf_types(&s))
        .unwrap_or_default();

    let mut remotes: Vec<CloudRemoteRecord> = Vec::new();
    let mut seen_names = HashSet::new();
    if let Ok(conn) = open_readonly_library_db(app_support_dir) {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT v.volume_id, v.display_name, v.last_mount_path, v.total_bytes, v.is_online,
                    COALESCE((SELECT COUNT(*) FROM media_items m WHERE m.volume_id = v.volume_id AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'), 0),
                    (SELECT MAX(w.last_scan_at) FROM watch_roots w WHERE w.volume_id = v.volume_id)
             FROM volumes v WHERE v.fs_type = 'rclone' ORDER BY v.display_name ASC",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                ))
            }) {
                for (vid, label, mp, total_bytes, is_online, media_count, last_sync_at) in rows.flatten() {
                    let remote_name = mp
                        .as_deref()
                        .and_then(parse_cloud_mount_path)
                        .map(String::from)
                        .unwrap_or_else(|| vid.strip_prefix("rclone:").unwrap_or(&vid).to_string());
                    seen_names.insert(remote_name.clone());
                    let (meta_backend, subpath) = read_cloud_meta_conn(&conn, &vid);
                    let backend_type = conf_types
                        .get(&remote_name)
                        .cloned()
                        .or(meta_backend)
                        .unwrap_or_else(|| "cloud".to_string());
                    let free_bytes = read_cloud_quota_free_conn(&conn, &vid);
                    remotes.push(CloudRemoteRecord {
                        remote_name,
                        backend_type,
                        display_label: label,
                        volume_id: vid,
                        subpath: subpath.unwrap_or_default(),
                        is_online,
                        media_count,
                        total_bytes,
                        free_bytes,
                        last_sync_at,
                    });
                }
            }
        }
    }

    for (rname, btype) in conf_types {
        if !seen_names.contains(&rname) {
            remotes.push(CloudRemoteRecord {
                remote_name: rname.clone(),
                backend_type: btype,
                display_label: rname.clone(),
                volume_id: cloud_volume_id(&rname),
                subpath: String::new(),
                is_online: true,
                media_count: 0,
                total_bytes: None,
                free_bytes: None,
                last_sync_at: None,
            });
        }
    }

    CloudStatusSnapshot {
        engine_installed: bin.is_some(),
        engine_version,
        binary_path: bin.map(|p| p.to_string_lossy().to_string()),
        config_path: cfg.to_string_lossy().to_string(),
        providers: supported_providers(),
        remotes,
    }
}

#[tauri::command]
pub async fn cloud_get_status(state: State<'_, AppState>) -> Result<CloudStatusSnapshot, String> {
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    tokio::task::spawn_blocking(move || build_cloud_status_snapshot(&app_support, res_dir.as_deref()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cloud_install_engine(app: AppHandle, state: State<'_, AppState>) -> Result<CloudStatusSnapshot, String> {
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let bin_dir = app_support.join("bin");
    std::fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
    let target_bin = bin_dir.join(rclone_exe_name());
    if !target_bin.is_file() {
        let url = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            "https://downloads.rclone.org/rclone-current-osx-arm64.zip"
        } else if cfg!(target_os = "macos") {
            "https://downloads.rclone.org/rclone-current-osx-amd64.zip"
        } else if cfg!(target_os = "windows") {
            "https://downloads.rclone.org/rclone-current-windows-amd64.zip"
        } else {
            "https://downloads.rclone.org/rclone-current-linux-amd64.zip"
        };
        let _ = app.emit(
            "cloud:install-progress",
            json!({ "stage": "downloading", "percent": 20, "message": "Downloading rclone engine…" }),
        );
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client.get(url).send().await.map_err(|e| format!("Download rclone: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("rclone download returned HTTP {}", resp.status()));
        }
        let zip_bytes = resp.bytes().await.map_err(|e| format!("Read rclone zip: {e}"))?;
        let zip_path = bin_dir.join("rclone-download.zip");
        std::fs::write(&zip_path, &zip_bytes).map_err(|e| e.to_string())?;

        let _ = app.emit(
            "cloud:install-progress",
            json!({ "stage": "extracting", "percent": 75, "message": "Extracting cloud engine binary…" }),
        );

        let z_c = zip_path.clone();
        let bd_c = bin_dir.clone();
        let tb_c = target_bin.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let unpack_dir = bd_c.join("rclone-unpack");
            let _ = std::fs::remove_dir_all(&unpack_dir);
            std::fs::create_dir_all(&unpack_dir).map_err(|e| e.to_string())?;

            #[cfg(not(windows))]
            let ok = std::process::Command::new("/usr/bin/unzip")
                .args(["-q", "-o", &z_c.to_string_lossy(), "-d", &unpack_dir.to_string_lossy()])
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            #[cfg(windows)]
            let ok = {
                use std::os::windows::process::CommandExt;
                std::process::Command::new("tar")
                    .args(["-xf", &z_c.to_string_lossy(), "-C", &unpack_dir.to_string_lossy()])
                    .creation_flags(0x08000000)
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            };
            if !ok {
                return Err("Failed to extract downloaded rclone archive".into());
            }
            let exe = rclone_exe_name();
            let mut found = None;
            if let Ok(rd) = std::fs::read_dir(&unpack_dir) {
                for ent in rd.flatten() {
                    let direct = ent.path().join(exe);
                    if direct.is_file() {
                        found = Some(direct);
                        break;
                    }
                    if ent.file_name().to_string_lossy() == exe && ent.path().is_file() {
                        found = Some(ent.path());
                        break;
                    }
                }
            }
            let src_bin = found.ok_or_else(|| "rclone executable not found in archive".to_string())?;
            std::fs::copy(&src_bin, &tb_c).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&tb_c, std::fs::Permissions::from_mode(0o755));
            }
            let _ = std::fs::remove_dir_all(&unpack_dir);
            let _ = std::fs::remove_file(&z_c);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    let _ = app.emit(
        "cloud:install-progress",
        json!({ "stage": "ready", "percent": 100, "message": "Cloud engine ready" }),
    );
    tokio::task::spawn_blocking(move || build_cloud_status_snapshot(&app_support, res_dir.as_deref()))
        .await
        .map_err(|e| e.to_string())
}

async fn run_cloud_sync_internal(
    app_support: &Path,
    resources_dir: Option<&Path>,
    remote_name: &str,
    subpath: &str,
    label: &str,
) -> Result<CloudSyncSummary, String> {
    let bin = find_rclone_binary(app_support, resources_dir)
        .ok_or_else(|| "Cloud engine (rclone) is not installed".to_string())?;
    let cfg = rclone_config_path(app_support);
    let conf_types = std::fs::read_to_string(&cfg)
        .map(|s| parse_rclone_conf_types(&s))
        .unwrap_or_default();
    let backend = conf_types
        .get(remote_name)
        .cloned()
        .unwrap_or_else(|| "cloud".to_string());

    let clean_sub = subpath.trim_matches('/');
    let spec = if clean_sub.is_empty() {
        format!("{remote_name}:")
    } else {
        format!("{remote_name}:{clean_sub}")
    };

    let ls_fut = new_rclone_tokio_cmd(&bin, &cfg)
        .args(["lsjson", &spec, "--recursive", "--files-only", "--fast-list", "--no-mimetype"])
        .output();
    let about_spec = format!("{remote_name}:");
    let about_fut = new_rclone_tokio_cmd(&bin, &cfg)
        .args(["about", &about_spec, "--json"])
        .output();

    let (ls_res, about_res) = tokio::join!(ls_fut, about_fut);
    let ls_out = ls_res.map_err(|e| format!("rclone lsjson failed to start: {e}"))?;
    if !ls_out.status.success() {
        let err_s = String::from_utf8_lossy(&ls_out.stderr).trim().to_string();
        return Err(if err_s.is_empty() {
            "Cloud listing failed — check login or connection".into()
        } else {
            err_s
        });
    }
    let entries = parse_rclone_lsjson_media(&String::from_utf8_lossy(&ls_out.stdout));
    let quota = about_res.ok().and_then(|ao| {
        if !ao.status.success() {
            return None;
        }
        let v: Value = serde_json::from_slice(&ao.stdout).ok()?;
        let total = v.get("total").and_then(|x| x.as_i64())?;
        let free = v
            .get("free")
            .and_then(|x| x.as_i64())
            .or_else(|| v.get("used").and_then(|u| u.as_i64()).map(|u| (total - u).max(0)))?;
        Some((total, free))
    });

    let app_c = app_support.to_path_buf();
    let rname = remote_name.to_string();
    let lbl = label.to_string();
    let sub = clean_sub.to_string();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_c).map_err(|e| e.to_string())?;
        ingest_cloud_entries_conn(&conn, &rname, &backend, &sub, &lbl, &entries, quota)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cloud_connect_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CloudConnectRequest,
) -> Result<CloudSyncSummary, String> {
    let bin = find_rclone_binary(&state.app_support_dir, state.resources_dir.as_deref())
        .ok_or_else(|| "Install the Cloud Engine (rclone) first".to_string())?;
    let remote = sanitize_remote_name(&req.remote_name, &req.provider);
    let cfg = rclone_config_path(&state.app_support_dir);
    if let Some(p) = cfg.parent() {
        let _ = std::fs::create_dir_all(p);
    }

    let mut args: Vec<String> = vec![
        "config".into(),
        "create".into(),
        remote.clone(),
        req.provider.clone(),
    ];
    if let Some(ref ep) = req.endpoint {
        let ep_t = ep.trim();
        if !ep_t.is_empty() {
            if req.provider == "webdav" {
                args.push("url".into());
                args.push(ep_t.into());
                args.push("vendor".into());
                args.push("other".into());
            } else {
                args.push("endpoint".into());
                args.push(ep_t.into());
            }
        }
    }
    if let Some(ref u) = req.username {
        let u_t = u.trim();
        if !u_t.is_empty() {
            if req.provider == "s3" {
                args.push("provider".into());
                args.push("Other".into());
                args.push("access_key_id".into());
                args.push(u_t.into());
            } else {
                args.push("user".into());
                args.push(u_t.into());
            }
        }
    }
    if let Some(ref sec) = req.secret {
        if !sec.is_empty() {
            if req.provider == "s3" {
                args.push("secret_access_key".into());
                args.push(sec.clone());
            } else {
                args.push("pass".into());
                args.push(sec.clone());
            }
        }
    }

    let out = tokio::time::timeout(
        std::time::Duration::from_secs(120),
        new_rclone_tokio_cmd(&bin, &cfg).args(&args).output(),
    )
    .await
    .map_err(|_| "Cloud sign-in timed out after 120s".to_string())?
    .map_err(|e| format!("Failed running rclone config: {e}"))?;

    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if msg.is_empty() {
            "Cloud authentication cancelled or failed".into()
        } else {
            msg
        });
    }

    #[cfg(unix)]
    if cfg.exists() {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&cfg, std::fs::Permissions::from_mode(0o600));
    }

    let display_label = if req.display_label.trim().is_empty() {
        remote.clone()
    } else {
        req.display_label.trim().to_string()
    };
    let sub = match (req.bucket.as_deref(), req.subpath.as_deref()) {
        (Some(b), Some(sp)) if !b.trim().is_empty() && !sp.trim().is_empty() => {
            format!("{}/{}", b.trim().trim_matches('/'), sp.trim().trim_matches('/'))
        }
        (Some(b), _) if !b.trim().is_empty() => b.trim().trim_matches('/').to_string(),
        (_, Some(sp)) => sp.trim().trim_matches('/').to_string(),
        _ => String::new(),
    };

    let summary = run_cloud_sync_internal(
        &state.app_support_dir,
        state.resources_dir.as_deref(),
        &remote,
        &sub,
        &display_label,
    )
    .await?;
    let _ = app.emit("drives:updated", ());
    Ok(summary)
}

#[tauri::command]
pub async fn cloud_sync_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    remote_name: String,
    subpath: Option<String>,
) -> Result<CloudSyncSummary, String> {
    let app_c = state.app_support_dir.clone();
    let rname = remote_name.clone();
    let (label, stored_sub) = tokio::task::spawn_blocking(move || {
        let vid = cloud_volume_id(&rname);
        let conn = open_readonly_library_db(&app_c).ok();
        let lbl = conn
            .as_ref()
            .and_then(|c| {
                c.query_row("SELECT display_name FROM volumes WHERE volume_id = ?1", [&vid], |r| r.get::<_, String>(0))
                    .ok()
            })
            .unwrap_or_else(|| rname.clone());
        let (_, sub) = conn
            .as_ref()
            .map(|c| read_cloud_meta_conn(c, &vid))
            .unwrap_or((None, None));
        (lbl, sub.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?;

    let use_sub = subpath.unwrap_or(stored_sub);
    let summary = run_cloud_sync_internal(
        &state.app_support_dir,
        state.resources_dir.as_deref(),
        &remote_name,
        &use_sub,
        &label,
    )
    .await?;
    let _ = app.emit("drives:updated", ());
    Ok(summary)
}

#[tauri::command]
pub fn cloud_set_remote_online(
    app: AppHandle,
    state: State<'_, AppState>,
    remote_name: String,
    online: bool,
) -> Result<(), String> {
    let vid = cloud_volume_id(&remote_name);
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE volumes SET is_online = ?1 WHERE volume_id = ?2",
        params![online as i64, &vid],
    )
    .map_err(|e| e.to_string())?;
    let presence = if online { "online" } else { "drive_offline" };
    conn.execute(
        "UPDATE media_items SET presence_state = ?1 WHERE volume_id = ?2 AND presence_state IN ('online', 'drive_offline')",
        params![presence, &vid],
    )
    .map_err(|e| e.to_string())?;
    let _ = app.emit("drives:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn cloud_remove_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    remote_name: String,
    remove_indexed: Option<bool>,
) -> Result<(), String> {
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let rname = remote_name.clone();
    if let Some(bin) = find_rclone_binary(&app_support, res_dir.as_deref()) {
        let cfg = rclone_config_path(&app_support);
        if cfg.exists() {
            let _ = new_rclone_tokio_cmd(&bin, &cfg)
                .args(["config", "delete", &rname])
                .output()
                .await;
        }
    }

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        let vid = cloud_volume_id(&rname);
        if remove_indexed.unwrap_or(true) {
            conn.execute("DELETE FROM media_items WHERE volume_id = ?1", [&vid])
                .map_err(|e| e.to_string())?;
        }
        conn.execute("DELETE FROM watch_roots WHERE volume_id = ?1", [&vid])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM volumes WHERE volume_id = ?1", [&vid])
            .map_err(|e| e.to_string())?;
        let _ = conn.execute(
            "DELETE FROM app_preferences WHERE pref_key IN (?1, ?2)",
            params![format!("cloud_meta:{vid}"), format!("cloud_quota:{vid}")],
        );
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = app.emit("drives:updated", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_path_parsing_and_lsjson_filtering_work() {
        assert_eq!(parse_cloud_mount_path("rclone://personal-gdrive"), Some("personal-gdrive"));
        assert_eq!(parse_cloud_mount_path("/Volumes/MyDrive"), None);
        assert_eq!(sanitize_remote_name("My Google:Drive!!", "drive"), "my-google-drive");

        let conf = "[personal]\ntype = drive\ntoken = {}\n[b2]\ntype = s3\n";
        let types = parse_rclone_conf_types(conf);
        assert_eq!(types.get("personal").map(String::as_str), Some("drive"));
        assert_eq!(types.get("b2").map(String::as_str), Some("s3"));

        let lsjson = r#"[
          {"Path":"2025/IMG_001.JPG","Name":"IMG_001.JPG","Size":12345,"MimeType":"image/jpeg","ModTime":"2025-04-10T12:00:00Z","IsDir":false},
          {"Path":"2025/.DS_Store","Name":".DS_Store","Size":4096,"IsDir":false},
          {"Path":"2025/notes.pdf","Name":"notes.pdf","Size":8192,"IsDir":false},
          {"Path":"2025/VID_002.MOV","Name":"VID_002.MOV","Size":550000,"ModTime":"2025-04-11T08:30:00Z","IsDir":false},
          {"Path":"2025","Name":"2025","Size":-1,"IsDir":true}
        ]"#;
        let parsed = parse_rclone_lsjson_media(lsjson);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].media_type, "photo");
        assert_eq!(parsed[1].media_type, "video");
        assert_eq!(parsed[1].mime_type, "video/quicktime");
    }
}

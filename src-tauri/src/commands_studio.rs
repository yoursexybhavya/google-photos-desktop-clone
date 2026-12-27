use crate::db::{open_library_db, open_readonly_library_db, AppState};
use crate::media_server::{media_url, studio_media_url};
use crate::models::{StudioItemRecord, StudioVideoEditParams};
use base64::Engine;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

const STUDIO_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "heic", "heif", "webp", "bmp", "tif", "tiff", "gif",
    "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2",
    "mp4", "mov", "m4v", "webm", "avi", "mkv", "3gp",
];

fn new_ffmpeg_cmd(bin: &Path) -> std::process::Command {
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = std::process::Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

pub fn find_ffmpeg_binary(resources_dir: Option<&Path>) -> PathBuf {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Some(res) = resources_dir {
        let p = res.join("bin").join(exe);
        if p.is_file() {
            return p;
        }
    }
    if let Ok(curr) = std::env::current_exe() {
        if let Some(dir) = curr.parent() {
            for p in [dir.join("bin").join(exe), dir.join(exe)] {
                if p.is_file() {
                    return p;
                }
            }
        }
    }
    #[cfg(not(windows))]
    for cand in ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"] {
        let p = PathBuf::from(cand);
        if p.is_file() {
            return p;
        }
    }
    PathBuf::from(exe)
}

fn fallback_mime(ext_dot: &str, mtype: &str) -> &'static str {
    match ext_dot {
        ".jpg" | ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".heic" | ".heif" => "image/heic",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        _ if mtype == "video" => "video/mp4",
        _ => "image/jpeg",
    }
}

pub fn build_ffmpeg_video_filter(p: &StudioVideoEditParams) -> Option<String> {
    let mut filters: Vec<String> = Vec::new();
    match ((p.rotation % 360) + 360) % 360 {
        90 => filters.push("transpose=1".into()),
        180 => filters.push("hflip,vflip".into()),
        270 => filters.push("transpose=2".into()),
        _ => {}
    }
    if p.flip_h {
        filters.push("hflip".into());
    }
    if p.flip_v {
        filters.push("vflip".into());
    }

    let (look_exp, look_con, look_sat, look_warm) = match p.look_name.as_str() {
        "Golden Glow" => (0.04, 1.04, 1.16, 0.14),
        "Vintage Glow" => (0.05, 0.92, 0.90, 0.16),
        "Venice" => (0.02, 1.06, 1.14, 0.04),
        "Vivid" => (0.02, 1.08, 1.32, 0.0),
        "Mono" | "Silvertone" => (0.0, 1.06, 0.0, 0.0),
        "Noir" => (-0.04, 1.35, 0.0, 0.0),
        _ => (0.0, 1.0, 1.0, 0.0),
    };

    let bright = ((p.exposure / 100.0) * 0.25 + look_exp).clamp(-0.6, 0.6);
    let con = ((1.0 + p.contrast / 100.0 * 0.6) * look_con).clamp(0.4, 2.2);
    let sat = ((1.0 + p.saturation / 100.0 * 0.85) * look_sat).clamp(0.0, 2.8);
    if bright.abs() > 1e-3 || (con - 1.0).abs() > 1e-3 || (sat - 1.0).abs() > 1e-3 {
        filters.push(format!("eq=brightness={bright:.3}:contrast={con:.3}:saturation={sat:.3}"));
    }

    let warm = (p.warmth / 100.0 * 0.18 + look_warm).clamp(-0.35, 0.35);
    if warm.abs() > 1e-3 {
        filters.push(format!("colorbalance=rs={warm:.3}:bs={:.3}", -warm));
    }

    if p.fade > 1.0 {
        let lift = (p.fade / 100.0 * 0.08).clamp(0.0, 0.12);
        filters.push(format!("colorlevels=rimin=0:gimin=0:bimin=0:rimax=1:gimax=1:bimax=1:romin={lift:.3}:gomin={lift:.3}:bomin={lift:.3}"));
    }

    if p.vignette.abs() > 2.0 {
        let ang = (p.vignette.abs() / 100.0 * 0.55).clamp(0.1, 0.7);
        filters.push(format!("vignette=angle={ang:.3}"));
    }

    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

fn row_to_studio_item(port: u16, tok: &str, r: &rusqlite::Row<'_>) -> rusqlite::Result<StudioItemRecord> {
    let sid: String = r.get(0)?;
    let source_media_id: Option<String> = r.get(1)?;
    let source_path: Option<String> = r.get(2)?;
    let filename: String = r.get(3)?;
    let extension: String = r.get(4)?;
    let sniffed_mime: String = r.get(5)?;
    let media_type: String = r.get(6)?;
    let size_bytes: i64 = r.get(7)?;
    let width: i64 = r.get(8)?;
    let height: i64 = r.get(9)?;
    let duration_ms: Option<i64> = r.get(10)?;
    let edit_state_json: Option<String> = r.get(11)?;
    let edited_preview_path: Option<String> = r.get(12)?;
    let last_edited_at: Option<i64> = r.get(13)?;
    let added_at: i64 = r.get(14)?;

    let has_edits = edit_state_json.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
        || edited_preview_path.is_some()
        || last_edited_at.is_some();

    let (thumb_url, preview_url, unedited_preview_url, original_url) =
        if source_path.is_none() && source_media_id.is_some() {
            let mid = source_media_id.as_deref().unwrap_or("");
            (
                media_url(port, tok, mid, "grid", false, last_edited_at),
                media_url(port, tok, mid, "preview", false, last_edited_at),
                has_edits.then(|| media_url(port, tok, mid, "preview", true, None)),
                media_url(port, tok, mid, "original", false, None),
            )
        } else {
            (
                studio_media_url(port, tok, &sid, "grid", false, last_edited_at),
                studio_media_url(port, tok, &sid, "preview", false, last_edited_at),
                has_edits.then(|| studio_media_url(port, tok, &sid, "preview", true, None)),
                studio_media_url(port, tok, &sid, "original", false, None),
            )
        };

    Ok(StudioItemRecord {
        studio_id: sid,
        source_media_id,
        source_path,
        filename,
        extension,
        sniffed_mime,
        media_type,
        size_bytes,
        width,
        height,
        duration_ms,
        has_edits,
        edit_state_json,
        last_edited_at,
        added_at,
        thumb_url,
        preview_url,
        unedited_preview_url,
        original_url,
    })
}

pub fn list_studio_items_conn(conn: &Connection, port: u16, tok: &str) -> Vec<StudioItemRecord> {
    let mut stmt = match conn.prepare(
        "SELECT studio_id, source_media_id, source_path, filename, extension, sniffed_mime, media_type,
                size_bytes, width, height, duration_ms, edit_adjustments_json, edited_preview_path,
                last_edited_at, added_at
         FROM studio_items
         ORDER BY COALESCE(last_edited_at, added_at) DESC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |r| row_to_studio_item(port, tok, r))
        .ok()
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

pub fn get_studio_item_conn(conn: &Connection, port: u16, tok: &str, studio_id: &str) -> Option<StudioItemRecord> {
    conn.query_row(
        "SELECT studio_id, source_media_id, source_path, filename, extension, sniffed_mime, media_type,
                size_bytes, width, height, duration_ms, edit_adjustments_json, edited_preview_path,
                last_edited_at, added_at
         FROM studio_items WHERE studio_id = ?1",
        [studio_id],
        |r| row_to_studio_item(port, tok, r),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn import_paths_into_studio_conn(
    conn: &Connection,
    helper: &crate::helper::HelperClient,
    port: u16,
    tok: &str,
    paths: &[String],
) -> Result<Vec<StudioItemRecord>, String> {
    let valid_paths: Vec<String> = paths
        .iter()
        .filter(|p| {
            let pb = Path::new(p);
            if !pb.is_file() {
                return false;
            }
            let dot = pb
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                .unwrap_or_default();
            fotosk_core::classify_media_type(&dot).is_some()
        })
        .cloned()
        .collect();

    if valid_paths.is_empty() {
        return Ok(Vec::new());
    }

    let fast_metas = fotosk_core::extract_fast_metadata_batch(&valid_paths);
    let fallback_paths: Vec<String> = fast_metas
        .iter()
        .filter(|m| m.needs_helper_fallback)
        .map(|m| m.path.clone())
        .collect();
    let mut helper_by_path: HashMap<String, Value> = HashMap::new();
    for chunk in fallback_paths.chunks(24) {
        if let Ok(Value::Array(arr)) = helper.block_on_call("extract_metadata", json!({ "paths": chunk })) {
            for item in arr {
                if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                    helper_by_path.insert(p.to_string(), item);
                }
            }
        }
    }

    let now = Utc::now().timestamp_millis();
    let mut imported_ids = Vec::new();
    conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
    for (idx, path) in valid_paths.iter().enumerate() {
        let existing_id: Option<String> = conn
            .query_row("SELECT studio_id FROM studio_items WHERE source_path = ?1 LIMIT 1", [path], |r| r.get(0))
            .optional()
            .unwrap_or(None);
        if let Some(sid) = existing_id {
            imported_ids.push(sid);
            continue;
        }
        let pb = Path::new(path);
        let filename = pb
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Item".to_string());
        let dot_ext = pb
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        let mtype_default = fotosk_core::classify_media_type(&dot_ext).unwrap_or("photo");
        let fm = &fast_metas[idx];
        let hm = helper_by_path.get(path);
        let mtype = hm
            .and_then(|m| m.get("mediaType").and_then(|v| v.as_str()))
            .unwrap_or(if fm.media_type.is_empty() { mtype_default } else { &fm.media_type });
        let mime = hm
            .and_then(|m| m.get("sniffedMime").and_then(|v| v.as_str()))
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| {
                if !fm.sniffed_mime.is_empty() {
                    &fm.sniffed_mime
                } else {
                    fallback_mime(&dot_ext, mtype)
                }
            });
        let h_w = hm.and_then(|m| m.get("width").and_then(|v| v.as_i64())).unwrap_or(0);
        let h_h = hm.and_then(|m| m.get("height").and_then(|v| v.as_i64())).unwrap_or(0);
        let width = (if fm.width > 0 { fm.width } else { h_w }).max(1);
        let height = (if fm.height > 0 { fm.height } else { h_h }).max(1);
        let dur_ms = fm.duration_ms.or_else(|| hm.and_then(|m| m.get("durationMs").and_then(|v| v.as_i64())));
        let size_b = std::fs::metadata(pb).map(|m| m.len() as i64).unwrap_or(0);
        let sid = uuid::Uuid::new_v4().to_string();

        conn.execute(
            "INSERT INTO studio_items (
                studio_id, source_media_id, source_path, filename, extension, sniffed_mime, media_type,
                size_bytes, width, height, duration_ms, added_at
             ) VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![&sid, path, &filename, &dot_ext, mime, mtype, size_b, width, height, dur_ms, now],
        )
        .map_err(|e| e.to_string())?;
        imported_ids.push(sid);
    }
    conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;

    let mut records = Vec::new();
    for sid in imported_ids {
        if let Some(rec) = get_studio_item_conn(conn, port, tok, &sid) {
            records.push(rec);
        }
    }
    Ok(records)
}

#[tauri::command]
pub async fn studio_list_items(state: State<'_, AppState>) -> Result<Vec<StudioItemRecord>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        Ok(list_studio_items_conn(&conn, port, &tok))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn studio_pick_and_import(state: State<'_, AppState>) -> Result<Vec<StudioItemRecord>, String> {
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Import Photos & Videos to Edit Studio")
            .add_filter("Photos & Videos", STUDIO_EXTENSIONS)
            .pick_files()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(files) = picked else {
        return Ok(Vec::new());
    };
    let paths: Vec<String> = files
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let app_support = state.app_support_dir.clone();
    let helper = state.helper.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        import_paths_into_studio_conn(&conn, &helper, port, &tok, &paths)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn studio_add_library_items(
    state: State<'_, AppState>,
    media_ids: Vec<String>,
) -> Result<Vec<StudioItemRecord>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let mut added = Vec::new();
        for mid in media_ids {
            if let Some(existing) = conn
                .query_row("SELECT studio_id FROM studio_items WHERE source_media_id = ?1 LIMIT 1", [&mid], |r| r.get::<_, String>(0))
                .optional()
                .unwrap_or(None)
            {
                if let Some(rec) = get_studio_item_conn(&conn, port, &tok, &existing) {
                    added.push(rec);
                }
                continue;
            }
            let row = conn
                .query_row(
                    "SELECT m.filename, m.extension, m.sniffed_mime, m.media_type, m.size_bytes, m.width, m.height, m.duration_ms, v.last_mount_path, m.relative_path
                     FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
                     WHERE m.media_id = ?1",
                    [&mid],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, i64>(5)?,
                            r.get::<_, i64>(6)?,
                            r.get::<_, Option<i64>>(7)?,
                            r.get::<_, Option<String>>(8)?,
                            r.get::<_, String>(9)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((fname, ext, mime, mtype, sz, w, h, dur, mp, rel)) = row else {
                continue;
            };
            let local_path = mp.as_deref().and_then(|m| {
                if m.starts_with("rclone://") {
                    None
                } else if m == "/" {
                    Some(format!("/{rel}"))
                } else {
                    Some(PathBuf::from(m).join(&rel).to_string_lossy().to_string())
                }
            }).filter(|p| Path::new(p).is_file());

            let sid = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO studio_items (
                    studio_id, source_media_id, source_path, filename, extension, sniffed_mime, media_type,
                    size_bytes, width, height, duration_ms, added_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![&sid, &mid, local_path, &fname, &ext, &mime, &mtype, sz, w, h, dur, now],
            )
            .map_err(|e| e.to_string())?;
            if let Some(rec) = get_studio_item_conn(&conn, port, &tok, &sid) {
                added.push(rec);
            }
        }
        Ok(added)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn studio_save_edit(
    _app: AppHandle,
    state: State<'_, AppState>,
    studio_id: String,
    edit_state_json: String,
    rendered_data_url: String,
) -> Result<Option<StudioItemRecord>, String> {
    let b64 = rendered_data_url
        .split_once("base64,")
        .map(|(_, d)| d)
        .unwrap_or(&rendered_data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("Invalid rendered JPEG payload: {e}"))?;
    let edits_dir = state.app_support_dir.join("studio_edits");
    std::fs::create_dir_all(&edits_dir).map_err(|e| e.to_string())?;
    let out_path = edits_dir.join(format!("{studio_id}.jpg"));
    std::fs::write(&out_path, bytes).map_err(|e| e.to_string())?;

    let now = Utc::now().timestamp_millis();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE studio_items SET edit_adjustments_json = ?1, edited_preview_path = ?2, last_edited_at = ?3 WHERE studio_id = ?4",
        params![&edit_state_json, &out_path.to_string_lossy().to_string(), now, &studio_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(get_studio_item_conn(&conn, state.media_port, &state.media_token, &studio_id))
}

#[tauri::command]
pub fn studio_save_video_edit(
    state: State<'_, AppState>,
    studio_id: String,
    video_params_json: String,
) -> Result<Option<StudioItemRecord>, String> {
    let now = Utc::now().timestamp_millis();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE studio_items SET edit_adjustments_json = ?1, last_edited_at = ?2 WHERE studio_id = ?3",
        params![&video_params_json, now, &studio_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(get_studio_item_conn(&conn, state.media_port, &state.media_token, &studio_id))
}

#[tauri::command]
pub fn studio_revert_edit(state: State<'_, AppState>, studio_id: String) -> Result<Option<StudioItemRecord>, String> {
    let edits_path = state.app_support_dir.join("studio_edits").join(format!("{studio_id}.jpg"));
    if edits_path.exists() {
        let _ = std::fs::remove_file(&edits_path);
    }
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE studio_items SET edit_adjustments_json = NULL, edited_preview_path = NULL, last_edited_at = NULL WHERE studio_id = ?1",
        [&studio_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(get_studio_item_conn(&conn, state.media_port, &state.media_token, &studio_id))
}

#[tauri::command]
pub fn studio_remove_items(state: State<'_, AppState>, studio_ids: Vec<String>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    for sid in studio_ids {
        let edits_path = state.app_support_dir.join("studio_edits").join(format!("{sid}.jpg"));
        if edits_path.exists() {
            let _ = std::fs::remove_file(edits_path);
        }
        conn.execute("DELETE FROM studio_items WHERE studio_id = ?1", [&sid])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn studio_capture_video_frame(
    state: State<'_, AppState>,
    studio_id: String,
    timestamp_sec: f64,
) -> Result<StudioItemRecord, String> {
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let helper = state.helper.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();

    let (src_path, base_name) = tokio::task::spawn_blocking({
        let app_c = app_support.clone();
        let sid_c = studio_id.clone();
        let tok_c = tok.clone();
        move || -> Result<(String, String), String> {
            let conn = open_readonly_library_db(&app_c).map_err(|e| e.to_string())?;
            let item = get_studio_item_conn(&conn, port, &tok_c, &sid_c).ok_or("Studio item not found")?;
            let sp = item.source_path.ok_or("Video local path unavailable")?;
            Ok((sp, item.filename))
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    let frames_dir = app_support.join("studio_frames");
    std::fs::create_dir_all(&frames_dir).map_err(|e| e.to_string())?;
    let stem = Path::new(&base_name).file_stem().and_then(|s| s.to_str()).unwrap_or("frame");
    let dst = frames_dir.join(format!("{stem}_{}.jpg", Utc::now().timestamp_millis()));
    let ff = find_ffmpeg_binary(res_dir.as_deref());
    let ts_arg = format!("{:.3}", timestamp_sec.max(0.0));
    let dst_s = dst.to_string_lossy().to_string();

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let out = new_ffmpeg_cmd(&ff)
            .args(["-y", "-ss", &ts_arg, "-i", &src_path, "-frames:v", "1", "-q:v", "2", &dst_s])
            .output()
            .map_err(|e| format!("ffmpeg error: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    let imported = tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        import_paths_into_studio_conn(&conn, &helper, port, &tok, &[dst.to_string_lossy().to_string()])
    })
    .await
    .map_err(|e| e.to_string())??;

    imported.into_iter().next().ok_or_else(|| "Frame capture failed".to_string())
}

#[tauri::command]
pub async fn studio_export_item(
    state: State<'_, AppState>,
    studio_id: String,
    video_params: Option<StudioVideoEditParams>,
) -> Result<Option<String>, String> {
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    let sid_c = studio_id.clone();

    let item = tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        Ok::<_, String>(get_studio_item_conn(&conn, port, &tok, &sid_c))
    })
    .await
    .map_err(|e| e.to_string())??
    .ok_or_else(|| "Studio item not found".to_string())?;

    let is_video = item.media_type == "video";
    let stem = Path::new(&item.filename).file_stem().and_then(|s| s.to_str()).unwrap_or("export");
    let default_name = if is_video {
        format!("{stem}_studio.mp4")
    } else {
        format!("{stem}_studio.jpg")
    };
    let dest = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Export From Edit Studio")
            .set_file_name(&default_name)
            .save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(dst_path) = dest else {
        return Ok(None);
    };

    if !is_video {
        let edits_p = state.app_support_dir.join("studio_edits").join(format!("{studio_id}.jpg"));
        let src_p = if edits_p.is_file() {
            edits_p
        } else if let Some(sp) = item.source_path {
            PathBuf::from(sp)
        } else {
            return Err("No local source or edited photo available to export".into());
        };
        std::fs::copy(&src_p, &dst_path).map_err(|e| e.to_string())?;
        return Ok(Some(dst_path.to_string_lossy().to_string()));
    }

    let src = item.source_path.ok_or("Video local source path missing")?;
    let vp = video_params.unwrap_or_default();
    let vf = build_ffmpeg_video_filter(&vp);
    let ff = find_ffmpeg_binary(res_dir.as_deref());
    let dst_s = dst_path.to_string_lossy().to_string();

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut cmd = new_ffmpeg_cmd(&ff);
        cmd.arg("-y");
        if vp.trim_start_sec > 0.05 {
            cmd.args(["-ss", &format!("{:.3}", vp.trim_start_sec)]);
        }
        cmd.args(["-i", &src]);
        if vp.trim_end_sec > vp.trim_start_sec + 0.1 {
            cmd.args(["-to", &format!("{:.3}", vp.trim_end_sec - vp.trim_start_sec.max(0.0))]);
        }
        if let Some(ref flt) = vf {
            cmd.args(["-vf", flt]);
        }
        if vp.mute_audio {
            cmd.arg("-an");
        } else {
            cmd.args(["-c:a", "aac", "-b:a", "192k"]);
        }
        cmd.args(["-c:v", "libx264", "-preset", "fast", "-crf", "19", "-pix_fmt", "yuv420p", "-movflags", "+faststart", &dst_s]);
        let out = cmd.output().map_err(|e| format!("ffmpeg launch failed: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(Some(dst_path.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffmpeg_video_filter_builds_rotate_color_and_look() {
        let p = StudioVideoEditParams {
            trim_start_sec: 1.5,
            trim_end_sec: 8.0,
            rotation: 90,
            flip_h: true,
            flip_v: false,
            mute_audio: false,
            exposure: 20.0,
            contrast: 15.0,
            saturation: 10.0,
            warmth: 25.0,
            fade: 15.0,
            vignette: 30.0,
            look_name: "Golden Glow".into(),
        };
        let flt = build_ffmpeg_video_filter(&p).expect("filter string");
        assert!(flt.contains("transpose=1"));
        assert!(flt.contains("hflip"));
        assert!(flt.contains("eq=brightness="));
        assert!(flt.contains("colorbalance="));
        assert!(flt.contains("vignette="));
    }
}

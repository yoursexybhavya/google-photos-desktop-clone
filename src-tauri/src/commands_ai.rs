use crate::commands_timeline::rebuild_fts_row;
use crate::db::{
    load_ai_settings, open_library_db, open_readonly_library_db, open_vectors_db,
    resolve_model_path, resolve_resource, save_ai_settings, AppState,
};
use crate::media_server::{media_url, thumb_cache_path};
use crate::models::{
    AiModelSettings, AppStatusSnapshot, AskPhotosResult, ExploreCategoryItem,
    ExploreCategoryItemsResult, ExploreSummary, OfflineAiModelPreset, OfflineAiStatus,
    ResourcesStatus, SearchHit, SuggestedAlbum, SupportConfig, SupportTier, TagCount,
    TierAProgress, TimelineItemDescriptor, UpdateStatus,
};
use chrono::Utc;
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
pub fn app_window_minimize(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        w.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn app_window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_maximized().unwrap_or(false) {
            w.unmaximize().map_err(|e| e.to_string())?;
        } else {
            w.maximize().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn app_window_close(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        w.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn app_is_fullscreen(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn app_ping_helper(state: State<'_, AppState>) -> Result<Value, String> {
    state.helper.ping().await
}

#[tauri::command]
pub async fn app_get_status(state: State<'_, AppState>) -> Result<AppStatusSnapshot, String> {
    let app_dir = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let vec_mode = state
        .vectors_db
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref().and_then(|v| {
                v.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0)).ok()
            })
        })
        .unwrap_or_else(|| "wal".to_string());

    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_dir).map_err(|e| e.to_string())?;
        let media_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM media_items WHERE is_trashed = 0 AND is_hidden_companion = 0 AND presence_state != 'missing'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let volumes_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM volumes WHERE is_external = 1", [], |r| r.get(0))
            .unwrap_or(0);
        let online_volumes_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM volumes WHERE is_external = 1 AND is_online = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let lib_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap_or_else(|_| "wal".to_string());

        let res = res_dir.as_deref();
        let gazetteer_ready = resolve_resource(&app_dir, res, "gazetteer.sqlite").exists();
        let basemap_ready = resolve_resource(&app_dir, res, "assets/basemap-z0-6.pmtiles").exists();
        let arc_face_ready = resolve_model_path(&app_dir, res, "w600k_r50").exists();
        let mobile_clip_ready = resolve_model_path(&app_dir, res, "mobileclip_s2_vision").exists();
        let xxh3 = fotosk_core::xxh3_128_hex_str(b"hello fotosk");

        Ok(AppStatusSnapshot {
            platform: if cfg!(target_os = "macos") {
                "darwin".to_string()
            } else if cfg!(target_os = "windows") {
                "win32".to_string()
            } else {
                "linux".to_string()
            },
            app_support_dir: app_dir.to_string_lossy().to_string(),
            library_journal_mode: lib_mode,
            vectors_journal_mode: vec_mode,
            media_count,
            volumes_count,
            online_volumes_count,
            resources: ResourcesStatus {
                gazetteer_ready,
                basemap_ready,
                arc_face_ready,
                mobile_clip_ready,
            },
            helper_status: json!({ "pong": true, "xxh3Selfcheck": xxh3 }),
            rust_core_ready: true,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_get_url(state: State<'_, AppState>, media_id: String, tier: Option<String>) -> String {
    media_url(
        state.media_port,
        &state.media_token,
        &media_id,
        tier.as_deref().unwrap_or("grid"),
        false,
        None,
    )
}

#[tauri::command]
pub fn app_get_onboarding(state: State<'_, AppState>) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let val: Option<String> = conn
        .query_row(
            "SELECT value_json FROM app_preferences WHERE pref_key = 'onboarding_completed'",
            [],
            |r| r.get(0),
        )
        .ok();
    if val.as_deref() == Some("true") {
        return Ok(true);
    }
    let has_media: bool = conn
        .query_row("SELECT 1 FROM media_items LIMIT 1", [], |_| Ok(true))
        .unwrap_or(false);
    Ok(has_media)
}

#[tauri::command]
pub fn app_set_onboarding(state: State<'_, AppState>, completed: bool) -> Result<bool, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR REPLACE INTO app_preferences (pref_key, value_json, updated_at) VALUES ('onboarding_completed', ?1, ?2)",
        params![if completed { "true" } else { "false" }, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(completed)
}

fn run_fts_query(conn: &rusqlite::Connection, fts_q: &str) -> (Vec<i64>, HashMap<i64, Option<String>>) {
    let mut rowids = Vec::new();
    let mut snippets = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT m.rowid, snippet(media_fts, -1, '', '', '…', 10)
         FROM media_fts f JOIN media_items m ON m.media_id = f.media_id
         WHERE media_fts MATCH ?1 AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
         ORDER BY bm25(media_fts) ASC LIMIT 120",
    ) {
        if let Ok(rows) = stmt.query_map([fts_q], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))) {
            for (rid, sn) in rows.flatten() {
                snippets.insert(rid, sn);
                rowids.push(rid);
            }
        }
    }
    (rowids, snippets)
}

async fn hybrid_search_async(state: &AppState, raw_query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
    let q = raw_query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();

    // 1. MobileCLIP text embedding via Swift CoreML helper (uses exact snake_case `"text_embed"`).
    let text_model = resolve_model_path(&app_support, res_dir.as_deref(), "mobileclip_s2_text");
    let tok_path = resolve_resource(&app_support, res_dir.as_deref(), "models/tokenizer.json");
    let query_vec: Vec<f32> = if text_model.exists() && tok_path.exists() {
        state
            .helper
            .call(
                "text_embed",
                json!({
                    "text": &q,
                    "modelPath": text_model.to_string_lossy(),
                    "tokenizerPath": tok_path.to_string_lossy()
                }),
            )
            .await
            .ok()
            .and_then(|val| {
                val.get("embedding")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_f64().map(|n| n as f32)).collect())
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    // 2. Semantic top-K scan in Rust + strict AND FTS5 lookup on readonly SQLite connections.
    let all_vecs: Vec<(i64, Vec<u8>)> = if query_vec.len() == 512 {
        let app_s = app_support.clone();
        let r_dir = res_dir.clone();
        tokio::task::spawn_blocking(move || {
            let Some(vconn) = open_vectors_db(&app_s, r_dir.as_deref()) else {
                return Vec::new();
            };
            let mut v_stmt = vconn.prepare("SELECT media_rowid, embedding FROM vec_media").ok();
            v_stmt
                .as_mut()
                .and_then(|vs| {
                    vs.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                        .ok()
                        .map(|it| it.filter_map(Result::ok).collect())
                })
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default()
    } else {
        Vec::new()
    };

    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let (exact_q, prefix_q) = fotosk_core::build_fts_match_queries(&q);
        let (mut fts_rowids, mut snippets) = exact_q
            .as_deref()
            .map(|eq| run_fts_query(&conn, eq))
            .unwrap_or_default();
        if fts_rowids.is_empty() {
            if let Some(ref pq) = prefix_q {
                (fts_rowids, snippets) = run_fts_query(&conn, pq);
            }
        }

        let mut sem_rowids: Vec<i64> = Vec::new();
        if query_vec.len() == 512 && !all_vecs.is_empty() {
            let dim_bytes = 512 * 4;
            let mut packed = Vec::with_capacity(all_vecs.len() * dim_bytes);
            let mut idx_to_rowid = Vec::with_capacity(all_vecs.len());
            for (rid, b) in &all_vecs {
                if b.len() == dim_bytes {
                    packed.extend_from_slice(b);
                    idx_to_rowid.push(*rid);
                }
            }
            // Calibrated MobileCLIP-S2 thresholds: reject uniform noise (0.20..0.238) like "good morning" / random strings.
            let top = fotosk_core::search_top_k_filtered_f32_bytes(&query_vec, &packed, 120, 0.243, 0.14);
            for t in top {
                if let Some(&rid) = idx_to_rowid.get(t.index as usize) {
                    sem_rowids.push(rid);
                }
            }
        }

        let fused = fotosk_core::fuse_hybrid_ranks(&fts_rowids, &sem_rowids, limit);
        let mut out = Vec::new();
        for entry in fused.into_iter().take(limit) {
            let kind = match (entry.has_fts, entry.has_semantic) {
                (true, true) => "hybrid",
                (false, true) => "semantic",
                _ => "fts",
            };
            if let Ok(hit) = conn.query_row(
                "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                        m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
                        CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
                 FROM media_items m WHERE m.rowid = ?1 AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'",
                [entry.rowid],
                |r| {
                    let id: String = r.get(0)?;
                    let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
                    let ed: Option<i64> = r.get(10)?;
                    Ok(SearchHit {
                        thumb_url: media_url(port, &tok, &id, "grid", false, ed),
                        snippet: snippets.get(&entry.rowid).cloned().flatten(),
                        score: entry.rrf,
                        match_kind: kind.to_string(),
                        id,
                        ts: r.get(1)?,
                        tz_offset_sec: r.get(2)?,
                        ar: if ar > 0.0 { ar } else { 1.0 },
                        media_type: r.get(4)?,
                        stack_id: r.get(5)?,
                        live_companion_id: r.get(6)?,
                        is_fav: r.get::<_, i64>(7)? != 0,
                        is_offline: r.get::<_, String>(8)? != "online",
                        duration_ms: r.get(9)?,
                        stack_count: r.get::<_, i64>(11)?.max(1),
                    })
                },
            ) {
                out.push(hit);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ai_search(state: State<'_, AppState>, query: String) -> Result<Vec<SearchHit>, String> {
    hybrid_search_async(&state, &query, 120).await
}

#[tauri::command]
pub fn ai_get_tier_a_status(state: State<'_, AppState>) -> Result<TierAProgress, String> {
    Ok(state.tier_a_status.lock().map_err(|e| e.to_string())?.clone())
}

pub fn run_tier_a_sync(
    app_bg: &AppHandle,
    app_support: &std::path::Path,
    res_dir: Option<&std::path::Path>,
    helper: &crate::helper::HelperClient,
    cancel: &std::sync::atomic::AtomicBool,
) -> TierAProgress {
    let Ok(conn) = open_library_db(app_support) else {
        let err_st = TierAProgress {
            running: false,
            processed: 0,
            total: 0,
            embedded: 0,
            ocr_found: 0,
            done: false,
            cancelled: false,
            error: Some("Failed to open library.sqlite for AI indexing".to_string()),
        };
        if let Some(st) = app_bg.try_state::<AppState>() {
            if let Ok(mut g) = st.tier_a_status.lock() {
                *g = err_st.clone();
            }
        }
        let _ = app_bg.emit("ai:tier-a-progress", &err_st);
        return err_st;
    };

    let vision_model = resolve_model_path(app_support, res_dir, "mobileclip_s2_vision");
    let vconn = open_vectors_db(app_support, res_dir);
    let vec_info: Option<std::collections::HashSet<i64>> = if vision_model.exists() {
        vconn.as_ref().map(|vc| {
            vc.prepare("SELECT media_rowid FROM vec_media")
                .ok()
                .and_then(|mut s| {
                    s.query_map([], |r| r.get::<_, i64>(0))
                        .ok()
                        .map(|it| it.filter_map(Result::ok).collect())
                })
                .unwrap_or_default()
        })
    } else {
        None
    };

    let rows: Vec<(i64, String, String, String, String, bool, bool)> = conn
        .prepare(
            "SELECT m.rowid, m.media_id, m.relative_path, v.last_mount_path, m.sniffed_mime,
                    EXISTS(SELECT 1 FROM ai_annotations a WHERE a.media_id = m.media_id) AS has_ann
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw')
               AND v.is_online = 1 AND v.last_mount_path IS NOT NULL
             ORDER BY m.capture_ts_utc DESC NULLS LAST",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| {
                let rowid: i64 = r.get(0)?;
                let mid: String = r.get(1)?;
                let rel: String = r.get(2)?;
                let mp: String = r.get(3)?;
                let mime: String = r.get(4)?;
                let has_ann: bool = r.get::<_, i64>(5)? != 0;
                let has_vec = vec_info.as_ref().map(|set| set.contains(&rowid)).unwrap_or(true);
                Ok((rowid, mid, rel, mp, mime, has_ann, has_vec))
            })
            .ok()
            .map(|it| {
                it.filter_map(Result::ok)
                    .filter(|(_, _, _, _, _, has_ann, has_vec)| !*has_ann || !*has_vec)
                    .collect()
            })
        })
        .unwrap_or_default();

    let total = rows.len() as i64;
    let initial = TierAProgress {
        running: total > 0,
        processed: 0,
        total,
        embedded: 0,
        ocr_found: 0,
        done: total == 0,
        cancelled: false,
        error: None,
    };
    if let Some(st) = app_bg.try_state::<AppState>() {
        if let Ok(mut g) = st.tier_a_status.lock() {
            *g = initial.clone();
        }
    }
    let _ = app_bg.emit("ai:tier-a-progress", &initial);
    crate::commands_drives::notify_smart_scan_subprogress(app_bg, "scenes", 2, "Indexing Scenes & Text", 0, total);
    if total == 0 {
        return initial;
    }

    let mut proc_n = 0i64;
    let mut emb_n = 0i64;
    let mut ocr_n = 0i64;
    let mut was_cancelled = false;
    let now = Utc::now().timestamp_millis();

    for (rowid, mid, rel, mp, mime, has_ann, has_vec) in rows {
        if cancel.load(Ordering::Relaxed) {
            was_cancelled = true;
            break;
        }
        let src = if mp == "/" { PathBuf::from(format!("/{rel}")) } else { PathBuf::from(&mp).join(&rel) };
        let grid = thumb_cache_path(app_support, &mid, "grid");
        let infer_path = if grid.exists() { grid } else { src };
        if infer_path.exists() {
            let pstr = infer_path.to_string_lossy().to_string();
            if !has_ann {
                let ocr_txt = helper
                    .block_on_call("ocr", json!({ "sourcePath": &pstr, "sniffedMime": &mime }))
                    .ok()
                    .and_then(|v| v.get("ocrText").and_then(|x| x.as_str()).map(String::from))
                    .unwrap_or_default();
                if !ocr_txt.trim().is_empty() {
                    ocr_n += 1;
                }
                if cancel.load(Ordering::Relaxed) {
                    was_cancelled = true;
                    break;
                }
                let cls = helper
                    .block_on_call("classify", json!({ "sourcePath": &pstr, "sniffedMime": &mime }))
                    .ok();
                let labels: Vec<String> = cls
                    .as_ref()
                    .and_then(|v| v.get("labels").and_then(|x| x.as_array()))
                    .map(|a| {
                        a.iter()
                            .filter_map(|i| i.get("label").and_then(|s| s.as_str()).map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                let labels_json = serde_json::to_string(&labels).unwrap_or_else(|_| "[]".to_string());
                let doc_type = cls
                    .as_ref()
                    .and_then(|v| v.get("docType").and_then(|x| x.as_str()).map(String::from));
                let _ = conn.execute(
                    "INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, doc_type, updated_at)
                     VALUES (?1, 'tier_a_vision', ?2, ?3, ?4, ?5)
                     ON CONFLICT(media_id) DO UPDATE SET ocr_text = excluded.ocr_text, labels_json = excluded.labels_json, doc_type = excluded.doc_type, updated_at = excluded.updated_at",
                    params![&mid, ocr_txt, labels_json, doc_type, now],
                );
                rebuild_fts_row(&conn, &mid);
            }
            if !has_vec && vision_model.exists() && !cancel.load(Ordering::Relaxed) {
                if let Ok(val) = helper.block_on_call(
                    "embed",
                    json!({ "sourcePath": &pstr, "modelPath": vision_model.to_string_lossy(), "sniffedMime": &mime }),
                ) {
                    let emb_floats: Vec<f32> = val
                        .get("embedding")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_f64().map(|n| n as f32)).collect())
                        .unwrap_or_default();
                    if emb_floats.len() == 512 {
                        if let Some(ref vc) = vconn {
                            let mut bytes = Vec::with_capacity(512 * 4);
                            for f in &emb_floats {
                                bytes.extend_from_slice(&f.to_le_bytes());
                            }
                            let _ = vc.execute(
                                "INSERT OR REPLACE INTO vec_media (media_rowid, embedding) VALUES (?1, ?2)",
                                params![rowid, bytes],
                            );
                        }
                        emb_n += 1;
                    }
                }
            }
        }
        proc_n += 1;
        if proc_n == 1 || proc_n % 3 == 0 || proc_n == total {
            let p = TierAProgress {
                running: !was_cancelled && proc_n < total,
                processed: proc_n,
                total,
                embedded: emb_n,
                ocr_found: ocr_n,
                done: !was_cancelled && proc_n >= total,
                cancelled: was_cancelled,
                error: None,
            };
            if let Some(st) = app_bg.try_state::<AppState>() {
                if let Ok(mut g) = st.tier_a_status.lock() {
                    *g = p.clone();
                }
            }
            let _ = app_bg.emit("ai:tier-a-progress", &p);
            crate::commands_drives::notify_smart_scan_subprogress(app_bg, "scenes", 2, "Indexing Scenes & Text", proc_n, total);
        }
    }

    let final_st = TierAProgress {
        running: false,
        processed: proc_n,
        total,
        embedded: emb_n,
        ocr_found: ocr_n,
        done: !was_cancelled,
        cancelled: was_cancelled,
        error: None,
    };
    if let Some(st) = app_bg.try_state::<AppState>() {
        if let Ok(mut g) = st.tier_a_status.lock() {
            *g = final_st.clone();
        }
    }
    let _ = app_bg.emit("ai:tier-a-progress", &final_st);
    final_st
}

#[tauri::command]
pub async fn ai_index_tier_a(app: AppHandle, state: State<'_, AppState>) -> Result<TierAProgress, String> {
    {
        let cur = state.tier_a_status.lock().map_err(|e| e.to_string())?;
        if cur.running {
            return Ok(cur.clone());
        }
    }
    state.tier_a_cancel.store(false, Ordering::Relaxed);
    let initial = TierAProgress {
        running: true,
        processed: 0,
        total: 0,
        embedded: 0,
        ocr_found: 0,
        done: false,
        cancelled: false,
        error: None,
    };
    if let Ok(mut guard) = state.tier_a_status.lock() {
        *guard = initial.clone();
    }
    let _ = app.emit("ai:tier-a-progress", &initial);

    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let helper = state.helper.clone();
    let cancel = state.tier_a_cancel.clone();
    let app_bg = app.clone();
    std::thread::spawn(move || {
        let _ = run_tier_a_sync(&app_bg, &app_support, res_dir.as_deref(), &helper, &cancel);
    });

    Ok(initial)
}

#[tauri::command]
pub fn ai_stop_tier_a(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.tier_a_cancel.store(true, Ordering::Relaxed);
    let stopped = {
        let mut g = state.tier_a_status.lock().map_err(|e| e.to_string())?;
        g.running = false;
        g.cancelled = true;
        g.clone()
    };
    let _ = app.emit("ai:tier-a-progress", &stopped);
    Ok(())
}

#[tauri::command]
pub fn ai_stop_ask_photos(state: State<'_, AppState>) -> Result<(), String> {
    state.ask_cancel.store(true, Ordering::Relaxed);
    Ok(())
}

fn read_keychain_secret(service: &str) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("security")
            .args(["find-generic-password", "-s", service, "-w"])
            .output()
            .ok()?;
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let path = crate::db::default_app_support_dir().join("secrets.json");
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(s) = val.get(service).and_then(|v| v.as_str()) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }
    None
}

fn has_paid_key(provider: &str) -> bool {
    let svc = format!("com.local.fotosk.ai.{provider}");
    read_keychain_secret(&svc).is_some()
}

fn user_home_dir() -> Option<String> {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
        .filter(|s| !s.trim().is_empty())
}

fn enriched_path_env() -> String {
    let mut parts: Vec<PathBuf> = Vec::new();
    if let Some(home) = user_home_dir() {
        let hp = PathBuf::from(&home);
        parts.push(hp.join(".gemini/antigravity/bin"));
        parts.push(hp.join(".antigravity/bin"));
        parts.push(hp.join(".local/bin"));
        parts.push(hp.join(".npm-global/bin"));
        #[cfg(target_os = "windows")]
        {
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                parts.push(PathBuf::from(&local).join("Programs/Antigravity/bin"));
                parts.push(PathBuf::from(&local).join("Programs/Ollama"));
            }
            if let Ok(roam) = std::env::var("APPDATA") {
                parts.push(PathBuf::from(&roam).join("npm"));
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    parts.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/opt/local/bin"),
    ]);
    if let Some(cur) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&cur) {
            if !p.as_os_str().is_empty() && !parts.iter().any(|x| x == &p) {
                parts.push(p);
            }
        }
    }
    std::env::join_paths(parts)
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn which_exists(bin: &str) -> Option<String> {
    let candidates: Vec<String> = if cfg!(target_os = "windows") && !bin.contains('.') {
        vec![format!("{bin}.exe"), format!("{bin}.cmd"), bin.to_string()]
    } else {
        vec![bin.to_string()]
    };
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = user_home_dir() {
        let hp = PathBuf::from(&home);
        dirs.push(hp.join(".gemini/antigravity/bin"));
        dirs.push(hp.join(".antigravity/bin"));
        dirs.push(hp.join(".local/bin"));
        dirs.push(hp.join(".npm-global/bin"));
        #[cfg(target_os = "windows")]
        {
            if let Ok(local) = std::env::var("LOCALAPPDATA") {
                dirs.push(PathBuf::from(&local).join("Programs/Antigravity/bin"));
                dirs.push(PathBuf::from(&local).join("Programs/Ollama"));
            }
            if let Ok(roam) = std::env::var("APPDATA") {
                dirs.push(PathBuf::from(&roam).join("npm"));
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
    ]);
    if let Some(path_env) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_env));
    }
    for d in dirs {
        for c in &candidates {
            let full = d.join(c);
            if full.is_file() {
                return Some(full.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn read_codex_configured_model(home: &str) -> Option<String> {
    let raw = std::fs::read_to_string(PathBuf::from(home).join(".codex/config.toml")).ok()?;
    for line in raw.lines() {
        let trimmed = line.split('#').next().unwrap_or("").trim();
        if let Some(rest) = trimmed.strip_prefix("model") {
            if let Some(rhs) = rest.trim_start().strip_prefix('=') {
                let val = rhs.trim().trim_matches('"').trim_matches('\'').trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

fn read_codex_fallback_models() -> Vec<String> {
    let Some(home) = user_home_dir() else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(PathBuf::from(home).join(".codex/models_cache.json")) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    val.get("models")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("slug").and_then(|s| s.as_str()))
                .filter(|s| !s.contains("auto-review"))
                .take(4)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default()
}

fn extract_cli_err(stderr: &str) -> String {
    for line in stderr.lines().rev() {
        let t = line.trim();
        if t.contains("ERROR:") || t.contains("not found") || t.contains("capacity") || t.contains("Auth") {
            return t.chars().take(180).collect();
        }
    }
    stderr
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("CLI exited with error")
        .trim()
        .chars()
        .take(180)
        .collect()
}

fn run_cli_prompt(provider: &str, bin: &str, prompt: &str, image_path: Option<&str>) -> Result<String, String> {
    let path_env = enriched_path_env();
    let tmp = std::env::temp_dir();
    let run_one = |args: &[String]| -> Result<String, String> {
        let out = std::process::Command::new(bin)
            .args(args)
            .env("PATH", &path_env)
            .current_dir(&tmp)
            .output()
            .map_err(|e| format!("Failed to spawn {bin}: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !stdout.is_empty() {
            return Ok(stdout);
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        Err(extract_cli_err(&stderr))
    };

    match provider {
        "claude" => {
            let full = match image_path {
                Some(p) => format!("Inspect image at {p} and {prompt}"),
                None => prompt.to_string(),
            };
            let args = vec![
                "-p".to_string(),
                "--no-session-persistence".to_string(),
                "--tools".to_string(),
                String::new(),
                "--output-format".to_string(),
                "text".to_string(),
                full,
            ];
            run_one(&args)
        }
        "codex" => {
            let tmp_str = tmp.to_string_lossy().into_owned();
            let build_args = |mdl: Option<&str>| -> Vec<String> {
                let mut a = vec![
                    "exec".to_string(),
                    "--skip-git-repo-check".to_string(),
                    "-C".to_string(),
                    tmp_str.clone(),
                ];
                if let Some(m) = mdl {
                    a.push("-m".to_string());
                    a.push(m.to_string());
                }
                if let Some(ip) = image_path {
                    a.push("-i".to_string());
                    a.push(ip.to_string());
                }
                a.push(prompt.to_string());
                a
            };
            let fallbacks = read_codex_fallback_models();
            let configured = user_home_dir()
                .and_then(|h| read_codex_configured_model(&h));
            let skip_default = configured
                .as_deref()
                .is_some_and(|c| !fallbacks.is_empty() && !fallbacks.iter().any(|f| f == c));

            if !skip_default {
                match run_one(&build_args(None)) {
                    Ok(s) => return Ok(s),
                    Err(first_err) => {
                        for slug in &fallbacks {
                            if let Ok(s) = run_one(&build_args(Some(slug))) {
                                return Ok(s);
                            }
                        }
                        return Err(first_err);
                    }
                }
            }
            let mut last_err = "Codex CLI returned no output".to_string();
            for slug in &fallbacks {
                match run_one(&build_args(Some(slug))) {
                    Ok(s) => return Ok(s),
                    Err(e) => last_err = e,
                }
            }
            Err(last_err)
        }
        _ => {
            let full = match image_path {
                Some(p) => format!("Inspect image at {p} and {prompt}"),
                None => prompt.to_string(),
            };
            let args = vec![
                "-p".to_string(),
                full,
                "--output-format".to_string(),
                "text".to_string(),
            ];
            run_one(&args)
        }
    }
}

#[tauri::command]
pub async fn ai_probe_providers(state: State<'_, AppState>) -> Result<Value, String> {
    let app_dir = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_dir).map_err(|e| e.to_string())?;
        let annotated: i64 = conn
            .query_row("SELECT COUNT(*) FROM ai_annotations", [], |r| r.get(0))
            .unwrap_or(0);
        let settings = load_ai_settings(&conn);
        let res = res_dir.as_deref();
        let ollama_ok = which_exists("ollama").is_some();
        let codex_ok = which_exists("codex").is_some();
        let claude_ok = which_exists("claude").is_some();
        let agy_bin = which_exists("agy").or_else(|| which_exists("antigravity"));
        let agy_ok = agy_bin.is_some();

        Ok(json!({
            "tierA": {
                "visionAvailable": cfg!(target_os = "macos") || cfg!(target_os = "windows"),
                "mobileClipVisionReady": resolve_model_path(&app_dir, res, "mobileclip_s2_vision").exists(),
                "mobileClipTextReady": resolve_model_path(&app_dir, res, "mobileclip_s2_text").exists(),
                "annotatedCount": annotated
            },
            "tierB": [
                { "id": "codex", "label": "Codex CLI", "available": codex_ok, "authenticated": codex_ok, "detail": if codex_ok { "Installed" } else { "Not installed" }, "latencyMs": 1 },
                { "id": "claude", "label": "Claude CLI", "available": claude_ok, "authenticated": claude_ok, "detail": if claude_ok { "Installed" } else { "Not installed" }, "latencyMs": 1 },
                { "id": "antigravity", "label": "Antigravity CLI (agy)", "available": agy_ok, "authenticated": agy_ok, "detail": if agy_ok { "Installed" } else { "Open Antigravity > Install `agy` CLI" }, "latencyMs": 1 },
                { "id": "ollama", "label": "Private Offline AI (Ollama)", "available": ollama_ok, "authenticated": ollama_ok, "detail": if ollama_ok { "Ready locally" } else { "1-click install available" }, "latencyMs": 1 }
            ],
            "tierC": [
                { "id": "gemini", "label": "Google Gemini API", "hasKey": has_paid_key("gemini"), "defaultModel": settings.selected_gemini_model },
                { "id": "openai", "label": "OpenAI API", "hasKey": has_paid_key("openai"), "defaultModel": settings.selected_openai_model },
                { "id": "anthropic", "label": "Anthropic Claude API", "hasKey": has_paid_key("anthropic"), "defaultModel": settings.selected_anthropic_model }
            ],
            "settings": settings,
            "modelOptions": {
                "gemini": ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
                "openai": ["gpt-4o-mini", "gpt-4o"],
                "anthropic": ["claude-3-5-haiku-latest", "claude-3-7-sonnet-latest"]
            }
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn ai_update_settings(state: State<'_, AppState>, patch: Value) -> Result<AiModelSettings, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let mut cur = load_ai_settings(&conn);
    if let Some(v) = patch.get("faceSensitivity").and_then(|x| x.as_str()) {
        cur.face_sensitivity = v.to_string();
    }
    if let Some(v) = patch.get("selectedOllamaModel") {
        cur.selected_ollama_model = v.as_str().map(String::from);
    }
    if let Some(v) = patch.get("selectedGeminiModel").and_then(|x| x.as_str()) {
        cur.selected_gemini_model = v.to_string();
    }
    if let Some(v) = patch.get("selectedOpenaiModel").and_then(|x| x.as_str()) {
        cur.selected_openai_model = v.to_string();
    }
    if let Some(v) = patch.get("selectedAnthropicModel").and_then(|x| x.as_str()) {
        cur.selected_anthropic_model = v.to_string();
    }
    if let Some(v) = patch.get("defaultAskProvider").and_then(|x| x.as_str()) {
        cur.default_ask_provider = v.to_string();
    }
    save_ai_settings(&conn, &cur).map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.ai_settings.lock() {
        *guard = cur.clone();
    }
    Ok(cur)
}

#[tauri::command]
pub fn ai_set_api_key(provider: String, api_key: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let svc = format!("com.local.fotosk.ai.{provider}");
        let st = std::process::Command::new("security")
            .args(["add-generic-password", "-U", "-a", &provider, "-s", &svc, "-w", api_key.trim()])
            .status()
            .map_err(|e| e.to_string())?;
        if !st.success() {
            return Err("Failed to store key in Keychain".to_string());
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let svc = format!("com.local.fotosk.ai.{provider}");
        let path = crate::db::default_app_support_dir().join("secrets.json");
        let mut obj = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Map<String, Value>>(&s).ok())
            .unwrap_or_default();
        obj.insert(svc, json!(api_key.trim()));
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p).ok();
        }
        std::fs::write(&path, serde_json::to_string_pretty(&obj).unwrap_or_default()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn ai_delete_api_key(provider: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let svc = format!("com.local.fotosk.ai.{provider}");
        let _ = std::process::Command::new("security")
            .args(["delete-generic-password", "-s", &svc])
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let svc = format!("com.local.fotosk.ai.{provider}");
        let path = crate::db::default_app_support_dir().join("secrets.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(mut obj) = serde_json::from_str::<serde_json::Map<String, Value>>(&raw) {
                obj.remove(&svc);
                let _ = std::fs::write(&path, serde_json::to_string_pretty(&obj).unwrap_or_default());
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn ai_estimate_cost(provider: String, limit: Option<i64>, model: Option<String>) -> Result<Value, String> {
    let lim = limit.unwrap_or(60);
    let sheets = (lim + 15) / 16;
    Ok(json!({
        "provider": provider,
        "model": model.unwrap_or_else(|| "default".to_string()),
        "itemCount": lim,
        "sheetCount": sheets,
        "estimatedInputTokens": sheets * 1200,
        "estimatedOutputTokens": sheets * 400,
        "estimatedUsd": (sheets as f64) * 0.002,
        "requiresUserConfirmation": true
    }))
}

fn parse_contact_sheet_json(raw: &str) -> Vec<Value> {
    let trimmed = raw.trim();
    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
        return arr;
    }
    if let (Some(st), Some(en)) = (trimmed.find('['), trimmed.rfind(']')) {
        if en > st {
            if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&trimmed[st..=en]) {
                return arr;
            }
        }
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if let Some(arr) = v.get("items").and_then(|x| x.as_array()) {
            return arr.clone();
        }
    }
    Vec::new()
}

fn persist_sheet_annotations(
    conn: &rusqlite::Connection,
    tier: &str,
    items: &[(usize, String, String)],
    parsed: &[Value],
) -> (i64, Vec<String>) {
    let mut updated = 0i64;
    let mut albums = std::collections::BTreeSet::new();
    let now = Utc::now().timestamp_millis();
    for entry in parsed {
        let Some(tile_idx) = entry.get("tile_index").and_then(|v| v.as_u64()) else {
            continue;
        };
        let Some((_, mid, _)) = items.iter().find(|(idx, ..)| *idx as u64 == tile_idx) else {
            continue;
        };
        let tags: Vec<String> = entry
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let tags_json = if tags.is_empty() {
            None
        } else {
            serde_json::to_string(&tags).ok()
        };
        let caption = entry.get("scene_caption").and_then(|v| v.as_str()).map(String::from);
        let doc_type = entry.get("doc_type").and_then(|v| v.as_str()).map(String::from);
        let q_flag = entry.get("quality_flag").and_then(|v| v.as_str());
        let q_score = match q_flag {
            Some("blurry") => 0.35,
            Some("dark") => 0.45,
            _ => 0.85,
        };
        let _ = conn.execute(
            "INSERT INTO ai_annotations (media_id, provider_tier, labels_json, caption, doc_type, quality_score, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(media_id) DO UPDATE SET provider_tier = excluded.provider_tier, labels_json = excluded.labels_json, caption = excluded.caption, doc_type = excluded.doc_type, updated_at = excluded.updated_at",
            params![mid, tier, tags_json, caption, doc_type, q_score, now],
        );
        if doc_type.as_deref() == Some("screenshot") {
            let _ = conn.execute("UPDATE media_items SET is_screenshot = 1, is_document = 0 WHERE media_id = ?1", [mid]);
        } else if matches!(doc_type.as_deref(), Some("receipt") | Some("document")) {
            let _ = conn.execute("UPDATE media_items SET is_document = 1 WHERE media_id = ?1 AND media_type != 'video'", [mid]);
        }
        if let Some(alb) = entry.get("suggested_album").and_then(|v| v.as_str()) {
            let tr = alb.trim();
            if !tr.is_empty() {
                albums.insert(tr.to_string());
            }
        }
        rebuild_fts_row(conn, mid);
        updated += 1;
    }
    (updated, albums.into_iter().collect())
}

fn collect_untagged_tiles(
    conn: &rusqlite::Connection,
    app_support: &std::path::Path,
    limit: i64,
) -> Vec<(usize, String, String)> {
    let mut stmt = match conn.prepare(
        "SELECT m.media_id, m.relative_path, v.last_mount_path
         FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw')
           AND v.is_online = 1
           AND m.media_id NOT IN (SELECT media_id FROM ai_annotations WHERE caption IS NOT NULL)
         ORDER BY m.capture_ts_utc DESC NULLS LAST LIMIT ?1",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows: Vec<(String, String, Option<String>)> = stmt
        .query_map([limit.clamp(1, 120)], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .ok()
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default();

    let mut tiles = Vec::new();
    for (mid, rel, mp) in rows {
        let grid = thumb_cache_path(app_support, &mid, "grid");
        let chosen = if grid.exists() {
            Some(grid)
        } else if let Some(ref mpath) = mp {
            let src = if mpath == "/" {
                PathBuf::from(format!("/{rel}"))
            } else {
                PathBuf::from(mpath).join(&rel)
            };
            if src.exists() { Some(src) } else { None }
        } else {
            None
        };
        if let Some(p) = chosen {
            let idx = tiles.len() + 1;
            tiles.push((idx, mid, p.to_string_lossy().into_owned()));
        }
    }
    tiles
}

#[tauri::command]
pub async fn ai_run_tier_b(
    state: State<'_, AppState>,
    provider: String,
    limit: Option<i64>,
    model: Option<String>,
) -> Result<Value, String> {
    let lim = limit.unwrap_or(30).clamp(1, 90);
    let app_support = state.app_support_dir.clone();
    let default_ollama = state
        .ai_settings
        .lock()
        .ok()
        .and_then(|s| s.selected_ollama_model.clone());

    let tiles = {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        collect_untagged_tiles(&conn, &app_support, lim)
    };
    if tiles.is_empty() {
        return Ok(json!({ "ok": true, "provider": provider, "processed": 0, "updated": 0, "suggestedAlbums": [] }));
    }

    let sheet_path = app_support.join("cache/ai-sheet-tier-b.jpg");
    let cs_tiles: Vec<fotosk_core::ContactSheetTile> = tiles
        .iter()
        .map(|(i, _, p)| fotosk_core::ContactSheetTile {
            index: *i as u32,
            path: p.clone(),
        })
        .collect();
    let sheet_path_str = sheet_path.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || fotosk_core::compose_contact_sheet(&cs_tiles, &sheet_path_str))
        .await
        .map_err(|e| e.to_string())??;

    let prompt = format!(
        "Analyze this numbered grid of {} photos (numbered 1..{}). Return ONLY a valid JSON array where each element has: {{\"tile_index\": number, \"tags\": string[], \"scene_caption\": string, \"doc_type\": null | \"receipt\" | \"document\" | \"screenshot\", \"suggested_album\": string | null, \"quality_flag\": null | \"blurry\" | \"dark\"}}.",
        tiles.len(),
        tiles.len()
    );

    let raw_out = if provider == "ollama" {
        let chosen = model.or(default_ollama).unwrap_or_else(|| "llama3.2:3b".to_string());
        let img_b64 = {
            use base64::Engine as _;
            let bytes = std::fs::read(&sheet_path).map_err(|e| e.to_string())?;
            base64::engine::general_purpose::STANDARD.encode(bytes)
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(90))
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client
            .post("http://127.0.0.1:11434/api/generate")
            .json(&json!({ "model": chosen, "prompt": prompt, "images": [img_b64], "format": "json", "stream": false }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let v = resp.json::<Value>().await.map_err(|e| e.to_string())?;
        v.get("response").and_then(|x| x.as_str()).unwrap_or("").to_string()
    } else if provider == "antigravity" {
        let bin = which_exists("agy").or_else(|| which_exists("antigravity")).ok_or("Antigravity CLI (agy) not installed — run Antigravity Command Palette > Install `agy` CLI")?;
        let sp = sheet_path.to_string_lossy().into_owned();
        let pr = prompt.clone();
        tokio::task::spawn_blocking(move || run_cli_prompt("antigravity", &bin, &pr, Some(&sp)))
            .await
            .map_err(|e| e.to_string())??
    } else if provider == "codex" {
        let bin = which_exists("codex").ok_or("codex CLI not found")?;
        let sp = sheet_path.to_string_lossy().into_owned();
        let pr = prompt.clone();
        tokio::task::spawn_blocking(move || run_cli_prompt("codex", &bin, &pr, Some(&sp)))
            .await
            .map_err(|e| e.to_string())??
    } else {
        let bin = which_exists("claude").ok_or("claude CLI not found")?;
        let sp = sheet_path.to_string_lossy().into_owned();
        let pr = prompt.clone();
        tokio::task::spawn_blocking(move || run_cli_prompt("claude", &bin, &pr, Some(&sp)))
            .await
            .map_err(|e| e.to_string())??
    };

    let parsed = parse_contact_sheet_json(&raw_out);
    let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
    let (updated, suggested_albums) = persist_sheet_annotations(&conn, &format!("tier_b_{provider}"), &tiles, &parsed);
    Ok(json!({
        "ok": true,
        "provider": provider,
        "processed": tiles.len(),
        "updated": updated,
        "suggestedAlbums": suggested_albums
    }))
}

#[tauri::command]
pub async fn ai_run_tier_c(
    state: State<'_, AppState>,
    provider: String,
    confirmed: bool,
    limit: Option<i64>,
    model: Option<String>,
) -> Result<Value, String> {
    if !confirmed {
        return Err("User cost confirmation required".to_string());
    }
    let key = read_keychain_secret(&format!("com.local.fotosk.ai.{provider}"))
        .ok_or_else(|| format!("Missing saved {provider} API key in macOS Keychain"))?;
    let lim = limit.unwrap_or(30).clamp(1, 30);
    let app_support = state.app_support_dir.clone();
    let tiles = {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        collect_untagged_tiles(&conn, &app_support, lim)
    };
    if tiles.is_empty() {
        return Ok(json!({ "ok": true, "provider": provider, "processed": 0, "updated": 0, "suggestedAlbums": [] }));
    }

    let sheet_path = app_support.join("cache/ai-sheet-tier-c.jpg");
    let cs_tiles: Vec<fotosk_core::ContactSheetTile> = tiles
        .iter()
        .map(|(i, _, p)| fotosk_core::ContactSheetTile {
            index: *i as u32,
            path: p.clone(),
        })
        .collect();
    let sp = sheet_path.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || fotosk_core::compose_contact_sheet(&cs_tiles, &sp))
        .await
        .map_err(|e| e.to_string())??;

    let img_b64 = {
        use base64::Engine as _;
        let bytes = std::fs::read(&sheet_path).map_err(|e| e.to_string())?;
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };
    let prompt = format!(
        "Analyze this numbered {}x grid ({} photos numbered 1..{}). Return ONLY JSON array of {{\"tile_index\", \"tags\", \"scene_caption\", \"doc_type\", \"suggested_album\", \"quality_flag\"}}.",
        6,
        tiles.len(),
        tiles.len()
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let raw_out = if provider == "gemini" {
        let mdl = model.unwrap_or_else(|| "gemini-2.5-flash".to_string());
        let resp = client
            .post(format!("https://generativelanguage.googleapis.com/v1beta/models/{mdl}:generateContent?key={key}"))
            .json(&json!({
                "contents": [{ "parts": [
                    { "text": prompt },
                    { "inlineData": { "mimeType": "image/jpeg", "data": img_b64 } }
                ]}]
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let v = resp.json::<Value>().await.map_err(|e| e.to_string())?;
        v.get("candidates")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("content"))
            .and_then(|c| c.get("parts"))
            .and_then(|p| p.get(0))
            .and_then(|p| p.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string()
    } else if provider == "openai" {
        let mdl = model.unwrap_or_else(|| "gpt-4o-mini".to_string());
        let resp = client
            .post("https://api.openai.com/v1/chat/completions")
            .bearer_auth(&key)
            .json(&json!({
                "model": mdl,
                "messages": [{ "role": "user", "content": [
                    { "type": "text", "text": prompt },
                    { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{img_b64}") } }
                ]}]
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let v = resp.json::<Value>().await.map_err(|e| e.to_string())?;
        v.get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string()
    } else {
        let mdl = model.unwrap_or_else(|| "claude-3-5-haiku-latest".to_string());
        let resp = client
            .post("https://api.anthropic.com/v1/messages")
            .header("x-api-key", &key)
            .header("anthropic-version", "2023-06-01")
            .json(&json!({
                "model": mdl,
                "max_tokens": 1500,
                "messages": [{ "role": "user", "content": [
                    { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": img_b64 } },
                    { "type": "text", "text": prompt }
                ]}]
            }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let v = resp.json::<Value>().await.map_err(|e| e.to_string())?;
        v.get("content")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string()
    };

    let parsed = parse_contact_sheet_json(&raw_out);
    let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
    let (updated, suggested_albums) = persist_sheet_annotations(&conn, &format!("tier_c_{provider}"), &tiles, &parsed);
    Ok(json!({
        "ok": true,
        "provider": provider,
        "processed": tiles.len(),
        "updated": updated,
        "suggestedAlbums": suggested_albums
    }))
}

fn category_sql(key: &str) -> (&'static str, &'static str) {
    match key {
        "documents" => (
            "Documents & Text",
            "m.is_document = 1 AND m.media_type != 'video'",
        ),
        "receipts" => (
            "Receipts & Invoices",
            "m.media_type != 'video' AND EXISTS (SELECT 1 FROM ai_annotations a2 WHERE a2.media_id = m.media_id AND a2.doc_type = 'receipt')",
        ),
        "screenshots" => (
            "Screenshots",
            "(m.is_screenshot = 1 OR EXISTS (SELECT 1 FROM ai_annotations a2 WHERE a2.media_id = m.media_id AND a2.doc_type = 'screenshot'))",
        ),
        "videos" => ("Videos", "m.media_type = 'video'"),
        "places" => ("Mapped Places", "m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL"),
        _ => ("Favorites", "m.is_favorite = 1"),
    }
}

#[tauri::command]
pub async fn ai_get_explore_summary(state: State<'_, AppState>) -> Result<ExploreSummary, String> {
    let app_dir = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_dir).map_err(|e| e.to_string())?;
        let defs = [
            ("documents", "Documents & Text", "document"),
            ("receipts", "Receipts & Invoices", "receipt"),
            ("screenshots", "Screenshots", "screenshot"),
            ("videos", "Videos", "type:video"),
            ("places", "Mapped Places", "india"),
            ("favorites", "Favorites", "favorite"),
        ];
        let mut cats = Vec::new();
        for (k, lbl, q) in defs {
            let (_, w) = category_sql(k);
            let cnt: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM media_items m WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {w}"),
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let cov: Option<String> = conn
                .query_row(
                    &format!("SELECT m.media_id FROM media_items m WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {w} ORDER BY m.capture_ts_utc DESC LIMIT 1"),
                    [],
                    |r| r.get(0),
                )
                .ok();
            cats.push(ExploreCategoryItem {
                key: k.to_string(),
                label: lbl.to_string(),
                count: cnt,
                cover_thumb_url: cov.map(|id| media_url(port, &tok, &id, "grid", false, None)),
                query: q.to_string(),
            });
        }

        let mut tag_counts: BTreeMap<String, i64> = BTreeMap::new();
        let mut tag_media: BTreeMap<String, Vec<String>> = BTreeMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT a.media_id, a.labels_json FROM ai_annotations a
             JOIN media_items m ON m.media_id = a.media_id
             WHERE a.labels_json IS NOT NULL AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                for (mid, raw) in rows.flatten() {
                    if let Ok(arr) = serde_json::from_str::<Vec<String>>(&raw) {
                        for l in arr {
                            let k = l.to_lowercase();
                            *tag_counts.entry(k.clone()).or_insert(0) += 1;
                            tag_media.entry(k).or_default().push(mid.clone());
                        }
                    }
                }
            }
        }
        let mut top_tags: Vec<TagCount> = tag_counts
            .into_iter()
            .map(|(tag, count)| TagCount { tag, count })
            .collect();
        top_tags.sort_by(|a, b| b.count.cmp(&a.count));
        top_tags.truncate(20);

        let suggested_albums: Vec<SuggestedAlbum> = top_tags
            .iter()
            .take(5)
            .filter_map(|t| {
                let ids = tag_media.get(&t.tag)?.clone();
                if ids.len() < 2 {
                    return None;
                }
                let mut chars = t.tag.chars();
                let title = match chars.next() {
                    Some(f) => format!("{}{}", f.to_uppercase(), chars.as_str()),
                    None => t.tag.clone(),
                };
                Some(SuggestedAlbum {
                    title,
                    count: ids.len() as i64,
                    media_ids: ids,
                })
            })
            .collect();

        Ok(ExploreSummary {
            categories: cats,
            top_tags,
            suggested_albums,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ai_get_category_items(
    state: State<'_, AppState>,
    category_key: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<ExploreCategoryItemsResult, String> {
    let app_dir = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let (label, where_sql) = category_sql(&category_key);
        let conn = open_readonly_library_db(&app_dir).map_err(|e| e.to_string())?;
        let total_count: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM media_items m WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {where_sql}"),
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let sql = format!(
            "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                    m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
                    CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
             FROM media_items m WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {where_sql}
             ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let items = stmt
            .query_map(params![limit.unwrap_or(200), offset.unwrap_or(0)], |r| {
                let id: String = r.get(0)?;
                let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
                let ed: Option<i64> = r.get(10)?;
                Ok(TimelineItemDescriptor {
                    thumb_url: media_url(port, &tok, &id, "grid", false, ed),
                    id,
                    ts: r.get(1)?,
                    tz_offset_sec: r.get(2)?,
                    ar: if ar > 0.0 { ar } else { 1.0 },
                    media_type: r.get(4)?,
                    stack_id: r.get(5)?,
                    live_companion_id: r.get(6)?,
                    is_fav: r.get::<_, i64>(7)? != 0,
                    is_offline: r.get::<_, String>(8)? != "online",
                    duration_ms: r.get(9)?,
                    stack_count: r.get::<_, i64>(11)?.max(1),
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        Ok(ExploreCategoryItemsResult {
            key: category_key,
            label: label.to_string(),
            total_count,
            items,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ai_ask_photos(
    state: State<'_, AppState>,
    question: String,
    preferred_provider: Option<String>,
) -> Result<AskPhotosResult, String> {
    state.ask_cancel.store(false, Ordering::Relaxed);
    let cancel = state.ask_cancel.clone();
    let hits = hybrid_search_async(&state, &question, 30).await?;
    let pref = preferred_provider.unwrap_or_else(|| "auto".to_string());
    let count = hits.len();
    let ctx_lines: Vec<String> = hits
        .iter()
        .take(8)
        .map(|h| {
            let sn = h.snippet.as_deref().unwrap_or("").trim();
            if sn.is_empty() {
                format!("- {} ({})", h.id, h.match_kind)
            } else {
                format!("- {} ({}): {}", h.id, h.match_kind, sn)
            }
        })
        .collect();
    let prompt = format!(
        "You are FOTOSK's photo archive assistant. User asked: \"{question}\". Found {count} matching items locally.\nMatches:\n{}\nAnswer concisely in 2 sentences based on these local matches.",
        if ctx_lines.is_empty() { "None".to_string() } else { ctx_lines.join("\n") }
    );

    let mut cli_err: Option<String> = None;
    let run_cli = |prov: &'static str, bin_path: String, pr: String| async move {
        let fut = tokio::task::spawn_blocking(move || run_cli_prompt(prov, &bin_path, &pr, None));
        match tokio::time::timeout(std::time::Duration::from_secs(45), fut).await {
            Ok(Ok(res)) => res,
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err(format!("{prov} CLI timed out after 45s")),
        }
    };

    if !cancel.load(Ordering::Relaxed) && pref == "antigravity" {
        if let Some(bin) = which_exists("agy").or_else(|| which_exists("antigravity")) {
            match run_cli("antigravity", bin, prompt.clone()).await {
                Ok(ans) if !cancel.load(Ordering::Relaxed) => {
                    return Ok(AskPhotosResult {
                        question,
                        answer: ans,
                        mode: "antigravity".to_string(),
                        model_used: Some("agy".to_string()),
                        fallback_note: None,
                        citations: hits,
                    });
                }
                Err(e) => cli_err = Some(e),
                _ => {}
            }
        } else {
            cli_err = Some("Antigravity CLI (`agy`) is not installed (open Antigravity IDE > Install `agy` CLI)".to_string());
        }
    }

    if !cancel.load(Ordering::Relaxed) && pref == "codex" {
        if let Some(bin) = which_exists("codex") {
            match run_cli("codex", bin, prompt.clone()).await {
                Ok(ans) if !cancel.load(Ordering::Relaxed) => {
                    return Ok(AskPhotosResult {
                        question,
                        answer: ans,
                        mode: "codex".to_string(),
                        model_used: Some("codex".to_string()),
                        fallback_note: None,
                        citations: hits,
                    });
                }
                Err(e) => cli_err = Some(format!("Codex CLI failed: {e}")),
                _ => {}
            }
        } else {
            cli_err = Some("codex CLI not found in PATH or Homebrew".to_string());
        }
    }

    if !cancel.load(Ordering::Relaxed) && pref == "claude" {
        if let Some(bin) = which_exists("claude") {
            match run_cli("claude", bin, prompt.clone()).await {
                Ok(ans) if !cancel.load(Ordering::Relaxed) => {
                    return Ok(AskPhotosResult {
                        question,
                        answer: ans,
                        mode: "claude".to_string(),
                        model_used: Some("claude".to_string()),
                        fallback_note: None,
                        citations: hits,
                    });
                }
                Err(e) => cli_err = Some(format!("Claude CLI failed: {e}")),
                _ => {}
            }
        } else {
            cli_err = Some("claude CLI not found in PATH or ~/.local/bin".to_string());
        }
    }

    if !cancel.load(Ordering::Relaxed) && (pref == "ollama" || pref == "auto") {
        let sel_model = state
            .ai_settings
            .lock()
            .ok()
            .and_then(|s| s.selected_ollama_model.clone())
            .unwrap_or_else(|| "llama3.2:3b".to_string());
        if which_exists("ollama").is_some() {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .ok();
            if let Some(cli) = client {
                if let Ok(resp) = cli
                    .post("http://127.0.0.1:11434/api/generate")
                    .json(&json!({ "model": sel_model, "prompt": prompt, "stream": false }))
                    .send()
                    .await
                {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(txt) = v.get("response").and_then(|t| t.as_str()) {
                            if !txt.trim().is_empty() && !cancel.load(Ordering::Relaxed) {
                                return Ok(AskPhotosResult {
                                    question,
                                    answer: txt.trim().to_string(),
                                    mode: "ollama".to_string(),
                                    model_used: Some(sel_model),
                                    fallback_note: None,
                                    citations: hits,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    if !cancel.load(Ordering::Relaxed) && pref == "gemini" {
        if let Some(key) = read_keychain_secret("com.local.fotosk.ai.gemini") {
            let model = state
                .ai_settings
                .lock()
                .map(|s| s.selected_gemini_model.clone())
                .unwrap_or_else(|_| "gemini-2.5-flash".to_string());
            let client = reqwest::Client::new();
            if let Ok(resp) = client
                .post(format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
                ))
                .json(&json!({ "contents": [{ "parts": [{ "text": prompt }] }] }))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(txt) = v
                        .get("candidates")
                        .and_then(|c| c.get(0))
                        .and_then(|c| c.get("content"))
                        .and_then(|c| c.get("parts"))
                        .and_then(|p| p.get(0))
                        .and_then(|p| p.get("text"))
                        .and_then(|t| t.as_str())
                    {
                        return Ok(AskPhotosResult {
                            question,
                            answer: txt.to_string(),
                            mode: "gemini".to_string(),
                            model_used: Some(model),
                            fallback_note: None,
                            citations: hits,
                        });
                    }
                }
            }
        }
    }

    if !cancel.load(Ordering::Relaxed) && pref == "openai" {
        if let Some(key) = read_keychain_secret("com.local.fotosk.ai.openai") {
            let model = state
                .ai_settings
                .lock()
                .map(|s| s.selected_openai_model.clone())
                .unwrap_or_else(|_| "gpt-4o-mini".to_string());
            let client = reqwest::Client::new();
            if let Ok(resp) = client
                .post("https://api.openai.com/v1/chat/completions")
                .bearer_auth(&key)
                .json(&json!({
                    "model": model,
                    "messages": [{ "role": "user", "content": prompt }],
                    "max_tokens": 180
                }))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(txt) = v
                        .get("choices")
                        .and_then(|c| c.get(0))
                        .and_then(|c| c.get("message"))
                        .and_then(|m| m.get("content"))
                        .and_then(|t| t.as_str())
                    {
                        return Ok(AskPhotosResult {
                            question,
                            answer: txt.trim().to_string(),
                            mode: "openai".to_string(),
                            model_used: Some(model),
                            fallback_note: None,
                            citations: hits,
                        });
                    }
                }
            }
        }
    }

    if !cancel.load(Ordering::Relaxed) && pref == "anthropic" {
        if let Some(key) = read_keychain_secret("com.local.fotosk.ai.anthropic") {
            let model = state
                .ai_settings
                .lock()
                .map(|s| s.selected_anthropic_model.clone())
                .unwrap_or_else(|_| "claude-3-5-haiku-latest".to_string());
            let client = reqwest::Client::new();
            if let Ok(resp) = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", &key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": model,
                    "max_tokens": 180,
                    "messages": [{ "role": "user", "content": prompt }]
                }))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(txt) = v
                        .get("content")
                        .and_then(|c| c.get(0))
                        .and_then(|c| c.get("text"))
                        .and_then(|t| t.as_str())
                    {
                        return Ok(AskPhotosResult {
                            question,
                            answer: txt.trim().to_string(),
                            mode: "anthropic".to_string(),
                            model_used: Some(model),
                            fallback_note: None,
                            citations: hits,
                        });
                    }
                }
            }
        }
    }

    let cancelled = cancel.load(Ordering::Relaxed);
    let answer = if cancelled {
        "Cancelled AI request.".to_string()
    } else if count == 0 {
        format!("No matching items found locally for \"{question}\". Try indexing Offline OCR & CLIP or searching by place/year.")
    } else {
        format!("Found {count} matching items locally for \"{question}\". Showing top {count} matches.")
    };
    let fb_note = if cancelled {
        Some("Stopped by user".to_string())
    } else if cli_err.is_some() {
        cli_err.map(|e| format!("{e} — showing Offline Smart Match results"))
    } else if pref == "antigravity" {
        Some("Antigravity CLI (agy) not installed or timed out — showing Offline Smart Match results".to_string())
    } else if pref != "auto" && pref != "offline" {
        Some("Selected CLI/API not configured or unreachable — showing Offline Smart Match results".to_string())
    } else {
        None
    };
    Ok(AskPhotosResult {
        question,
        answer,
        mode: "offline_rag".to_string(),
        model_used: None,
        fallback_note: fb_note,
        citations: hits,
    })
}

#[tauri::command]
pub fn ai_offline_status(state: State<'_, AppState>) -> OfflineAiStatus {
    let bin = which_exists("ollama");
    let installed_models: Vec<String> = if let Some(ref b) = bin {
        std::process::Command::new(b)
            .arg("list")
            .output()
            .ok()
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .skip(1)
                    .filter_map(|l| l.split_whitespace().next().map(String::from))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let daemon_running = bin.is_some() && !installed_models.is_empty();
    let res = state.resources_dir.as_deref();
    let onnx_faces_installed = resolve_model_path(&state.app_support_dir, res, "det_10g").is_file()
        && resolve_model_path(&state.app_support_dir, res, "w600k_r50").is_file();

    let mut presets = Vec::new();
    if cfg!(not(target_os = "macos")) {
        presets.push(OfflineAiModelPreset {
            id: "win_vision_onnx".to_string(),
            label: "Pure-Rust Face & Vision ONNX (SCRFD + ArcFace)".to_string(),
            summary: if onnx_faces_installed {
                "Bundled & ready offline for SCRFD + ArcFace face grouping".to_string()
            } else {
                "Downloads on-demand on first launch for offline face detection & matching".to_string()
            },
            download_label: if onnx_faces_installed { "Bundled".to_string() } else { "~190 MB".to_string() },
            min_ram_gb: 8,
            recommended: !onnx_faces_installed,
            installed: onnx_faces_installed,
        });
    }
    presets.push(OfflineAiModelPreset {
        id: "qwen2.5:1.5b".to_string(),
        label: "Qwen 2.5 1.5B (Fast & Light)".to_string(),
        summary: "Quick Ask Photos answers on 8 GB systems".to_string(),
        download_label: "1.0 GB".to_string(),
        min_ram_gb: 8,
        recommended: false,
        installed: installed_models.iter().any(|m| m.starts_with("qwen2.5:1.5b")),
    });
    presets.push(OfflineAiModelPreset {
        id: "llama3.2:3b".to_string(),
        label: "Llama 3.2 3B (Balanced)".to_string(),
        summary: "Recommended local LLM for Ask Photos".to_string(),
        download_label: "2.0 GB".to_string(),
        min_ram_gb: 12,
        recommended: cfg!(target_os = "macos"),
        installed: installed_models.iter().any(|m| m.starts_with("llama3.2:3b")),
    });

    OfflineAiStatus {
        platform: std::env::consts::OS.to_string(),
        total_ram_gb: 16.0,
        is_apple_silicon: cfg!(all(target_os = "macos", target_arch = "aarch64")),
        free_disk_gb: 50.0,
        cpu_label: if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") { "Apple Silicon".to_string() } else { "Intel x86_64 Mac".to_string() }
        } else {
            format!("Windows {}", std::env::consts::ARCH)
        },
        engine_installed: bin.is_some() || onnx_faces_installed,
        daemon_running,
        binary_path: bin,
        recommended_model_id: if cfg!(not(target_os = "macos")) && !onnx_faces_installed {
            "win_vision_onnx".to_string()
        } else {
            "llama3.2:3b".to_string()
        },
        installed_models,
        models: presets,
    }
}

#[tauri::command]
pub async fn ai_install_offline_model(
    app: AppHandle,
    state: State<'_, AppState>,
    model_id: Option<String>,
) -> Result<Value, String> {
    let target = model_id.unwrap_or_else(|| "llama3.2:3b".to_string());
    if target == "win_vision_onnx" || target == "onnx_face" {
        let models_dir = state.app_support_dir.join("models");
        std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| e.to_string())?;
        let specs = [
            ("det_10g.onnx", "https://huggingface.co/lithiumice/insightface/resolve/main/models/buffalo_l/det_10g.onnx", 30),
            ("w600k_r50.onnx", "https://huggingface.co/lithiumice/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx", 90),
        ];
        for (fname, url, pct) in specs {
            let dst = models_dir.join(fname);
            if !dst.exists() {
                let _ = app.emit(
                    "ai:offline-install-progress",
                    json!({ "stage": "downloading", "percent": pct, "model": fname, "message": format!("Downloading {fname}…") }),
                );
                let resp = client.get(url).send().await.map_err(|e| format!("Download {fname}: {e}"))?;
                if !resp.status().is_success() {
                    return Ok(json!({ "ok": false, "model": fname, "error": format!("HTTP {}", resp.status()) }));
                }
                let bytes = resp.bytes().await.map_err(|e| format!("Read {fname}: {e}"))?;
                std::fs::write(&dst, &bytes).map_err(|e| e.to_string())?;
            }
        }
        let _ = app.emit(
            "ai:offline-install-progress",
            json!({ "stage": "ready", "percent": 100, "model": target, "message": "ONNX face models ready" }),
        );
        return Ok(json!({ "ok": true, "model": target }));
    }
    let _ = app.emit(
        "ai:offline-install-progress",
        json!({ "stage": "checking", "percent": 15, "model": target, "message": "Checking Ollama runtime…" }),
    );
    let bin = which_exists("ollama").ok_or("Install Ollama from ollama.com first or via Homebrew")?;
    let _ = app.emit(
        "ai:offline-install-progress",
        json!({ "stage": "pulling-model", "percent": 50, "model": target, "message": format!("Pulling {target}…") }),
    );
    let target_clone = target.clone();
    let bin_clone = bin.clone();
    let st = tokio::task::spawn_blocking(move || {
        std::process::Command::new(&bin_clone)
            .args(["pull", &target_clone])
            .status()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if !st.success() {
        return Ok(json!({ "ok": false, "model": target, "error": "ollama pull failed" }));
    }
    let _ = app.emit(
        "ai:offline-install-progress",
        json!({ "stage": "ready", "percent": 100, "model": target, "message": "Model ready" }),
    );
    Ok(json!({ "ok": true, "model": target }))
}

#[tauri::command]
pub fn app_get_update_status(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    Ok(state.update_status.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub async fn app_check_updates(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| e.to_string())?;
    let fetched = client
        .get("https://fotosk.vercel.app/api/latest")
        .send()
        .await
        .ok();
    if let Some(resp) = fetched {
        if let Ok(v) = resp.json::<Value>().await {
            if let Some(ver) = v.get("version").and_then(|x| x.as_str()) {
                let mut g = state.update_status.lock().map_err(|e| e.to_string())?;
                g.latest_version = Some(ver.trim_start_matches('v').to_string());
                g.release_notes = v
                    .get("body")
                    .or_else(|| v.get("notes"))
                    .and_then(|x| x.as_str())
                    .map(String::from);
                g.download_url = if cfg!(target_os = "windows") {
                    v.get("winUrl")
                        .or_else(|| v.get("winPortableUrl"))
                        .or_else(|| v.get("downloadUrl"))
                        .and_then(|x| x.as_str())
                        .map(String::from)
                } else {
                    v.get("macUrl")
                        .or_else(|| v.get("downloadUrl"))
                        .and_then(|x| x.as_str())
                        .map(String::from)
                };
                g.state = if g.latest_version.as_deref() == Some(g.current_version.as_str()) {
                    "up_to_date".to_string()
                } else {
                    "available".to_string()
                };
                return Ok(g.clone());
            }
        }
    }
    Ok(state.update_status.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn app_install_update() -> bool {
    false
}

const BUG_API_BASE: &str = "https://fotosk.vercel.app";

#[tauri::command]
pub async fn bugs_list(query: Option<String>, status: Option<String>) -> Result<Value, String> {
    let q = query.unwrap_or_default();
    let st = status.unwrap_or_else(|| "all".to_string());
    let url = format!(
        "{BUG_API_BASE}/api/bugs?q={}&status={}",
        urlencoding::encode(&q),
        urlencoding::encode(&st)
    );
    match reqwest::get(&url).await {
        Ok(r) => r.json::<Value>().await.map_err(|e| e.to_string()),
        Err(_) => Ok(json!({ "bugs": [], "total": 0, "otpRequired": false, "maxAttachments": 3, "maxTotalBytes": 10485760 })),
    }
}

#[tauri::command]
pub async fn bugs_validate_email(email: String) -> Result<Value, String> {
    let res = fotosk_core::validate_email_precheck(&email);
    Ok(json!({
        "ok": res.ok,
        "canonicalEmail": res.canonical_email,
        "domain": res.domain,
        "reason": res.reason,
        "otpRequired": false
    }))
}

#[tauri::command]
pub async fn bugs_request_otp(email: String) -> Result<Value, String> {
    let client = reqwest::Client::new();
    match client
        .post(format!("{BUG_API_BASE}/api/bugs-otp"))
        .json(&json!({ "action": "request", "email": email }))
        .send()
        .await
    {
        Ok(r) => r.json::<Value>().await.map_err(|e| e.to_string()),
        Err(e) => Ok(json!({ "ok": false, "reason": e.to_string() })),
    }
}

#[tauri::command]
pub async fn bugs_verify_otp(email: String, code: String, otp_token: Value) -> Result<Value, String> {
    let client = reqwest::Client::new();
    match client
        .post(format!("{BUG_API_BASE}/api/bugs-otp"))
        .json(&json!({ "action": "verify", "email": email, "code": code, "otpToken": otp_token }))
        .send()
        .await
    {
        Ok(r) => r.json::<Value>().await.map_err(|e| e.to_string()),
        Err(e) => Ok(json!({ "ok": false, "reason": e.to_string() })),
    }
}

#[tauri::command]
pub fn bugs_pick_attachments() -> Result<Value, String> {
    let Some(files) = rfd::FileDialog::new().pick_files() else {
        return Ok(json!({ "files": [] }));
    };
    let list: Vec<Value> = files
        .into_iter()
        .take(3)
        .map(|p| {
            let size = p.metadata().map(|m| m.len()).unwrap_or(0);
            json!({
                "id": uuid::Uuid::new_v4().to_string(),
                "name": p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
                "type": "application/octet-stream",
                "size": size,
                "filePath": p.to_string_lossy()
            })
        })
        .collect();
    Ok(json!({ "files": list }))
}

#[tauri::command]
pub async fn bugs_submit(input: Value) -> Result<Value, String> {
    let client = reqwest::Client::new();
    match client.post(format!("{BUG_API_BASE}/api/bugs")).json(&input).send().await {
        Ok(r) => r.json::<Value>().await.map_err(|e| e.to_string()),
        Err(e) => Ok(json!({ "ok": false, "reason": e.to_string() })),
    }
}

#[tauri::command]
pub fn support_get_config() -> SupportConfig {
    SupportConfig {
        creator_name: "Bhavya Jangid".to_string(),
        bmc_slug: "yoursexybhavya".to_string(),
        bmc_url: "https://buymeacoffee.com/yoursexybhavya".to_string(),
        upi_id: Some("yoursexybhavya@okaxis".to_string()),
        upi_pay_base: Some("upi://pay?pa=yoursexybhavya@okaxis&pn=Bhavya%20Jangid".to_string()),
        tiers: vec![
            SupportTier { id: "coffee-1".to_string(), label: "1 Coffee".to_string(), coffees: 1, approx_usd: 5, approx_inr: 199 },
            SupportTier { id: "coffee-3".to_string(), label: "3 Coffees".to_string(), coffees: 3, approx_usd: 15, approx_inr: 499 },
            SupportTier { id: "sponsor".to_string(), label: "Sponsor Build".to_string(), coffees: 5, approx_usd: 25, approx_inr: 999 },
        ],
    }
}

#[tauri::command]
pub fn app_open_external_url(url: String) -> Result<Value, String> {
    if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("upi://")) {
        return Ok(json!({ "ok": false, "reason": "Blocked URL scheme" }));
    }
    #[cfg(target_os = "macos")]
    {
        let st = std::process::Command::new("open").arg(&url).status();
        return Ok(json!({ "ok": st.map(|s| s.success()).unwrap_or(false) }));
    }
    #[cfg(target_os = "windows")]
    {
        let st = std::process::Command::new("cmd").args(["/c", "start", "", &url]).status();
        return Ok(json!({ "ok": st.map(|s| s.success()).unwrap_or(false) }));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Ok(json!({ "ok": false }))
}

#[tauri::command]
pub fn app_log_diag(state: State<'_, AppState>, kind: String, message: String) -> Result<(), String> {
    let line = format!("[{}] [{}] {}\n", Utc::now().to_rfc3339(), kind, message);
    eprintln!("[FOTOSK UI {kind}] {message}");
    let p = state.app_support_dir.join("ui-runtime.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
        use std::io::Write;
        let _ = f.write_all(line.as_bytes());
    }
    Ok(())
}

#[tauri::command]
pub fn app_get_ui_audit_mode(state: State<'_, AppState>) -> serde_json::Value {
    let enabled = std::env::var("GPHOTOS_UI_AUDIT").ok().as_deref() == Some("1");
    let diag_url = if enabled {
        let dport = std::fs::read_to_string(std::env::temp_dir().join("fotosk-diag-port.txt"))
            .ok()
            .and_then(|s| s.trim().parse::<u16>().ok())
            .unwrap_or(state.media_port);
        serde_json::Value::String(format!("http://127.0.0.1:{dport}/diag?token={}", state.media_token))
    } else {
        serde_json::Value::Null
    };
    json!({ "enabled": enabled, "diagUrl": diag_url })
}

#[tauri::command]
pub async fn app_audit_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<(), String> {
    if std::env::var("GPHOTOS_UI_AUDIT").ok().as_deref() != Some("1") {
        return Ok(());
    }
    if let (Some(w), Some(h)) = (width, height) {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w as f64, h as f64)));
            tokio::time::sleep(std::time::Duration::from_millis(220)).await;
        }
    }
    let out_dir = std::env::var("GPHOTOS_AUDIT_SHOTS_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| state.app_support_dir.join("audit-shots"));
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let clean_name: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if clean_name.starts_with("00_") {
        return Ok(());
    }
    let dst = out_dir.join(format!("{clean_name}.png"));
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            static CACHED_WID: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);
            let mut cached = CACHED_WID.lock().ok().and_then(|g| *g);
            if cached.is_none() {
                let pid = std::process::id();
                let swift_src = format!(
                    "import Foundation; import CoreGraphics; let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String:Any]] ?? []; var bestW: UInt32 = 0; var bestArea: Double = 0; for w in l {{ let p = (w[kCGWindowOwnerPID as String] as? NSNumber)?.uint32Value ?? 0; let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1; let b = w[kCGWindowBounds as String] as? [String:Any]; let ww = (b?[\"Width\"] as? NSNumber)?.doubleValue ?? 0; let hh = (b?[\"Height\"] as? NSNumber)?.doubleValue ?? 0; let wid = (w[kCGWindowNumber as String] as? NSNumber)?.uint32Value ?? 0; if p == {pid} && layer == 0 && ww >= 700 && hh >= 500 && wid > 0 && (ww * hh) > bestArea {{ bestArea = ww * hh; bestW = wid }} }}; if bestW > 0 {{ print(bestW) }}"
                );
                if let Ok(out) = std::process::Command::new("/usr/bin/swift")
                    .args(["-e", &swift_src])
                    .output()
                {
                    if let Ok(id) = String::from_utf8_lossy(&out.stdout).trim().parse::<u32>() {
                        if id > 0 {
                            cached = Some(id);
                            if let Ok(mut g) = CACHED_WID.lock() {
                                *g = cached;
                            }
                        }
                    } else if !out.stderr.is_empty() {
                        eprintln!("[audit_capture] swift wid lookup stderr: {}", String::from_utf8_lossy(&out.stderr));
                    }
                }
            }
            if let Some(w) = cached {
                if let Ok(st) = std::process::Command::new("/usr/sbin/screencapture")
                    .args(["-l", &w.to_string(), "-o", "-x", &dst.to_string_lossy()])
                    .status()
                {
                    if !st.success() {
                        eprintln!("[audit_capture] screencapture exited with {:?} for {:?}", st.code(), dst);
                    }
                }
            } else {
                eprintln!("[audit_capture] no window id found for pid={} ({:?})", std::process::id(), dst);
            }
        }
        let _ = dst;
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn app_finish_ui_audit(state: State<'_, AppState>, report: Value) -> Result<(), String> {
    let p = state.app_support_dir.join("ui-audit.json");
    let pretty = serde_json::to_string_pretty(&report).unwrap_or_else(|_| report.to_string());
    let _ = std::fs::write(&p, &pretty);
    println!("UI_AUDIT_REPORT={pretty}");
    if std::env::var("GPHOTOS_UI_AUDIT").ok().as_deref() == Some("1") {
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(120));
            std::process::exit(0);
        });
    }
    Ok(())
}

use crate::commands_timeline::rebuild_fts_row;
use crate::db::{open_library_db, open_readonly_library_db, AppState};
use crate::media_server::media_url;
use crate::models::{
    DedupeScanStatus, DrivesSnapshot, DuplicateGroupRecord, DuplicateMember, RealtimeScanStatus,
    ScanSummary, SmartScanStatus, VolumeRecord, WatchRootRecord,
};
use chrono::{TimeZone, Utc};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};

fn free_bytes_for_path(p: &str) -> Option<i64> {
    #[cfg(unix)]
    {
        use std::ffi::CString;
        let c_path = CString::new(p).ok()?;
        unsafe {
            let mut st: libc::statvfs = std::mem::zeroed();
            if libc::statvfs(c_path.as_ptr(), &mut st) == 0 {
                let avail = (st.f_bavail as u64).saturating_mul(st.f_frsize as u64);
                return Some(avail as i64);
            }
        }
        None
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide: Vec<u16> = std::ffi::OsStr::new(p)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_avail: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if ok != 0 {
            Some(free_avail as i64)
        } else {
            None
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = p;
        None
    }
}

pub fn sync_volumes_from_helper(conn: &Connection, helper: &crate::helper::HelperClient) {
    let Ok(val) = helper.block_on_call("list_volumes", json!({})) else {
        return;
    };
    apply_volumes_snapshot(conn, &val);
}

fn apply_volumes_snapshot(conn: &Connection, val: &Value) {
    let Some(arr) = val.as_array() else {
        return;
    };
    let now = Utc::now().timestamp_millis();
    let _ = conn.execute_batch("BEGIN IMMEDIATE;");
    let _ = conn.execute("UPDATE volumes SET is_online = 0 WHERE is_external = 1 AND fs_type != 'rclone'", []);
    for v in arr {
        let Some(vid) = v.get("volumeId").and_then(|x| x.as_str()) else {
            continue;
        };
        let dname = v.get("displayName").and_then(|x| x.as_str()).unwrap_or("Volume");
        let fs = v.get("fsType").and_then(|x| x.as_str()).unwrap_or("unknown");
        let is_ext = if v.get("isExternal").and_then(|x| x.as_bool()).unwrap_or(false) {
            1
        } else {
            0
        };
        let is_ro = if v.get("isReadOnly").and_then(|x| x.as_bool()).unwrap_or(false) {
            1
        } else {
            0
        };
        let mp = v.get("mountPath").and_then(|x| x.as_str()).unwrap_or("");
        let tot = v.get("totalBytes").and_then(|x| x.as_i64());
        let _ = conn.execute(
            "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)
             ON CONFLICT(volume_id) DO UPDATE SET
               display_name = excluded.display_name, fs_type = excluded.fs_type, is_external = excluded.is_external,
               is_read_only = excluded.is_read_only, last_mount_path = excluded.last_mount_path,
               total_bytes = COALESCE(excluded.total_bytes, volumes.total_bytes), is_online = 1, last_seen_at = excluded.last_seen_at",
            params![vid, dname, fs, is_ext, is_ro, mp, tot, now],
        );
        let _ = conn.execute(
            "UPDATE media_items SET presence_state = 'online' WHERE volume_id = ?1 AND presence_state = 'drive_offline'",
            [vid],
        );
    }
    let _ = conn.execute(
        "UPDATE media_items SET presence_state = 'drive_offline' WHERE volume_id IN (SELECT volume_id FROM volumes WHERE is_online = 0) AND presence_state = 'online'",
        [],
    );
    let _ = conn.execute_batch("COMMIT;");
}

#[tauri::command]
pub async fn drives_list(state: State<'_, AppState>) -> Result<DrivesSnapshot, String> {
    let app_support = state.app_support_dir.clone();
    // Query helper OUTSIDE any SQLite mutex lock so slow drives never block UI IPC calls.
    let vols_val = state.helper.call("list_volumes", json!({})).await.ok();
    tokio::task::spawn_blocking(move || {
        if let Some(ref val) = vols_val {
            if let Ok(wconn) = open_library_db(&app_support) {
                apply_volumes_snapshot(&wconn, val);
            }
        }
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut vols = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT v.volume_id, v.display_name, v.fs_type, v.is_external, v.is_read_only,
                            v.last_mount_path, v.total_bytes, v.is_online, v.last_seen_at,
                            COALESCE((SELECT SUM(m.size_bytes) FROM media_items m WHERE m.volume_id = v.volume_id AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'), 0)
                     FROM volumes v
                     WHERE v.is_external = 1 OR EXISTS (SELECT 1 FROM watch_roots w WHERE w.volume_id = v.volume_id)
                     ORDER BY v.is_online DESC, v.is_external DESC, v.display_name ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let vid: String = r.get(0)?;
                    let fs: String = r.get(2)?;
                    let mp: Option<String> = r.get(5)?;
                    let online: i64 = r.get(7)?;
                    let free = if online != 0 {
                        if fs == "rclone" {
                            crate::commands_cloud::read_cloud_quota_free_conn(&conn, &vid)
                        } else {
                            mp.as_deref().and_then(free_bytes_for_path)
                        }
                    } else {
                        None
                    };
                    Ok(VolumeRecord {
                        volume_id: vid,
                        display_name: r.get(1)?,
                        fs_type: fs,
                        is_external: r.get::<_, i64>(3)? != 0,
                        is_read_only: r.get::<_, i64>(4)? != 0,
                        last_mount_path: mp,
                        total_bytes: r.get(6)?,
                        free_bytes: free,
                        indexed_media_bytes: Some(r.get(9)?),
                        is_online: online != 0,
                        last_seen_at: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                vols.push(r);
            }
        }

        let mut roots = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT w.root_id, w.volume_id, w.relative_root_path, w.label, w.auto_scan, w.last_scan_at,
                            COUNT(CASE WHEN m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' THEN 1 ELSE NULL END),
                            COUNT(CASE WHEN m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state = 'drive_offline' THEN 1 ELSE NULL END)
                     FROM watch_roots w LEFT JOIN media_items m ON m.root_id = w.root_id
                     GROUP BY w.root_id ORDER BY w.label ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(WatchRootRecord {
                        root_id: r.get(0)?,
                        volume_id: r.get(1)?,
                        relative_root_path: r.get(2)?,
                        label: r.get(3)?,
                        auto_scan: r.get::<_, i64>(4)? != 0,
                        last_scan_at: r.get(5)?,
                        media_count: r.get(6)?,
                        offline_count: r.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                roots.push(r);
            }
        }

        Ok(DrivesSnapshot {
            volumes: vols,
            watch_roots: roots,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn scan_root_internal(
    conn: &Connection,
    helper: &crate::helper::HelperClient,
    root_id: &str,
) -> Result<ScanSummary, String> {
    let t0 = std::time::Instant::now();
    let (volume_id, rel_root, mount_path): (String, String, Option<String>) = conn
        .query_row(
            "SELECT w.volume_id, w.relative_root_path, v.last_mount_path
             FROM watch_roots w JOIN volumes v ON v.volume_id = w.volume_id
             WHERE w.root_id = ?1",
            [root_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;

    let Some(mp) = mount_path else {
        return Err("Drive is offline".to_string());
    };
    let abs_root = if mp == "/" {
        PathBuf::from(format!("/{rel_root}"))
    } else if rel_root.is_empty() {
        PathBuf::from(&mp)
    } else {
        PathBuf::from(&mp).join(&rel_root)
    };
    if !abs_root.exists() {
        return Err(format!("Folder not found: {}", abs_root.display()));
    }

    // Blazing-fast parallel Rust filesystem walk
    let walked = fotosk_core::walk_watch_root(&abs_root.to_string_lossy(), &mp);
    let total_scanned = walked.len() as i64;

    // Load existing (relative_path -> media_id, size_bytes, fs_mtime_ns)
    let mut existing: HashMap<String, (String, i64, i64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT media_id, relative_path, size_bytes, fs_mtime_ns FROM media_items WHERE root_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([root_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        for (mid, rel, sz, mt) in rows.flatten() {
            existing.insert(rel, (mid, sz, mt));
        }
    }

    let _ = conn.execute_batch("BEGIN IMMEDIATE;");
    let mut stat_matched = 0i64;
    let mut seen_rels = HashSet::new();
    let mut to_index = Vec::new();
    for entry in walked {
        let rel = entry.rel_path.clone();
        seen_rels.insert(rel.clone());
        if let Some((mid, sz, mt)) = existing.get(&rel) {
            if *sz == entry.size_bytes as i64 && (*mt - entry.mtime_ns).abs() < 2_000_000_000 {
                stat_matched += 1;
                let fallback_ts = fotosk_core::parse_filename_timestamp(&entry.filename)
                    .map(|ts| (ts, "filename", 0.8f64))
                    .unwrap_or_else(|| {
                        let m_ms = entry.mtime_ns / 1_000_000;
                        let b_ms = entry.birthtime_ns / 1_000_000;
                        let fs = if b_ms > 0 && m_ms > 0 { b_ms.min(m_ms) } else if b_ms > 0 { b_ms } else { m_ms };
                        (fs, "fs_mtime", 0.6f64)
                    });
                let _ = conn.execute(
                    "UPDATE media_items
                     SET presence_state = 'online',
                         capture_ts_utc = COALESCE(capture_ts_utc, ?2),
                         date_source = CASE WHEN capture_ts_utc IS NULL THEN ?3 ELSE date_source END,
                         date_confidence = CASE WHEN capture_ts_utc IS NULL THEN ?4 ELSE date_confidence END
                     WHERE media_id = ?1 AND (presence_state != 'online' OR capture_ts_utc IS NULL)",
                    params![mid, fallback_ts.0, fallback_ts.1, fallback_ts.2],
                );
                continue;
            }
        }
        to_index.push((entry, rel));
    }

    // Blazing-fast parallel Rust metadata + EXIF + ISO-BMFF + partial XXH3 extraction across all cores
    let mut newly_indexed = 0i64;
    let now = Utc::now().timestamp_millis();
    if !to_index.is_empty() {
        let abs_list: Vec<String> = to_index.iter().map(|(e, _)| e.full_path.clone()).collect();
        let fast_metas = fotosk_core::extract_fast_metadata_batch(&abs_list);

        // Call Swift ImageIO/AVAsset ONLY for files that need OS codec fallback (HEIC, RAW, exotic videos)
        let fallback_paths: Vec<String> = fast_metas
            .iter()
            .filter(|m| m.needs_helper_fallback)
            .map(|m| m.path.clone())
            .collect();
        let mut helper_by_path: HashMap<String, Value> = HashMap::new();
        for batch_paths in fallback_paths.chunks(32) {
            if let Ok(Value::Array(arr)) = helper.block_on_call("extract_metadata", json!({ "paths": batch_paths })) {
                for item in arr {
                    if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                        helper_by_path.insert(p.to_string(), item);
                    }
                }
            }
        }

        for (idx, (entry, rel)) in to_index.iter().enumerate() {
            let fm = &fast_metas[idx];
            let hm = helper_by_path.get(&entry.full_path);

            let mtype = hm
                .and_then(|m| m.get("mediaType").and_then(|v| v.as_str()))
                .unwrap_or(&fm.media_type);
            let mime = hm
                .and_then(|m| m.get("sniffedMime").and_then(|v| v.as_str()))
                .unwrap_or(&fm.sniffed_mime);
            let h_w = hm.and_then(|m| m.get("width").and_then(|v| v.as_i64())).unwrap_or(0);
            let h_h = hm.and_then(|m| m.get("height").and_then(|v| v.as_i64())).unwrap_or(0);
            let width = (if fm.width > 0 { fm.width } else { h_w }).max(1);
            let height = (if fm.height > 0 { fm.height } else { h_h }).max(1);
            let orient = hm
                .and_then(|m| m.get("exifOrientation").and_then(|v| v.as_i64()))
                .unwrap_or(fm.exif_orientation);
            let duration_ms = fm
                .duration_ms
                .or_else(|| hm.and_then(|m| m.get("durationMs").and_then(|v| v.as_i64())));
            let ar = (width as f64) / (height as f64);
            let phash = if fm.partial_hash_xxh3.is_empty() {
                "0".to_string()
            } else {
                fm.partial_hash_xxh3.clone()
            };
            let gps_lat = fm
                .gps_lat
                .or_else(|| hm.and_then(|m| m.get("gpsLat").and_then(|v| v.as_f64())));
            let gps_lon = fm
                .gps_lon
                .or_else(|| hm.and_then(|m| m.get("gpsLon").and_then(|v| v.as_f64())));
            let geo_src = fm
                .geo_source
                .as_deref()
                .or_else(|| hm.and_then(|m| m.get("geoSource").and_then(|v| v.as_str())))
                .or_else(|| gps_lat.map(|_| "exif"));
            let s2 = match (gps_lat, gps_lon) {
                (Some(la), Some(lo)) => Some(fotosk_core::compute_s2_levels(la, lo)),
                _ => fm.s2.clone(),
            };
            let cam_make = fm
                .camera_make
                .as_deref()
                .or_else(|| hm.and_then(|m| m.get("cameraMake").and_then(|v| v.as_str())));
            let cam_model = fm
                .camera_model
                .as_deref()
                .or_else(|| hm.and_then(|m| m.get("cameraModel").and_then(|v| v.as_str())));
            let exif_json = fm
                .exif_json
                .as_deref()
                .or_else(|| hm.and_then(|m| m.get("exifJson").and_then(|v| v.as_str())));

            let helper_ts = hm
                .and_then(|m| m.get("rawDates"))
                .and_then(|rd| {
                    rd.get("dateTimeOriginal")
                        .or_else(|| rd.get("modifyDate"))
                        .and_then(|v| v.as_str())
                        .and_then(|s| fotosk_core::parse_exif_timestamp(s, rd.get("offsetTimeOriginal").and_then(|o| o.as_str())))
                });
            let (capture_ts, tz_off, date_src, date_conf) = if let Some((ts, tz)) = helper_ts {
                (Some(ts), tz, "exif".to_string(), 1.0)
            } else if let Some(ts) = fm.capture_ts_utc {
                (Some(ts), fm.tz_offset_sec, fm.date_source.clone(), fm.date_confidence)
            } else {
                let m_ms = entry.mtime_ns / 1_000_000;
                let b_ms = entry.birthtime_ns / 1_000_000;
                let fs = if b_ms > 0 && m_ms > 0 { b_ms.min(m_ms) } else if b_ms > 0 { b_ms } else { m_ms };
                (Some(fs), None, "fs_mtime".to_string(), 0.6)
            };

            let mid = uuid::Uuid::new_v4().to_string();
            let _ = conn.execute(
                "INSERT OR IGNORE INTO media_items (
                    media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime, media_type,
                    size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, width, height, aspect_ratio,
                    exif_orientation, duration_ms, capture_ts_utc, tz_offset_sec, date_source, date_confidence,
                    gps_lat, gps_lon, geo_source, s2_l4, s2_l8, s2_l12, s2_l15, camera_make, camera_model, exif_json,
                    is_screenshot, presence_state, indexed_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, 'online', ?33)",
                params![
                    &mid,
                    &volume_id,
                    root_id,
                    rel,
                    &entry.filename,
                    &entry.ext,
                    mime,
                    mtype,
                    entry.size_bytes as i64,
                    entry.mtime_ns,
                    entry.birthtime_ns,
                    phash,
                    width,
                    height,
                    ar,
                    orient,
                    duration_ms,
                    capture_ts,
                    tz_off,
                    date_src,
                    date_conf,
                    gps_lat,
                    gps_lon,
                    geo_src,
                    s2.as_ref().map(|s| s.s2_l4),
                    s2.as_ref().map(|s| s.s2_l8),
                    s2.as_ref().map(|s| s.s2_l12),
                    s2.as_ref().map(|s| s.s2_l15),
                    cam_make,
                    cam_model,
                    exif_json,
                    fm.is_screenshot as i64,
                    now
                ],
            );
            rebuild_fts_row(conn, &mid);
            newly_indexed += 1;
        }
    }

    let mut marked_missing = 0i64;
    let mut excluded_in_root: Vec<String> = Vec::new();
    for (rel, (mid, _, _)) in &existing {
        if !seen_rels.contains(rel) {
            if fotosk_core::is_excluded_rel_path(rel) {
                excluded_in_root.push(mid.clone());
            } else {
                marked_missing += conn
                    .execute("UPDATE media_items SET presence_state = 'missing' WHERE media_id = ?1", [mid])
                    .unwrap_or(0) as i64;
            }
        }
    }
    if !excluded_in_root.is_empty() {
        let _ = purge_media_ids_in_tx(conn, &excluded_in_root);
    }

    let _ = conn.execute("UPDATE watch_roots SET last_scan_at = ?1 WHERE root_id = ?2", params![now, root_id]);
    let _ = conn.execute_batch("COMMIT;");
    Ok(ScanSummary {
        root_id: root_id.to_string(),
        volume_id,
        total_scanned,
        stat_matched,
        moved_matched: 0,
        newly_indexed,
        marked_missing,
        elapsed_ms: t0.elapsed().as_millis() as i64,
    })
}

#[tauri::command]
pub fn drives_get_realtime_status(state: State<'_, AppState>) -> Result<RealtimeScanStatus, String> {
    Ok(state.realtime_status.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn drives_set_realtime_settings(
    state: State<'_, AppState>,
    opts: Value,
) -> Result<RealtimeScanStatus, String> {
    let mut guard = state.realtime_status.lock().map_err(|e| e.to_string())?;
    if let Some(v) = opts.get("autoScanConnected").and_then(|x| x.as_bool()) {
        guard.auto_scan_connected = v;
    }
    if let Some(v) = opts.get("autoIndexNewDrives").and_then(|x| x.as_bool()) {
        guard.auto_index_new_drives = v;
    }
    Ok(guard.clone())
}

#[tauri::command]
pub fn drives_stop_scan(app: AppHandle, state: State<'_, AppState>) -> Result<RealtimeScanStatus, String> {
    state.drives_scan_cancel.store(true, Ordering::Relaxed);
    let rt = {
        let mut g = state.realtime_status.lock().map_err(|e| e.to_string())?;
        g.scanning = false;
        g.active_label = None;
        g.queued_count = 0;
        g.clone()
    };
    let _ = app.emit("drives:scan-status", &rt);
    Ok(rt)
}

pub fn compute_smart_scan_pct(stage_index: usize, stage_total: usize, processed: i64, total: i64) -> i64 {
    let total_stages = stage_total.max(4);
    let base = (stage_index.saturating_sub(1) as f64 / total_stages as f64) * 100.0;
    let span = 100.0 / total_stages as f64;
    let frac = if total > 0 {
        (processed as f64 / total as f64).clamp(0.0, 1.0)
    } else {
        1.0
    };
    (base + frac * span).round().clamp(1.0, 99.0) as i64
}

pub fn notify_smart_scan_subprogress(
    app_bg: &AppHandle,
    stage: &str,
    stage_index: usize,
    stage_label: &str,
    processed: i64,
    total: i64,
) {
    let Some(app_s) = app_bg.try_state::<AppState>() else {
        return;
    };
    let emitted = {
        let Ok(mut g) = app_s.smart_scan_status.lock() else {
            return;
        };
        if !g.running {
            return;
        }
        let stage_total = g.stage_total.max(4);
        g.stage = stage.to_string();
        g.stage_index = stage_index;
        g.stage_label = stage_label.to_string();
        g.processed = processed;
        g.total = total;
        g.overall_pct = compute_smart_scan_pct(stage_index, stage_total, processed, total);
        g.clone()
    };
    let _ = app_bg.emit("smart-scan:progress", &emitted);
}

pub fn run_connected_drive_scan_sync(
    app_bg: &AppHandle,
    app_support: &Path,
    helper: &crate::helper::HelperClient,
    cancel: &AtomicBool,
    only_auto_scan: bool,
) -> bool {
    if let Some(app_s) = app_bg.try_state::<AppState>() {
        if let Ok(mut g) = app_s.realtime_status.lock() {
            if g.scanning {
                return false;
            }
            g.scanning = true;
            g.active_label = Some("Connected drives".to_string());
            g.last_error = None;
            let _ = app_bg.emit("drives:scan-status", &*g);
        }
    }

    let mut was_cancelled = false;
    if let Ok(conn) = open_library_db(app_support) {
        sync_volumes_from_helper(&conn, helper);
        let _ = helper.block_on_call("list_connected_devices", json!({}));
        let _ = app_bg.emit("drives:updated", ());

        let roots: Vec<(String, String)> = conn
            .prepare(
                "SELECT w.root_id, w.label
                 FROM watch_roots w JOIN volumes v ON v.volume_id = w.volume_id
                 WHERE v.is_online = 1 AND (?1 = 0 OR w.auto_scan != 0)
                 ORDER BY w.label ASC",
            )
            .ok()
            .and_then(|mut s| {
                s.query_map([if only_auto_scan { 1i64 } else { 0i64 }], |r| Ok((r.get(0)?, r.get(1)?)))
                    .ok()
                    .map(|it| it.filter_map(Result::ok).collect::<Vec<_>>())
            })
            .unwrap_or_default();
        let total_roots = roots.len();
        notify_smart_scan_subprogress(app_bg, "drives", 1, "Syncing Connected Drives", 0, total_roots as i64);

        for (idx, (rid, label)) in roots.into_iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                was_cancelled = true;
                break;
            }
            if let Some(app_s) = app_bg.try_state::<AppState>() {
                if let Ok(mut rt) = app_s.realtime_status.lock() {
                    rt.scanning = true;
                    rt.active_label = Some(label.clone());
                    rt.queued_count = total_roots.saturating_sub(idx + 1);
                    let _ = app_bg.emit("drives:scan-status", &*rt);
                }
            }
            if let Ok(sum) = scan_root_internal(&conn, helper, &rid) {
                if let Some(app_s) = app_bg.try_state::<AppState>() {
                    if let Ok(mut rt) = app_s.realtime_status.lock() {
                        rt.last_scan_summary = Some(sum);
                        rt.last_scanned_at = Some(Utc::now().timestamp_millis());
                    }
                }
            }
            notify_smart_scan_subprogress(
                app_bg,
                "drives",
                1,
                &format!("Synced {label}"),
                (idx + 1) as i64,
                total_roots as i64,
            );
        }
    }

    if let Some(app_s) = app_bg.try_state::<AppState>() {
        if let Ok(mut rt) = app_s.realtime_status.lock() {
            rt.scanning = false;
            rt.active_label = None;
            rt.queued_count = 0;
            let _ = app_bg.emit("drives:scan-status", &*rt);
        }
    }
    let _ = app_bg.emit("drives:updated", ());
    was_cancelled
}

pub fn schedule_realtime_drive_sync(app_bg: AppHandle, delay_ms: u64) {
    let Some(app_s) = app_bg.try_state::<AppState>() else {
        return;
    };
    let my_seq = app_s.auto_sync_seq.fetch_add(1, Ordering::Relaxed) + 1;
    std::thread::spawn(move || {
        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
        let Some(st) = app_bg.try_state::<AppState>() else {
            return;
        };
        if st.auto_sync_seq.load(Ordering::Relaxed) != my_seq {
            return;
        }
        let app_support = st.app_support_dir.clone();
        let helper = st.helper.clone();
        let cancel = st.drives_scan_cancel.clone();

        if let Ok(conn) = open_library_db(&app_support) {
            sync_volumes_from_helper(&conn, &helper);
            let _ = helper.block_on_call("list_connected_devices", json!({}));
            let _ = app_bg.emit("drives:updated", ());
        }

        let should_scan = {
            let rt_ok = st
                .realtime_status
                .lock()
                .map(|g| g.auto_scan_connected && !g.scanning)
                .unwrap_or(false);
            let smart_busy = st
                .smart_scan_status
                .lock()
                .map(|g| g.running)
                .unwrap_or(false);
            rt_ok && !smart_busy
        };
        if should_scan {
            cancel.store(false, Ordering::Relaxed);
            let _ = run_connected_drive_scan_sync(&app_bg, &app_support, &helper, &cancel, true);
        }
    });
}

#[tauri::command]
pub fn drives_scan_connected_now(app: AppHandle, state: State<'_, AppState>) -> Result<RealtimeScanStatus, String> {
    {
        let rt = state.realtime_status.lock().map_err(|e| e.to_string())?;
        if rt.scanning {
            return Ok(rt.clone());
        }
    }
    state.drives_scan_cancel.store(false, Ordering::Relaxed);
    let initial = {
        let mut g = state.realtime_status.lock().map_err(|e| e.to_string())?;
        g.scanning = false;
        g.last_error = None;
        g.clone()
    };

    let app_support = state.app_support_dir.clone();
    let helper = state.helper.clone();
    let cancel = state.drives_scan_cancel.clone();
    let app_bg = app.clone();

    std::thread::spawn(move || {
        let _ = run_connected_drive_scan_sync(&app_bg, &app_support, &helper, &cancel, false);
    });

    let mut out = initial;
    out.scanning = true;
    out.active_label = Some("Connected drives".to_string());
    Ok(out)
}

#[tauri::command]
pub fn drives_pick_folder() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn drives_add_watch_root(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<ScanSummary, String> {
    let resolved = state
        .helper
        .call("resolve_volume", json!({ "path": &folder_path }))
        .await?;
    let vid = resolved.get("volumeId").and_then(|v| v.as_str()).ok_or("Missing volumeId")?.to_string();
    let dname = resolved.get("displayName").and_then(|v| v.as_str()).unwrap_or("Volume").to_string();
    let fs_type = resolved.get("fsType").and_then(|v| v.as_str()).unwrap_or("apfs").to_string();
    let is_ext = resolved.get("isExternal").and_then(|v| v.as_bool()).unwrap_or(false) as i64;
    let is_ro = resolved.get("isReadOnly").and_then(|v| v.as_bool()).unwrap_or(false) as i64;
    let mp = resolved.get("mountPath").and_then(|v| v.as_str()).unwrap_or("/").to_string();
    let rel_root = resolved.get("relativeRootPath").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let label = Path::new(&folder_path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| dname.clone());
    let root_id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    let app_support = state.app_support_dir.clone();
    let helper = state.helper.clone();

    let summary = tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, is_online, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
             ON CONFLICT(volume_id) DO UPDATE SET last_mount_path = excluded.last_mount_path, is_online = 1, last_seen_at = excluded.last_seen_at",
            params![&vid, &dname, &fs_type, is_ext, is_ro, &mp, now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR IGNORE INTO watch_roots (root_id, volume_id, relative_root_path, label, auto_scan) VALUES (?1, ?2, ?3, ?4, 1)",
            params![&root_id, &vid, &rel_root, &label],
        )
        .map_err(|e| e.to_string())?;
        let actual_rid: String = conn
            .query_row(
                "SELECT root_id FROM watch_roots WHERE volume_id = ?1 AND relative_root_path = ?2",
                params![&vid, &rel_root],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        scan_root_internal(&conn, &helper, &actual_rid)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("drives:updated", ());
    Ok(summary)
}

#[tauri::command]
pub async fn drives_scan_root(app: AppHandle, state: State<'_, AppState>, root_id: String) -> Result<ScanSummary, String> {
    let app_support = state.app_support_dir.clone();
    let helper = state.helper.clone();
    let summary = tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        scan_root_internal(&conn, &helper, &root_id)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("drives:updated", ());
    Ok(summary)
}

#[tauri::command]
pub fn drives_remove_watch_root(app: AppHandle, state: State<'_, AppState>, root_id: String) -> Result<(), String> {
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM watch_roots WHERE root_id = ?1", [&root_id])
            .map_err(|e| e.to_string())?;
    }
    let _ = app.emit("drives:updated", ());
    Ok(())
}

#[tauri::command]
pub fn drives_open_path(target_path: String) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        let st = std::process::Command::new("open").arg(&target_path).status();
        return Ok(json!({ "ok": st.map(|s| s.success()).unwrap_or(false) }));
    }
    #[cfg(target_os = "windows")]
    {
        let st = std::process::Command::new("explorer.exe").arg(&target_path).spawn();
        return Ok(json!({ "ok": st.is_ok() }));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Ok(json!({ "ok": false, "error": "Unsupported platform" }))
}

#[tauri::command]
pub fn organize_pick_copy_items() -> Result<Option<Value>, String> {
    let Some(files) = rfd::FileDialog::new().pick_files() else {
        return Ok(None);
    };
    let mut total_bytes = 0u64;
    let paths: Vec<String> = files
        .into_iter()
        .map(|p| {
            total_bytes += p.metadata().map(|m| m.len()).unwrap_or(0);
            p.to_string_lossy().to_string()
        })
        .collect();
    Ok(Some(json!({
        "paths": paths,
        "totalBytes": total_bytes,
        "fileCount": paths.len()
    })))
}

#[tauri::command]
pub fn organize_measure_copy_items(paths: Vec<String>) -> Result<Value, String> {
    let mut total_bytes = 0u64;
    let mut expanded = Vec::new();
    for p in paths {
        let pb = PathBuf::from(&p);
        if pb.is_file() {
            total_bytes += pb.metadata().map(|m| m.len()).unwrap_or(0);
            expanded.push(p);
        } else if pb.is_dir() {
            for e in fotosk_core::walk_watch_root(&p, &p) {
                total_bytes += e.size_bytes;
                expanded.push(e.full_path);
            }
        }
    }
    Ok(json!({
        "paths": expanded,
        "totalBytes": total_bytes,
        "fileCount": expanded.len()
    }))
}

#[tauri::command]
pub fn organize_copy_items_to_drive(
    app: AppHandle,
    state: State<'_, AppState>,
    opts: Value,
) -> Result<Value, String> {
    let sources: Vec<String> = opts
        .get("sourcePaths")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let target_dir = opts.get("targetDir").and_then(|v| v.as_str()).unwrap_or("");
    let target_label = opts.get("targetLabel").and_then(|v| v.as_str()).unwrap_or("External Drive");
    let job_id = uuid::Uuid::new_v4().to_string();
    let total = sources.len();
    let mut copied = Vec::new();
    let mut failed = Vec::new();
    let mut bytes_done = 0u64;

    for (idx, src) in sources.iter().enumerate() {
        let src_p = Path::new(src);
        let fname = src_p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "item".to_string());
        let dst = Path::new(target_dir).join(&fname);
        match fotosk_core::copy_and_verify_sha256(src, &dst.to_string_lossy()) {
            Ok(res) => {
                bytes_done += res.bytes;
                copied.push(json!({
                    "filename": fname,
                    "srcPath": src,
                    "dstPath": dst.to_string_lossy(),
                    "bytes": res.bytes,
                    "sha256": res.sha256
                }));
            }
            Err(err) => {
                failed.push(json!({
                    "filename": fname,
                    "srcPath": src,
                    "dstPath": dst.to_string_lossy(),
                    "error": err
                }));
            }
        }
        let _ = app.emit(
            "organize:progress",
            json!({
                "jobId": job_id,
                "processed": idx + 1,
                "total": total,
                "copiedCount": copied.len(),
                "skippedCount": 0,
                "failedCount": failed.len(),
                "bytesDone": bytes_done,
                "bytesTotal": bytes_done,
                "currentFile": fname,
                "recentCopied": copied.iter().rev().take(5).cloned().collect::<Vec<_>>(),
                "failures": failed,
                "done": idx + 1 == total,
                "cancelled": false
            }),
        );
    }

    let manifest_dir = state.app_support_dir.join("organize-manifests");
    std::fs::create_dir_all(&manifest_dir).ok();
    let manifest_path = manifest_dir.join(format!("{job_id}.json"));
    let now = Utc::now().timestamp_millis();
    let record = json!({
        "jobId": job_id,
        "kind": "drive_arrange",
        "mode": "copy",
        "sourceLabel": target_label,
        "targetRoot": target_dir,
        "status": if failed.is_empty() { "completed" } else { "completed_with_errors" },
        "summary": {
            "totalScanned": total,
            "actionableCount": total,
            "actionableBytes": bytes_done,
            "skippedDuplicateCount": 0,
            "collisionRenamedCount": 0,
            "pairedGroupCount": 0,
            "byCategory": { "photo": copied.len(), "video": 0, "screenshot": 0, "document": 0, "download": 0 },
            "previewBuckets": []
        },
        "manifestPath": manifest_path.to_string_lossy(),
        "createdAt": now,
        "undoneAt": null,
        "copiedCount": copied.len(),
        "skippedCount": 0,
        "failedCount": failed.len(),
        "copiedFiles": copied,
        "failedFiles": failed
    });
    let _ = std::fs::write(&manifest_path, serde_json::to_string_pretty(&record).unwrap_or_default());
    Ok(record)
}

#[tauri::command]
pub async fn organize_list_devices(state: State<'_, AppState>) -> Result<Value, String> {
    let helper_devs = state
        .helper
        .call("list_connected_devices", json!({}))
        .await
        .ok()
        .and_then(|v| v.get("devices").cloned().or(Some(v)))
        .unwrap_or_else(|| json!([]));
    Ok(json!({
        "devices": helper_devs,
        "adbAvailable": false,
        "adbHint": null
    }))
}

#[tauri::command]
pub fn organize_plan_drive(state: State<'_, AppState>, opts: Value) -> Result<Value, String> {
    let src_dir = opts.get("sourceDir").and_then(|v| v.as_str()).unwrap_or("");
    let dst_dir = opts.get("targetRoot").and_then(|v| v.as_str()).unwrap_or("");
    let mode = opts.get("mode").and_then(|v| v.as_str()).unwrap_or("copy");
    let tpl = opts.get("template").and_then(|v| v.as_str()).unwrap_or("yyyy_mmm_yyyy");
    let walked = fotosk_core::walk_watch_root(src_dir, src_dir);
    let mut entries = Vec::new();
    let mut total_bytes = 0u64;

    for e in &walked {
        total_bytes += e.size_bytes;
        let ms = e.mtime_ns / 1_000_000;
        let dt = Utc.timestamp_millis_opt(ms).single().unwrap_or_else(Utc::now);
        let folder = dt.format("%Y/%b_%Y").to_string();
        let rel = format!("{folder}/{}", e.filename);
        let dst = Path::new(dst_dir).join(&rel).to_string_lossy().to_string();
        entries.push(json!({
            "srcPath": e.full_path,
            "filename": e.filename,
            "byteSize": e.size_bytes,
            "category": if e.media_type == "video" { "video" } else { "photo" },
            "resolvedIsoDate": dt.to_rfc3339(),
            "targetRelPath": rel,
            "dstPath": dst,
            "action": mode,
            "renamedFromCollision": false,
            "pairedWithSrcPath": null
        }));
    }

    let plan_id = uuid::Uuid::new_v4().to_string();
    let plan_dir = state.app_support_dir.join("organize-jobs");
    std::fs::create_dir_all(&plan_dir).ok();
    let full = json!({
        "planId": plan_id,
        "sourceDir": src_dir,
        "targetRoot": dst_dir,
        "mode": mode,
        "template": tpl,
        "sourceWritable": true,
        "targetWritable": true,
        "readOnlyReason": null,
        "entries": entries,
        "summary": {
            "totalScanned": walked.len(),
            "actionableCount": walked.len(),
            "actionableBytes": total_bytes,
            "skippedDuplicateCount": 0,
            "collisionRenamedCount": 0,
            "pairedGroupCount": 0,
            "byCategory": { "photo": walked.len(), "video": 0, "screenshot": 0, "document": 0, "download": 0 },
            "previewBuckets": []
        }
    });
    let _ = std::fs::write(plan_dir.join(format!("{plan_id}.json")), serde_json::to_string(&full).unwrap_or_default());
    Ok(full)
}

#[tauri::command]
pub fn organize_execute_drive(app: AppHandle, state: State<'_, AppState>, opts: Value) -> Result<Value, String> {
    let plan_id = opts.get("planId").and_then(|v| v.as_str()).unwrap_or("");
    let plan_path = state.app_support_dir.join("organize-jobs").join(format!("{plan_id}.json"));
    let raw = std::fs::read_to_string(plan_path).map_err(|e| e.to_string())?;
    let plan: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let entries = plan.get("entries").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let src_paths: Vec<String> = entries
        .iter()
        .filter_map(|e| e.get("srcPath").and_then(|v| v.as_str()).map(String::from))
        .collect();
    let target_root = plan.get("targetRoot").and_then(|v| v.as_str()).unwrap_or("");
    organize_copy_items_to_drive(
        app,
        state,
        json!({
            "sourcePaths": src_paths,
            "targetDir": target_root,
            "targetLabel": opts.get("sourceLabel").and_then(|v| v.as_str()).unwrap_or("Organized Drive")
        }),
    )
}

#[tauri::command]
pub async fn organize_plan_device_import(state: State<'_, AppState>, opts: Value) -> Result<Value, String> {
    let device_id = opts.get("deviceId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let target_root = opts.get("targetRoot").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let items = state
        .helper
        .call("scan_device_media", json!({ "deviceId": &device_id }))
        .await
        .ok()
        .and_then(|v| v.get("items").cloned().or(Some(v)))
        .unwrap_or_else(|| json!([]));
    let arr = items.as_array().cloned().unwrap_or_default();
    let plan_id = uuid::Uuid::new_v4().to_string();
    let plan_dir = state.app_support_dir.join("organize-jobs");
    std::fs::create_dir_all(&plan_dir).ok();
    let total_bytes: u64 = arr.iter().filter_map(|i| i.get("byteSize").and_then(|v| v.as_u64())).sum();
    let full = json!({
        "planId": plan_id,
        "sourceDir": device_id,
        "targetRoot": target_root,
        "mode": "copy",
        "template": opts.get("template").and_then(|v| v.as_str()).unwrap_or("yyyy_mmm_yyyy"),
        "sourceWritable": false,
        "targetWritable": true,
        "readOnlyReason": null,
        "entries": arr,
        "summary": {
            "totalScanned": arr.len(),
            "actionableCount": arr.len(),
            "actionableBytes": total_bytes,
            "skippedDuplicateCount": 0,
            "collisionRenamedCount": 0,
            "pairedGroupCount": 0,
            "byCategory": { "photo": arr.len(), "video": 0, "screenshot": 0, "document": 0, "download": 0 },
            "previewBuckets": []
        }
    });
    let _ = std::fs::write(plan_dir.join(format!("{plan_id}.json")), serde_json::to_string(&full).unwrap_or_default());
    Ok(full)
}

#[tauri::command]
pub async fn organize_execute_device_import(app: AppHandle, state: State<'_, AppState>, opts: Value) -> Result<Value, String> {
    let plan_id = opts.get("planId").and_then(|v| v.as_str()).unwrap_or("");
    let plan_path = state.app_support_dir.join("organize-jobs").join(format!("{plan_id}.json"));
    let raw = std::fs::read_to_string(plan_path).map_err(|e| e.to_string())?;
    let plan: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let device_id = plan.get("sourceDir").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let target_root = plan.get("targetRoot").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let entries = plan.get("entries").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let job_id = uuid::Uuid::new_v4().to_string();
    let total = entries.len();
    let mut copied = Vec::new();
    let mut failed = Vec::new();

    for (idx, item) in entries.iter().enumerate() {
        if state.organize_cancel.load(Ordering::Relaxed) {
            break;
        }
        let item_id = item.get("itemId").and_then(|v| v.as_str()).unwrap_or("");
        let fname = item.get("filename").and_then(|v| v.as_str()).unwrap_or("photo.jpg");
        match state.helper.call(
            "download_device_item",
            json!({
                "deviceId": &device_id,
                "itemId": item_id,
                "destDir": &target_root,
                "destFilename": fname
            }),
        ).await {
            Ok(res) => {
                copied.push(json!({
                    "filename": fname,
                    "srcPath": item_id,
                    "dstPath": res.get("savedPath").and_then(|v| v.as_str()).unwrap_or(""),
                    "bytes": res.get("bytesWritten").and_then(|v| v.as_u64()).unwrap_or(0),
                    "sha256": ""
                }));
            }
            Err(err) => {
                failed.push(json!({ "filename": fname, "srcPath": item_id, "error": err }));
            }
        }
        let _ = app.emit(
            "organize:progress",
            json!({
                "jobId": job_id,
                "processed": idx + 1,
                "total": total,
                "copiedCount": copied.len(),
                "skippedCount": 0,
                "failedCount": failed.len(),
                "bytesDone": 0,
                "bytesTotal": 0,
                "currentFile": fname,
                "recentCopied": copied.iter().rev().take(5).cloned().collect::<Vec<_>>(),
                "failures": failed,
                "done": idx + 1 == total,
                "cancelled": false
            }),
        );
    }

    Ok(json!({
        "jobId": job_id,
        "kind": "phone_import",
        "mode": "copy",
        "sourceLabel": opts.get("sourceLabel").and_then(|v| v.as_str()).unwrap_or("Connected Device"),
        "targetRoot": target_root,
        "status": if failed.is_empty() { "completed" } else { "completed_with_errors" },
        "summary": plan.get("summary").cloned().unwrap_or(json!({})),
        "manifestPath": "",
        "createdAt": Utc::now().timestamp_millis(),
        "undoneAt": null,
        "copiedCount": copied.len(),
        "skippedCount": 0,
        "failedCount": failed.len(),
        "copiedFiles": copied,
        "failedFiles": failed
    }))
}

#[tauri::command]
pub fn organize_cancel_job(state: State<'_, AppState>) -> Result<(), String> {
    state.organize_cancel.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn organize_list_jobs(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let dir = state.app_support_dir.join("organize-manifests");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for ent in rd.flatten() {
            if let Ok(raw) = std::fs::read_to_string(ent.path()) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    out.push(v);
                }
            }
        }
    }
    out.sort_by(|a, b| {
        b.get("createdAt")
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            .cmp(&a.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(0))
    });
    Ok(out)
}

#[tauri::command]
pub fn organize_undo_job(state: State<'_, AppState>, job_id: String) -> Result<Value, String> {
    let p = state.app_support_dir.join("organize-manifests").join(format!("{job_id}.json"));
    let raw = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    let mut job: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let mut restored = 0;
    if let Some(arr) = job.get("copiedFiles").and_then(|v| v.as_array()) {
        for f in arr {
            if let Some(dst) = f.get("dstPath").and_then(|v| v.as_str()) {
                if std::fs::remove_file(dst).is_ok() {
                    restored += 1;
                }
            }
        }
    }
    if let Some(obj) = job.as_object_mut() {
        obj.insert("status".to_string(), json!("undone"));
        obj.insert("undoneAt".to_string(), json!(Utc::now().timestamp_millis()));
    }
    let _ = std::fs::write(&p, serde_json::to_string_pretty(&job).unwrap_or_default());
    Ok(json!({ "restoredCount": restored, "skippedMismatch": 0 }))
}

#[tauri::command]
pub fn dupes_get_scan_status(state: State<'_, AppState>) -> Result<DedupeScanStatus, String> {
    Ok(state.dedupe_status.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn dupes_stop_scan(app: AppHandle, state: State<'_, AppState>) -> Result<DedupeScanStatus, String> {
    state.dedupe_cancel.store(true, Ordering::Relaxed);
    let stopped = {
        let mut g = state.dedupe_status.lock().map_err(|e| e.to_string())?;
        g.running = false;
        g.cancelled = true;
        g.stage = "stopped".to_string();
        g.clone()
    };
    let _ = app.emit("dupes:scan-progress", &stopped);
    Ok(stopped)
}

fn purge_media_ids_in_tx(conn: &Connection, excluded_ids: &[String]) -> Result<(), String> {
    for mid in excluded_ids {
        conn.execute("UPDATE media_items SET stack_id = NULL WHERE media_id = ?1", [mid])
            .map_err(|e| e.to_string())?;
    }
    for mid in excluded_ids {
        // Reassign stack top_pick_media_id before deleting mid, or unstack & drop if no valid member remains
        conn.execute(
            "UPDATE media_stacks
             SET top_pick_media_id = COALESCE(
                 (SELECT m.media_id FROM media_items m
                  WHERE m.stack_id = media_stacks.stack_id
                    AND m.media_id != ?1
                    AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
                  ORDER BY (m.presence_state = 'online') DESC, LOWER(m.filename) ASC, m.media_id ASC
                  LIMIT 1),
                 top_pick_media_id
             )
             WHERE top_pick_media_id = ?1",
            [mid],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET stack_id = NULL
             WHERE stack_id IN (SELECT stack_id FROM media_stacks WHERE top_pick_media_id = ?1)",
            [mid],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_stacks WHERE top_pick_media_id = ?1", [mid])
            .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM media_rtree WHERE rowid_ref IN (SELECT rowid FROM media_items WHERE media_id = ?1)",
            [mid],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_fts WHERE media_id = ?1", [mid])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_items WHERE media_id = ?1", [mid])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn prune_excluded_and_orphan_stacks_conn(conn: &Connection) -> Result<usize, String> {
    let excluded_ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT media_id, relative_path FROM media_items")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        rows.flatten()
            .filter_map(|(mid, rel)| {
                if fotosk_core::is_excluded_rel_path(&rel) {
                    Some(mid)
                } else {
                    None
                }
            })
            .collect()
    };

    let removed_items = excluded_ids.len();
    conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
    purge_media_ids_in_tx(conn, &excluded_ids)?;

    // Clear stack references for missing/trashed/archived/hidden-companion items
    conn.execute(
        "UPDATE media_items SET stack_id = NULL
         WHERE stack_id IS NOT NULL
           AND stack_id IN (SELECT stack_id FROM media_stacks WHERE stack_type IN ('exact_dup', 'near_dup'))
           AND (is_trashed != 0 OR is_archived != 0 OR is_hidden_companion != 0 OR presence_state = 'missing')",
        [],
    )
    .map_err(|e| e.to_string())?;

    // Single-pass stack orphan discovery (<30ms) instead of correlated O(N^2) subqueries
    let dead_stack_ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT s.stack_id
                 FROM media_stacks s
                 LEFT JOIN media_items m ON m.stack_id = s.stack_id
                 WHERE s.stack_type IN ('exact_dup', 'near_dup')
                 GROUP BY s.stack_id
                 HAVING SUM(CASE WHEN m.media_id IS NOT NULL
                                  AND m.is_trashed = 0 AND m.is_archived = 0
                                  AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
                                 THEN 1 ELSE 0 END) <= 1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };

    for sid in &dead_stack_ids {
        conn.execute("UPDATE media_items SET stack_id = NULL WHERE stack_id = ?1", [sid])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_stacks WHERE stack_id = ?1", [sid])
            .map_err(|e| e.to_string())?;
    }

    // Repair stale top_pick_media_id pointers if their referenced item was trashed/pruned
    let stale_pick_stacks: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT s.stack_id
                 FROM media_stacks s
                 LEFT JOIN media_items tp ON tp.media_id = s.top_pick_media_id
                 WHERE s.stack_type IN ('exact_dup', 'near_dup')
                   AND (tp.media_id IS NULL OR tp.stack_id != s.stack_id
                        OR tp.is_trashed != 0 OR tp.is_archived != 0
                        OR tp.is_hidden_companion != 0 OR tp.presence_state = 'missing')",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };

    for sid in &stale_pick_stacks {
        let replacement: Option<String> = conn
            .query_row(
                "SELECT m.media_id FROM media_items m
                 WHERE m.stack_id = ?1
                   AND m.is_trashed = 0 AND m.is_archived = 0
                   AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
                 ORDER BY (m.presence_state = 'online') DESC, LOWER(m.filename) ASC, m.media_id ASC
                 LIMIT 1",
                [sid],
                |r| r.get(0),
            )
            .ok();
        if let Some(rep) = replacement {
            conn.execute(
                "UPDATE media_stacks SET top_pick_media_id = ?1 WHERE stack_id = ?2",
                params![rep, sid],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
    Ok(removed_items)
}

pub fn run_dupes_scan_sync(
    app_bg: &AppHandle,
    app_support: &Path,
    cancel: &AtomicBool,
) -> DedupeScanStatus {
    let Ok(conn) = open_library_db(app_support) else {
        let err_st = DedupeScanStatus {
            running: false,
            stage: "error".to_string(),
            error: Some("Failed to open library.sqlite".to_string()),
            ..DedupeScanStatus::default()
        };
        if let Some(app_s) = app_bg.try_state::<AppState>() {
            if let Ok(mut g) = app_s.dedupe_status.lock() {
                *g = err_st.clone();
            }
        }
        let _ = app_bg.emit("dupes:scan-progress", &err_st);
        return err_st;
    };
    let _ = prune_excluded_and_orphan_stacks_conn(&conn);

    let items: Vec<(String, i64, String, String, bool, String)> = conn
        .prepare(
            "SELECT media_id, size_bytes, partial_hash_xxh3, relative_path,
                    (presence_state = 'online'), filename
             FROM media_items
             WHERE is_trashed = 0 AND is_archived = 0
               AND is_hidden_companion = 0 AND presence_state != 'missing'",
        )
        .ok()
            .and_then(|mut s| {
                s.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, bool>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect::<Vec<_>>())
            })
            .unwrap_or_default()
            .into_iter()
            .filter(|(_, _, _, rel, _, _)| !fotosk_core::is_excluded_rel_path(rel))
            .collect();

        let item_total = items.len() as i64;
        let mut groups: HashMap<(i64, String), Vec<(String, bool, String)>> = HashMap::new();
        let mut scanned = 0i64;
        let mut was_cancelled = false;
        for (mid, sz, ph, _rel, is_online, filename) in items {
            if cancel.load(Ordering::Relaxed) {
                was_cancelled = true;
                break;
            }
            groups.entry((sz, ph)).or_default().push((mid, is_online, filename));
            scanned += 1;
            if scanned % 500 == 0 {
                let st = DedupeScanStatus {
                    running: true,
                    stage: "grouping".to_string(),
                    processed: scanned / 2,
                    total: item_total.max(1),
                    exact_groups: 0,
                    near_groups: 0,
                    png_rejected_pairs: 0,
                    done: false,
                    cancelled: false,
                    error: None,
                };
                if let Some(app_s) = app_bg.try_state::<AppState>() {
                    if let Ok(mut g) = app_s.dedupe_status.lock() {
                        *g = st.clone();
                    }
                }
                let _ = app_bg.emit("dupes:scan-progress", &st);
            }
        }

        let mut exact_groups_mids: Vec<Vec<String>> = Vec::new();
        let mut stacked_ids: HashSet<String> = HashSet::new();
        if !was_cancelled {
            for ((_sz, _ph), mut mids) in groups {
                if cancel.load(Ordering::Relaxed) {
                    was_cancelled = true;
                    break;
                }
                if mids.len() > 1 {
                    mids.sort_by(|a, b| {
                        b.1.cmp(&a.1)
                            .then_with(|| a.2.to_lowercase().cmp(&b.2.to_lowercase()))
                            .then_with(|| a.0.cmp(&b.0))
                    });
                    let ids: Vec<String> = mids.into_iter().map(|(id, _, _)| id).collect();
                    for id in &ids {
                        stacked_ids.insert(id.clone());
                    }
                    exact_groups_mids.push(ids);
                }
            }
        }

        let mut near_groups_mids: Vec<Vec<String>> = Vec::new();
        let mut png_rejected = 0i64;

        // Perceptual near-duplicate & burst pass using multi-core Rust MIH pHash matching + PNG pixel guard
        if !was_cancelled {
            let phash_rows: Vec<(String, i64, String, String, Option<String>, bool, String)> = conn
                .prepare(
                    "SELECT m.media_id, m.phash_64, m.relative_path, m.extension, v.last_mount_path,
                            (m.presence_state = 'online'), m.filename
                     FROM media_items m LEFT JOIN volumes v ON v.volume_id = m.volume_id
                     WHERE m.is_trashed = 0 AND m.is_archived = 0
                       AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
                       AND m.phash_64 IS NOT NULL",
                )
                .ok()
                .and_then(|mut s| {
                    s.query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, Option<String>>(4)?,
                            r.get::<_, bool>(5)?,
                            r.get::<_, String>(6)?,
                        ))
                    })
                    .ok()
                    .map(|it| it.filter_map(Result::ok).collect::<Vec<_>>())
                })
                .unwrap_or_default()
                .into_iter()
                .filter(|(mid, _, rel, ..)| !stacked_ids.contains(mid) && !fotosk_core::is_excluded_rel_path(rel))
                .collect();

            let phash_items: Vec<fotosk_core::PhashItem> = phash_rows
                .iter()
                .map(|(mid, ph, ..)| fotosk_core::PhashItem {
                    id: mid.clone(),
                    hash: *ph as u64,
                })
                .collect();

            let meta_by_id: HashMap<&str, (&str, &str, Option<&str>, bool, &str)> = phash_rows
                .iter()
                .map(|(mid, _, rel, ext, mp, online, fname)| {
                    (mid.as_str(), (rel.as_str(), ext.as_str(), mp.as_deref(), *online, fname.as_str()))
                })
                .collect();

            let pairs = fotosk_core::find_phash_pairs(&phash_items, 5);
            let mut parent_uf: Vec<usize> = (0..phash_items.len()).collect();
            fn uf_find(p: &mut [usize], mut x: usize) -> usize {
                while p[x] != x {
                    p[x] = p[p[x]];
                    x = p[x];
                }
                x
            }
            for pair in pairs {
                if cancel.load(Ordering::Relaxed) {
                    was_cancelled = true;
                    break;
                }
                let a = &phash_items[pair.a_idx as usize];
                let b = &phash_items[pair.b_idx as usize];
                let ma = meta_by_id.get(a.id.as_str());
                let mb = meta_by_id.get(b.id.as_str());
                if let (Some((ra, ea, Some(mpa), _, _)), Some((rb, eb, Some(mpb), _, _))) = (ma, mb) {
                    if ea.eq_ignore_ascii_case(".png") || eb.eq_ignore_ascii_case(".png") {
                        let pa = if *mpa == "/" { PathBuf::from(format!("/{ra}")) } else { PathBuf::from(mpa).join(ra) };
                        let pb = if *mpb == "/" { PathBuf::from(format!("/{rb}")) } else { PathBuf::from(mpb).join(rb) };
                        if pa.exists() && pb.exists() && fotosk_core::pixels_differ_files(&pa.to_string_lossy(), &pb.to_string_lossy()) {
                            png_rejected += 1;
                            continue;
                        }
                    }
                }
                let rx = uf_find(&mut parent_uf, pair.a_idx as usize);
                let ry = uf_find(&mut parent_uf, pair.b_idx as usize);
                if rx != ry {
                    parent_uf[ry] = rx;
                }
            }

            if !was_cancelled {
                let mut components: HashMap<usize, Vec<(String, bool, String)>> = HashMap::new();
                for i in 0..phash_items.len() {
                    let r = uf_find(&mut parent_uf, i);
                    let mid = phash_items[i].id.clone();
                    let (online, fname) = meta_by_id
                        .get(mid.as_str())
                        .map(|m| (m.3, m.4.to_string()))
                        .unwrap_or((false, String::new()));
                    components.entry(r).or_default().push((mid, online, fname));
                }
                for (_root, mut mids) in components {
                    if mids.len() > 1 {
                        mids.sort_by(|a, b| {
                            b.1.cmp(&a.1)
                                .then_with(|| a.2.to_lowercase().cmp(&b.2.to_lowercase()))
                                .then_with(|| a.0.cmp(&b.0))
                        });
                        near_groups_mids.push(mids.into_iter().map(|(id, _, _)| id).collect());
                    }
                }
            }
        }

        let exact = exact_groups_mids.len() as i64;
        let near = near_groups_mids.len() as i64;

        // Replace prior duplicate stacks atomically ONLY after scan succeeds without cancellation
        if !was_cancelled {
            let now = Utc::now().timestamp_millis();
            if conn.execute_batch("BEGIN IMMEDIATE;").is_ok() {
                let _ = conn.execute(
                    "UPDATE media_items SET stack_id = NULL
                     WHERE stack_id IN (SELECT stack_id FROM media_stacks WHERE stack_type IN ('exact_dup', 'near_dup'))",
                    [],
                );
                let _ = conn.execute(
                    "DELETE FROM media_stacks WHERE stack_type IN ('exact_dup', 'near_dup')",
                    [],
                );
                for mids in exact_groups_mids {
                    let sid = uuid::Uuid::new_v4().to_string();
                    let top = mids[0].clone();
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?1, 'exact_dup', ?2, ?3)",
                        params![&sid, &top, now],
                    );
                    for mid in mids {
                        let _ = conn.execute("UPDATE media_items SET stack_id = ?1 WHERE media_id = ?2", params![&sid, mid]);
                    }
                }
                for mids in near_groups_mids {
                    let sid = uuid::Uuid::new_v4().to_string();
                    let top = mids[0].clone();
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?1, 'near_dup', ?2, ?3)",
                        params![&sid, &top, now],
                    );
                    for mid in mids {
                        let _ = conn.execute("UPDATE media_items SET stack_id = ?1 WHERE media_id = ?2", params![&sid, mid]);
                    }
                }
                let _ = conn.execute_batch("COMMIT;");
            }
        }

    let final_st = DedupeScanStatus {
        running: false,
        stage: if was_cancelled { "stopped".to_string() } else { "done".to_string() },
        processed: if was_cancelled { scanned } else { item_total },
        total: item_total,
        exact_groups: exact,
        near_groups: near,
        png_rejected_pairs: png_rejected,
        done: !was_cancelled,
        cancelled: was_cancelled,
        error: None,
    };
    if let Some(app_s) = app_bg.try_state::<AppState>() {
        if let Ok(mut g) = app_s.dedupe_status.lock() {
            *g = final_st.clone();
        }
    }
    let _ = app_bg.emit("dupes:scan-progress", &final_st);
    notify_smart_scan_subprogress(app_bg, "dupes", 4, "Finding Duplicates & Bursts", item_total, item_total);
    final_st
}

#[tauri::command]
pub async fn dupes_run_scan(app: AppHandle, state: State<'_, AppState>) -> Result<DedupeScanStatus, String> {
    {
        let cur = state.dedupe_status.lock().map_err(|e| e.to_string())?;
        if cur.running {
            return Ok(cur.clone());
        }
    }
    state.dedupe_cancel.store(false, Ordering::Relaxed);
    let app_support = state.app_support_dir.clone();
    let cancel = state.dedupe_cancel.clone();
    let app_bg = app.clone();

    let total: i64 = tokio::task::spawn_blocking({
        let dir = app_support.clone();
        move || {
            open_readonly_library_db(&dir)
                .ok()
                .and_then(|c| {
                    c.query_row(
                        "SELECT COUNT(*) FROM media_items
                         WHERE is_trashed = 0 AND is_archived = 0
                           AND is_hidden_companion = 0 AND presence_state != 'missing'",
                        [],
                        |r| r.get(0),
                    )
                    .ok()
                })
                .unwrap_or(0)
        }
    })
    .await
    .unwrap_or(0);

    let initial = DedupeScanStatus {
        running: true,
        stage: "hashing".to_string(),
        processed: 0,
        total,
        exact_groups: 0,
        near_groups: 0,
        png_rejected_pairs: 0,
        done: false,
        cancelled: false,
        error: None,
    };
    if let Ok(mut g) = state.dedupe_status.lock() {
        *g = initial.clone();
    }
    let _ = app.emit("dupes:scan-progress", &initial);

    std::thread::spawn(move || {
        let _ = run_dupes_scan_sync(&app_bg, &app_support, &cancel);
    });

    Ok(initial)
}

#[tauri::command]
pub fn smart_scan_get_status(state: State<'_, AppState>) -> Result<SmartScanStatus, String> {
    Ok(state.smart_scan_status.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn smart_scan_stop(app: AppHandle, state: State<'_, AppState>) -> Result<SmartScanStatus, String> {
    state.smart_scan_cancel.store(true, Ordering::Relaxed);
    state.drives_scan_cancel.store(true, Ordering::Relaxed);
    state.tier_a_cancel.store(true, Ordering::Relaxed);
    state.face_scan_cancel.store(true, Ordering::Relaxed);
    state.dedupe_cancel.store(true, Ordering::Relaxed);

    let stopped = {
        let mut g = state.smart_scan_status.lock().map_err(|e| e.to_string())?;
        g.running = false;
        g.cancelled = true;
        g.stage = "stopped".to_string();
        g.stage_label = "Smart Scan stopped".to_string();
        g.clone()
    };
    let _ = app.emit("smart-scan:progress", &stopped);
    Ok(stopped)
}

#[tauri::command]
pub async fn smart_scan_run(
    app: AppHandle,
    state: State<'_, AppState>,
    include_pets: Option<bool>,
) -> Result<SmartScanStatus, String> {
    {
        let cur = state.smart_scan_status.lock().map_err(|e| e.to_string())?;
        if cur.running {
            return Ok(cur.clone());
        }
    }

    state.smart_scan_cancel.store(false, Ordering::Relaxed);
    state.drives_scan_cancel.store(false, Ordering::Relaxed);
    state.tier_a_cancel.store(false, Ordering::Relaxed);
    state.face_scan_cancel.store(false, Ordering::Relaxed);
    state.dedupe_cancel.store(false, Ordering::Relaxed);

    let initial = SmartScanStatus {
        running: true,
        stage: "drives".to_string(),
        stage_index: 1,
        stage_total: 4,
        stage_label: "Syncing Connected Drives".to_string(),
        processed: 0,
        total: 0,
        overall_pct: 2,
        done: false,
        cancelled: false,
        last_error: None,
    };
    if let Ok(mut g) = state.smart_scan_status.lock() {
        *g = initial.clone();
    }
    let _ = app.emit("smart-scan:progress", &initial);

    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let helper = state.helper.clone();
    let smart_cancel = state.smart_scan_cancel.clone();
    let drives_cancel = state.drives_scan_cancel.clone();
    let tier_cancel = state.tier_a_cancel.clone();
    let face_cancel = state.face_scan_cancel.clone();
    let dupes_cancel = state.dedupe_cancel.clone();
    let pets = include_pets.unwrap_or(false);
    let app_bg = app.clone();

    std::thread::spawn(move || {
        // Stage 1/4: Sync & scan online connected watch roots
        let _ = run_connected_drive_scan_sync(&app_bg, &app_support, &helper, &drives_cancel, false);
        let mut was_cancelled = smart_cancel.load(Ordering::Relaxed);

        // Stage 2/4: On-device Scenes, OCR & MobileCLIP embeddings
        if !was_cancelled {
            let t_res = crate::commands_ai::run_tier_a_sync(
                &app_bg,
                &app_support,
                res_dir.as_deref(),
                &helper,
                &tier_cancel,
            );
            was_cancelled = was_cancelled || t_res.cancelled || smart_cancel.load(Ordering::Relaxed);
        }

        // Stage 3/4: On-device Faces & Pets detection + clustering
        if !was_cancelled {
            let _ = crate::commands_people::run_face_scan_sync(
                &app_bg,
                &app_support,
                res_dir.as_deref(),
                &helper,
                pets,
                &face_cancel,
            );
            was_cancelled = was_cancelled || face_cancel.load(Ordering::Relaxed) || smart_cancel.load(Ordering::Relaxed);
        }

        // Stage 4/4: Multi-core SHA-256 & pHash duplicate grouping
        if !was_cancelled {
            let d_res = run_dupes_scan_sync(&app_bg, &app_support, &dupes_cancel);
            was_cancelled = was_cancelled || d_res.cancelled || smart_cancel.load(Ordering::Relaxed);
        }

        let final_st = {
            if let Some(app_s) = app_bg.try_state::<AppState>() {
                if let Ok(mut g) = app_s.smart_scan_status.lock() {
                    g.running = false;
                    g.done = !was_cancelled;
                    g.cancelled = was_cancelled;
                    if was_cancelled {
                        g.stage = "stopped".to_string();
                        g.stage_label = "Smart Scan stopped".to_string();
                    } else {
                        g.stage = "done".to_string();
                        g.stage_index = 4;
                        g.stage_label = "All synced & scanned".to_string();
                        g.overall_pct = 100;
                    }
                    g.clone()
                } else {
                    SmartScanStatus::default()
                }
            } else {
                SmartScanStatus::default()
            }
        };
        let _ = app_bg.emit("smart-scan:progress", &final_st);
        let _ = app_bg.emit("drives:updated", ());
    });

    Ok(initial)
}

pub fn dupes_list_groups_conn(
    conn: &rusqlite::Connection,
    port: u16,
    tok: &str,
) -> Result<Vec<DuplicateGroupRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT s.stack_id, s.stack_type, COALESCE(s.top_pick_media_id, ''),
                    m.media_id, m.filename, m.size_bytes,
                    COALESCE(v.display_name, 'Local Drive'), m.relative_path, m.presence_state
             FROM media_stacks s
             JOIN media_items m ON m.stack_id = s.stack_id
             LEFT JOIN volumes v ON v.volume_id = m.volume_id
             WHERE s.stack_type IN ('exact_dup', 'near_dup')
               AND m.is_trashed = 0
               AND m.is_archived = 0
               AND m.is_hidden_companion = 0
               AND m.presence_state != 'missing'
             ORDER BY s.created_at DESC, s.stack_id ASC, (m.presence_state = 'online') DESC, LOWER(m.filename) ASC",
        )
        .map_err(|e| e.to_string())?;

    let mut grouped: Vec<DuplicateGroupRecord> = Vec::new();
    let mut idx_by_stack: HashMap<String, usize> = HashMap::new();
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for (sid, stype, top, mid, filename, size_bytes, volume_name, relative_path, presence_state) in rows.flatten() {
        if fotosk_core::is_excluded_rel_path(&relative_path) {
            continue;
        }
        let member = DuplicateMember {
            thumb_url: media_url(port, tok, &mid, "grid", false, None),
            media_id: mid,
            filename,
            size_bytes,
            volume_name,
            relative_path,
            is_offline: presence_state != "online",
        };
        if let Some(&idx) = idx_by_stack.get(&sid) {
            grouped[idx].members.push(member);
        } else {
            let idx = grouped.len();
            idx_by_stack.insert(sid.clone(), idx);
            grouped.push(DuplicateGroupRecord {
                stack_id: sid,
                stack_type: stype,
                top_pick_media_id: top,
                members: vec![member],
            });
        }
    }
    grouped.retain(|g| g.members.len() > 1);
    for g in &mut grouped {
        if !g.members.iter().any(|m| m.media_id == g.top_pick_media_id) {
            if let Some(first) = g.members.first() {
                g.top_pick_media_id = first.media_id.clone();
            }
        }
    }
    Ok(grouped)
}

#[tauri::command]
pub async fn dupes_list_groups(state: State<'_, AppState>) -> Result<Vec<DuplicateGroupRecord>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        dupes_list_groups_conn(&conn, port, &tok)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn dupes_set_top_pick_conn(conn: &rusqlite::Connection, stack_id: &str, media_id: &str) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM media_items WHERE media_id = ?1 AND stack_id = ?2 AND is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND presence_state != 'missing')",
            params![media_id, stack_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("Selected photo does not belong to this duplicate group".to_string());
    }
    let updated = conn
        .execute(
            "UPDATE media_stacks SET top_pick_media_id = ?1 WHERE stack_id = ?2",
            params![media_id, stack_id],
        )
        .map_err(|e| e.to_string())?;
    if updated == 0 {
        return Err("Duplicate group not found".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn dupes_set_top_pick(state: State<'_, AppState>, stack_id: String, media_id: String) -> Result<(), String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        dupes_set_top_pick_conn(&conn, &stack_id, &media_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn dupes_keep_pick_conn(conn: &rusqlite::Connection, stack_id: &str, keeper_id: &str) -> Result<i64, String> {
    let keeper_valid: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM media_items WHERE media_id = ?1 AND stack_id = ?2 AND is_trashed = 0)",
            params![keeper_id, stack_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !keeper_valid {
        return Err("Selected Top Pick is not part of this duplicate group".to_string());
    }
    conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
    let trashed = conn
        .execute(
            "UPDATE media_items SET is_trashed = 1, stack_id = NULL WHERE stack_id = ?1 AND media_id != ?2 AND is_trashed = 0",
            params![stack_id, keeper_id],
        )
        .map_err(|e| e.to_string())? as i64;
    conn.execute(
        "UPDATE media_items SET stack_id = NULL WHERE stack_id = ?1",
        params![stack_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM media_stacks WHERE stack_id = ?1", [stack_id])
        .map_err(|e| e.to_string())?;
    conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
    Ok(trashed)
}

#[tauri::command]
pub async fn dupes_keep_pick(state: State<'_, AppState>, stack_id: String, keeper_id: String) -> Result<i64, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        dupes_keep_pick_conn(&conn, &stack_id, &keeper_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn dupes_dismiss_group_conn(conn: &rusqlite::Connection, stack_id: &str) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE media_items SET stack_id = NULL WHERE stack_id = ?1",
        [stack_id],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM media_stacks WHERE stack_id = ?1", [stack_id])
        .map_err(|e| e.to_string())?;
    conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn dupes_dismiss_group(state: State<'_, AppState>, stack_id: String) -> Result<(), String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        dupes_dismiss_group_conn(&conn, &stack_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

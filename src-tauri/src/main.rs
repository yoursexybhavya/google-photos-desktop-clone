#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use fotosk_lib::{
    cache_manager, commands_ai, commands_cloud, commands_drives, commands_people, commands_places,
    commands_security, commands_studio, commands_timeline, db, helper, media_server,
};

use db::{
    default_app_support_dir, load_ai_settings, open_gazetteer_db, open_library_db,
    open_vectors_db, resolve_model_path, resolve_resource, AppState,
};
use helper::HelperClient;
use media_server::start_media_server;
use fotosk_lib::models::{
    DedupeScanStatus, FaceScanStatus, OfflineCacheStats, RealtimeScanStatus, SmartScanStatus,
    TierAProgress, UpdateStatus,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use tauri::menu::{MenuBuilder, SubmenuBuilder};
#[allow(unused_imports)]
use tauri::{Emitter, Manager};

fn resolve_resources_dir() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let mac_res = dir.join("../Resources");
            if mac_res.exists() {
                return Some(mac_res);
            }
            let win_res = dir.join("resources");
            if win_res.exists() {
                return Some(win_res);
            }
            if dir.join("assets").exists() || dir.join("gazetteer.sqlite").exists() {
                return Some(dir.to_path_buf());
            }
        }
    }
    None
}

fn main() {
    let boot_t0 = std::time::Instant::now();
    let app_support_dir = default_app_support_dir();
    let resources_dir = resolve_resources_dir();
    let smoke_mode = std::env::var("GPHOTOS_SMOKE_TEST").ok().as_deref() == Some("1");

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");

    let helper = HelperClient::new(resources_dir.clone());
    let (media_port, media_token) = rt
        .block_on(start_media_server(
            app_support_dir.clone(),
            resources_dir.clone(),
            helper.clone(),
        ))
        .expect("media server start");

    let db = open_library_db(&app_support_dir).expect("open library.sqlite");
    if !smoke_mode {
        let _ = commands_drives::prune_excluded_and_orphan_stacks_conn(&db);
    }
    let ai_settings = load_ai_settings(&db);
    let vectors_db = open_vectors_db(&app_support_dir, resources_dir.as_deref());
    let gazetteer_db = open_gazetteer_db(&app_support_dir, resources_dir.as_deref());

    if smoke_mode {
        let media_count: i64 = db
            .query_row("SELECT COUNT(*) FROM media_items WHERE is_trashed = 0 AND is_hidden_companion = 0 AND presence_state != 'missing'", [], |r| r.get(0))
            .unwrap_or(0);
        let online_vols: i64 = db
            .query_row("SELECT COUNT(*) FROM volumes WHERE is_external = 1 AND is_online = 1", [], |r| r.get(0))
            .unwrap_or(0);
        let xxh3 = fotosk_core::xxh3_128_hex_str(b"hello fotosk");
        let res = resources_dir.as_deref();
        let out = serde_json::json!({
            "smoke": "PASS",
            "runtime": "rust-tauri",
            "bootMs": boot_t0.elapsed().as_millis() as u64,
            "ping": { "pong": true, "xxh3Selfcheck": xxh3 },
            "status": {
                "platform": std::env::consts::OS,
                "appSupportDir": app_support_dir.to_string_lossy(),
                "mediaCount": media_count,
                "onlineVolumesCount": online_vols,
                "gazetteerReady": resolve_resource(&app_support_dir, res, "gazetteer.sqlite").exists(),
                "arcFaceReady": resolve_model_path(&app_support_dir, res, "w600k_r50").exists(),
                "mobileClipReady": resolve_model_path(&app_support_dir, res, "mobileclip_s2_vision").exists(),
                "rustCoreReady": true
            }
        });
        println!("{out}");
        return;
    }

    let state = AppState {
        app_support_dir: app_support_dir.clone(),
        resources_dir: resources_dir.clone(),
        media_port,
        media_token,
        db: Mutex::new(db),
        vectors_db: Mutex::new(vectors_db),
        gazetteer_db: Mutex::new(gazetteer_db),
        helper: helper.clone(),
        realtime_status: Mutex::new(RealtimeScanStatus {
            scanning: false,
            active_label: None,
            queued_count: 0,
            auto_scan_connected: true,
            auto_index_new_drives: false,
            last_scan_summary: None,
            last_scanned_at: None,
            last_error: None,
        }),
        drives_scan_cancel: Arc::new(AtomicBool::new(false)),
        face_scan_status: Mutex::new(FaceScanStatus {
            running: false,
            total_online_eligible: 0,
            scanned_online: 0,
            remaining_online: 0,
            unscanned_offline: 0,
            faces_total: 0,
            clusters_total: 0,
            processed_in_run: 0,
            faces_in_run: 0,
            last_error: None,
        }),
        face_scan_cancel: Arc::new(AtomicBool::new(false)),
        tier_a_status: Mutex::new(TierAProgress::default()),
        tier_a_cancel: Arc::new(AtomicBool::new(false)),
        ask_cancel: Arc::new(AtomicBool::new(false)),
        dedupe_status: Mutex::new(DedupeScanStatus::default()),
        dedupe_cancel: Arc::new(AtomicBool::new(false)),
        smart_scan_status: Mutex::new(SmartScanStatus::default()),
        smart_scan_cancel: Arc::new(AtomicBool::new(false)),
        auto_sync_seq: Arc::new(AtomicU64::new(0)),
        cache_warm_running: Arc::new(AtomicBool::new(false)),
        cache_warm_cancel: Arc::new(AtomicBool::new(false)),
        offline_cache_stats: Mutex::new(OfflineCacheStats {
            total_eligible: 0,
            cached_grid: 0,
            faces_cached: 0,
            ai_annotated: 0,
            warming: false,
            warm_processed: 0,
            warm_total: 0,
        }),
        organize_cancel: Arc::new(AtomicBool::new(false)),
        update_status: Mutex::new(UpdateStatus {
            current_version: "0.5.0".to_string(),
            state: "up_to_date".to_string(),
            latest_version: Some("0.5.0".to_string()),
            release_notes: None,
            download_url: None,
            error: None,
        }),
        ai_settings: Mutex::new(ai_settings),
        hidden_unlocked: Mutex::new(false),
    };

    let builder = tauri::Builder::default()
        .manage(state)
        .setup(move |app| {
            let handle = app.handle().clone();

            #[cfg(target_os = "macos")]
            {
                // Build native macOS menu bar with Cmd+\ Toggle Sidebar & Edit clipboard shortcuts
                let app_sub = SubmenuBuilder::new(app, "FOTOSK")
                    .about(None)
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;
                let edit_sub = SubmenuBuilder::new(app, "Edit")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;
                let view_sub = SubmenuBuilder::new(app, "View")
                    .text("toggle-sidebar", "Toggle Sidebar")
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_sub, &edit_sub, &view_sub])
                    .build()?;
                app.set_menu(menu)?;

                app.on_menu_event(|app_h, ev| {
                    if ev.id() == "toggle-sidebar" {
                        let _ = app_h.emit("app:toggle-sidebar", ());
                    }
                });
            }

            // Background helper warmup & real-time drive/device watcher (automatically syncs on startup & plug-in)
            let h_clone = helper.clone();
            let app_supp = app_support_dir.clone();
            let audit_mode = std::env::var("GPHOTOS_UI_AUDIT").ok().as_deref() == Some("1");
            let handle_ev = handle.clone();
            h_clone.set_event_callback(Arc::new(move |ev_name, _data| {
                if ev_name == "volume" || ev_name == "device" {
                    let _ = handle_ev.emit("drives:updated", ());
                    if !audit_mode {
                        commands_drives::schedule_realtime_drive_sync(handle_ev.clone(), 800);
                    }
                }
            }));
            std::thread::spawn(move || {
                let _ = cache_manager::enforce_cache_budgets(&app_supp);
                let _ = h_clone.block_on_call("watch_volumes", serde_json::json!({}));
                let _ = h_clone.block_on_call("watch_devices", serde_json::json!({}));
                if let Ok(conn) = open_library_db(&app_supp) {
                    commands_drives::sync_volumes_from_helper(&conn, &h_clone);
                }
                if !audit_mode {
                    commands_drives::schedule_realtime_drive_sync(handle, 1200);
                }
            });

            Ok(())
        })
        .on_window_event(|_window, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = _event {
                api.prevent_close();
                let _ = _window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands_ai::app_window_minimize,
            commands_ai::app_window_toggle_maximize,
            commands_ai::app_window_close,
            commands_ai::app_is_fullscreen,
            commands_ai::app_ping_helper,
            commands_ai::app_get_status,
            commands_ai::media_get_url,
            commands_ai::app_get_onboarding,
            commands_ai::app_set_onboarding,
            commands_ai::ai_search,
            commands_ai::ai_index_tier_a,
            commands_ai::ai_get_tier_a_status,
            commands_ai::ai_stop_tier_a,
            commands_ai::ai_stop_ask_photos,
            commands_ai::ai_probe_providers,
            commands_ai::ai_update_settings,
            commands_ai::ai_set_api_key,
            commands_ai::ai_delete_api_key,
            commands_ai::ai_estimate_cost,
            commands_ai::ai_run_tier_b,
            commands_ai::ai_run_tier_c,
            commands_ai::ai_get_explore_summary,
            commands_ai::ai_get_category_items,
            commands_ai::ai_ask_photos,
            commands_ai::ai_offline_status,
            commands_ai::ai_install_offline_model,
            commands_ai::app_get_update_status,
            commands_ai::app_check_updates,
            commands_ai::app_install_update,
            commands_ai::bugs_list,
            commands_ai::bugs_validate_email,
            commands_ai::bugs_request_otp,
            commands_ai::bugs_verify_otp,
            commands_ai::bugs_pick_attachments,
            commands_ai::bugs_submit,
            commands_ai::support_get_config,
            commands_ai::app_open_external_url,
            commands_ai::app_log_diag,
            commands_ai::app_get_ui_audit_mode,
            commands_ai::app_audit_capture,
            commands_ai::app_finish_ui_audit,
            commands_timeline::timeline_get_available_years,
            commands_timeline::timeline_get_buckets,
            commands_timeline::timeline_get_level_summaries,
            commands_timeline::timeline_get_range,
            commands_timeline::timeline_get_detail,
            commands_timeline::media_save_edit,
            commands_timeline::media_revert_edit,
            commands_timeline::media_update_metadata,
            commands_timeline::media_extract_location,
            commands_timeline::media_set_location,
            commands_timeline::media_clear_location,
            commands_timeline::media_copy_image,
            commands_timeline::media_download_item,
            commands_timeline::media_reveal_in_finder,
            commands_timeline::timeline_set_favorite,
            commands_timeline::timeline_set_archived,
            commands_timeline::timeline_set_trashed,
            commands_timeline::timeline_batch_shift_date,
            commands_timeline::media_quick_rotate,
            commands_timeline::albums_list,
            commands_timeline::albums_create,
            commands_timeline::albums_rename,
            commands_timeline::albums_delete,
            commands_timeline::albums_set_cover,
            commands_timeline::albums_set_sort,
            commands_timeline::albums_add_items,
            commands_timeline::albums_remove_items,
            commands_timeline::albums_get_items,
            commands_timeline::albums_get_overview,
            commands_timeline::albums_get_folder_items,
            commands_timeline::albums_save_folder_as_album,
            commands_timeline::collections_get_counts,
            commands_timeline::export_pick_destination,
            commands_timeline::export_album,
            commands_timeline::export_media,
            commands_places::places_get_map_config,
            commands_places::places_get_map_labels,
            commands_places::places_search_locations,
            commands_places::places_get_clusters,
            commands_places::places_get_viewport_items,
            commands_places::places_get_directory,
            commands_places::places_get_city_items,
            commands_places::places_run_estimated,
            commands_people::people_list_clusters,
            commands_people::people_get_merge_candidates,
            commands_people::people_recluster,
            commands_people::people_get_media,
            commands_people::people_get_faces,
            commands_people::people_rename,
            commands_people::people_merge,
            commands_people::people_merge_batch,
            commands_people::people_split_faces,
            commands_people::people_set_hide_mode,
            commands_people::people_scan_unprocessed,
            commands_people::people_get_scan_status,
            commands_people::people_start_scan,
            commands_people::people_stop_scan,
            commands_people::people_reset_scan,
            commands_people::drives_get_cache_stats,
            commands_people::drives_warm_offline_cache,
            commands_people::drives_stop_offline_cache,
            commands_drives::drives_list,
            commands_cloud::cloud_get_status,
            commands_cloud::cloud_install_engine,
            commands_cloud::cloud_connect_remote,
            commands_cloud::cloud_sync_remote,
            commands_cloud::cloud_set_remote_online,
            commands_cloud::cloud_remove_remote,
            commands_drives::drives_get_realtime_status,
            commands_drives::drives_set_realtime_settings,
            commands_drives::drives_scan_connected_now,
            commands_drives::drives_stop_scan,
            commands_drives::smart_scan_run,
            commands_drives::smart_scan_get_status,
            commands_drives::smart_scan_stop,
            commands_drives::drives_pick_folder,
            commands_drives::drives_add_watch_root,
            commands_drives::drives_scan_root,
            commands_drives::drives_remove_watch_root,
            commands_drives::drives_open_path,
            commands_drives::organize_pick_copy_items,
            commands_drives::organize_measure_copy_items,
            commands_drives::organize_copy_items_to_drive,
            commands_drives::organize_list_devices,
            commands_drives::organize_plan_drive,
            commands_drives::organize_execute_drive,
            commands_drives::organize_plan_device_import,
            commands_drives::organize_execute_device_import,
            commands_drives::organize_cancel_job,
            commands_drives::organize_list_jobs,
            commands_drives::organize_undo_job,
            commands_drives::dupes_run_scan,
            commands_drives::dupes_get_scan_status,
            commands_drives::dupes_stop_scan,
            commands_drives::dupes_list_groups,
            commands_drives::dupes_set_top_pick,
            commands_drives::dupes_keep_pick,
            commands_drives::dupes_dismiss_group,
            commands_security::security_hidden_status,
            commands_security::security_unlock_biometrics,
            commands_security::security_unlock_passcode,
            commands_security::security_set_passcode,
            commands_security::security_remove_passcode,
            commands_security::security_lock_hidden,
            commands_studio::studio_list_items,
            commands_studio::studio_pick_and_import,
            commands_studio::studio_add_library_items,
            commands_studio::studio_save_edit,
            commands_studio::studio_save_video_edit,
            commands_studio::studio_revert_edit,
            commands_studio::studio_remove_items,
            commands_studio::studio_capture_video_frame,
            commands_studio::studio_export_item,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("build tauri app");

    let _ = app_support_dir;
    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { has_visible_windows, .. } = _event {
            if !has_visible_windows {
                if let Some(w) = _app_handle.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        }
    });
}

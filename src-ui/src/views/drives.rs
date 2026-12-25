use leptos::prelude::*;
use serde::Deserialize;
use wasm_bindgen_futures::spawn_local;

use crate::icons::Icon;
use crate::models::{
    CloudInstallProgress, CloudStatusSnapshot, CloudSyncSummary, ConnectedDeviceRecord,
    DedupeScanStatus, DrivesSnapshot, DuplicateGroupRecord, OfflineCacheStats, OrganizeJobProgress,
    OrganizeJobRecord, OrganizePlanPreview, RealtimeScanStatus, ScanSummary, SmartScanStatus,
    VolumeRecord,
};
use crate::tauri::{
    format_bytes, format_comma_int, format_local_datetime, tauri_call, tauri_call_unit,
    tauri_invoke, tauri_invoke_unit, tauri_listen,
};

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DeviceDiscoverySnap {
    #[serde(default)]
    devices: Vec<ConnectedDeviceRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PickedCopyItems {
    paths: Vec<String>,
    total_bytes: i64,
    file_count: usize,
}

#[component]
fn DriveStorageBar(volume: VolumeRecord) -> impl IntoView {
    let total = volume.total_bytes.unwrap_or(0);
    let free = volume.free_bytes;
    let used = match (total > 0, free) {
        (true, Some(f)) => (total - f).max(0),
        _ => 0,
    };
    let media_b = used.min(volume.indexed_media_bytes.unwrap_or(0));
    let other_b = (used - media_b).max(0);
    let media_pct = if total > 0 { ((media_b as f64 / total as f64) * 100.0).min(100.0) } else { 0.0 };
    let other_pct = if total > 0 { ((other_b as f64 / total as f64) * 100.0).min(100.0 - media_pct) } else { 0.0 };

    view! {
        <div class="storage-bar-wrap" data-testid=format!("storage-bar-{}", volume.volume_id)>
            {(total > 0 && free.is_some()).then(|| view! {
                <div class="storage-bar-track" aria-hidden="true">
                    {(media_pct > 0.3).then(|| view! { <div class="storage-seg-media" style=format!("width:{media_pct:.2}%") /> })}
                    {(other_pct > 0.3).then(|| view! { <div class="storage-seg-other" style=format!("width:{other_pct:.2}%") /> })}
                </div>
            })}
            <div class="storage-bar-legend tnum">
                {free.map(|f| view! { <span><b>{format!("{} free", format_bytes(f))}</b>{if total > 0 { format!(" of {}", format_bytes(total)) } else { String::new() }}</span> })}
                {(used > 0).then(|| view! { <span>{format!("Used: {}", format_bytes(used))}</span> })}
                {(media_b > 0).then(|| view! { <span>{format!("Photos in App: {}", format_bytes(media_b))}</span> })}
            </div>
        </div>
    }
}

#[component]
fn OrganizeProgressBanner(progress: OrganizeJobProgress) -> impl IntoView {
    let pct = if progress.total > 0 { ((progress.processed * 100) / progress.total).clamp(0, 100) } else { 0 };
    view! {
        <div class="drive-card" data-testid="organize-progress-card" style="flex-direction:column;align-items:stretch;gap:10px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
                <div>
                    <div style="font-size:13px;font-weight:600">
                        {format!("Transferring {} / {} ({pct}%){}", format_comma_int(progress.processed), format_comma_int(progress.total), if progress.current_file.is_empty() { String::new() } else { format!(" — {}", progress.current_file) })}
                    </div>
                    <div class="muted tnum" style="font-size:12px">
                        {format!("{} / {} · {} copied · {} errors", format_bytes(progress.bytes_done), format_bytes(progress.bytes_total), format_comma_int(progress.copied_count), format_comma_int(progress.failed_count))}
                    </div>
                </div>
                <button type="button" class="btn btn-sm btn-danger" on:click=move |_| spawn_local(async { let _ = tauri_call_unit("organize_cancel_job").await; })>"Cancel"</button>
            </div>
            <div class="psc-bar"><div class="psc-fill is-active" style=format!("width:{pct}%") /></div>
        </div>
    }
}

#[component]
fn OrganizeReportCard(job: OrganizeJobRecord, #[prop(into)] on_close: Callback<()>) -> impl IntoView {
    let copied = job.copied_count.unwrap_or_else(|| job.copied_files.as_ref().map(|v| v.len() as i64).unwrap_or(0));
    let failed = job.failed_count.unwrap_or_else(|| job.failed_files.as_ref().map(|v| v.len() as i64).unwrap_or(0));
    let safe = job.status == "completed" && failed == 0;
    view! {
        <div class="offline-vault-card" data-testid="organize-verification-report">
            <div class="ovc-head">
                <div>
                    <div class="ovc-title">{format!("Transfer Verification Report · {}", job.source_label)}</div>
                    <div class="ovc-sub">{format!("Target: {}", job.target_root)}</div>
                </div>
                <button type="button" class="btn btn-sm" on:click=move |_| on_close.run(())>"Dismiss"</button>
            </div>
            <div class=if safe { "note good" } else { "note error" } data-testid="organize-safety-banner" style="margin-top:10px">
                {if safe {
                    format!("100% Verified Copy ({} copied, 0 errors): Safe to clean originals from source.", format_comma_int(copied))
                } else {
                    format!("Do Not Clean Source Yet ({failed} failed, {copied} copied, {})", job.status)
                }}
            </div>
        </div>
    }
}

#[component]
pub fn OnlineCloudPanel(#[prop(into)] on_mutated: Callback<()>) -> impl IntoView {
    let status = RwSignal::new(CloudStatusSnapshot::default());
    let loading = RwSignal::new(true);
    let busy = RwSignal::new(None::<String>);
    let install_prog = RwSignal::new(None::<CloudInstallProgress>);
    let notice = RwSignal::new(None::<(String, bool)>);

    let sel_provider = RwSignal::new("drive".to_string());
    let remote_name = RwSignal::new("personal-gdrive".to_string());
    let display_label = RwSignal::new("Personal Google Drive".to_string());
    let subpath = RwSignal::new(String::new());
    let endpoint = RwSignal::new(String::new());
    let bucket = RwSignal::new(String::new());
    let username = RwSignal::new(String::new());
    let secret = RwSignal::new(String::new());

    let reload = move || {
        spawn_local(async move {
            match tauri_call::<CloudStatusSnapshot>("cloud_get_status").await {
                Ok(s) => status.set(s),
                Err(e) => notice.set(Some((e, true))),
            }
            loading.set(false);
        });
    };
    reload();

    let l_upd = StoredValue::new_local(tauri_listen::<serde_json::Value>("drives:updated", move |_| reload()));
    let l_prog = StoredValue::new_local(tauri_listen::<CloudInstallProgress>("cloud:install-progress", move |p| {
        let done = p.stage == "ready";
        install_prog.set(if done { None } else { Some(p) });
    }));
    on_cleanup(move || {
        l_upd.update_value(|v| *v = None);
        l_prog.update_value(|v| *v = None);
    });

    let active_provider = Signal::derive(move || {
        let pid = sel_provider.get();
        status.get().providers.into_iter().find(|p| p.id == pid)
    });

    view! {
        <div class="cloud-settings-wrap" data-testid="cloud-settings-panel">
            {move || notice.get().map(|(msg, is_err)| view! {
                <div class=if is_err { "note error" } else { "note good" }>{msg}</div>
            })}

            {move || {
                let s = status.get();
                let prog = install_prog.get();
                let installing = busy.get().as_deref() == Some("__install__");
                view! {
                    <div class="offline-vault-card" data-testid="cloud-engine-card">
                        <div class="ovc-head">
                            <div>
                                <div class="ovc-title">
                                    <span>"Multi-Cloud Sync Engine (rclone) "</span>
                                    <span class=if s.engine_installed { "status-line online" } else { "status-line offline" }>
                                        {if s.engine_installed { "Ready" } else { "Not Installed" }}
                                    </span>
                                </div>
                                <div class="ovc-sub">
                                    {if let Some(ref ver) = s.engine_version {
                                        format!("{ver} · Isolated config: {}", s.config_path)
                                    } else {
                                        "Zero bloat on idle: FOTOSK installs rclone only when you connect cloud storage.".to_string()
                                    }}
                                </div>
                            </div>
                            {if !s.engine_installed {
                                view! {
                                    <button
                                        type="button"
                                        data-testid="cloud-install-engine-btn"
                                        class="btn btn-sm btn-primary"
                                        disabled=installing
                                        on:click=move |_| {
                                            busy.set(Some("__install__".to_string()));
                                            notice.set(None);
                                            spawn_local(async move {
                                                match tauri_call::<CloudStatusSnapshot>("cloud_install_engine").await {
                                                    Ok(ns) => {
                                                        status.set(ns);
                                                        notice.set(Some(("Cloud engine installed cleanly".to_string(), false)));
                                                    }
                                                    Err(e) => notice.set(Some((e, true))),
                                                }
                                                busy.set(None);
                                            });
                                        }
                                    >
                                        {if installing { "Installing…" } else { "Install Cloud Engine" }}
                                    </button>
                                }.into_any()
                            } else {
                                view! {
                                    <button type="button" class="btn btn-sm" on:click=move |_| reload()>
                                        <Icon name="refresh" size=13 />"Refresh"
                                    </button>
                                }.into_any()
                            }}
                        </div>
                        {prog.map(|p| view! {
                            <div style="margin-top:8px">
                                <div class="ovc-sub">{format!("{} ({}%)", p.message, p.percent)}</div>
                                <div class="psc-bar"><div class="psc-fill is-active" style=format!("width:{}%", p.percent) /></div>
                            </div>
                        })}
                    </div>
                }
            }}

            <section style="display:flex;flex-direction:column;gap:8px" data-testid="cloud-remotes-list">
                <h2 class="section-title" style="margin-bottom:2px">
                    {move || format!("Connected Cloud Drives ({})", status.get().remotes.len())}
                </h2>
                {move || {
                    let remotes = status.get().remotes;
                    if loading.get() {
                        view! { <div class="empty-state">"Checking configured cloud drives…"</div> }.into_any()
                    } else if remotes.is_empty() {
                        view! {
                            <div class="empty-state">
                                "No cloud drives connected yet. Add Google Drive, OneDrive, Dropbox, S3/R2, Nextcloud, or MEGA below — multiple simultaneous accounts are supported."
                            </div>
                        }.into_any()
                    } else {
                        view! {
                            <>
                                {remotes.into_iter().map(|rem| {
                                    let r_sync = rem.remote_name.clone();
                                    let r_toggle = rem.remote_name.clone();
                                    let r_rem = rem.remote_name.clone();
                                    let r_busy_id = rem.remote_name.clone();
                                    let online = rem.is_online;
                                    let used_b = rem.total_bytes.and_then(|t| rem.free_bytes.map(|f| (t - f).max(0)));
                                    view! {
                                        <div class="drive-card" data-testid=format!("cloud-remote-{}", rem.remote_name)>
                                            <div class="dc-main" style="flex:1">
                                                <div class="dc-title">
                                                    <span class="drive-ic"><Icon name="cloud" size=16 /></span>
                                                    <b>{rem.display_label}</b>
                                                    <span class="status-line external">{rem.backend_type.to_uppercase()}</span>
                                                    <span class=if online { "status-line online" } else { "status-line offline" }>
                                                        {if online { "Connected" } else { "Paused" }}
                                                    </span>
                                                </div>
                                                <div class="cloud-meta-row tnum">
                                                    <span>{format!("rclone://{}", rem.remote_name)}</span>
                                                    {(!rem.subpath.is_empty()).then(|| view! { <span>{format!("Folder: /{}", rem.subpath)}</span> })}
                                                    <span>{format!("{} indexed items", format_comma_int(rem.media_count))}</span>
                                                    {rem.last_sync_at.map(|ts| view! { <span>{format!("Synced {}", format_local_datetime(Some(ts)))}</span> })}
                                                </div>
                                                {rem.free_bytes.map(|free_b| view! {
                                                    <div class="cloud-meta-row tnum">
                                                        <span><b>{format!("{} free", format_bytes(free_b))}</b></span>
                                                        {rem.total_bytes.map(|tot| view! { <span>{format!("of {}", format_bytes(tot))}</span> })}
                                                        {used_b.map(|u| view! { <span>{format!("Used: {}", format_bytes(u))}</span> })}
                                                    </div>
                                                })}
                                            </div>
                                            <div class="dc-actions">
                                                <button
                                                    type="button"
                                                    class="btn btn-sm"
                                                    disabled=move || !online || busy.get().as_deref() == Some(r_busy_id.as_str())
                                                    on:click=move |_| {
                                                        let name = r_sync.clone();
                                                        busy.set(Some(name.clone()));
                                                        spawn_local(async move {
                                                            match tauri_invoke::<_, CloudSyncSummary>(
                                                                "cloud_sync_remote",
                                                                &serde_json::json!({ "remoteName": name, "subpath": serde_json::Value::Null }),
                                                            ).await {
                                                                Ok(sm) => {
                                                                    notice.set(Some((format!("Synced {}: {} scanned, {} new", sm.remote_name, format_comma_int(sm.total_scanned), format_comma_int(sm.newly_indexed)), false)));
                                                                    reload();
                                                                    on_mutated.run(());
                                                                }
                                                                Err(e) => notice.set(Some((e, true))),
                                                            }
                                                            busy.set(None);
                                                        });
                                                    }
                                                >
                                                    <Icon name="refresh" size=13 />"Sync Now"
                                                </button>
                                                <button
                                                    type="button"
                                                    class="btn btn-sm"
                                                    on:click=move |_| {
                                                        let name = r_toggle.clone();
                                                        spawn_local(async move {
                                                            if let Err(e) = tauri_invoke_unit(
                                                                "cloud_set_remote_online",
                                                                &serde_json::json!({ "remoteName": name, "online": !online }),
                                                            ).await {
                                                                notice.set(Some((e, true)));
                                                            } else {
                                                                reload();
                                                                on_mutated.run(());
                                                            }
                                                        });
                                                    }
                                                >
                                                    {if online { "Pause" } else { "Resume" }}
                                                </button>
                                                <button
                                                    type="button"
                                                    class="btn btn-sm btn-danger"
                                                    on:click=move |_| {
                                                        let name = r_rem.clone();
                                                        spawn_local(async move {
                                                            if let Err(e) = tauri_invoke_unit(
                                                                "cloud_remove_remote",
                                                                &serde_json::json!({ "remoteName": name, "removeIndexed": true }),
                                                            ).await {
                                                                notice.set(Some((e, true)));
                                                            } else {
                                                                reload();
                                                                on_mutated.run(());
                                                            }
                                                        });
                                                    }
                                                >"Remove"</button>
                                            </div>
                                        </div>
                                    }
                                }).collect_view()}
                            </>
                        }.into_any()
                    }
                }}
            </section>

            <div class="drive-card cloud-connect-card" data-testid="cloud-connect-card" style="flex-direction:column;align-items:stretch;gap:12px">
                <div class="ovc-head">
                    <div>
                        <div class="ovc-title">"+ Connect Online Drive"</div>
                        <div class="ovc-sub">"Choose any cloud provider and connect multiple accounts simultaneously."</div>
                    </div>
                </div>

                <div class="cloud-provider-grid">
                    {move || status.get().providers.into_iter().map(|prov| {
                        let pid = prov.id.clone();
                        let pid_chk = prov.id.clone();
                        let plbl = prov.label.clone();
                        let pslug = format!("{}-photos", prov.id.replace(' ', "-"));
                        view! {
                            <button
                                type="button"
                                data-testid=format!("cloud-provider-{}", prov.id.replace(' ', "-"))
                                class=move || if sel_provider.get() == pid_chk { "cloud-provider-pill is-active" } else { "cloud-provider-pill" }
                                on:click=move |_| {
                                    sel_provider.set(pid.clone());
                                    display_label.set(plbl.clone());
                                    remote_name.set(pslug.clone());
                                    notice.set(None);
                                }
                            >
                                <span class="cpp-name">{prov.label}</span>
                                <span class="cpp-kind">{if prov.auth_kind == "oauth" { "Browser Sign-In" } else { "Key / Password" }}</span>
                            </button>
                        }
                    }).collect_view()}
                </div>

                {move || active_provider.get().map(|prov| view! {
                    <div class="cloud-form-grid">
                        <div class="cloud-field">
                            <label>"Account Nickname"</label>
                            <input
                                type="text"
                                class="input"
                                data-testid="cloud-display-label-input"
                                placeholder="e.g. Work Google Drive"
                                prop:value=move || display_label.get()
                                on:input=move |ev| display_label.set(event_target_value(&ev))
                            />
                        </div>
                        <div class="cloud-field">
                            <label>"Remote ID (unique)"</label>
                            <input
                                type="text"
                                class="input"
                                data-testid="cloud-remote-name-input"
                                placeholder="e.g. work-gdrive"
                                prop:value=move || remote_name.get()
                                on:input=move |ev| remote_name.set(event_target_value(&ev))
                            />
                        </div>
                        <div class="cloud-field">
                            <label>"Folder / Subpath (optional)"</label>
                            <input
                                type="text"
                                class="input"
                                placeholder="e.g. Photos/Camera Roll (blank = full drive)"
                                prop:value=move || subpath.get()
                                on:input=move |ev| subpath.set(event_target_value(&ev))
                            />
                        </div>
                        {prov.needs_endpoint.then(|| view! {
                            <div class="cloud-field">
                                <label>{if prov.id == "webdav" { "Server / WebDAV URL" } else { "Endpoint URL" }}</label>
                                <input
                                    type="text"
                                    class="input"
                                    placeholder=if prov.id == "webdav" { "https://cloud.example.com/remote.php/dav/files/user/" } else { "https://s3.us-east-1.amazonaws.com" }
                                    prop:value=move || endpoint.get()
                                    on:input=move |ev| endpoint.set(event_target_value(&ev))
                                />
                            </div>
                        })}
                        {prov.needs_bucket.then(|| view! {
                            <div class="cloud-field">
                                <label>"Bucket Name"</label>
                                <input
                                    type="text"
                                    class="input"
                                    placeholder="my-photo-bucket"
                                    prop:value=move || bucket.get()
                                    on:input=move |ev| bucket.set(event_target_value(&ev))
                                />
                            </div>
                        })}
                        {(prov.auth_kind == "credentials").then(|| view! {
                            <>
                                <div class="cloud-field">
                                    <label>{if prov.id == "s3" { "Access Key ID" } else { "Username / Email" }}</label>
                                    <input
                                        type="text"
                                        class="input"
                                        prop:value=move || username.get()
                                        on:input=move |ev| username.set(event_target_value(&ev))
                                    />
                                </div>
                                <div class="cloud-field">
                                    <label>{if prov.id == "s3" { "Secret Access Key" } else { "Password / App Password" }}</label>
                                    <input
                                        type="password"
                                        class="input"
                                        prop:value=move || secret.get()
                                        on:input=move |ev| secret.set(event_target_value(&ev))
                                    />
                                </div>
                            </>
                        })}
                    </div>
                    <div class="ovc-sub" style="margin-top:2px">{prov.summary}</div>
                })}

                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                    <span class="muted" style="font-size:11.5px">"Read-only indexing · Previews cached locally & capped automatically."</span>
                    <button
                        type="button"
                        data-testid="cloud-connect-submit-btn"
                        class="btn btn-primary btn-sm"
                        disabled=move || !status.get().engine_installed || busy.get().is_some()
                        on:click=move |_| {
                            let req = serde_json::json!({
                                "req": {
                                    "provider": sel_provider.get_untracked(),
                                    "remoteName": remote_name.get_untracked(),
                                    "displayLabel": display_label.get_untracked(),
                                    "subpath": subpath.get_untracked(),
                                    "endpoint": endpoint.get_untracked(),
                                    "bucket": bucket.get_untracked(),
                                    "username": username.get_untracked(),
                                    "secret": secret.get_untracked(),
                                }
                            });
                            busy.set(Some("__connect__".to_string()));
                            notice.set(None);
                            spawn_local(async move {
                                match tauri_invoke::<_, CloudSyncSummary>("cloud_connect_remote", &req).await {
                                    Ok(sm) => {
                                        notice.set(Some((format!("Connected {} · {} items indexed!", sm.remote_name, format_comma_int(sm.newly_indexed)), false)));
                                        secret.set(String::new());
                                        reload();
                                        on_mutated.run(());
                                    }
                                    Err(e) => notice.set(Some((e, true))),
                                }
                                busy.set(None);
                            });
                        }
                    >
                        {move || if busy.get().as_deref() == Some("__connect__") { "Connecting & Syncing…" } else if !status.get().engine_installed { "Install Cloud Engine First" } else { "+ Connect Cloud Account" }}
                    </button>
                </div>
            </div>
        </div>
    }
}

#[component]
pub fn DrivesView(#[prop(into)] on_mutated: Callback<()>) -> impl IntoView {
    let sub_tab = use_context::<RwSignal<&'static str>>().unwrap_or_else(|| RwSignal::new("library"));
    let snap = RwSignal::new(DrivesSnapshot::default());
    let devices = RwSignal::new(Vec::<ConnectedDeviceRecord>::new());
    let rt_status = RwSignal::new(None::<RealtimeScanStatus>);
    let cache_stats = RwSignal::new(None::<OfflineCacheStats>);
    let jobs = RwSignal::new(Vec::<OrganizeJobRecord>::new());
    let copy_progress = RwSignal::new(None::<OrganizeJobProgress>);
    let last_report = RwSignal::new(None::<OrganizeJobRecord>);
    let last_summary = RwSignal::new(None::<ScanSummary>);
    let error = RwSignal::new(None::<String>);
    let busy_id = RwSignal::new(None::<String>);

    // Phone import / Drive organizer signals
    let selected_dev = RwSignal::new(String::new());
    let custom_folder = RwSignal::new(String::new());
    let org_source = RwSignal::new(String::new());
    let target_root = RwSignal::new(String::new());
    let org_mode = RwSignal::new("copy".to_string());
    let org_plan = RwSignal::new(None::<OrganizePlanPreview>);

    let reload = move || {
        spawn_local(async move {
            if let Ok(s) = tauri_call::<DrivesSnapshot>("drives_list").await {
                if target_root.get_untracked().is_empty() {
                    if let Some(first) = s.volumes.iter().find(|v| v.is_online && v.is_external && !v.is_read_only).and_then(|v| v.last_mount_path.clone()) {
                        target_root.set(first);
                    }
                }
                snap.set(s);
            }
            if let Ok(d) = tauri_call::<DeviceDiscoverySnap>("organize_list_devices").await {
                if selected_dev.get_untracked().is_empty() {
                    if let Some(first) = d.devices.first() {
                        selected_dev.set(first.device_id.clone());
                    }
                }
                devices.set(d.devices);
            }
            if let Ok(rt) = tauri_call::<RealtimeScanStatus>("drives_get_realtime_status").await {
                rt_status.set(Some(rt));
            }
            if let Ok(cs) = tauri_invoke::<_, OfflineCacheStats>("drives_get_cache_stats", &serde_json::json!({ "rootId": serde_json::Value::Null })).await {
                cache_stats.set(Some(cs));
            }
            if let Ok(jl) = tauri_call::<Vec<OrganizeJobRecord>>("organize_list_jobs").await {
                jobs.set(jl);
            }
        });
    };

    Effect::new(move |_| reload());

    let l_upd = StoredValue::new_local(tauri_listen::<serde_json::Value>("drives:updated", move |_| reload()));
    let l_scan = StoredValue::new_local(tauri_listen::<RealtimeScanStatus>("drives:scan-status", move |st| {
        let finished = !st.scanning && st.last_scan_summary.is_some();
        rt_status.set(Some(st));
        if finished {
            reload();
            on_mutated.run(());
        }
    }));
    let l_cache = StoredValue::new_local(tauri_listen::<OfflineCacheStats>("drives:cache-progress", move |c| cache_stats.set(Some(c))));
    let l_org = StoredValue::new_local(tauri_listen::<OrganizeJobProgress>("organize:progress", move |p| {
        let done = p.done;
        copy_progress.set(if done { None } else { Some(p) });
    }));
    on_cleanup(move || {
        l_upd.update_value(|v| *v = None);
        l_scan.update_value(|v| *v = None);
        l_cache.update_value(|v| *v = None);
        l_org.update_value(|v| *v = None);
    });

    view! {
        <div class="page-scroll">
            <div class="page-head">
                <div>
                    <h2>"Drives & Devices"</h2>
                    <div class="muted">"External NTFS/APFS drives, iPhone USB copy, folder organizer & offline preview cache"</div>
                </div>
            </div>

            <div data-testid="drives-view" style="display:flex;flex-direction:column;gap:18px;max-width:880px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
                    <div class="segmented" style="display:inline-flex;gap:6px;flex-wrap:wrap">
                        {[
                            ("library", "drives", "Your Drives"),
                            ("cloud", "cloud", "Online Cloud Drives"),
                            ("phone", "camera", "Import from Phone"),
                            ("arrange", "folder", "Organize Drive"),
                        ].into_iter().map(|(id, ic, lbl)| view! {
                            <button
                                type="button"
                                data-testid=format!("drives-tab-{id}")
                                class=move || if sub_tab.get() == id { "pill is-active" } else { "pill" }
                                on:click=move |_| { sub_tab.set(id); org_plan.set(None); }
                            ><Icon name=ic size=14 />{lbl}</button>
                        }).collect_view()}
                    </div>
                    {move || (sub_tab.get() == "library").then(|| view! {
                        <button
                            type="button"
                            class="btn btn-accent-ghost"
                            disabled=move || busy_id.get().is_some()
                            on:click=move |_| {
                                busy_id.set(Some("__add__".to_string()));
                                spawn_local(async move {
                                    if let Ok(Some(folder)) = tauri_call::<Option<String>>("drives_pick_folder").await {
                                        match tauri_invoke::<_, ScanSummary>("drives_add_watch_root", &serde_json::json!({ "folderPath": folder })).await {
                                            Ok(sm) => { last_summary.set(Some(sm)); reload(); on_mutated.run(()); }
                                            Err(e) => error.set(Some(e)),
                                        }
                                    }
                                    busy_id.set(None);
                                });
                            }
                        ><Icon name="folder" size=15 />"+ Add Photos Folder"</button>
                    })}
                </div>

                {move || error.get().map(|e| view! { <div class="note error">{e}</div> })}
                {move || copy_progress.get().map(|p| view! { <OrganizeProgressBanner progress=p /> })}
                {move || last_report.get().map(|j| view! { <OrganizeReportCard job=j on_close=move |_| last_report.set(None) /> })}

                {move || match sub_tab.get() {
                    "cloud" => view! { <OnlineCloudPanel on_mutated=on_mutated /> }.into_any(),
                    "phone" => {
                        let devs = devices.get();
                        view! {
                            <div style="display:flex;flex-direction:column;gap:14px">
                                <div class="drive-card" style="flex-direction:column;align-items:stretch;gap:12px">
                                    <div class="ovc-title">"Import & Organize Photos from iPhone / Android"</div>
                                    <select class="input" prop:value=move || selected_dev.get() on:change=move |ev| selected_dev.set(event_target_value(&ev))>
                                        {devs.iter().map(|d| view! {
                                            <option value=d.device_id.clone()>{format!("{} ({})", d.name, d.kind)}</option>
                                        }).collect_view()}
                                    </select>
                                    <div style="display:flex;gap:8px;align-items:center">
                                        <input type="text" class="input" placeholder="Destination drive / folder…" prop:value=move || target_root.get() on:input=move |ev| target_root.set(event_target_value(&ev)) />
                                        <button type="button" class="btn btn-sm" on:click=move |_| spawn_local(async move {
                                            if let Ok(Some(f)) = tauri_call::<Option<String>>("drives_pick_folder").await { target_root.set(f); }
                                        })>"Browse…"</button>
                                    </div>
                                    <div style="display:flex;gap:8px;flex-wrap:wrap">
                                        <button type="button" class="btn btn-sm btn-primary" on:click=move |_| {
                                            let tr = target_root.get_untracked();
                                            let did = selected_dev.get_untracked();
                                            let cf = custom_folder.get_untracked();
                                            let d_rec = devices.get_untracked().into_iter().find(|x| x.device_id == did);
                                            let (sk, mp) = match d_rec {
                                                Some(d) => (d.kind, d.mount_path),
                                                None => ("folder".to_string(), if cf.is_empty() { None } else { Some(cf) }),
                                            };
                                            spawn_local(async move {
                                                match tauri_invoke::<_, OrganizePlanPreview>(
                                                    "organize_plan_device_import",
                                                    &serde_json::json!({ "opts": { "sourceKind": sk, "deviceId": did, "sourcePath": mp, "targetRoot": tr, "template": "yyyy_mmm_yyyy" } }),
                                                ).await {
                                                    Ok(p) => org_plan.set(Some(p)),
                                                    Err(e) => error.set(Some(e)),
                                                }
                                            });
                                        }>"Preview Import Plan"</button>
                                        <button type="button" class="btn btn-sm" on:click=move |_| spawn_local(async move {
                                            if let Ok(Some(f)) = tauri_call::<Option<String>>("drives_pick_folder").await { custom_folder.set(f); }
                                        })>"Or Pick Backup Folder…"</button>
                                    </div>
                                </div>
                                {org_plan.get().map(|pl| view! {
                                    <div class="offline-vault-card" data-testid="organize-plan-preview">
                                        <div class="ovc-head">
                                            <div class="ovc-title">{format!("Ready · {} files ({})", format_comma_int(pl.summary.actionable_count), format_bytes(pl.summary.actionable_bytes))}</div>
                                            <button type="button" data-testid="organize-apply-btn" class="btn btn-primary btn-sm" on:click=move |_| {
                                                let pid = pl.plan_id.clone();
                                                spawn_local(async move {
                                                    match tauri_invoke::<_, OrganizeJobRecord>("organize_execute_device_import", &serde_json::json!({ "opts": { "planId": pid, "sourceLabel": "Phone Import", "autoIndexPhotos": true } })).await {
                                                        Ok(j) => { org_plan.set(None); last_report.set(Some(j)); reload(); on_mutated.run(()); }
                                                        Err(e) => error.set(Some(e)),
                                                    }
                                                });
                                            }>"Start Verified Copy"</button>
                                        </div>
                                    </div>
                                })}
                            </div>
                        }.into_any()
                    }
                    "arrange" => {
                        view! {
                            <div style="display:flex;flex-direction:column;gap:14px">
                                <div class="drive-card" style="flex-direction:column;align-items:stretch;gap:12px">
                                    <div class="ovc-title">"Organize Folder or Drive (Year / Month)"</div>
                                    <div style="display:flex;gap:8px">
                                        <input type="text" data-testid="organize-source-input" class="input" placeholder="Source folder…" prop:value=move || org_source.get() on:input=move |ev| org_source.set(event_target_value(&ev)) />
                                        <button type="button" class="btn btn-sm" on:click=move |_| spawn_local(async move {
                                            if let Ok(Some(f)) = tauri_call::<Option<String>>("drives_pick_folder").await { org_source.set(f); }
                                        })>"Browse…"</button>
                                    </div>
                                    <div style="display:flex;gap:8px">
                                        <input type="text" class="input" placeholder="Destination folder…" prop:value=move || target_root.get() on:input=move |ev| target_root.set(event_target_value(&ev)) />
                                        <button type="button" class="btn btn-sm" on:click=move |_| spawn_local(async move {
                                            if let Ok(Some(f)) = tauri_call::<Option<String>>("drives_pick_folder").await { target_root.set(f); }
                                        })>"Browse…"</button>
                                    </div>
                                    <button type="button" class="btn btn-sm btn-primary" style="align-self:flex-start" on:click=move |_| {
                                        let src = org_source.get_untracked();
                                        let dst = target_root.get_untracked();
                                        let m = org_mode.get_untracked();
                                        spawn_local(async move {
                                            match tauri_invoke::<_, OrganizePlanPreview>("organize_plan_drive", &serde_json::json!({ "opts": { "sourceDir": src, "targetRoot": dst, "mode": m, "template": "yyyy_mmm_yyyy" } })).await {
                                                Ok(p) => org_plan.set(Some(p)),
                                                Err(e) => error.set(Some(e)),
                                            }
                                        });
                                    }>"Preview Arrangement"</button>
                                </div>
                                {org_plan.get().map(|pl| view! {
                                    <div class="offline-vault-card" data-testid="organize-plan-preview">
                                        <div class="ovc-head">
                                            <div class="ovc-title">{format!("Ready · {} files ({})", format_comma_int(pl.summary.actionable_count), format_bytes(pl.summary.actionable_bytes))}</div>
                                            <button type="button" data-testid="organize-apply-btn" class="btn btn-primary btn-sm" on:click=move |_| {
                                                let pid = pl.plan_id.clone();
                                                let sl = org_source.get_untracked();
                                                spawn_local(async move {
                                                    match tauri_invoke::<_, OrganizeJobRecord>("organize_execute_drive", &serde_json::json!({ "opts": { "planId": pid, "sourceLabel": sl, "autoIndexPhotos": true } })).await {
                                                        Ok(j) => { org_plan.set(None); last_report.set(Some(j)); reload(); on_mutated.run(()); }
                                                        Err(e) => error.set(Some(e)),
                                                    }
                                                });
                                            }>"Apply Safe Arrange"</button>
                                        </div>
                                    </div>
                                })}
                            </div>
                        }.into_any()
                    }
                    _ => {
                        let s = snap.get();
                        let ext_vols: Vec<VolumeRecord> = s.volumes.iter().filter(|v| v.is_external).cloned().collect();
                        let devs = devices.get();
                        view! {
                            <>
                                {rt_status.get().map(|rt| {
                                    let auto_on = rt.auto_scan_connected;
                                    view! {
                                        <div class="offline-vault-card" data-testid="realtime-scan-card">
                                            <div class="ovc-head">
                                                <div>
                                                    <div class="ovc-title">
                                                        {if rt.scanning {
                                                            "Syncing Connected Drive…".to_string()
                                                        } else {
                                                            "Automatic Drive & Phone Sync".to_string()
                                                        }}
                                                    </div>
                                                    <div class="ovc-sub">
                                                        {if rt.scanning {
                                                            format!("Updating {} automatically in the background.", rt.active_label.clone().unwrap_or_else(|| "device".to_string()))
                                                        } else if auto_on {
                                                            "Drives & USB phones are watched and synced automatically whenever connected.".to_string()
                                                        } else {
                                                            "Automatic background sync is paused. Turn it on or use Smart Scan Library.".to_string()
                                                        }}
                                                    </div>
                                                </div>
                                                {if rt.scanning {
                                                    view! { <button type="button" data-testid="stop-connected-scan-btn" class="btn btn-sm btn-danger" on:click=move |_| spawn_local(async move {
                                                        if let Ok(n) = tauri_call::<RealtimeScanStatus>("drives_stop_scan").await { rt_status.set(Some(n)); }
                                                    })>"Stop Sync"</button> }.into_any()
                                                } else {
                                                    view! {
                                                        <label class="ovc-toggle" title="Automatically scan plugged-in drives and phones">
                                                            <input
                                                                type="checkbox"
                                                                data-testid="auto-scan-connected-toggle"
                                                                prop:checked=auto_on
                                                                on:change=move |ev| {
                                                                    let checked = event_target_checked(&ev);
                                                                    spawn_local(async move {
                                                                        if let Ok(n) = tauri_invoke::<_, RealtimeScanStatus>(
                                                                            "drives_set_realtime_settings",
                                                                            &serde_json::json!({ "opts": { "autoScanConnected": checked } }),
                                                                        ).await {
                                                                            rt_status.set(Some(n));
                                                                        }
                                                                    });
                                                                }
                                                            />
                                                            <span>{if auto_on { "Auto-Sync On" } else { "Auto-Sync Off" }}</span>
                                                        </label>
                                                    }.into_any()
                                                }}
                                            </div>
                                        </div>
                                    }
                                })}

                                {cache_stats.get().filter(|c| c.total_eligible > 0).map(|c| view! {
                                    <div class="offline-vault-card" data-testid="offline-vault-card">
                                        <div class="ovc-head">
                                            <div>
                                                <div class="ovc-title">"Offline Photo Viewing"</div>
                                                <div class="ovc-sub">{format!("{} of {} thumbnails saved on this Mac", format_comma_int(c.cached_grid), format_comma_int(c.total_eligible))}</div>
                                            </div>
                                            {if c.warming {
                                                view! { <button type="button" data-testid="drives-stop-cache-btn" class="btn btn-sm btn-danger" on:click=move |_| spawn_local(async move {
                                                    let _ = tauri_call::<OfflineCacheStats>("drives_stop_offline_cache").await;
                                                })>{format!("Stop ({}/{})", c.warm_processed, c.warm_total)}</button> }.into_any()
                                            } else {
                                                view! { <button type="button" data-testid="drives-warm-cache-btn" class="btn btn-sm btn-accent-ghost" on:click=move |_| spawn_local(async move {
                                                    if let Ok(ns) = tauri_invoke::<_, OfflineCacheStats>("drives_warm_offline_cache", &serde_json::json!({ "rootId": serde_json::Value::Null })).await {
                                                        cache_stats.set(Some(ns));
                                                    }
                                                })>{if c.cached_grid >= c.total_eligible { "100% Offline Ready" } else { "Save All Offline" }}</button> }.into_any()
                                            }}
                                        </div>
                                    </div>
                                })}

                                {last_summary.get().map(|ls| view! {
                                    <div class="note good">{format!("Folder updated: {} checked · {} new added", format_comma_int(ls.total_scanned), format_comma_int(ls.newly_indexed))}</div>
                                })}

                                <section style="display:flex;flex-direction:column;gap:8px" data-testid="connected-phones-list">
                                    <h2 class="section-title" style="margin-bottom:2px">{format!("Connected Phones & Devices ({})", devs.len())}</h2>
                                    {if devs.is_empty() {
                                        view! { <div class="empty-state">"No phone currently detected over USB. Unlock iPhone & tap Trust, or use Import from Phone."</div> }.into_any()
                                    } else {
                                        view! {
                                            <>
                                                {devs.into_iter().map(|p| view! {
                                                    <div class="drive-card" data-testid=format!("phone-row-{}", p.device_id)>
                                                        <div class="dc-main">
                                                            <div class="dc-title">
                                                                <span class="drive-ic"><Icon name="camera" size=16 /></span>
                                                                <b>{p.name}</b>
                                                                <span class=if p.requires_unlock { "status-line offline" } else { "status-line online" }>{if p.requires_unlock { "Unlock Required" } else { "Connected" }}</span>
                                                            </div>
                                                        </div>
                                                        <button type="button" class="btn btn-sm btn-primary" on:click=move |_| sub_tab.set("phone")>"Copy Photos & Videos"</button>
                                                    </div>
                                                }).collect_view()}
                                            </>
                                        }.into_any()
                                    }}
                                </section>

                                {(!ext_vols.is_empty()).then(|| view! {
                                    <section style="display:flex;flex-direction:column;gap:8px" data-testid="known-volumes-list">
                                        <h2 class="section-title" style="margin-bottom:2px">{format!("External Drives & Storage ({})", ext_vols.len())}</h2>
                                        {ext_vols.into_iter().map(|v| {
                                            let vol_clone = v.clone();
                                            let mpath = v.last_mount_path.clone();
                                            let dname = v.display_name.clone();
                                            let ro = v.is_read_only;
                                            let online = v.is_online;
                                            view! {
                                                <div class="drive-card" data-testid=format!("volume-row-{}", v.volume_id)>
                                                    <div class="dc-main" style="flex:1">
                                                        <div class="dc-title">
                                                            <span class="drive-ic"><Icon name="usb" size=16 /></span>
                                                            <b>{v.display_name}</b>
                                                            <span class=if online { "status-line online" } else { "status-line offline" }>{if online { "Connected (Online)" } else { "Disconnected" }}</span>
                                                            <span class=if ro { "status-line offline" } else { "status-line external" }>{if ro { "Read-Only" } else { "Ready to Write" }}</span>
                                                        </div>
                                                        <DriveStorageBar volume=vol_clone />
                                                    </div>
                                                    {mpath.filter(|_| online).map(|mp| {
                                                        let mp_open = mp.clone();
                                                        let mp_copy = mp.clone();
                                                        let lbl = format!("Copy to {dname}");
                                                        view! {
                                                            <div class="dc-actions">
                                                                <button
                                                                    type="button"
                                                                    class="btn btn-sm btn-primary"
                                                                    disabled=ro
                                                                    on:click=move |_| {
                                                                        let dir = mp_copy.clone();
                                                                        let tl = lbl.clone();
                                                                        spawn_local(async move {
                                                                            if let Ok(Some(picked)) = tauri_call::<Option<PickedCopyItems>>("organize_pick_copy_items").await {
                                                                                let _ = picked.file_count + picked.total_bytes as usize;
                                                                                match tauri_invoke::<_, OrganizeJobRecord>(
                                                                                    "organize_copy_items_to_drive",
                                                                                    &serde_json::json!({ "opts": { "sourcePaths": picked.paths, "targetDir": dir, "targetLabel": tl } }),
                                                                                ).await {
                                                                                    Ok(job) => { last_report.set(Some(job)); reload(); }
                                                                                    Err(e) => error.set(Some(e)),
                                                                                }
                                                                            }
                                                                        });
                                                                    }
                                                                >{if ro { "Read-Only Drive" } else { "Copy Files Here…" }}</button>
                                                                <button type="button" class="btn btn-sm" on:click=move |_| {
                                                                    let p = mp_open.clone();
                                                                    spawn_local(async move { let _ = tauri_invoke_unit("drives_open_path", &serde_json::json!({ "targetPath": p })).await; });
                                                                }>"Open in Finder"</button>
                                                            </div>
                                                        }
                                                    })}
                                                </div>
                                            }
                                        }).collect_view()}
                                    </section>
                                })}

                                <section style="display:flex;flex-direction:column;gap:10px">
                                    <h2 class="section-title" style="margin-bottom:2px">{format!("Photo Folders in FOTOSK ({})", s.watch_roots.len())}</h2>
                                    {s.watch_roots.into_iter().map(|r| {
                                        let rid_scan = r.root_id.clone();
                                        let rid_rem = r.root_id.clone();
                                        let online = s.volumes.iter().find(|v| v.volume_id == r.volume_id).map(|v| v.is_online).unwrap_or(false);
                                        view! {
                                            <div class="drive-card" data-testid=format!("watch-root-{}", r.root_id)>
                                                <div class="dc-main">
                                                    <div class="dc-title">
                                                        <span class="drive-ic"><Icon name="folder" size=17 /></span>
                                                        <b>{r.label}</b>
                                                        <span class=if online { "status-line online" } else { "status-line offline" }>{if online { "Online" } else { "Drive Offline" }}</span>
                                                    </div>
                                                    <div class="dc-sub tnum">{format!("{} items · Updated {}", format_comma_int(r.media_count), format_local_datetime(r.last_scan_at))}</div>
                                                </div>
                                                <div class="dc-actions">
                                                    {
                                                        let rid_chk = rid_scan.clone();
                                                        let rid_lbl = rid_scan.clone();
                                                        let busy_upd = move || busy_id.get().as_deref() == Some(&rid_chk);
                                                        view! {
                                                            <button type="button" class="btn btn-sm" disabled=move || !online || busy_upd() on:click=move |_| {
                                                                let id = rid_scan.clone();
                                                                busy_id.set(Some(id.clone()));
                                                                spawn_local(async move {
                                                                    if let Ok(sm) = tauri_invoke::<_, ScanSummary>("drives_scan_root", &serde_json::json!({ "rootId": id })).await {
                                                                        last_summary.set(Some(sm));
                                                                        on_mutated.run(());
                                                                    }
                                                                    busy_id.set(None);
                                                                });
                                                            }><Icon name="refresh" size=14 />{move || if busy_id.get().as_deref() == Some(rid_lbl.as_str()) { "Updating…" } else { "Update" }}</button>
                                                        }
                                                    }
                                                    <button type="button" class="btn btn-sm" on:click=move |_| {
                                                        let id = rid_rem.clone();
                                                        spawn_local(async move {
                                                            let _ = tauri_invoke_unit("drives_remove_watch_root", &serde_json::json!({ "rootId": id })).await;
                                                            reload(); on_mutated.run(());
                                                        });
                                                    }>"Remove"</button>
                                                </div>
                                            </div>
                                        }
                                    }).collect_view()}
                                </section>
                            </>
                        }.into_any()
                    }
                }}
            </div>
        </div>
    }
}

fn short_parent_folder(rel: &str) -> String {
    let norm = rel.replace('\\', "/");
    let trimmed = norm.trim_matches('/');
    let Some((parent, _)) = trimmed.rsplit_once('/') else {
        return "Root".to_string();
    };
    let chars: Vec<char> = parent.chars().collect();
    if chars.len() > 28 {
        let tail: String = chars[chars.len() - 27..].iter().collect();
        format!("…{tail}")
    } else {
        parent.to_string()
    }
}

#[component]
pub fn DuplicatesView(
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
    #[prop(into)] on_mutated: Callback<()>,
) -> impl IntoView {
    let groups = RwSignal::new(Vec::<DuplicateGroupRecord>::new());
    let loading = RwSignal::new(true);
    let load_error = RwSignal::new(None::<String>);
    let visible_limit = RwSignal::new(60usize);
    let scan_status = RwSignal::new(None::<DedupeScanStatus>);
    let smart_scan = use_context::<RwSignal<Option<SmartScanStatus>>>()
        .unwrap_or_else(|| RwSignal::new(None));
    let summary = RwSignal::new(None::<String>);
    let busy_stack = RwSignal::new(None::<String>);

    let reload = move || {
        loading.set(true);
        load_error.set(None);
        spawn_local(async move {
            match tauri_call::<Vec<DuplicateGroupRecord>>("dupes_list_groups").await {
                Ok(g) => groups.set(g),
                Err(e) => load_error.set(Some(e)),
            }
            if let Ok(st) = tauri_call::<DedupeScanStatus>("dupes_get_scan_status").await {
                scan_status.set(Some(st));
            }
            loading.set(false);
        });
    };

    Effect::new(move |_| reload());

    let listener = StoredValue::new_local(tauri_listen::<DedupeScanStatus>("dupes:scan-progress", move |st| {
        let done = !st.running && st.done;
        if done {
            summary.set(Some(format!(
                "Scan complete: {} exact · {} near-duplicate groups · {} distinct PNGs preserved",
                st.exact_groups, st.near_groups, st.png_rejected_pairs
            )));
            reload();
        }
        scan_status.set(Some(st));
    }));
    on_cleanup(move || listener.update_value(|v| *v = None));

    view! {
        <div class="page-scroll">
            <div class="page-head">
                <div>
                    <h2>"Duplicates"</h2>
                    <div class="muted">
                        {move || {
                            let n = groups.with(|v| v.len());
                            if n > 0 {
                                format!("{} duplicate & burst groups found · Review safely below", format_comma_int(n as i64))
                            } else {
                                "Exact copies & similar bursts across your library".to_string()
                            }
                        }}
                    </div>
                </div>
                {move || {
                    let ss_running = smart_scan.get().is_some_and(|s| s.running);
                    let dup_running = scan_status.get().is_some_and(|x| x.running);
                    if ss_running || dup_running {
                        view! {
                            <button type="button" class="btn btn-danger btn-sm" on:click=move |_| spawn_local(async move {
                                if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_stop").await { smart_scan.set(Some(st)); }
                            })>"Stop Scan"</button>
                        }.into_any()
                    } else {
                        view! {
                            <button type="button" class="btn btn-accent-ghost" on:click=move |_| spawn_local(async move {
                                if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_run").await { smart_scan.set(Some(st)); }
                            })><Icon name="scan" size=15 />"Smart Scan Library"</button>
                        }.into_any()
                    }
                }}
            </div>

            <div data-testid="duplicates-view" style="display:flex;flex-direction:column;gap:14px">
                {move || scan_status.get().filter(|s| s.running).map(|s| {
                    let pct = if s.total > 0 { ((s.processed * 100) / s.total).clamp(0, 100) } else { 0 };
                    view! {
                        <div class="task-progress-banner" data-testid="dedupe-progress-banner" role="status">
                            <div class="task-progress-head">
                                <span style="font-weight:600">{format!("Checking duplicates ({}) · {} / {}", s.stage, s.processed, s.total)}</span>
                                <span class="tnum muted">{format!("{pct}%")}</span>
                            </div>
                            <div class="psc-bar"><div class="psc-fill is-active" style=format!("width:{}%", pct.max(3)) /></div>
                        </div>
                    }
                })}
                {move || summary.get().map(|m| view! { <div class="note good">{m}</div> })}
                {move || load_error.get().map(|e| view! { <div class="note error">{format!("Failed to load duplicate stacks: {e}")}</div> })}

                {move || {
                    let list = groups.get();
                    if list.is_empty() {
                        if loading.get() {
                            return view! { <div class="loading-box">"Loading duplicate stacks…"</div> }.into_any();
                        }
                        return view! { <div class="empty-state">"No duplicates flagged yet. Click “Smart Scan Library” to check across your drives."</div> }.into_any();
                    }
                    let total_groups = list.len();
                    let cap = visible_limit.get().min(total_groups);
                    let shown: Vec<DuplicateGroupRecord> = list.into_iter().take(cap).collect();
                    let flat_rc = std::rc::Rc::new(
                        shown
                            .iter()
                            .flat_map(|g| g.members.iter().map(|m| m.media_id.clone()))
                            .collect::<Vec<String>>(),
                    );
                    view! {
                        <>
                            <div class="fc-dupes-grid">
                            {shown.into_iter().map(|g| {
                                let st_type = g.stack_type.replace('_', " ").to_uppercase();
                                let sid = g.stack_id.clone();
                                let top = g.top_pick_media_id.clone();
                                let total_bytes: i64 = g.members.iter().map(|m| m.size_bytes.max(0)).sum();
                                let trash_count = g.members.len().saturating_sub(1);
                                let sid_dismiss = sid.clone();
                                let sid_keep = sid.clone();
                                let top_keep = top.clone();
                                let flat2 = std::rc::Rc::clone(&flat_rc);
                                view! {
                                    <div class="dup-card" data-testid=format!("dup-card-{}", sid)>
                                        <div class="dup-card-head">
                                            <div class="dup-type">
                                                {format!("{st_type} · {} items · {}", g.members.len(), format_bytes(total_bytes))}
                                            </div>
                                            <div class="dup-card-actions">
                                                <button
                                                    type="button"
                                                    data-testid=format!("dup-dismiss-{}", sid_dismiss)
                                                    class="btn btn-ghost btn-sm"
                                                    disabled=move || busy_stack.get().is_some()
                                                    on:click=move |_| {
                                                        let s_id = sid_dismiss.clone();
                                                        busy_stack.set(Some(s_id.clone()));
                                                        spawn_local(async move {
                                                            match tauri_invoke_unit("dupes_dismiss_group", &serde_json::json!({ "stackId": s_id })).await {
                                                                Ok(()) => {
                                                                    summary.set(Some("Group dismissed — all copies kept in your library.".to_string()));
                                                                    groups.update(|v| v.retain(|x| x.stack_id != s_id));
                                                                }
                                                                Err(e) => load_error.set(Some(e)),
                                                            }
                                                            busy_stack.set(None);
                                                        });
                                                    }
                                                >"Dismiss"</button>
                                                <button
                                                    type="button"
                                                    data-testid=format!("dup-keep-{}", sid_keep)
                                                    class="btn btn-sm dup-keep-btn"
                                                    disabled=move || busy_stack.get().is_some() || trash_count == 0
                                                    on:click=move |_| {
                                                        let s_id = sid_keep.clone();
                                                        let k_id = top_keep.clone();
                                                        busy_stack.set(Some(s_id.clone()));
                                                        spawn_local(async move {
                                                            match tauri_invoke::<_, i64>("dupes_keep_pick", &serde_json::json!({ "stackId": s_id, "keeperId": k_id })).await {
                                                                Ok(n) => {
                                                                    summary.set(Some(format!("Kept Top Pick and moved {n} duplicate(s) to Recently Deleted.")));
                                                                    reload();
                                                                    on_mutated.run(());
                                                                }
                                                                Err(e) => load_error.set(Some(e)),
                                                            }
                                                            busy_stack.set(None);
                                                        });
                                                    }
                                                >{format!("Keep Top Pick (Trash {trash_count})")}</button>
                                            </div>
                                        </div>
                                        <div class="dup-strip">
                                            {g.members.into_iter().map(|m| {
                                                let is_keep = m.media_id == top;
                                                let mid_clk = m.media_id.clone();
                                                let mid_pick = m.media_id.clone();
                                                let sid2 = sid.clone();
                                                let flat3 = std::rc::Rc::clone(&flat2);
                                                let vol_label = if m.volume_name.is_empty() { "Drive".to_string() } else { m.volume_name.clone() };
                                                let folder_lbl = short_parent_folder(&m.relative_path);
                                                let path_title = if m.relative_path.is_empty() {
                                                    m.filename.clone()
                                                } else {
                                                    format!("{}: {}", vol_label, m.relative_path)
                                                };
                                                view! {
                                                    <div class="dup-member" title=path_title>
                                                        <button type="button" data-testid=format!("dup-thumb-{}", m.media_id) class=if is_keep { "dup-thumb is-keeper" } else { "dup-thumb" } on:click=move |_| on_open_lightbox.run((mid_clk.clone(), (*flat3).clone()))>
                                                            <img src=m.thumb_url loading="lazy" decoding="async" alt=m.filename.clone() style="width:100%;height:100%;object-fit:cover;display:block" />
                                                            {m.is_offline.then(|| view! {
                                                                <span class="dup-offline-pill">"Offline"</span>
                                                            })}
                                                        </button>
                                                        <div class="dup-name truncate">{m.filename}</div>
                                                        <div class="dup-meta truncate">{format!("{} · {}", vol_label, format_bytes(m.size_bytes))}</div>
                                                        <div class="dup-folder truncate">{folder_lbl}</div>
                                                        <button
                                                            type="button"
                                                            data-testid=format!("dup-set-top-{}", m.media_id)
                                                            disabled=move || is_keep || busy_stack.get().is_some()
                                                            class=if is_keep { "dup-pick is-keeper" } else { "dup-pick" }
                                                            on:click=move |_| {
                                                                let s_id = sid2.clone();
                                                                let k_id = mid_pick.clone();
                                                                busy_stack.set(Some(s_id.clone()));
                                                                spawn_local(async move {
                                                                    match tauri_invoke_unit("dupes_set_top_pick", &serde_json::json!({ "stackId": s_id, "mediaId": k_id })).await {
                                                                        Ok(()) => {
                                                                            groups.update(|list| {
                                                                                if let Some(grp) = list.iter_mut().find(|x| x.stack_id == s_id) {
                                                                                    grp.top_pick_media_id = k_id.clone();
                                                                                }
                                                                            });
                                                                            summary.set(Some("Top Pick updated — click “Keep Top Pick” when ready to move other copies to Recently Deleted.".to_string()));
                                                                        }
                                                                        Err(e) => load_error.set(Some(e)),
                                                                    }
                                                                    busy_stack.set(None);
                                                                });
                                                            }
                                                        >{if is_keep { "Top Pick" } else { "Set Top Pick" }}</button>
                                                    </div>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </div>
                                }
                            }).collect_view()}
                            </div>
                            {(cap < total_groups).then(|| view! {
                                <div style="display:flex;justify-content:center;padding:8px 0 20px">
                                    <button
                                        type="button"
                                        data-testid="dupes-show-more-btn"
                                        class="btn btn-sm"
                                        on:click=move |_| visible_limit.update(|n| *n += 80)
                                    >
                                        {format!("Show More Stacks ({} / {})", format_comma_int(cap as i64), format_comma_int(total_groups as i64))}
                                    </button>
                                </div>
                            })}
                        </>
                    }.into_any()
                }}
            </div>
        </div>
    }
}

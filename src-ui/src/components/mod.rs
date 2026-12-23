use leptos::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::icons::Icon;
use crate::models::{AppStatusSnapshot, OfflineAiInstallProgress, OfflineAiStatus, UpdateStatus};
use crate::tauri::{format_comma_int, tauri_call, tauri_call_unit, tauri_invoke, tauri_invoke_unit, tauri_listen};

#[component]
pub fn WindowTrafficLights(#[prop(default = "")] class: &'static str, #[prop(default = "darwin")] platform: &'static str) -> impl IntoView {
    if platform == "darwin" {
        return ().into_any();
    }
    let cls = if class.is_empty() {
        "ap-traffic".to_string()
    } else {
        format!("ap-traffic {class}")
    };
    view! {
        <div class=cls role="group" aria-label="Window controls">
            <button
                type="button"
                class="ap-tl-close"
                aria-label="Close window"
                title="Close"
                on:click=move |_| spawn_local(async { let _ = tauri_call_unit("app_window_close").await; })
            >
                <span aria-hidden="true">"×"</span>
            </button>
            <button
                type="button"
                class="ap-tl-min"
                aria-label="Minimize window"
                title="Minimize"
                on:click=move |_| spawn_local(async { let _ = tauri_call_unit("app_window_minimize").await; })
            >
                <span aria-hidden="true">"−"</span>
            </button>
            <button
                type="button"
                class="ap-tl-max"
                aria-label="Maximize or restore window"
                title="Maximize / Restore"
                on:click=move |_| spawn_local(async { let _ = tauri_call_unit("app_window_toggle_maximize").await; })
            >
                <span aria-hidden="true">"+"</span>
            </button>
        </div>
    }.into_any()
}

const PLATES: [(&str, &str, f64, f64); 3] = [
    ("drive", "drives & folders", 16.0, 132.0),
    ("index", "on-device index", 0.0, 102.0),
    ("ai", "private search & ai", -16.0, 72.0),
];

#[component]
pub fn HairlineLensFigure() -> impl IntoView {
    let active_idx = RwSignal::new(2usize);

    let on_move = move |ev: web_sys::PointerEvent| {
        if let Some(target) = ev.current_target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()) {
            let rect = target.get_bounding_client_rect();
            if rect.height() > 0.0 {
                let svg_y = ((ev.client_y() as f64 - rect.top()) / rect.height()) * 196.0;
                let mut best = 0usize;
                let mut best_dist = f64::INFINITY;
                for (i, (_, _, _, cy)) in PLATES.iter().enumerate() {
                    let d = (svg_y - cy).abs();
                    if d < best_dist {
                        best_dist = d;
                        best = i;
                    }
                }
                active_idx.set(best);
            }
        }
    };

    view! {
        <div class="hairline-stage" aria-hidden="true">
            <svg
                viewBox="0 0 280 196"
                class="hairline-svg"
                on:pointermove=on_move
                on:pointerleave=move |_| active_idx.set(2)
            >
                {PLATES.into_iter().enumerate().map(|(idx, (_id, _lbl, rest_y, _cy))| {
                    view! {
                        <g
                            class=move || if active_idx.get() == idx { "hairline-layer is-hi" } else { "hairline-layer" }
                            style=move || {
                                let lift = rest_y + if active_idx.get() == idx { -6.0 } else { 0.0 };
                                format!("transform: translate3d(0px, {lift}px, 0px)")
                            }
                        >
                            <path class="hl-plate" d="M 140 54 L 222 95 C 228 98 228 104 222 107 L 140 148 L 58 107 C 52 104 52 98 58 95 Z" />
                            <path class="hl-crease" d="M 140 62 L 210 97 C 214 99 214 103 210 105 L 140 140 L 70 105 C 66 103 66 99 70 97 Z" />
                            {if idx == 2 {
                                Some(view! { <ellipse class="hl-lens" cx="140" cy="101" rx="26" ry="13" /> })
                            } else {
                                None
                            }}
                            {if idx == 1 {
                                Some(view! { <path class="hl-mark" d="M 118 101 L 140 90 L 162 101" /> })
                            } else {
                                None
                            }}
                        </g>
                    }
                }).collect_view()}
            </svg>
            <div class="hairline-readout tnum">
                {move || PLATES.get(active_idx.get()).map(|p| p.1).unwrap_or("rest")}
            </div>
        </div>
    }
}

#[component]
pub fn OfflineAiInstallerCard(
    #[prop(default = false)] compact: bool,
    #[prop(optional)] on_ready: Option<Callback<String>>,
) -> impl IntoView {
    let status = RwSignal::new(None::<OfflineAiStatus>);
    let selected_model = RwSignal::new("qwen2.5:3b".to_string());
    let progress = RwSignal::new(None::<OfflineAiInstallProgress>);
    let installing = RwSignal::new(false);

    let load_status = move || {
        spawn_local(async move {
            if let Ok(s) = tauri_call::<OfflineAiStatus>("ai_offline_status").await {
                let cur = selected_model.get_untracked();
                if !s.models.iter().any(|m| m.id == cur) {
                    selected_model.set(s.recommended_model_id.clone());
                }
                status.set(Some(s));
            }
        });
    };
    load_status();

    let listen_handle = StoredValue::new_local(tauri_listen::<OfflineAiInstallProgress>("ai:offline-install-progress", move |p| {
        let model = p.model.clone();
        let stage = p.stage.clone();
        progress.set(Some(p));
        if stage == "ready" {
            installing.set(false);
            load_status();
            if let Some(cb) = on_ready {
                cb.run(model);
            }
        } else if stage == "error" {
            installing.set(false);
        }
    }));
    on_cleanup(move || listen_handle.update_value(|v| *v = None));

    let handle_install = move |_| {
        if installing.get_untracked() {
            return;
        }
        let model_id = selected_model.get_untracked();
        installing.set(true);
        progress.set(Some(OfflineAiInstallProgress {
            stage: "checking".to_string(),
            percent: 4,
            model: model_id.clone(),
            message: "Checking local AI runtime…".to_string(),
        }));
        spawn_local(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct InstallRes {
                #[serde(default)]
                ok: bool,
                #[serde(default)]
                model: String,
                error: Option<String>,
            }
            match tauri_invoke::<_, InstallRes>(
                "ai_install_offline_model",
                &serde_json::json!({ "modelId": model_id }),
            )
            .await
            {
                Ok(res) if res.ok => {
                    load_status();
                    if let Some(cb) = on_ready {
                        cb.run(res.model);
                    }
                }
                Ok(res) => {
                    if let Some(err) = res.error {
                        progress.set(Some(OfflineAiInstallProgress {
                            stage: "error".to_string(),
                            percent: 0,
                            model: model_id,
                            message: err,
                        }));
                    }
                }
                Err(e) => {
                    progress.set(Some(OfflineAiInstallProgress {
                        stage: "error".to_string(),
                        percent: 0,
                        model: model_id,
                        message: e,
                    }));
                }
            }
            installing.set(false);
        });
    };

    view! {
        {move || match status.get() {
            None => view! {
                <div class="ai-installer-card" data-testid="offline-ai-installer">
                    <div class="muted" style="font-size:12.5px">"Checking your Mac hardware for offline AI fit…"</div>
                </div>
            }.into_any(),
            Some(s) => {
                let any_inst = !s.installed_models.is_empty();
                let chip = if any_inst {
                    format!("Ready ({})", s.installed_models.len())
                } else {
                    "Optional · 0 Cloud Cost".to_string()
                };
                let arch_lbl = if s.is_apple_silicon { "Apple Silicon" } else { "Mac" };
                let disk_txt = if s.free_disk_gb > 0.0 {
                    format!(" · {:.0} GB free", s.free_disk_gb)
                } else {
                    String::new()
                };
                let chosen = s.models.iter().find(|m| m.id == selected_model.get()).cloned().or_else(|| s.models.first().cloned());
                let chosen_dis = chosen.is_none();
                let eng_inst = s.engine_installed;

                view! {
                    <section class=if compact { "ai-installer-card is-compact" } else { "ai-installer-card" } data-testid="offline-ai-installer">
                        <div class="aic-head">
                            <div>
                                <div class="sec-h" style="margin-bottom:2px">"Private Offline AI Setup"</div>
                                <div class="muted" style="font-size:12.5px;line-height:1.45">
                                    {format!("No pre-downloaded bloat in the installer. Pick a compact offline model tuned for your {arch_lbl} ({:.0} GB RAM{disk_txt}).", s.total_ram_gb)}
                                </div>
                            </div>
                            <span class=if any_inst { "pill-badge is-good" } else { "pill-badge" }>{chip}</span>
                        </div>

                        <div class="aic-model-list" role="radiogroup" aria-label="Offline AI models">
                            {s.models.clone().into_iter().map(|m| {
                                let mid_aria = m.id.clone();
                                let mid_class = m.id.clone();
                                let mid_click = m.id.clone();
                                let testid = format!("offline-model-option-{}", m.id);
                                view! {
                                    <button
                                        type="button"
                                        role="radio"
                                        data-testid=testid
                                        aria-checked=move || if selected_model.get() == mid_aria { "true" } else { "false" }
                                        class=move || if selected_model.get() == mid_class { "aic-model-option is-selected" } else { "aic-model-option" }
                                        disabled=move || installing.get()
                                        on:click=move |_| selected_model.set(mid_click.clone())
                                    >
                                        <div class="aic-m-top">
                                            <span class="aic-m-title">{m.label.clone()}</span>
                                            <span class="aic-m-tags">
                                                {m.recommended.then(|| view! { <span class="aic-tag is-rec">"Recommended"</span> })}
                                                {m.installed.then(|| view! { <span class="aic-tag is-done">"Installed"</span> })}
                                                <span class="aic-tag tnum">{m.download_label.clone()}</span>
                                            </span>
                                        </div>
                                        <div class="aic-m-sub">{m.summary.clone()}</div>
                                        <div class="aic-m-meta muted tnum">
                                            "Model: "<code>{m.id.clone()}</code>{format!(" · {}+ GB RAM", m.min_ram_gb)}
                                        </div>
                                    </button>
                                }
                            }).collect_view()}
                        </div>

                        {move || progress.get().map(|p| {
                            let is_err = p.stage == "error";
                            let pct = (p.percent as f64 / 100.0).max(0.03);
                            view! {
                                <div class=if is_err { "aic-progress-wrap is-error" } else { "aic-progress-wrap" } role="status">
                                    <div class="aic-progress-row">
                                        <span style="font-size:12.5px">{p.message.clone()}</span>
                                        {(!is_err).then(|| view! { <span class="tnum muted" style="font-size:12px">{format!("{}%", p.percent)}</span> })}
                                    </div>
                                    {(!is_err).then(|| view! {
                                        <div class="aic-progress-track">
                                            <div class="aic-progress-bar" style=format!("transform:scaleX({pct})") />
                                        </div>
                                    })}
                                </div>
                            }
                        })}

                        <div class="aic-actions">
                            <button
                                type="button"
                                data-testid="install-offline-ai-btn"
                                class="btn btn-primary btn-sm"
                                disabled=move || installing.get() || chosen_dis
                                on:click=handle_install
                            >
                                <Icon name=if installing.get() { "refresh" } else { "download" } size=14 />
                                {move || {
                                    if installing.get() {
                                        format!("Installing {}…", selected_model.get())
                                    } else if let Some(c) = &chosen {
                                        if c.installed {
                                            format!("Activate {} ({})", c.label, c.id)
                                        } else if eng_inst {
                                            format!("Download {} ({})", c.label, c.download_label)
                                        } else {
                                            format!("Install Runtime + {} ({})", c.label, c.download_label)
                                        }
                                    } else {
                                        "Install".to_string()
                                    }
                                }}
                            </button>
                            {(!eng_inst).then(|| view! {
                                <span class="muted" style="font-size:12px">
                                    "Automatically sets up local Ollama runtime inside FOTOSK — no Terminal needed."
                                </span>
                            })}
                        </div>
                    </section>
                }.into_any()
            }
        }}
    }
}

#[component]
pub fn SetupGuideModal(
    #[prop(default = 1)] initial_step: u8,
    on_close: Callback<()>,
    on_go_to_drives: Callback<()>,
) -> impl IntoView {
    let step = RwSignal::new(initial_step);
    let adding = RwSignal::new(false);
    let added_note = RwSignal::new(None::<String>);

    let finish = move || {
        spawn_local(async move {
            let _ = tauri_invoke_unit("app_set_onboarding", &serde_json::json!({ "completed": true })).await;
        });
        on_close.run(());
    };

    let pick_and_add = move |_| {
        if adding.get_untracked() {
            return;
        }
        adding.set(true);
        added_note.set(None);
        spawn_local(async move {
            if let Ok(Some(folder)) = tauri_call::<Option<String>>("drives_pick_folder").await {
                if let Ok(summary) = tauri_invoke::<_, crate::models::ScanSummary>(
                    "drives_add_watch_root",
                    &serde_json::json!({ "folderPath": folder }),
                )
                .await
                {
                    added_note.set(Some(format!(
                        "Indexed {} items cleanly without modifying originals.",
                        format_comma_int(summary.total_scanned)
                    )));
                }
            }
            adding.set(false);
        });
    };

    view! {
        <div
            class="modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="FOTOSK Setup Guide"
            data-testid="setup-guide-modal"
            on:click=move |_| finish()
        >
            <div class="modal setup-modal" style="max-width:680px" on:click=|ev| ev.stop_propagation()>
                <div class="modal-head">
                    <div>
                        <h2>"FOTOSK First-Run Setup"</h2>
                        <div class="muted" style="font-size:12px;margin-top:2px">
                            {move || format!("Step {} of 3 · Everything stays local and private on your Mac", step.get())}
                        </div>
                    </div>
                    <button type="button" class="btn btn-sm btn-ghost" on:click=move |_| finish()>"Skip"</button>
                </div>

                <div class="setup-step-tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        aria-selected=move || if step.get() == 1 { "true" } else { "false" }
                        class=move || if step.get() == 1 { "pill is-active" } else { "pill" }
                        on:click=move |_| step.set(1)
                    >"1 · Connect Photos & Drives"</button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected=move || if step.get() == 2 { "true" } else { "false" }
                        class=move || if step.get() == 2 { "pill is-active" } else { "pill" }
                        on:click=move |_| step.set(2)
                    >"2 · Private Offline AI"</button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected=move || if step.get() == 3 { "true" } else { "false" }
                        class=move || if step.get() == 3 { "pill is-active" } else { "pill" }
                        on:click=move |_| step.set(3)
                    >"3 · Shortcuts & Tips"</button>
                </div>

                {move || match step.get() {
                    1 => view! {
                        <div class="setup-step-body">
                            <div class="setup-callout">
                                <strong>"Strict Read-Only Promise"</strong>
                                <p class="muted" style="margin:4px 0 0;font-size:12.8px;line-height:1.5">
                                    "FOTOSK never moves, renames, or alters files inside your Mac folders or external hard drives. Thumbnails and face groups are cached safely on your Mac SSD so you can still browse when drives are unplugged."
                                </p>
                            </div>
                            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
                                <button type="button" class="btn btn-primary" disabled=move || adding.get() on:click=pick_and_add>
                                    <Icon name="folder" size=15 />
                                    {move || if adding.get() { "Scanning Folder…" } else { "Add Photo Folder Now" }}
                                </button>
                                <button type="button" class="btn" on:click=move |_| { finish(); on_go_to_drives.run(()); }>
                                    <Icon name="drives" size=15 />
                                    "Open Drives & iPhone Import"
                                </button>
                            </div>
                            {move || added_note.get().map(|n| view! { <div class="note good" style="margin-top:10px">{n}</div> })}
                        </div>
                    }.into_any(),
                    2 => view! {
                        <div class="setup-step-body">
                            <OfflineAiInstallerCard />
                        </div>
                    }.into_any(),
                    _ => view! {
                        <div class="setup-step-body">
                            <div class="setup-tips-grid">
                                <div class="setup-tip-row">
                                    <span class="kbd">"/"</span>
                                    <div>
                                        <strong>"Instant Search"</strong>
                                        <div class="muted">"Find people, cities, camera models, screenshots, or words inside receipts."</div>
                                    </div>
                                </div>
                                <div class="setup-tip-row">
                                    <span class="kbd">"Space"</span>
                                    <div>
                                        <strong>"Quick Full-Resolution Preview"</strong>
                                        <div class="muted">"Open photos & videos, edit colors cleanly, or copy/save the original file."</div>
                                    </div>
                                </div>
                                <div class="setup-tip-row">
                                    <span class="kbd">"Globe"</span>
                                    <div>
                                        <strong>"HD Satellite Map & Places"</strong>
                                        <div class="muted">"Explore trips on a crisp 3D globe or check exact GPS coordinates."</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    }.into_any(),
                }}

                <div class="setup-footer">
                    {move || if step.get() > 1 {
                        view! {
                            <button type="button" class="btn btn-sm" on:click=move |_| step.update(|s| *s = if *s == 3 { 2 } else { 1 })>
                                "Back"
                            </button>
                        }.into_any()
                    } else {
                        view! { <span /> }.into_any()
                    }}
                    <div style="display:flex;gap:8px">
                        {move || if step.get() < 3 {
                            view! {
                                <button type="button" class="btn btn-primary btn-sm" on:click=move |_| step.update(|s| *s = if *s == 1 { 2 } else { 3 })>
                                    "Next Step"
                                </button>
                            }.into_any()
                        } else {
                            view! {
                                <button type="button" data-testid="setup-finish-btn" class="btn btn-primary btn-sm" on:click=move |_| finish()>
                                    "Start Using FOTOSK"
                                </button>
                            }.into_any()
                        }}
                    </div>
                </div>
            </div>
        </div>
    }
}

#[component]
pub fn DiagnosticsModal(
    on_close: Callback<()>,
    #[prop(optional)] on_open_setup: Option<Callback<()>>,
) -> impl IntoView {
    let status = RwSignal::new(None::<AppStatusSnapshot>);
    let update = RwSignal::new(None::<UpdateStatus>);

    spawn_local(async move {
        if let Ok(s) = tauri_call::<AppStatusSnapshot>("app_get_status").await {
            status.set(Some(s));
        }
        if let Ok(u) = tauri_call::<UpdateStatus>("app_get_update_status").await {
            update.set(Some(u));
        }
    });

    let u_listen = StoredValue::new_local(tauri_listen::<UpdateStatus>("app:update-status", move |u| update.set(Some(u))));
    on_cleanup(move || u_listen.update_value(|v| *v = None));

    view! {
        <div class="modal-backdrop" role="dialog" aria-label="Library Diagnostics" on:click=move |_| on_close.run(())>
            <div class="modal" style="max-width:540px" on:click=|ev| ev.stop_propagation()>
                <div class="modal-head">
                    <h2>"System & Index Diagnostics"</h2>
                    <button type="button" class="btn btn-sm btn-ghost" on:click=move |_| on_close.run(())>
                        <Icon name="x" size=14 />"Close"
                    </button>
                </div>
                <div style="display:flex;flex-direction:column;gap:2px;line-height:1.55">
                    {move || match status.get() {
                        Some(s) => {
                            let xxh3 = s.helper_status.get("xxh3Selfcheck").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let err = s.helper_status.get("error").and_then(|v| v.as_str()).map(|x| x.to_string());
                            let has_pong = s.helper_status.get("pong").is_some();
                            view! {
                                <div>
                                    <div class="kv"><span class="k">"Platform"</span><span class="v">{s.platform}</span></div>
                                    <div class="kv"><span class="k">"Data Directory"</span><span class="v code">{s.app_support_dir}</span></div>
                                    <div class="kv"><span class="k">"Library / Vectors WAL"</span><span class="v tnum">{format!("{} / {}", s.library_journal_mode.to_uppercase(), s.vectors_journal_mode.to_uppercase())}</span></div>
                                    <div class="kv"><span class="k">"Indexed Media Items"</span><span class="v tnum">{format_comma_int(s.media_count)}</span></div>
                                    <div class="kv"><span class="k">"Registered Volumes"</span><span class="v tnum">{format!("{} online / {} total", s.online_volumes_count, s.volumes_count)}</span></div>
                                    <div class="kv">
                                        <span class="k">"Native Helper"</span>
                                        <span class="v">
                                            {if has_pong {
                                                let short: String = xxh3.chars().take(12).collect();
                                                view! { <span class="dx-ok">{format!("Connected ({short}…)")}</span> }.into_any()
                                            } else {
                                                view! { <span>{err.unwrap_or_else(|| "Unavailable".to_string())}</span> }.into_any()
                                            }}
                                        </span>
                                    </div>
                                    <div class="kv">
                                        <span class="k">"Rust Native Engine"</span>
                                        <span class="v">
                                            {if s.rust_core_ready {
                                                view! { <span class="dx-ok">"Active (fotosk-core v0.5.0 · Pure-Rust WASM UI)"</span> }.into_any()
                                            } else {
                                                view! { <span>"Standby"</span> }.into_any()
                                            }}
                                        </span>
                                    </div>
                                    <div class="divider" />
                                    <div class="subhead">"Offline Assets & Models"</div>
                                    <div class="kv"><span class="k">"Gazetteer (172k cities)"</span><span class="v">{if s.resources.gazetteer_ready { "Ready" } else { "Missing" }}</span></div>
                                    <div class="kv"><span class="k">"PMTiles Offline Basemap"</span><span class="v">{if s.resources.basemap_ready { "Ready" } else { "Missing" }}</span></div>
                                    <div class="kv"><span class="k">"ArcFace Face Model"</span><span class="v">{if s.resources.arc_face_ready { "Ready" } else { "Missing" }}</span></div>
                                    <div class="kv"><span class="k">"MobileCLIP-S2 Vision+Text"</span><span class="v">{if s.resources.mobile_clip_ready { "Ready" } else { "Missing" }}</span></div>
                                    <div class="divider" />
                                </div>
                            }.into_any()
                        }
                        None => view! { <div class="muted" style="padding-bottom:8px">"Inspecting local databases and native helper…"</div> }.into_any(),
                    }}
                    <div class="subhead">"FOTOSK Auto-Updater"</div>
                    <div class="kv">
                        <span class="k">"App Version"</span>
                        <span class="v tnum">
                            {move || match update.get() {
                                Some(u) => format!(
                                    "v{} · {}{}",
                                    u.current_version,
                                    u.state,
                                    u.latest_version.map(|v| format!(" (latest v{v})")).unwrap_or_default()
                                ),
                                None => "v0.5.0 · idle".to_string(),
                            }}
                        </span>
                    </div>
                    <div style="display:flex;gap:8px;margin-top:8px">
                        <button
                            type="button"
                            data-testid="check-updates-btn"
                            class="btn btn-sm"
                            on:click=move |_| spawn_local(async move {
                                if let Ok(u) = tauri_call::<UpdateStatus>("app_check_updates").await {
                                    update.set(Some(u));
                                }
                            })
                        >"Check for Updates"</button>
                        {on_open_setup.map(|cb| view! {
                            <button type="button" data-testid="open-setup-guide-btn" class="btn btn-sm" on:click=move |_| cb.run(())>
                                <Icon name="sparkles" size=14 />"Setup Guide & Offline AI"
                            </button>
                        })}
                        {move || update.get().filter(|u| u.state == "ready_to_install").map(|u| view! {
                            <button
                                type="button"
                                class="btn btn-sm btn-primary"
                                on:click=move |_| spawn_local(async { let _: Result<bool, _> = tauri_call("app_install_update").await; })
                            >
                                {format!("Install & Relaunch v{}", u.latest_version.unwrap_or_default())}
                            </button>
                        })}
                    </div>
                </div>
            </div>
        </div>
    }
}

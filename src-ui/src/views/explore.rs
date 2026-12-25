use leptos::prelude::*;
use serde::{Deserialize, Serialize};
use wasm_bindgen_futures::spawn_local;

use crate::components::{OfflineAiInstallerCard, SelectionActionBar};
use crate::icons::Icon;
use crate::models::{
    AiModelSettings, AskPhotosResult, ExploreCategoryItemsResult, ExploreSummary,
    PersonClusterRecord, SearchHit, SmartScanStatus, TierAProgress,
};
use crate::selection::{
    install_marquee_drag, register_grid_shortcuts, ClientRectBox, GridShortcutsBridge,
    MarqueeOverlay, SelectionController,
};
use crate::tauri::{
    format_comma_int, tauri_call, tauri_call_unit, tauri_invoke, tauri_invoke_unit, tauri_listen,
};
use crate::views::people::filter_people_clusters;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TierBProvider {
    id: String,
    label: String,
    available: bool,
    authenticated: bool,
    detail: String,
    latency_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TierCProvider {
    id: String,
    label: String,
    has_key: bool,
    default_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TierAInfo {
    vision_available: bool,
    mobile_clip_vision_ready: bool,
    mobile_clip_text_ready: bool,
    annotated_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AiProvidersSnap {
    tier_a: TierAInfo,
    #[serde(default)]
    tier_b: Vec<TierBProvider>,
    #[serde(default)]
    tier_c: Vec<TierCProvider>,
    settings: AiModelSettings,
    #[serde(default)]
    model_options: std::collections::HashMap<String, Vec<String>>,
}

fn format_mode_label(mode: &str, model_used: Option<&str>) -> String {
    match mode {
        "offline_rag" => "On-Device Smart Match".to_string(),
        "ollama" => model_used
            .map(|m| format!("Local AI · {m}"))
            .unwrap_or_else(|| "Local Private AI".to_string()),
        "gemini" => model_used
            .map(|m| format!("Gemini · {m}"))
            .unwrap_or_else(|| "Gemini API".to_string()),
        "openai" => model_used
            .map(|m| format!("OpenAI · {m}"))
            .unwrap_or_else(|| "OpenAI API".to_string()),
        "anthropic" => model_used
            .map(|m| format!("Claude API · {m}"))
            .unwrap_or_else(|| "Anthropic API".to_string()),
        "codex" => "Codex CLI".to_string(),
        "claude" => "Claude Code CLI".to_string(),
        "antigravity" => "Antigravity CLI (agy)".to_string(),
        other => other.to_string(),
    }
}

#[component]
pub fn ExploreView(
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
    #[prop(into)] on_search_tag: Callback<String>,
    #[prop(into)] on_mutated: Callback<()>,
) -> impl IntoView {
    let tab = RwSignal::new("categories");
    let summary = RwSignal::new(None::<ExploreSummary>);
    let active_cat = RwSignal::new(None::<ExploreCategoryItemsResult>);
    let tier_a = RwSignal::new(None::<TierAProgress>);
    let indexing = RwSignal::new(false);
    let smart_scan = use_context::<RwSignal<Option<SmartScanStatus>>>()
        .unwrap_or_else(|| RwSignal::new(None));
    let album_toast = RwSignal::new(None::<String>);

    // Persistent Ask Photos signals inside ExploreView
    let ask_q = RwSignal::new(String::new());
    let ask_provider = RwSignal::new("auto".to_string());
    let ask_loading = RwSignal::new(false);
    let ask_result = RwSignal::new(None::<AskPhotosResult>);
    let snap = RwSignal::new(None::<AiProvidersSnap>);
    let inline_key = RwSignal::new(String::new());
    let show_offline_installer = RwSignal::new(false);

    // AI Settings state
    let selected_tier_b = RwSignal::new("ollama".to_string());
    let selected_tier_c = RwSignal::new("gemini".to_string());
    let api_key_in = RwSignal::new(String::new());
    let estimate = RwSignal::new(None::<serde_json::Value>);
    let ai_status_note = RwSignal::new(None::<String>);
    let ai_busy = RwSignal::new(false);

    let reload_summary = move || {
        spawn_local(async move {
            if let Ok(s) = tauri_call::<ExploreSummary>("ai_get_explore_summary").await {
                summary.set(Some(s));
            }
        });
    };

    let reload_providers = move || {
        spawn_local(async move {
            if let Ok(s) = tauri_call::<AiProvidersSnap>("ai_probe_providers").await {
                snap.set(Some(s));
            }
        });
    };

    Effect::new(move |_| {
        reload_summary();
        reload_providers();
        spawn_local(async move {
            if let Ok(p) = tauri_call::<TierAProgress>("ai_get_tier_a_status").await {
                indexing.set(p.running);
                tier_a.set(Some(p));
            }
        });
    });

    let listener = StoredValue::new_local(tauri_listen::<TierAProgress>("ai:tier-a-progress", move |p| {
        indexing.set(p.running);
        let done = p.done;
        tier_a.set(Some(p));
        if done {
            reload_summary();
        }
    }));
    on_cleanup(move || listener.update_value(|v| *v = None));

    let submit_ask = move || {
        let q = ask_q.get_untracked().trim().to_string();
        if q.is_empty() {
            return;
        }
        let prov = ask_provider.get_untracked();
        ask_loading.set(true);
        spawn_local(async move {
            if let Ok(res) = tauri_invoke::<_, AskPhotosResult>(
                "ai_ask_photos",
                &serde_json::json!({ "question": q, "preferredProvider": prov }),
            )
            .await
            {
                ask_result.set(Some(res));
            }
            ask_loading.set(false);
        });
    };

    let pct_a = move || -> i64 {
        tier_a
            .get()
            .filter(|p| p.total > 0)
            .map(|p| ((p.processed * 100) / p.total).clamp(0, 100))
            .unwrap_or(0)
    };

    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let cat_grid_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || {
            active_cat
                .get_untracked()
                .map(|c| c.items.into_iter().map(|i| i.id).collect())
                .unwrap_or_default()
        }),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        on_mutated,
    );
    install_marquee_drag(cat_grid_ref, sel, marquee_rect);

    view! {
        <div
            data-testid="explore-view"
            class=move || if sel.select_mode.get() { "page-scroll select-mode-on" } else { "page-scroll" }
        >
            <SelectionActionBar
                sel=sel
                on_mutated=on_mutated
                on_open_slideshow=start_slideshow
            />
            <MarqueeOverlay rect=marquee_rect />
            <div class="page-head">
                <div>
                    <h2>"Explore & Ask"</h2>
                    <div class="muted">"Categories, documents & private on-device AI answers"</div>
                </div>
            </div>

            <div style="display:flex;flex-direction:column;gap:18px">
                <div class="tab-row">
                    {[
                        ("categories", "apps", "Categories & Tags"),
                        ("ask", "sparkles", "Ask Photos"),
                        ("ai", "sliders", "AI & Offline Models"),
                    ].into_iter().map(|(id, ic, lbl)| {
                        view! {
                            <button
                                type="button"
                                data-testid=format!("explore-tab-{id}")
                                class=move || if tab.get() == id { "pill is-active" } else { "pill" }
                                on:click=move |_| {
                                    tab.set(id);
                                    if id != "categories" {
                                        active_cat.set(None);
                                    }
                                }
                            >
                                <Icon name=ic size=15 />{lbl}
                            </button>
                        }
                    }).collect_view()}

                    {move || if smart_scan.get().is_some_and(|s| s.running) || indexing.get() {
                        view! {
                            <button
                                type="button"
                                class="btn btn-sm btn-danger"
                                style="margin-left:auto"
                                on:click=move |_| spawn_local(async move {
                                    if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_stop").await {
                                        smart_scan.set(Some(st));
                                    }
                                })
                            >"Stop Scan"</button>
                        }.into_any()
                    } else {
                        view! {
                            <button
                                type="button"
                                class="btn btn-accent-ghost"
                                style="margin-left:auto"
                                on:click=move |_| {
                                    spawn_local(async move {
                                        if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_run").await {
                                            smart_scan.set(Some(st));
                                        }
                                    });
                                }
                            >
                                <Icon name="scan" size=15 />"Smart Scan Library"
                            </button>
                        }.into_any()
                    }}
                </div>

                {move || indexing.get().then(|| view! {
                    <div class="task-progress-banner" data-testid="tier-a-progress-banner" role="status">
                        <div class="task-progress-head">
                            <span style="font-weight:600">
                                {move || match tier_a.get() {
                                    Some(p) if p.total > 0 => format!(
                                        "Indexing Scenes & Text · {} / {} ({} CLIP · {} OCR)",
                                        format_comma_int(p.processed),
                                        format_comma_int(p.total),
                                        format_comma_int(p.embedded),
                                        format_comma_int(p.ocr_found)
                                    ),
                                    _ => "Preparing on-device OCR & MobileCLIP indexing…".to_string(),
                                }}
                            </span>
                            <div style="display:inline-flex;align-items:center;gap:10px">
                                <span class="tnum muted">{move || format!("{}%", pct_a())}</span>
                                <button
                                    type="button"
                                    class="btn btn-xs btn-danger"
                                    on:click=move |_| spawn_local(async move {
                                        if let Ok(p) = tauri_call::<TierAProgress>("ai_stop_tier_a").await {
                                            indexing.set(p.running);
                                            tier_a.set(Some(p));
                                        }
                                    })
                                >"Stop"</button>
                            </div>
                        </div>
                        <div class="psc-bar">
                            <div class="psc-fill is-active" style=move || format!("width:{}%", pct_a().max(3)) />
                        </div>
                    </div>
                })}

                {move || album_toast.get().map(|m| view! { <div class="note good">{m}</div> })}

                {move || match tab.get() {
                    "categories" => {
                        if let Some(cat) = active_cat.get() {
                            let ids = std::rc::Rc::new(cat.items.iter().map(|i| i.id.clone()).collect::<Vec<String>>());
                            return view! {
                                <div style="display:flex;flex-direction:column;gap:14px">
                                    <div class="sub-head">
                                        <button type="button" class="btn btn-sm" on:click=move |_| active_cat.set(None)>
                                            <Icon name="chevronLeft" size=15 />"Categories"
                                        </button>
                                        <h3 style="margin:0">{format!("{} ({})", cat.label, format_comma_int(cat.total_count))}</h3>
                                    </div>
                                    <div node_ref=cat_grid_ref class="person-grid">
                                        {cat.items.into_iter().map(|it| {
                                            let id = it.id.clone();
                                            let id_attr = it.id.clone();
                                            let id_cls = it.id.clone();
                                            let id_sel = it.id.clone();
                                            let id_chk = it.id.clone();
                                            let ord = std::rc::Rc::clone(&ids);
                                            let ord2 = std::rc::Rc::clone(&ids);
                                            view! {
                                                <div
                                                    class=move || if sel.selected_ids.get().contains(&id_cls) { "tl-tile is-selected" } else { "tl-tile" }
                                                    data-media-id=id_attr
                                                    on:click=move |ev| {
                                                        let id_c = id.clone();
                                                        let list = (*ord).clone();
                                                        sel.handle_tile_click(&id_c, &list, &ev, || {
                                                            on_open_lightbox.run((id.clone(), (*ord).clone()));
                                                        });
                                                    }
                                                >
                                                    <img src=it.thumb_url loading="lazy" draggable="false" alt="" />
                                                    <button
                                                        type="button"
                                                        class=move || if sel.selected_ids.get().contains(&id_chk) { "sel-check is-on" } else { "sel-check" }
                                                        aria-label="Select item"
                                                        on:click=move |ev| {
                                                            ev.stop_propagation();
                                                            sel.toggle_single(&id_sel, &(*ord2), ev.shift_key());
                                                        }
                                                    />
                                                    {(it.media_type == "video").then(|| view! { <span class="badge-pill">"▶"</span> })}
                                                </div>
                                            }
                                        }).collect_view()}
                                    </div>
                                </div>
                            }.into_any();
                        }
                        let Some(s) = summary.get() else {
                            return view! { <div class="loading-box">"Loading categories…"</div> }.into_any();
                        };
                        view! {
                            <div style="display:flex;flex-direction:column;gap:24px">
                                <section>
                                    <div class="sec-h">"Categories"</div>
                                    <div class="cat-grid">
                                        {s.categories.into_iter().map(|c| {
                                            let ck = c.key.clone();
                                            let testid = format!("explore-category-{}", c.key);
                                            view! {
                                                <button
                                                    type="button"
                                                    data-testid=testid
                                                    class="cat-card"
                                                    on:click=move |_| {
                                                        let k = ck.clone();
                                                        spawn_local(async move {
                                                            if let Ok(res) = tauri_invoke::<_, ExploreCategoryItemsResult>(
                                                                "ai_get_category_items",
                                                                &serde_json::json!({ "categoryKey": k, "limit": 1200, "offset": 0 }),
                                                            ).await {
                                                                active_cat.set(Some(res));
                                                            }
                                                        });
                                                    }
                                                >
                                                    {match c.cover_thumb_url {
                                                        Some(u) => view! { <img src=u loading="lazy" alt="" /> }.into_any(),
                                                        None => view! { <div class="cc-empty" /> }.into_any(),
                                                    }}
                                                    <div class="cc-grad">
                                                        <div class="cc-title">{c.label}</div>
                                                        <div class="cc-count tnum">{if c.count == 1 { "1 item".to_string() } else { format!("{} items", format_comma_int(c.count)) }}</div>
                                                    </div>
                                                </button>
                                            }
                                        }).collect_view()}
                                    </div>
                                </section>

                                {(!s.top_tags.is_empty()).then(|| view! {
                                    <section>
                                        <div class="sec-h">"Top Scene & Object Tags"</div>
                                        <div class="chips-row">
                                            {s.top_tags.into_iter().map(|t| {
                                                let tag = t.tag.clone();
                                                view! {
                                                    <button type="button" class="chip" on:click=move |_| on_search_tag.run(tag.clone())>
                                                        <span>{t.tag}</span>
                                                        <span class="chip-cnt tnum">{format_comma_int(t.count)}</span>
                                                    </button>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </section>
                                })}

                                {(!s.suggested_albums.is_empty()).then(|| view! {
                                    <section>
                                        <div class="sec-h">"Suggested Smart Albums"</div>
                                        <div class="suggest-row">
                                            {s.suggested_albums.into_iter().map(|sa| {
                                                let title = sa.title.clone();
                                                let ids = sa.media_ids.clone();
                                                let cnt = sa.count;
                                                view! {
                                                    <div class="suggest-card">
                                                        <div>
                                                            <div class="sc-title">{sa.title}</div>
                                                            <div class="sc-count tnum">{format!("{cnt} matching items")}</div>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            class="btn btn-sm btn-primary"
                                                            on:click=move |_| {
                                                                let t = title.clone();
                                                                let m = ids.clone();
                                                                spawn_local(async move {
                                                                    if tauri_invoke::<_, serde_json::Value>(
                                                                        "albums_create",
                                                                        &serde_json::json!({ "title": t, "description": "Suggested from Explore", "initialMediaIds": m }),
                                                                    ).await.is_ok() {
                                                                        album_toast.set(Some(format!("Created album “{t}” ({cnt} items)")));
                                                                        on_mutated.run(());
                                                                    }
                                                                });
                                                            }
                                                        >"Create Album"</button>
                                                    </div>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </section>
                                })}
                            </div>
                        }.into_any()
                    }

                    "ask" => {
                        let sn = snap.get();
                        let cur_p = ask_provider.get();
                        let need_key = matches!(cur_p.as_str(), "gemini" | "openai" | "anthropic")
                            && sn.as_ref().map(|x| !x.tier_c.iter().any(|c| c.id == cur_p && c.has_key)).unwrap_or(false);
                        let ollama_ready = sn.as_ref().map(|x| x.tier_b.iter().any(|b| b.id == "ollama" && b.authenticated)).unwrap_or(false);
                        let codex_ready = sn.as_ref().map(|x| x.tier_b.iter().any(|b| b.id == "codex" && b.authenticated)).unwrap_or(false);
                        let claude_ready = sn.as_ref().map(|x| x.tier_b.iter().any(|b| b.id == "claude" && b.authenticated)).unwrap_or(false);
                        let agy_ready = sn.as_ref().map(|x| x.tier_b.iter().any(|b| b.id == "antigravity" && b.authenticated)).unwrap_or(false);

                        view! {
                            <div style="display:flex;flex-direction:column;gap:14px">
                                <form
                                    class="fc-ask fc-glass fc-ask-bar-live"
                                    on:submit=move |ev| { ev.prevent_default(); submit_ask(); }
                                >
                                    <span class="fc-ask__icon"><Icon name="sparkles" size=15 /></span>
                                    <input
                                        type="text"
                                        data-testid="ask-photos-input"
                                        placeholder="Ask anything about your photos (e.g. “receipts from Mumbai”, “sunset photos”)"
                                        prop:value=move || ask_q.get()
                                        on:input=move |ev| ask_q.set(event_target_value(&ev))
                                    />
                                    <select
                                        data-testid="ask-photos-provider-select"
                                        class="fc-ask__scope"
                                        aria-label="AI Provider"
                                        prop:value=move || ask_provider.get()
                                        on:change=move |ev| {
                                            ask_provider.set(event_target_value(&ev));
                                            show_offline_installer.set(false);
                                        }
                                    >
                                        <option value="auto">"Auto (Smart Match)"</option>
                                        <option value="offline">"On-Device Offline"</option>
                                        <option value="ollama">{if ollama_ready { "Local AI (Ollama Ready)" } else { "Local AI (Not set up)" }}</option>
                                        <option value="gemini">"Gemini API"</option>
                                        <option value="openai">"OpenAI API"</option>
                                        <option value="anthropic">"Anthropic API"</option>
                                        <option value="codex">{if codex_ready { "Codex CLI (Ready)" } else { "Codex CLI (Not installed)" }}</option>
                                        <option value="claude">{if claude_ready { "Claude Code (Ready)" } else { "Claude Code (Not installed)" }}</option>
                                        <option value="antigravity">{if agy_ready { "Antigravity CLI (Ready)" } else { "Antigravity CLI (Not installed)" }}</option>
                                    </select>
                                    {move || if ask_loading.get() {
                                        view! {
                                            <button
                                                type="button"
                                                data-testid="ask-photos-stop"
                                                class="btn btn-sm btn-danger"
                                                on:click=move |_| {
                                                    ask_loading.set(false);
                                                    spawn_local(async { let _ = tauri_call_unit("ai_stop_ask_photos").await; });
                                                }
                                            >"Stop"</button>
                                        }.into_any()
                                    } else {
                                        view! {
                                            <button type="submit" data-testid="ask-photos-submit" class="fc-ask__go">
                                                <Icon name="send" size=13 />"Ask"
                                            </button>
                                        }.into_any()
                                    }}
                                </form>
                                <div class="fc-ask__suggestions">
                                    {[
                                        "Receipts & documents",
                                        "Golden hour sunsets",
                                        "Family celebrations",
                                        "Trips & landscapes",
                                    ].into_iter().map(|prompt| {
                                        view! {
                                            <button
                                                type="button"
                                                on:click=move |_| {
                                                    ask_q.set(prompt.to_string());
                                                    submit_ask();
                                                }
                                            >{prompt}</button>
                                        }
                                    }).collect_view()}
                                </div>

                                {move || ask_loading.get().then(|| view! {
                                    <div class="task-progress-banner" data-testid="ask-photos-progress" role="status">
                                        <div class="task-progress-head">
                                            <span style="font-weight:600">"Analyzing your library…"</span>
                                            <button
                                                type="button"
                                                class="btn btn-xs btn-danger"
                                                on:click=move |_| {
                                                    ask_loading.set(false);
                                                    spawn_local(async { let _ = tauri_call_unit("ai_stop_ask_photos").await; });
                                                }
                                            >"Stop"</button>
                                        </div>
                                        <div class="psc-bar"><div class="psc-fill is-active is-indeterminate" /></div>
                                    </div>
                                })}

                                {need_key.then(|| {
                                    let prov = cur_p.clone();
                                    view! {
                                        <form
                                            class="ask-inline-setup"
                                            data-testid="ask-inline-key-setup"
                                            on:submit=move |ev| {
                                                ev.prevent_default();
                                                let k = inline_key.get_untracked().trim().to_string();
                                                if k.is_empty() { return; }
                                                let p = prov.clone();
                                                spawn_local(async move {
                                                    if tauri_invoke_unit("ai_set_api_key", &serde_json::json!({ "provider": p, "apiKey": k })).await.is_ok() {
                                                        inline_key.set(String::new());
                                                        reload_providers();
                                                        submit_ask();
                                                    }
                                                });
                                            }
                                        >
                                            <strong style="font-size:13px">"Add API Key (Stored in macOS Keychain)"</strong>
                                            <div style="display:flex;gap:8px;margin-top:8px">
                                                <input
                                                    type="password"
                                                    data-testid="ask-inline-key-input"
                                                    class="input"
                                                    placeholder="Paste API key…"
                                                    prop:value=move || inline_key.get()
                                                    on:input=move |ev| inline_key.set(event_target_value(&ev))
                                                />
                                                <button type="submit" data-testid="ask-inline-key-save" class="btn btn-primary btn-sm">"Save Key"</button>
                                            </div>
                                        </form>
                                    }
                                })}

                                {(cur_p == "ollama" && !ollama_ready).then(|| view! {
                                    <div class="ask-inline-setup" data-testid="ask-inline-offline-setup">
                                        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                                            <div>
                                                <strong style="font-size:13px">"No offline AI model installed on this Mac yet"</strong>
                                                <div class="muted" style="font-size:12px">"Install a private model inside FOTOSK."</div>
                                            </div>
                                            <button type="button" class="btn btn-sm btn-accent-ghost" on:click=move |_| show_offline_installer.update(|v| *v = !*v)>
                                                {move || if show_offline_installer.get() { "Hide Installer" } else { "Set Up Offline AI" }}
                                            </button>
                                        </div>
                                        {move || show_offline_installer.get().then(|| view! {
                                            <div style="margin-top:12px">
                                                <OfflineAiInstallerCard compact=true on_ready=Callback::new(move |_| {
                                                    show_offline_installer.set(false);
                                                    reload_providers();
                                                }) />
                                            </div>
                                        })}
                                    </div>
                                })}

                                {move || ask_result.get().map(|res| {
                                    let ids = std::rc::Rc::new(res.citations.iter().map(|c| c.id.clone()).collect::<Vec<String>>());
                                    view! {
                                        <div class="ask-bubble">
                                            <span class="ask-avatar">"AI"</span>
                                            <div class="ask-body">
                                                <span class="ask-mode">
                                                    <Icon name="sparkles" size=11 />
                                                    {format_mode_label(&res.mode, res.model_used.as_deref())}
                                                </span>
                                                {res.fallback_note.map(|fn_note| view! {
                                                    <div class="muted" style="font-size:12px;margin-top:4px">{fn_note}</div>
                                                })}
                                                <div class="ab-q">{res.question}</div>
                                                <div data-testid="ask-photos-answer" class="ab-a">{res.answer}</div>
                                                {(!res.citations.is_empty()).then(|| view! {
                                                    <div class="cite-grid" data-testid="ask-photos-grid" style="margin-top:10px">
                                                        {res.citations.into_iter().map(|hit| {
                                                            let hid = hit.id.clone();
                                                            let ord = std::rc::Rc::clone(&ids);
                                                            view! {
                                                                <button type="button" class="cite-card" on:click=move |_| on_open_lightbox.run((hid.clone(), (*ord).clone()))>
                                                                    <img class="cite-thumb" loading="lazy" src=hit.thumb_url alt="" />
                                                                    <div class="cite-cap">{hit.snippet.unwrap_or(hit.match_kind)}</div>
                                                                </button>
                                                            }
                                                        }).collect_view()}
                                                    </div>
                                                })}
                                            </div>
                                        </div>
                                    }
                                })}
                            </div>
                        }.into_any()
                    }

                    _ => {
                        let sn = snap.get().unwrap_or_default();
                        view! {
                            <div style="display:flex;flex-direction:column;gap:16px;max-width:820px">
                                <OfflineAiInstallerCard on_ready=Callback::new(move |_| reload_providers()) />

                                <section class="ai-section" data-testid="ai-tier-a-card">
                                    <div class="sec-h">"Built-in On-Device Intelligence (Always Free · Zero Internet)"</div>
                                    <div style="display:grid;gap:6px;font-size:12.8px;color:var(--ink-2);line-height:1.55">
                                        <div>"• People & Faces: Apple Neural Engine face recognition & 5-point landmark matching"</div>
                                        <div>{format!("• Smart Photo Search: {} indexed photos", format_comma_int(sn.tier_a.annotated_count))}</div>
                                    </div>
                                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
                                        <span class="muted" style="font-size:12.5px">"Face Grouping Strictness:"</span>
                                        <select
                                            data-testid="face-sensitivity-select"
                                            class="input"
                                            style="width:auto;padding:5px 28px 5px 10px"
                                            prop:value=sn.settings.face_sensitivity
                                            on:change=move |ev| {
                                                let v = event_target_value(&ev);
                                                spawn_local(async move {
                                                    let _ = tauri_invoke::<_, AiModelSettings>("ai_update_settings", &serde_json::json!({ "patch": { "faceSensitivity": v } })).await;
                                                    reload_providers();
                                                });
                                            }
                                        >
                                            <option value="strict">"Strict (fewer false merges)"</option>
                                            <option value="balanced">"Balanced (recommended)"</option>
                                            <option value="inclusive">"Inclusive (age & side angles)"</option>
                                        </select>
                                        <button
                                            type="button"
                                            class="btn btn-sm"
                                            disabled=move || ai_busy.get()
                                            on:click=move |_| {
                                                ai_busy.set(true);
                                                spawn_local(async move {
                                                    if let Ok(r) = tauri_call::<serde_json::Value>("people_recluster").await {
                                                        let cnt = r.get("clustersCount").and_then(|x| x.as_i64()).unwrap_or(0);
                                                        ai_status_note.set(Some(format!("Regrouped faces into {cnt} people groups.")));
                                                        on_mutated.run(());
                                                    }
                                                    ai_busy.set(false);
                                                });
                                            }
                                        ><Icon name="people" size=14 />"Regroup Faces Now"</button>
                                    </div>
                                </section>

                                <section class="ai-section">
                                    <div style="display:flex;justify-content:space-between;align-items:center">
                                        <div class="sec-h">"Connected Local AI Runtimes ($0 API Cost)"</div>
                                        <button type="button" class="btn btn-sm btn-ghost" on:click=move |_| reload_providers()>
                                            <Icon name="refresh" size=14 />"Refresh Status"
                                        </button>
                                    </div>
                                    <div style="display:flex;flex-direction:column;gap:8px">
                                        {sn.tier_b.into_iter().map(|p| {
                                            let pid = p.id.clone();
                                            let pid_chk = p.id.clone();
                                            view! {
                                                <label class="provider-row">
                                                    <span class="pr-label">
                                                        <input
                                                            type="radio"
                                                            name="tierB"
                                                            prop:checked=move || selected_tier_b.get() == pid_chk
                                                            on:change=move |_| selected_tier_b.set(pid.clone())
                                                        />
                                                        <strong>{p.label}</strong>
                                                    </span>
                                                    <span class=if p.authenticated { "pr-auth" } else { "pr-auth no" }>
                                                        {format!("{} ({})", if p.authenticated { "Ready" } else { "Not connected" }, p.detail)}
                                                    </span>
                                                </label>
                                            }
                                        }).collect_view()}
                                    </div>
                                    <button
                                        type="button"
                                        class="btn btn-primary"
                                        style="align-self:flex-start"
                                        disabled=move || ai_busy.get()
                                        on:click=move |_| {
                                            let prov = selected_tier_b.get_untracked();
                                            ai_busy.set(true);
                                            spawn_local(async move {
                                                if let Ok(r) = tauri_invoke::<_, serde_json::Value>(
                                                    "ai_run_tier_b",
                                                    &serde_json::json!({ "provider": prov, "limit": 30, "model": serde_json::Value::Null }),
                                                ).await {
                                                    let msg = if r.get("ok").and_then(|x| x.as_bool()).unwrap_or(false) {
                                                        format!("Tagged {} / {} photos", r.get("updated").and_then(|x| x.as_i64()).unwrap_or(0), r.get("processed").and_then(|x| x.as_i64()).unwrap_or(0))
                                                    } else {
                                                        r.get("error").and_then(|x| x.as_str()).unwrap_or("Local AI batch ended").to_string()
                                                    };
                                                    ai_status_note.set(Some(msg));
                                                    reload_providers();
                                                }
                                                ai_busy.set(false);
                                            });
                                        }
                                    >
                                        {move || if ai_busy.get() { "Analyzing Batch…" } else { "Tag 30 Photos with Selected Local AI" }}
                                    </button>
                                </section>

                                <section class="ai-section">
                                    <div class="sec-h">"Optional Cloud API Keys (Stored Safely in macOS Keychain)"</div>
                                    <div style="display:flex;gap:8px;flex-wrap:wrap">
                                        <select
                                            class="input"
                                            style="width:auto;padding:6px 28px 6px 10px"
                                            prop:value=move || selected_tier_c.get()
                                            on:change=move |ev| { selected_tier_c.set(event_target_value(&ev)); estimate.set(None); }
                                        >
                                            {sn.tier_c.into_iter().map(|c| view! {
                                                <option value=c.id>{format!("{} ({})", c.label, if c.has_key { "Key Saved" } else { "No Key" })}</option>
                                            }).collect_view()}
                                        </select>
                                        <input
                                            type="password"
                                            class="input"
                                            placeholder="Paste API key…"
                                            prop:value=move || api_key_in.get()
                                            on:input=move |ev| api_key_in.set(event_target_value(&ev))
                                            style="flex:1;min-width:220px"
                                        />
                                        <button type="button" class="btn btn-sm" on:click=move |_| {
                                            let p = selected_tier_c.get_untracked();
                                            let k = api_key_in.get_untracked().trim().to_string();
                                            if k.is_empty() { return; }
                                            spawn_local(async move {
                                                let _ = tauri_invoke_unit("ai_set_api_key", &serde_json::json!({ "provider": p, "apiKey": k })).await;
                                                api_key_in.set(String::new());
                                                ai_status_note.set(Some("Saved key in macOS Keychain.".to_string()));
                                                reload_providers();
                                            });
                                        }>"Save Key"</button>
                                        <button type="button" class="btn btn-sm btn-ghost" on:click=move |_| {
                                            let p = selected_tier_c.get_untracked();
                                            spawn_local(async move {
                                                let _ = tauri_invoke_unit("ai_delete_api_key", &serde_json::json!({ "provider": p })).await;
                                                reload_providers();
                                            });
                                        }>"Remove Key"</button>
                                    </div>
                                    <button type="button" class="btn btn-sm" style="align-self:flex-start" on:click=move |_| {
                                        let p = selected_tier_c.get_untracked();
                                        spawn_local(async move {
                                            if let Ok(e) = tauri_invoke::<_, serde_json::Value>("ai_estimate_cost", &serde_json::json!({ "provider": p, "limit": 30, "model": serde_json::Value::Null })).await {
                                                estimate.set(Some(e));
                                            }
                                        });
                                    }>"Preview Cost for 30 Photos"</button>
                                    {move || estimate.get().map(|est| view! {
                                        <div class="note">
                                            <div>{format!("Estimated cost: ${:.4} USD", est.get("estimatedUsd").and_then(|x| x.as_f64()).unwrap_or(0.0))}</div>
                                            <button type="button" class="btn btn-primary btn-sm" style="margin-top:6px" on:click=move |_| {
                                                let p = selected_tier_c.get_untracked();
                                                ai_busy.set(true);
                                                spawn_local(async move {
                                                    let _ = tauri_invoke::<_, serde_json::Value>("ai_run_tier_c", &serde_json::json!({ "provider": p, "confirmed": true, "limit": 30, "model": serde_json::Value::Null })).await;
                                                    estimate.set(None);
                                                    ai_busy.set(false);
                                                    reload_providers();
                                                });
                                            }>"Confirm & Run"</button>
                                        </div>
                                    })}
                                </section>
                                {move || ai_status_note.get().map(|n| view! { <div class="note accent">{n}</div> })}
                            </div>
                        }.into_any()
                    }
                }}
            </div>
        </div>
    }
}

#[component]
pub fn SearchView(
    query: Signal<String>,
    #[prop(into)] on_select_query: Callback<String>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
    #[prop(optional, into)] on_open_person: Option<Callback<String>>,
) -> impl IntoView {
    let hits = RwSignal::new(Vec::<SearchHit>::new());
    let people_hits = RwSignal::new(Vec::<PersonClusterRecord>::new());
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let search_grid_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));

    Effect::new(move |_| {
        let q = query.get().trim().to_string();
        sel.clear();
        if q.is_empty() {
            hits.set(Vec::new());
            people_hits.set(Vec::new());
            return;
        }
        let q_c = q.clone();
        spawn_local(async move {
            let clusters_res = tauri_invoke::<_, Vec<PersonClusterRecord>>(
                "people_list_clusters",
                &serde_json::json!({ "showPets": true, "includeHidden": false }),
            )
            .await;
            if let Ok(all_people) = clusters_res {
                if query.get_untracked().trim() == q_c {
                    people_hits.set(filter_people_clusters(&all_people, &q_c));
                }
            }
            if let Ok(list) = tauri_invoke::<_, Vec<SearchHit>>("ai_search", &serde_json::json!({ "query": q_c })).await {
                if query.get_untracked().trim() == q_c {
                    hits.set(list);
                }
            }
        });
    });

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || hits.get_untracked().into_iter().map(|h| h.id).collect()),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        Callback::new(|_| {}),
    );
    install_marquee_drag(search_grid_ref, sel, marquee_rect);

    view! {
        <div
            data-testid="search-view"
            class=move || if sel.select_mode.get() { "page-scroll select-mode-on" } else { "page-scroll" }
        >
            <SelectionActionBar
                sel=sel
                on_mutated=Callback::new(|_| {})
                on_open_slideshow=start_slideshow
            />
            <MarqueeOverlay rect=marquee_rect />
            <div style="display:flex;flex-direction:column;gap:16px">
                <div style="font-size:13px;color:var(--ink-2)">
                    {move || {
                        let q = query.get();
                        if q.trim().is_empty() {
                            "Type a natural-language query or text from receipts/screenshots above".to_string()
                        } else {
                            format!("{} offline hybrid matches for “{}”", format_comma_int(hits.get().len() as i64), q)
                        }
                    }}
                </div>
                <div class="chips-row">
                    {["person:", "place:", "type:video", "type:photo", "type:screenshot", "type:receipt", "year:2025"]
                        .into_iter()
                        .map(|p| view! {
                            <button type="button" class="chip" on:click=move |_| on_select_query.run(p.to_string())>
                                <span>{p}</span>
                            </button>
                        }).collect_view()}
                </div>
                {move || {
                    let plist = people_hits.get();
                    (!plist.is_empty()).then(|| view! {
                        <div class="search-people-section" data-testid="search-people-results">
                            <div class="search-people-head">
                                <span>{format!("People & Pets ({})", format_comma_int(plist.len() as i64))}</span>
                                <span class="muted" style="font-size:11.5px">"Click a person or pet to open all their photos"</span>
                            </div>
                            <div class="people-grid search-people-grid">
                                {plist.into_iter().take(24).map(|c| {
                                    let cid = c.cluster_id.clone();
                                    let name_lbl = c.name.clone().unwrap_or_else(|| if c.entity_type == "pet" { "Unnamed pet".to_string() } else { "Add a name".to_string() });
                                    let init = name_lbl.chars().next().unwrap_or('?').to_uppercase().to_string();
                                    view! {
                                        <button
                                            type="button"
                                            class="person-card"
                                            data-testid=format!("search-person-card-{}", cid)
                                            on:click=move |_| {
                                                if let Some(cb) = on_open_person {
                                                    cb.run(cid.clone());
                                                }
                                            }
                                        >
                                            <div class="face-avatar">
                                                {match c.cover_face_url {
                                                    Some(u) => view! { <img src=u alt="" /> }.into_any(),
                                                    None => view! { <span class="face-avatar-fallback">{init}</span> }.into_any(),
                                                }}
                                            </div>
                                            <div class="pc-name truncate">{name_lbl}</div>
                                            <div class="pc-sub tnum">{format!("{} faces", c.face_count)}</div>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        </div>
                    })
                }}
                {move || {
                    let list = hits.get();
                    let has_people = !people_hits.get().is_empty();
                    if list.is_empty() && !has_people {
                        return view! { <div class="empty-card">"Try searching a place, year, person, or text inside a receipt."</div> }.into_any();
                    }
                    if list.is_empty() {
                        return view! { <></> }.into_any();
                    }
                    let ids = std::rc::Rc::new(list.iter().map(|h| h.id.clone()).collect::<Vec<String>>());
                    view! {
                        <div node_ref=search_grid_ref class="cite-grid" data-testid="search-results-grid">
                            {list.into_iter().map(|h| {
                                let hid = h.id.clone();
                                let hid_attr = h.id.clone();
                                let hid_cls = h.id.clone();
                                let hid_sel = h.id.clone();
                                let hid_chk = h.id.clone();
                                let ord = std::rc::Rc::clone(&ids);
                                let ord2 = std::rc::Rc::clone(&ids);
                                view! {
                                    <div
                                        role="button"
                                        data-media-id=hid_attr
                                        class=move || if sel.selected_ids.get().contains(&hid_cls) { "cite-card is-selected" } else { "cite-card" }
                                        on:click=move |ev| {
                                            let id_c = hid.clone();
                                            let list = (*ord).clone();
                                            sel.handle_tile_click(&id_c, &list, &ev, || {
                                                on_open_lightbox.run((hid.clone(), (*ord).clone()));
                                            });
                                        }
                                    >
                                        <img class="cite-thumb" loading="lazy" draggable="false" src=h.thumb_url alt="" />
                                        <button
                                            type="button"
                                            class=move || if sel.selected_ids.get().contains(&hid_chk) { "sel-check is-on" } else { "sel-check" }
                                            aria-label="Select item"
                                            on:click=move |ev| {
                                                ev.stop_propagation();
                                                sel.toggle_single(&hid_sel, &(*ord2), ev.shift_key());
                                            }
                                        />
                                        <div class="cite-cap">{h.snippet.unwrap_or(h.match_kind)}</div>
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                    }.into_any()
                }}
            </div>
        </div>
    }
}

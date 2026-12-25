use leptos::prelude::*;
use std::collections::HashSet;
use wasm_bindgen::closure::Closure;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::{AutoLoadSentinel, SelectionActionBar};
use crate::icons::Icon;
use crate::models::{
    FaceScanStatus, MergeCandidateRecord, PersonClusterRecord, PersonFaceSample, SmartScanStatus,
    TimelineGridMode, TimelineItemDescriptor,
};
use crate::selection::{
    install_marquee_drag, register_grid_shortcuts, ClientRectBox, GridShortcutsBridge,
    MarqueeOverlay, SelectionController,
};
use crate::tauri::{format_comma_int, tauri_call, tauri_invoke, tauri_invoke_unit, tauri_listen};
use crate::wasm_dsp::pack_justified_rows;

const SUGGESTED_MATCH_THRESHOLD: f64 = 0.45;

pub(crate) fn is_suggested_match(similarity: f64) -> bool {
    similarity >= SUGGESTED_MATCH_THRESHOLD
}

/// Only show match % badge on genuine likely face matches (`>= 45%`);
/// keep low-similarity / unclear faces visible in the merge picker without false match/possible pills.
pub(crate) fn face_match_badge(similarity: f64) -> Option<(i32, String)> {
    if !similarity.is_finite() || similarity < SUGGESTED_MATCH_THRESHOLD {
        return None;
    }
    let pct = (similarity.clamp(0.0, 1.0) * 100.0).round() as i32;
    Some((pct, format!("{pct}% match")))
}

pub fn normalize_people_search_query(raw: &str) -> String {
    let q = raw.trim().to_lowercase();
    if let Some(rest) = q.strip_prefix("person:") {
        rest.trim().to_string()
    } else {
        q
    }
}

pub fn filter_people_clusters(
    clusters: &[PersonClusterRecord],
    raw_query: &str,
) -> Vec<PersonClusterRecord> {
    let q = normalize_people_search_query(raw_query);
    if q.is_empty() {
        return clusters.to_vec();
    }
    clusters
        .iter()
        .filter(|c| {
            let name_match = c
                .name
                .as_deref()
                .map(|n| n.to_lowercase().contains(&q))
                .unwrap_or(false);
            let type_match = (q == "pet" || q == "pets") && c.entity_type == "pet";
            name_match || type_match
        })
        .cloned()
        .collect()
}

#[component]
pub fn PeopleGridView(
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
    #[prop(into)] on_mutated: Callback<()>,
    #[prop(optional)] search_query: Option<Signal<String>>,
    #[prop(optional)] open_cluster_id: Option<RwSignal<Option<String>>>,
    #[prop(optional, into)] on_clear_search: Option<Callback<()>>,
    #[prop(optional, into)] on_search_all_photos: Option<Callback<String>>,
) -> impl IntoView {
    let clusters = RwSignal::new(Vec::<PersonClusterRecord>::new());
    let visible_limit = RwSignal::new(120usize);
    let selected_id = open_cluster_id.unwrap_or_else(|| RwSignal::new(None::<String>));
    let show_pets = RwSignal::new(false);
    let include_hidden = RwSignal::new(false);
    let scan_status = RwSignal::new(None::<FaceScanStatus>);
    let smart_scan = use_context::<RwSignal<Option<SmartScanStatus>>>()
        .unwrap_or_else(|| RwSignal::new(None));
    let reclustering = RwSignal::new(false);
    let resetting = RwSignal::new(false);
    let confirm_rebuild = RwSignal::new(false);
    let status_msg = RwSignal::new(None::<String>);
    let query_sig = search_query.unwrap_or_else(|| Signal::derive(String::new));
    let has_search_query = Memo::new(move |_| !normalize_people_search_query(&query_sig.get()).is_empty());

    let reload = move || {
        let sp = show_pets.get_untracked() || has_search_query.get_untracked();
        let ih = include_hidden.get_untracked();
        spawn_local(async move {
            if let Ok(list) = tauri_invoke::<_, Vec<PersonClusterRecord>>(
                "people_list_clusters",
                &serde_json::json!({ "showPets": sp, "includeHidden": ih }),
            )
            .await
            {
                clusters.set(list);
            }
            if let Ok(st) = tauri_call::<FaceScanStatus>("people_get_scan_status").await {
                scan_status.set(Some(st));
            }
        });
    };

    Effect::new(move |_| {
        let _ = show_pets.get();
        let _ = include_hidden.get();
        let _ = has_search_query.get();
        reload();
    });

    let filtered_clusters = Memo::new(move |_| {
        filter_people_clusters(&clusters.get(), &query_sig.get())
    });

    let listener = StoredValue::new_local(tauri_listen::<FaceScanStatus>("people:scan-progress", move |st| {
        let done = !st.running && st.faces_in_run > 0;
        scan_status.set(Some(st));
        if done {
            reload();
        }
    }));
    on_cleanup(move || listener.update_value(|v| *v = None));

    let active_detail_key = Memo::new(move |_| {
        let sid = selected_id.get()?;
        clusters
            .with(|v| v.iter().any(|c| c.cluster_id == sid))
            .then_some(sid)
    });

    view! {
        <div class="page-scroll">
            {move || {
                if let Some(sid) = active_detail_key.get() {
                    if let Some(cluster) = clusters.with_untracked(|v| v.iter().find(|c| c.cluster_id == sid).cloned()) {
                        let has_other_people = clusters.with_untracked(|v| v.len() > 1);
                        return view! {
                            <PersonDetailView
                                cluster=cluster
                                has_other_people=has_other_people
                                on_back=move |_| { selected_id.set(None); reload(); }
                                on_updated=move |focus| {
                                    reload();
                                    on_mutated.run(());
                                    if let Some(fid) = focus {
                                        selected_id.set(Some(fid));
                                    }
                                }
                                on_open_lightbox=on_open_lightbox
                            />
                        }.into_any();
                    }
                }

                view! {
                    <div data-testid="people-grid-view" style="display:flex;flex-direction:column;gap:16px">
                        <div class="page-head" style="margin-bottom:0">
                            <div>
                                <h2>"People & Pets"</h2>
                                <div class="muted">"Automatically grouped people & pets across your drives"</div>
                            </div>
                        </div>

                        <div class="people-toolbar">
                            <div class="people-filters">
                                <label class="provider-row" style="cursor:pointer;width:auto">
                                    <input
                                        type="checkbox"
                                        prop:checked=move || show_pets.get()
                                        on:change=move |ev| show_pets.set(event_target_checked(&ev))
                                    />
                                    <span>"Pets"</span>
                                </label>
                                <label class="provider-row" style="cursor:pointer;width:auto">
                                    <input
                                        type="checkbox"
                                        prop:checked=move || include_hidden.get()
                                        on:change=move |ev| include_hidden.set(event_target_checked(&ev))
                                    />
                                    <span>"Show hidden"</span>
                                </label>
                                {move || {
                                    let count = clusters.with(|v| v.len());
                                    let faces_total = scan_status.with(|s| s.as_ref().map(|x| x.faces_total).unwrap_or(0));
                                    (count > 0).then(|| view! {
                                        <span class="people-summary-pill tnum">
                                            {format!("{} people · {} faces", format_comma_int(count as i64), format_comma_int(faces_total))}
                                        </span>
                                    })
                                }}
                            </div>

                            {move || {
                                let st = scan_status.get();
                                let scanning = st.as_ref().map(|x| x.running).unwrap_or(false);
                                let remaining_online = st.as_ref().map(|x| x.remaining_online).unwrap_or(0);
                                let faces_total = st.as_ref().map(|x| x.faces_total).unwrap_or(0);
                                view! {
                                    <div class="people-actions">
                                        {(faces_total > 0 && !scanning).then(|| view! {
                                            <>
                                                <button
                                                    type="button"
                                                    data-testid="people-recluster-btn"
                                                    class="btn btn-sm"
                                                    disabled=move || reclustering.get() || resetting.get()
                                                    on:click=move |_| {
                                                        reclustering.set(true);
                                                        spawn_local(async move {
                                                            let _ = tauri_call::<serde_json::Value>("people_recluster").await;
                                                            reclustering.set(false);
                                                            reload();
                                                        });
                                                    }
                                                ><Icon name="people" size=14 />"Refresh Groups"</button>
                                                {move || if confirm_rebuild.get() {
                                                    view! {
                                                        <div style="display:inline-flex;align-items:center;gap:6px">
                                                            <button
                                                                type="button"
                                                                class="btn btn-danger btn-sm"
                                                                disabled=move || resetting.get()
                                                                on:click=move |_| {
                                                                    confirm_rebuild.set(false);
                                                                    resetting.set(true);
                                                                    spawn_local(async move {
                                                                        if let Ok(ns) = tauri_call::<FaceScanStatus>("people_reset_scan").await {
                                                                            scan_status.set(Some(ns));
                                                                            status_msg.set(Some("Face index reset. Click Smart Scan Library to rebuild.".to_string()));
                                                                        }
                                                                        resetting.set(false);
                                                                        reload();
                                                                    });
                                                                }
                                                            >"Confirm Reset"</button>
                                                            <button
                                                                type="button"
                                                                class="btn btn-sm"
                                                                on:click=move |_| confirm_rebuild.set(false)
                                                            >"Cancel"</button>
                                                        </div>
                                                    }.into_any()
                                                } else {
                                                    view! {
                                                        <button
                                                            type="button"
                                                            class="btn btn-sm"
                                                            disabled=move || resetting.get() || reclustering.get()
                                                            on:click=move |_| confirm_rebuild.set(true)
                                                        ><Icon name="refresh" size=14 />"Reset Faces"</button>
                                                    }.into_any()
                                                }}
                                            </>
                                        })}

                                        {if scanning || smart_scan.get().is_some_and(|s| s.running) {
                                            view! {
                                                <button
                                                    type="button"
                                                    class="btn btn-danger btn-sm"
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
                                                    disabled=move || resetting.get()
                                                    on:click=move |_| {
                                                        let inc = show_pets.get_untracked();
                                                        spawn_local(async move {
                                                            if let Ok(st) = tauri_invoke::<_, SmartScanStatus>(
                                                                "smart_scan_run",
                                                                &serde_json::json!({ "includePets": inc }),
                                                            ).await {
                                                                smart_scan.set(Some(st));
                                                            }
                                                        });
                                                    }
                                                >
                                                    <Icon name="scan" size=15 />
                                                    {if remaining_online > 0 {
                                                        format!("Smart Scan ({} left)", format_comma_int(remaining_online))
                                                    } else {
                                                        "Smart Scan Library".to_string()
                                                    }}
                                                </button>
                                            }.into_any()
                                        }}
                                    </div>
                                }
                            }}
                        </div>

                        {move || {
                            let st = scan_status.get();
                            st.as_ref()
                                .filter(|s| s.running || s.last_error.is_some() || s.unscanned_offline > 0 || (s.total_online_eligible > 0 && s.remaining_online > 0))
                                .map(|s| {
                                    let pct = if s.total_online_eligible > 0 {
                                        ((s.scanned_online * 100) / s.total_online_eligible).clamp(0, 100)
                                    } else {
                                        0
                                    };
                                    view! {
                                        <div class="people-scan-card">
                                            <div class="psc-top">
                                                <div class="psc-title">
                                                    <strong>
                                                        {if s.running {
                                                            "Finding people & pets privately on this device…".to_string()
                                                        } else if s.remaining_online == 0 {
                                                            "People & pets up to date for connected drives".to_string()
                                                        } else {
                                                            format!("{} online photos waiting for Smart Scan", format_comma_int(s.remaining_online))
                                                        }}
                                                    </strong>
                                                    <span class="tnum muted">{format!("{} / {} ({pct}%)", format_comma_int(s.scanned_online), format_comma_int(s.total_online_eligible))}</span>
                                                </div>
                                                <div class="psc-bar"><div class=if s.running { "psc-fill is-active" } else { "psc-fill" } style=format!("width:{pct}%") /></div>
                                                {(s.unscanned_offline > 0).then(|| view! {
                                                    <div class="psc-sub">
                                                        {format!("{} photos live on disconnected hard drives — existing face clusters stay cached locally.", format_comma_int(s.unscanned_offline))}
                                                    </div>
                                                })}
                                                {s.last_error.clone().map(|e| view! { <div class="note error">{e}</div> })}
                                            </div>
                                        </div>
                                    }
                                })
                        }}

                        {move || status_msg.get().map(|m| view! { <div class="note good">{m}</div> })}

                        {move || {
                            let q_raw = query_sig.get();
                            let q_clean = q_raw.trim().to_string();
                            (!q_clean.is_empty()).then(|| {
                                let count = filtered_clusters.get().len();
                                let q_photos = q_clean.clone();
                                view! {
                                    <div class="people-search-banner" data-testid="people-search-banner">
                                        <span>{format!("{} matching “{}”", format_comma_int(count as i64), q_clean)}</span>
                                        {on_clear_search.map(|cb| view! {
                                            <button type="button" class="btn btn-sm" data-testid="people-clear-search-btn" on:click=move |_| cb.run(())>
                                                "Clear filter"
                                            </button>
                                        })}
                                        {on_search_all_photos.map(|cb| {
                                            let qp = q_photos.clone();
                                            view! {
                                                <button type="button" class="btn btn-sm" data-testid="people-search-photos-btn" on:click=move |_| cb.run(qp.clone())>
                                                    "Search all photos instead"
                                                </button>
                                            }
                                        })}
                                    </div>
                                }
                            })
                        }}

                        {move || {
                            let all_empty = clusters.with(|v| v.is_empty());
                            let list = filtered_clusters.get();
                            if all_empty {
                                view! { <div class="empty-state">"No people detected yet. Click “Smart Scan Library” above or in the sidebar."</div> }.into_any()
                            } else if list.is_empty() {
                                let q_raw = query_sig.get().trim().to_string();
                                let q_photos = q_raw.clone();
                                view! {
                                    <div class="empty-card" data-testid="people-search-empty">
                                        <div style="margin-bottom:10px">{format!("No people or pets match “{}”.", q_raw)}</div>
                                        <div style="display:inline-flex;gap:8px;flex-wrap:wrap;justify-content:center">
                                            {on_clear_search.map(|cb| view! {
                                                <button type="button" class="btn btn-sm" on:click=move |_| cb.run(())>"Clear filter"</button>
                                            })}
                                            {on_search_all_photos.map(|cb| {
                                                let qp = q_photos.clone();
                                                view! {
                                                    <button type="button" class="btn btn-primary btn-sm" on:click=move |_| cb.run(qp.clone())>"Search photos for this query"</button>
                                                }
                                            })}
                                        </div>
                                    </div>
                                }.into_any()
                            } else {
                                let total_people = list.len();
                                let cap = visible_limit.get().min(total_people);
                                let shown: Vec<PersonClusterRecord> = list.into_iter().take(cap).collect();
                                view! {
                                    <>
                                        <div class="people-grid">
                                            {shown.into_iter().map(|c| {
                                                let cid = c.cluster_id.clone();
                                                let testid = format!("person-card-{}", c.cluster_id);
                                                let init = c.name.as_deref().and_then(|n| n.chars().next()).unwrap_or('?').to_uppercase().to_string();
                                                let name_lbl = c.name.clone().unwrap_or_else(|| if c.entity_type == "pet" { "Unnamed pet".to_string() } else { "Add a name".to_string() });
                                                let is_unnamed = c.name.is_none();
                                                view! {
                                                    <button
                                                        type="button"
                                                        data-testid=testid
                                                        class=if c.hide_mode != "none" { "person-card is-hidden-mode" } else { "person-card" }
                                                        on:click=move |_| selected_id.set(Some(cid.clone()))
                                                    >
                                                        <div class="face-avatar">
                                                            {match c.cover_face_url {
                                                                Some(u) => view! { <img src=u alt="" /> }.into_any(),
                                                                None => view! { <span class="face-avatar-fallback">{init}</span> }.into_any(),
                                                            }}
                                                        </div>
                                                        <div class=if is_unnamed { "pc-name truncate is-unnamed" } else { "pc-name truncate" }>{name_lbl}</div>
                                                        <div class="pc-sub tnum">{format!("{} faces", c.face_count)}</div>
                                                    </button>
                                                }
                                            }).collect_view()}
                                        </div>
                                        <AutoLoadSentinel
                                            remaining=Signal::derive(move || filtered_clusters.get().len().saturating_sub(visible_limit.get()))
                                            on_more=move |_| visible_limit.update(|n| *n += 180)
                                        />
                                    </>
                                }.into_any()
                            }
                        }}
                    </div>
                }.into_any()
            }}
        </div>
    }
}

#[component]
fn PersonDetailView(
    cluster: PersonClusterRecord,
    has_other_people: bool,
    #[prop(into)] on_back: Callback<()>,
    #[prop(into)] on_updated: Callback<Option<String>>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
) -> impl IntoView {
    let tab = RwSignal::new("photos");
    let items = RwSignal::new(Vec::<TimelineItemDescriptor>::new());
    let faces = RwSignal::new(Vec::<PersonFaceSample>::new());
    let selected_faces = RwSignal::new(HashSet::<String>::new());
    let name_input = RwSignal::new(cluster.name.clone().unwrap_or_default());
    let merge_prompt = RwSignal::new(None::<(PersonClusterRecord, String)>);
    let merge_picker_open = RwSignal::new(false);
    let merge_candidates = RwSignal::new(Vec::<MergeCandidateRecord>::new());
    let merge_search = RwSignal::new(String::new());
    let merge_visible_limit = RwSignal::new(120usize);
    let selected_merge_ids = RwSignal::new(HashSet::<String>::new());
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let grid_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let visible_limit = RwSignal::new(80usize);
    let container_w = RwSignal::new(860.0_f64);
    let measure_grid_w = move || {
        if let Some(el) = grid_ref.get_untracked() {
            let html: &web_sys::HtmlElement = &el;
            let rect = html.get_bounding_client_rect();
            if rect.width() > 80.0 {
                let w = (rect.width() - 2.0).max(260.0);
                if (container_w.get_untracked() - w).abs() > 2.0 {
                    container_w.set(w);
                }
            }
        }
    };
    Effect::new(move |_| {
        let _ = grid_ref.get();
        let _ = items.get();
        measure_grid_w();
    });
    let resize_cb = StoredValue::new_local(None::<Closure<dyn FnMut()>>);
    Effect::new(move |_| {
        let Some(win) = web_sys::window() else {
            return;
        };
        let cb = Closure::<dyn FnMut()>::new(move || measure_grid_w());
        let _ = win.add_event_listener_with_callback("resize", cb.as_ref().unchecked_ref());
        resize_cb.set_value(Some(cb));
    });
    on_cleanup(move || {
        resize_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                if let Some(win) = web_sys::window() {
                    let _ = win.remove_event_listener_with_callback("resize", c.as_ref().unchecked_ref());
                }
            }
        });
    });
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));

    let cid = cluster.cluster_id.clone();
    let cid_load = cid.clone();
    let load_all = Callback::new(move |_: ()| {
        let id = cid_load.clone();
        spawn_local(async move {
            if let Ok(m) = tauri_invoke::<_, Vec<TimelineItemDescriptor>>("people_get_media", &serde_json::json!({ "clusterId": id })).await {
                items.set(m);
            }
            if let Ok(f) = tauri_invoke::<_, Vec<PersonFaceSample>>("people_get_faces", &serde_json::json!({ "clusterId": id })).await {
                faces.set(f);
            }
        });
    });

    Effect::new(move |_| {
        load_all.run(());
    });

    let cid_ren = cid.clone();
    let cid_merge = cid.clone();
    let cid_pick = cid.clone();
    let cid_split = cid.clone();
    let cid_hide = cid.clone();
    let cid_batch = cid.clone();
    let cluster_self = StoredValue::new(cluster.clone());

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || items.get_untracked().iter().map(|i| i.id.clone()).collect()),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        Callback::new(move |_| {
            load_all.run(());
            on_updated.run(None);
        }),
    );
    install_marquee_drag(grid_ref, sel, marquee_rect);

    view! {
        <div
            data-testid="person-detail-view"
            class=move || if sel.select_mode.get() { "select-mode-on" } else { "" }
            style="display:flex;flex-direction:column;gap:14px"
        >
            <SelectionActionBar
                sel=sel
                on_mutated=move |_| {
                    load_all.run(());
                    on_updated.run(None);
                }
                on_open_slideshow=start_slideshow
            />
            <MarqueeOverlay rect=marquee_rect />
            <div class="fc-person-detail-hero fc-glass">
                <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1">
                    <button type="button" class="back-link" on:click=move |_| on_back.run(())>
                        <Icon name="chevronLeft" size=15 />"People"
                    </button>
                    <div class="face-avatar" style="width:50px;height:50px;margin:0;flex:none">
                        {cluster.cover_face_url.map(|u| view! { <img src=u alt="" /> })}
                    </div>
                    <form
                        on:submit=move |ev| {
                            ev.prevent_default();
                            let n = name_input.get_untracked().trim().to_string();
                            if n.is_empty() { return; }
                            let id = cid_ren.clone();
                            spawn_local(async move {
                                if let Ok(v) = tauri_invoke::<_, serde_json::Value>(
                                    "people_rename",
                                    &serde_json::json!({ "clusterId": id, "name": n, "confirmMerge": false }),
                                ).await {
                                    if v.get("status").and_then(|x| x.as_str()) == Some("merge_required") {
                                        if let Ok(tc) = serde_json::from_value::<PersonClusterRecord>(v["targetCluster"].clone()) {
                                            merge_prompt.set(Some((tc, n)));
                                        }
                                    } else {
                                        on_updated.run(None);
                                    }
                                }
                            });
                        }
                        style="display:flex;gap:6px;align-items:center"
                    >
                        <input
                            type="text"
                            class="input"
                            placeholder="Add a name…"
                            prop:value=move || name_input.get()
                            on:input=move |ev| name_input.set(event_target_value(&ev))
                            style="font-size:15px;font-weight:600;max-width:220px"
                        />
                        <button type="submit" class="btn btn-accent-ghost btn-sm">"Save"</button>
                    </form>
                </div>

                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <button type="button" class=move || if tab.get() == "photos" { "pill is-active" } else { "pill" } on:click=move |_| tab.set("photos")>
                        {move || format!("Photos ({})", items.get().len())}
                    </button>
                    <button type="button" class=move || if tab.get() == "faces" { "pill is-active" } else { "pill" } on:click=move |_| tab.set("faces")>
                        {move || format!("Review Faces ({})", faces.get().len())}
                    </button>
                    {has_other_people.then(|| view! {
                        <button
                            type="button"
                            data-testid="open-merge-picker-btn"
                            class="btn btn-sm"
                            on:click=move |_| {
                                merge_picker_open.set(true);
                                merge_search.set(String::new());
                                merge_visible_limit.set(120);
                                selected_merge_ids.set(HashSet::new());
                                let id = cid_pick.clone();
                                spawn_local(async move {
                                    if let Ok(list) = tauri_invoke::<_, Vec<MergeCandidateRecord>>("people_get_merge_candidates", &serde_json::json!({ "clusterId": id })).await {
                                        merge_candidates.set(list);
                                    }
                                });
                            }
                        ><Icon name="people" size=14 />"Merge into…"</button>
                    })}
                    <select
                        class="input"
                        style="width:auto;padding:6px 28px 6px 10px"
                        prop:value=cluster.hide_mode
                        on:change=move |ev| {
                            let hm = event_target_value(&ev);
                            let id = cid_hide.clone();
                            spawn_local(async move {
                                let _ = tauri_invoke_unit("people_set_hide_mode", &serde_json::json!({ "clusterId": id, "hideMode": hm })).await;
                                on_updated.run(None);
                                if hm == "blocked" { on_back.run(()); }
                            });
                        }
                    >
                        <option value="none">"Visible"</option>
                        <option value="show_less">"Show less"</option>
                        <option value="blocked">"Hide person"</option>
                    </select>
                </div>
            </div>

            {move || if tab.get() == "faces" {
                let sel_cnt = selected_faces.get().len();
                view! {
                    <div style="display:flex;flex-direction:column;gap:10px">
                        {(sel_cnt > 0).then(|| {
                            let id = cid_split.clone();
                            view! {
                                <div class="selection-bar is-inline show">
                                    <span class="sb-count tnum">{format!("{sel_cnt} selected")}</span>
                                    <button type="button" on:click=move |_| {
                                        let fids: Vec<String> = selected_faces.get_untracked().into_iter().collect();
                                        let id2 = id.clone();
                                        spawn_local(async move {
                                            let _ = tauri_invoke_unit("people_split_faces", &serde_json::json!({ "clusterId": id2, "faceIds": fids })).await;
                                            selected_faces.set(HashSet::new());
                                            load_all.run(());
                                            on_updated.run(None);
                                        });
                                    }>"Split into separate person"</button>
                                    <button type="button" on:click=move |_| selected_faces.set(HashSet::new())>"Clear"</button>
                                </div>
                            }
                        })}
                        <div class="face-grid">
                            {faces.get().into_iter().map(|f| {
                                let fid = f.face_id.clone();
                                let fid_cls = f.face_id.clone();
                                view! {
                                    <button
                                        type="button"
                                        class=move || if selected_faces.get().contains(&fid_cls) { "face-tile is-selected" } else { "face-tile" }
                                        on:click=move |_| selected_faces.update(|s| {
                                            if !s.insert(fid.clone()) { s.remove(&fid); }
                                        })
                                    >
                                        <img src=f.face_url alt=f.filename />
                                    </button>
                                }
                            }).collect_view()}
                        </div>
                    </div>
                }.into_any()
            } else {
                let list = items.get();
                let total_items = list.len();
                let lim = visible_limit.get().min(total_items);
                let visible_slice = list[..lim].to_vec();
                let ids = std::rc::Rc::new(list.iter().map(|i| i.id.clone()).collect::<Vec<String>>());
                let (rows, total_h) = pack_justified_rows(&visible_slice, container_w.get().max(260.0), 200.0, 4.0, TimelineGridMode::Ar);
                view! {
                    <div style="display:flex;flex-direction:column;gap:14px">
                        <div
                            node_ref=grid_ref
                            class="justified-canvas"
                            style=format!("position:relative;height:{total_h}px;width:100%")
                        >
                            {rows.into_iter().flat_map(|r| r.boxes).enumerate().map(move |(idx, bx)| {
                                let id = bx.item.id.clone();
                                let id_attr = bx.item.id.clone();
                                let id_cls = bx.item.id.clone();
                                let id_sel = bx.item.id.clone();
                                let id_chk = bx.item.id.clone();
                                let ord = std::rc::Rc::clone(&ids);
                                let ord2 = std::rc::Rc::clone(&ids);
                                let load_attr = if idx < 36 { "eager" } else { "lazy" };
                                view! {
                                    <div
                                        class=move || if sel.selected_ids.get().contains(&id_cls) { "photo-tile is-selected" } else { "photo-tile" }
                                        data-media-id=id_attr
                                        style=format!("left:{}px;top:{}px;width:{}px;height:{}px;border-radius:8px", bx.x, bx.y, bx.width, bx.height)
                                        on:click=move |ev| {
                                            let id_c = id.clone();
                                            let list = (*ord).clone();
                                            sel.handle_tile_click(&id_c, &list, &ev, || {
                                                on_open_lightbox.run((id.clone(), (*ord).clone()));
                                            });
                                        }
                                    >
                                        <img src=bx.item.thumb_url loading=load_attr decoding="async" draggable="false" alt="" />
                                        <button
                                            type="button"
                                            class=move || if sel.selected_ids.get().contains(&id_chk) { "tile-select is-on" } else { "tile-select" }
                                            aria-label="Select item"
                                            on:click=move |ev| {
                                                ev.stop_propagation();
                                                sel.toggle_single(&id_sel, &(*ord2), ev.shift_key());
                                            }
                                        />
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                        <AutoLoadSentinel
                            remaining=Signal::derive(move || total_items.saturating_sub(visible_limit.get()))
                            on_more=move |_| visible_limit.update(|n| *n += 160)
                        />
                    </div>
                }.into_any()
            }}

            {move || merge_picker_open.get().then(|| {
                let q = merge_search.get().trim().to_lowercase();
                let list: Vec<MergeCandidateRecord> = merge_candidates
                    .get()
                    .into_iter()
                    .filter(|c| {
                        if q.is_empty() {
                            true
                        } else {
                            c.name.as_deref().unwrap_or("unnamed").to_lowercase().contains(&q)
                        }
                    })
                    .collect();
                let total_candidates = list.len();
                let cap = merge_visible_limit.get().min(total_candidates);
                let shown: Vec<MergeCandidateRecord> = list.into_iter().take(cap).collect();
                let suggested_ids: Vec<String> = shown
                    .iter()
                    .filter(|c| is_suggested_match(c.similarity))
                    .map(|c| c.cluster_id.clone())
                    .collect();
                let visible_ids: Vec<String> = shown.iter().map(|c| c.cluster_id.clone()).collect();
                let suggested_count = suggested_ids.len();
                let id_batch = cid_batch.clone();
                view! {
                    <div class="modal-backdrop" on:click=move |_| merge_picker_open.set(false)>
                        <div class="modal merge-picker-modal" data-testid="merge-picker-modal" on:click=move |ev| ev.stop_propagation()>
                            <div class="mp-head">
                                <div style="font-size:15px;font-weight:700">"Select groups to merge at once"</div>
                                <button type="button" class="btn btn-ghost btn-sm" on:click=move |_| merge_picker_open.set(false)><Icon name="x" size=14 /></button>
                            </div>
                            <input
                                type="search"
                                data-testid="merge-picker-search"
                                class="input"
                                placeholder="Filter by person name…"
                                prop:value=move || merge_search.get()
                                on:input=move |ev| {
                                    merge_search.set(event_target_value(&ev));
                                    merge_visible_limit.set(120);
                                }
                            />
                            <div class="mp-controls-row">
                                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                                    {(suggested_count > 0).then(|| {
                                        let sids = suggested_ids.clone();
                                        view! {
                                            <button
                                                type="button"
                                                data-testid="merge-select-suggested-btn"
                                                class="btn btn-sm"
                                                on:click=move |_| {
                                                    selected_merge_ids.update(|sel| {
                                                        for id in &sids {
                                                            sel.insert(id.clone());
                                                        }
                                                    });
                                                }
                                            >
                                                {format!("Select Suggested ({suggested_count})")}
                                            </button>
                                        }
                                    })}
                                    <button
                                        type="button"
                                        data-testid="merge-select-visible-btn"
                                        class="btn btn-sm btn-ghost"
                                        on:click=move |_| {
                                            let vids = visible_ids.clone();
                                            selected_merge_ids.update(|sel| {
                                                for id in &vids {
                                                    sel.insert(id.clone());
                                                }
                                            });
                                        }
                                    >
                                        {format!("Select Visible ({})", visible_ids.len())}
                                    </button>
                                    {move || (!selected_merge_ids.get().is_empty()).then(|| view! {
                                        <button
                                            type="button"
                                            class="btn btn-sm btn-ghost"
                                            on:click=move |_| selected_merge_ids.set(HashSet::new())
                                        >
                                            "Clear"
                                        </button>
                                    })}
                                </div>
                                <span class="mp-selected-pill tnum">
                                    {move || format!("{} selected", selected_merge_ids.get().len())}
                                </span>
                            </div>
                            <div class="mp-grid">
                                {if shown.is_empty() {
                                    view! {
                                        <div class="muted" style="grid-column:1/-1;padding:18px;text-align:center;font-size:12.5px">
                                            "No matching people groups found."
                                        </div>
                                    }.into_any()
                                } else {
                                    view! {
                                        <>
                                            {shown.into_iter().map(|c| {
                                                let cid_t = c.cluster_id.clone();
                                                let cid_c = c.cluster_id.clone();
                                                let cid_s = c.cluster_id.clone();
                                                let is_sel = move || selected_merge_ids.get().contains(&cid_c);
                                                let suggested = is_suggested_match(c.similarity);
                                                let badge = face_match_badge(c.similarity).map(|(_, text)| text);
                                                view! {
                                                    <button
                                                        type="button"
                                                        data-testid=format!("merge-candidate-{}", c.cluster_id)
                                                        class=move || match (is_sel(), suggested) {
                                                            (true, true) => "mp-card is-selected is-suggested",
                                                            (true, false) => "mp-card is-selected",
                                                            (false, true) => "mp-card is-suggested",
                                                            (false, false) => "mp-card",
                                                        }
                                                        on:click=move |_| selected_merge_ids.update(|s| {
                                                            if !s.insert(cid_t.clone()) { s.remove(&cid_t); }
                                                        })
                                                    >
                                                        <span class=move || if selected_merge_ids.get().contains(&cid_s) { "mp-check is-checked" } else { "mp-check" }>
                                                            <Icon name="check" size=11 />
                                                        </span>
                                                        <div class="face-avatar mp-avatar">
                                                            {c.cover_face_url.map(|u| view! { <img src=u loading="lazy" alt="" /> })}
                                                        </div>
                                                        <div class="mp-name truncate">{c.name.unwrap_or_else(|| "Unnamed".to_string())}</div>
                                                        <div class="mp-meta tnum">{format!("{} faces", c.face_count)}</div>
                                                        {badge.map(|b| view! {
                                                            <span class="mp-badge is-strong tnum" data-testid=format!("merge-match-pct-{}", c.cluster_id)>{b}</span>
                                                        })}
                                                    </button>
                                                }
                                            }).collect_view()}
                                            <AutoLoadSentinel
                                                remaining=Signal::derive(move || total_candidates.saturating_sub(merge_visible_limit.get()))
                                                on_more=move |_| merge_visible_limit.update(|n| *n += 120)
                                            />
                                        </>
                                    }.into_any()
                                }}
                            </div>
                            <div class="modal-foot">
                                <button type="button" class="btn btn-ghost" on:click=move |_| merge_picker_open.set(false)>"Cancel"</button>
                                <button
                                    type="button"
                                    class="btn btn-primary"
                                    disabled=move || selected_merge_ids.get().is_empty()
                                    on:click=move |_| {
                                        let src: Vec<String> = selected_merge_ids.get_untracked().into_iter().collect();
                                        let tgt = id_batch.clone();
                                        spawn_local(async move {
                                            let _ = tauri_invoke_unit("people_merge_batch", &serde_json::json!({ "sourceIds": src, "targetId": tgt })).await;
                                            merge_picker_open.set(false);
                                            load_all.run(());
                                            on_updated.run(None);
                                        });
                                    }
                                >
                                    {move || {
                                        let n = selected_merge_ids.get().len();
                                        if n > 0 { format!("Merge Selected ({n})") } else { "Merge Selected".to_string() }
                                    }}
                                </button>
                            </div>
                        </div>
                    </div>
                }
            })}

            {move || merge_prompt.get().map(|(target, pname)| {
                let id_c = cid_merge.clone();
                let sc = cluster_self.get_value();
                view! {
                    <div data-testid="merge-confirm-modal" class="modal-backdrop" on:click=move |_| merge_prompt.set(None)>
                        <div class="modal" style="width:400px" on:click=move |ev| ev.stop_propagation()>
                            <div style="font-size:17px;font-weight:700">"Is this the same person?"</div>
                            <div style="font-size:13px;color:var(--ink-2)">{format!("Merge all faces into {pname} ({} + {} faces)?", sc.face_count, target.face_count)}</div>
                            <div class="modal-foot">
                                <button type="button" class="btn btn-ghost" on:click=move |_| merge_prompt.set(None)>"Cancel"</button>
                                <button
                                    type="button"
                                    data-testid="confirm-merge-btn"
                                    class="btn btn-primary"
                                    on:click=move |_| {
                                        let id2 = id_c.clone();
                                        let n2 = pname.clone();
                                        spawn_local(async move {
                                            let _ = tauri_invoke::<_, serde_json::Value>("people_rename", &serde_json::json!({ "clusterId": id2, "name": n2, "confirmMerge": true })).await;
                                            merge_prompt.set(None);
                                            on_updated.run(None);
                                            on_back.run(());
                                        });
                                    }
                                >"Yes, same person"</button>
                            </div>
                        </div>
                    </div>
                }
            })}
        </div>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn face_match_badge_only_shows_on_true_matches_and_omits_non_matches() {
        assert_eq!(face_match_badge(0.916), Some((92, "92% match".to_string())));
        assert_eq!(face_match_badge(0.45), Some((45, "45% match".to_string())));
        assert_eq!(face_match_badge(1.04), Some((100, "100% match".to_string())));
        assert_eq!(face_match_badge(0.44), None);
        assert_eq!(face_match_badge(0.38), None);
        assert_eq!(face_match_badge(0.0), None);
        assert_eq!(face_match_badge(-0.15), None);
    }

    #[test]
    fn is_suggested_match_uses_expected_threshold() {
        assert!(!is_suggested_match(0.449));
        assert!(is_suggested_match(0.45));
        assert!(is_suggested_match(0.88));
    }

    #[test]
    fn filter_people_clusters_matches_names_and_person_prefix() {
        let mk = |id: &str, name: Option<&str>, entity: &str, faces: i64| PersonClusterRecord {
            cluster_id: id.to_string(),
            name: name.map(str::to_string),
            cover_face_id: None,
            cover_face_url: None,
            entity_type: entity.to_string(),
            hide_mode: "none".to_string(),
            face_count: faces,
        };
        let list = vec![
            mk("c1", Some("GunGun"), "human", 623),
            mk("c2", Some("Bhavya Jangid"), "human", 2034),
            mk("c3", Some("Rocky"), "pet", 45),
            mk("c4", None, "human", 100),
        ];
        let g = filter_people_clusters(&list, "gun");
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].cluster_id, "c1");
        let gp = filter_people_clusters(&list, "person:bhav");
        assert_eq!(gp.len(), 1);
        assert_eq!(gp[0].cluster_id, "c2");
        let pets = filter_people_clusters(&list, "pets");
        assert_eq!(pets.len(), 1);
        assert_eq!(pets[0].cluster_id, "c3");
        assert_eq!(filter_people_clusters(&list, "   ").len(), 4);
    }
}

use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::{
    DiagnosticsModal, KeyboardShortcutsModal, SetupGuideModal, SlideshowModal,
};
use crate::crystal_motion::{use_crystal_band, use_crystal_footer, Preset, Slot};
use crate::icons::Icon;
use crate::models::{
    AppStatusSnapshot, DedupeScanStatus, DrivesSnapshot, FaceScanStatus, FolderAlbumRecord,
    HiddenLockStatus, MapJumpTarget, NavSection, OfflineCacheStats, RealtimeScanStatus,
    SmartScanStatus, TierAProgress, TimelineBrowseLevel, TimelineFilter, TimelineGridMode,
};
use crate::selection::GridShortcutsBridge;
use crate::tauri::{
    format_comma_int, get_initial_theme, set_root_theme, tauri_call, tauri_call_unit, tauri_listen,
};
use crate::views::albums::{AlbumDetailView, AlbumsView, FolderAlbumDetailView, UtilitiesView};
use crate::views::community::{BugReportsView, SupportView};
use crate::views::drives::{DrivesView, DuplicatesView};
use crate::views::explore::{ExploreView, SearchView};
use crate::views::lightbox::LightboxModal;
use crate::views::people::PeopleGridView;
use crate::views::places::PlacesMapView;
use crate::views::sidebar::{AppleSidebar, SidebarSelectOpts};
use crate::views::studio::StudioView;
use crate::views::timeline::TimelineView;

#[component]
pub fn App() -> impl IntoView {
    let nav = RwSignal::new(NavSection::Photos);
    let filter = RwSignal::new(TimelineFilter::Library);
    let browse_level = RwSignal::new(TimelineBrowseLevel::Days);
    let grid_mode = RwSignal::new(TimelineGridMode::Ar);
    let row_height = RwSignal::new(165.0f64);
    let refresh_tick = RwSignal::new(0u64);

    let active_album_id = RwSignal::new(None::<String>);
    let active_folder = RwSignal::new(None::<FolderAlbumRecord>);
    let show_dupes = RwSignal::new(false);
    let map_focus = RwSignal::new(None::<MapJumpTarget>);

    let search_query = RwSignal::new(String::new());
    let search_input = RwSignal::new(String::new());
    let search_input_ref = NodeRef::<leptos::html::Input>::new();
    let open_person_id = RwSignal::new(None::<String>);
    let people_search_query = Signal::derive(move || {
        if nav.get() == NavSection::People {
            search_input.get()
        } else {
            String::new()
        }
    });

    let sidebar_collapsed = RwSignal::new(false);
    let content_inset = RwSignal::new(false);
    let rail_slot = RwSignal::new(Slot::LeftMid);
    let topbar_ref = NodeRef::<leptos::html::Header>::new();
    let dock_ref = NodeRef::<leptos::html::Footer>::new();
    let _topbar_island = use_crystal_band(topbar_ref, Preset::Top, Slot::TopCenter, "fotosk.crystal.topbar", None);
    let _dock_island = use_crystal_footer(dock_ref, Preset::Bottom, Slot::BottomCenter, "fotosk.crystal.dock", None);
    let is_fullscreen = RwSignal::new(false);
    let theme = RwSignal::new(get_initial_theme());
    set_root_theme(&theme.get_untracked());

    let app_status = RwSignal::new(None::<AppStatusSnapshot>);
    let drives_snap = RwSignal::new(DrivesSnapshot::default());
    let show_diagnostics = RwSignal::new(false);
    let show_setup = RwSignal::new(false);
    let show_shortcuts = RwSignal::new(false);
    let drives_sub_tab = RwSignal::new("library");
    provide_context(drives_sub_tab);
    let hidden_lock = RwSignal::new(HiddenLockStatus::default());
    provide_context(hidden_lock);
    let studio_open_id = RwSignal::new(None::<String>);
    let slideshow_ids = RwSignal::new(None::<Vec<String>>);
    let grid_select_mode = RwSignal::new(false);
    let grid_bridge = GridShortcutsBridge::new(grid_select_mode);
    provide_context(grid_bridge.clone());
    let start_slideshow = Callback::new(move |ids: Vec<String>| {
        if !ids.is_empty() {
            slideshow_ids.set(Some(ids));
        }
    });
    provide_context(start_slideshow);

    if let Some(doc_el) = web_sys::window().and_then(|w| w.document()).and_then(|d| d.document_element()) {
        let is_mac = web_sys::window()
            .and_then(|w| w.navigator().platform().ok())
            .map(|p| p.contains("Mac"))
            .unwrap_or(true);
        let _ = doc_el.set_attribute("data-platform", if is_mac { "darwin" } else { "win32" });
    }
    Effect::new(move |_| {
        let fs = is_fullscreen.get();
        if let Some(doc_el) = web_sys::window().and_then(|w| w.document()).and_then(|d| d.document_element()) {
            let _ = doc_el.set_attribute("data-fullscreen", if fs { "true" } else { "false" });
        }
    });

    // Lightbox shared overlay state
    let lightbox_id = RwSignal::new(None::<String>);
    let lightbox_queue = RwSignal::new(Vec::<String>::new());

    // Global background task statuses for persistent dock
    let bg_tier_a = RwSignal::new(None::<TierAProgress>);
    let bg_people = RwSignal::new(None::<FaceScanStatus>);
    let bg_dupes = RwSignal::new(None::<DedupeScanStatus>);
    let bg_cache = RwSignal::new(None::<OfflineCacheStats>);
    let bg_rt = RwSignal::new(None::<RealtimeScanStatus>);
    let bg_smart_scan = RwSignal::new(None::<SmartScanStatus>);
    provide_context(bg_smart_scan);

    let refresh_shell = move || {
        spawn_local(async move {
            if let Ok(st) = tauri_call::<AppStatusSnapshot>("app_get_status").await {
                app_status.set(Some(st));
            }
            if let Ok(ds) = tauri_call::<DrivesSnapshot>("drives_list").await {
                drives_snap.set(ds);
            }
        });
    };

    Effect::new(move |_| {
        refresh_shell();
        spawn_local(async move {
            if let Ok(fs) = tauri_call::<bool>("app_is_fullscreen").await {
                is_fullscreen.set(fs);
            }
            if let Ok(hl) = tauri_call::<HiddenLockStatus>("security_hidden_status").await {
                hidden_lock.set(hl);
            }
            if let Ok(ss) = tauri_call::<SmartScanStatus>("smart_scan_get_status").await {
                bg_smart_scan.set(Some(ss));
            }
            if let Ok(done) = tauri_call::<bool>("app_get_onboarding").await {
                if !done {
                    show_setup.set(true);
                }
            }
            if let Ok(cfg) = tauri_call::<serde_json::Value>("app_get_ui_audit_mode").await {
                if cfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                    if let Some(u) = cfg.get("diagUrl").and_then(|v| v.as_str()) {
                        crate::set_sync_diag_url(u.to_string());
                    }
                    run_wkwebview_ui_audit().await;
                }
            }
        });
    });

    // Global Tauri event listeners
    let l1 = StoredValue::new_local(tauri_listen::<bool>("app:fullscreen-changed", move |v| is_fullscreen.set(v)));
    let l2 = StoredValue::new_local(tauri_listen::<serde_json::Value>("app:toggle-sidebar", move |_| sidebar_collapsed.update(|v| *v = !*v)));
    let l3 = StoredValue::new_local(tauri_listen::<serde_json::Value>("drives:updated", move |_| {
        refresh_shell();
    }));
    let l4 = StoredValue::new_local(tauri_listen::<TierAProgress>("ai:tier-a-progress", move |p| {
        if !p.running && p.done { refresh_tick.update(|n| *n += 1); }
        bg_tier_a.set(Some(p));
    }));
    let l5 = StoredValue::new_local(tauri_listen::<FaceScanStatus>("people:scan-progress", move |p| bg_people.set(Some(p))));
    let l6 = StoredValue::new_local(tauri_listen::<DedupeScanStatus>("dupes:scan-progress", move |p| bg_dupes.set(Some(p))));
    let l7 = StoredValue::new_local(tauri_listen::<OfflineCacheStats>("drives:cache-progress", move |p| bg_cache.set(Some(p))));
    let prev_scanning = RwSignal::new(false);
    let l8 = StoredValue::new_local(tauri_listen::<RealtimeScanStatus>("drives:scan-status", move |p| {
        let was_scanning = prev_scanning.get_untracked();
        prev_scanning.set(p.scanning);
        if was_scanning && !p.scanning {
            refresh_shell();
            refresh_tick.update(|n| *n += 1);
        }
        bg_rt.set(Some(p));
    }));
    let l9 = StoredValue::new_local(tauri_listen::<SmartScanStatus>("smart-scan:progress", move |p| {
        if !p.running && p.done {
            refresh_shell();
            refresh_tick.update(|n| *n += 1);
        }
        bg_smart_scan.set(Some(p));
    }));

    // Global keyboard shortcuts (Apple Photos & Windows equivalents)
    let key_cb = StoredValue::new_local(None::<Closure<dyn FnMut(web_sys::KeyboardEvent)>>);
    let kb = grid_bridge.clone();
    Effect::new(move |_| {
        let Some(win) = web_sys::window() else { return; };
        let bridge_k = kb.clone();
        let cb = Closure::<dyn FnMut(web_sys::KeyboardEvent)>::new(move |ev: web_sys::KeyboardEvent| {
            let meta = ev.meta_key() || ev.ctrl_key();
            let k = ev.key();
            if meta && k.eq_ignore_ascii_case("f") {
                ev.prevent_default();
                if let Some(el) = search_input_ref.get() {
                    let h: &web_sys::HtmlInputElement = &el;
                    let _ = h.focus();
                    h.select();
                }
                return;
            }
            if meta && k == "\\" {
                ev.prevent_default();
                sidebar_collapsed.update(|v| *v = !*v);
                return;
            }

            let target_tag = ev
                .target()
                .and_then(|t| t.dyn_into::<web_sys::Element>().ok())
                .map(|el| el.tag_name())
                .unwrap_or_default();
            if matches!(target_tag.as_str(), "INPUT" | "TEXTAREA" | "SELECT") {
                return;
            }

            if slideshow_ids.get_untracked().is_some() {
                if k == "Escape" {
                    ev.prevent_default();
                    slideshow_ids.set(None);
                }
                return;
            }
            if show_shortcuts.get_untracked() {
                if k == "Escape" || k == "?" {
                    ev.prevent_default();
                    show_shortcuts.set(false);
                }
                return;
            }
            if lightbox_id.get_untracked().is_some() {
                return;
            }

            if k == "?" {
                ev.prevent_default();
                show_shortcuts.set(true);
                return;
            }
            if meta && k.eq_ignore_ascii_case("a") {
                if ev.shift_key() {
                    ev.prevent_default();
                    if let Some(cb) = bridge_k.on_clear.get_value() { cb(); }
                } else if bridge_k.grid_supports_select.get_untracked() {
                    ev.prevent_default();
                    if let Some(cb) = bridge_k.on_select_all.get_value() { cb(); }
                }
                return;
            }
            if k == "Escape" {
                if bridge_k.has_selection_count.get_untracked() > 0 || bridge_k.active_select_mode.get_untracked() {
                    ev.prevent_default();
                    if let Some(cb) = bridge_k.on_clear.get_value() { cb(); }
                }
                return;
            }
            if meta && (k == "=" || k == "+") {
                ev.prevent_default();
                row_height.update(|h| *h = (*h + 24.0).min(280.0));
                return;
            }
            if meta && (k == "-" || k == "_") {
                ev.prevent_default();
                row_height.update(|h| *h = (*h - 24.0).max(96.0));
                return;
            }
            if meta && nav.get_untracked() == NavSection::Photos {
                match k.as_str() {
                    "1" => { ev.prevent_default(); browse_level.set(TimelineBrowseLevel::Years); return; }
                    "2" => { ev.prevent_default(); browse_level.set(TimelineBrowseLevel::Months); return; }
                    "3" => { ev.prevent_default(); browse_level.set(TimelineBrowseLevel::Days); return; }
                    "4" => { ev.prevent_default(); browse_level.set(TimelineBrowseLevel::All); return; }
                    _ => {}
                }
            }
            if !bridge_k.grid_supports_select.get_untracked() {
                return;
            }
            if k == " " || k == "Spacebar" || k == "Enter" {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_open_focused.get_value() { cb(); }
            } else if k == "." {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_favorite.get_value() { cb(); }
            } else if (meta && k.eq_ignore_ascii_case("i")) || (!meta && k.eq_ignore_ascii_case("i")) {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_info_focused.get_value() { cb(); }
            } else if meta && k.eq_ignore_ascii_case("l") {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_hide.get_value() { cb(); }
            } else if meta && k.eq_ignore_ascii_case("r") {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_rotate.get_value() { cb(); }
            } else if k == "Delete" || (meta && k == "Backspace") {
                ev.prevent_default();
                if let Some(cb) = bridge_k.on_trash.get_value() { cb(); }
            }
        });
        let _ = win.add_event_listener_with_callback("keydown", cb.as_ref().unchecked_ref());
        key_cb.set_value(Some(cb));
    });

    on_cleanup(move || {
        l1.update_value(|v| *v = None);
        l2.update_value(|v| *v = None);
        l3.update_value(|v| *v = None);
        l4.update_value(|v| *v = None);
        l5.update_value(|v| *v = None);
        l6.update_value(|v| *v = None);
        l7.update_value(|v| *v = None);
        l8.update_value(|v| *v = None);
        l9.update_value(|v| *v = None);
        key_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                if let Some(win) = web_sys::window() {
                    let _ = win.remove_event_listener_with_callback("keydown", c.as_ref().unchecked_ref());
                }
            }
        });
    });

    let open_lightbox = Callback::new(move |(id, q): (String, Vec<String>)| {
        lightbox_queue.set(q);
        lightbox_id.set(Some(id));
    });

    let b_select = grid_bridge.clone();
    let b_sort = grid_bridge.clone();
    let b_year = grid_bridge.clone();
    let b_month = grid_bridge.clone();
    let b_years_list = grid_bridge.clone();
    let b_sub = grid_bridge.clone();
    let b_toggle_sel = grid_bridge.clone();

    let maybe_auto_lock_hidden = move |next_sec: NavSection, next_filt: TimelineFilter| {
        let was_hidden = nav.get_untracked() == NavSection::Photos
            && filter.get_untracked() == TimelineFilter::Archive;
        let staying_hidden = next_sec == NavSection::Photos && next_filt == TimelineFilter::Archive;
        if was_hidden && !staying_hidden {
            let hl = hidden_lock.get_untracked();
            if hl.auto_lock_on_leave && !hl.locked {
                hidden_lock.update(|s| s.locked = true);
                spawn_local(async move {
                    if let Ok(next) = tauri_call::<HiddenLockStatus>("security_lock_hidden").await {
                        hidden_lock.set(next);
                    }
                });
            }
        }
    };

    let navigate_to = move |section: NavSection, filt: TimelineFilter| {
        maybe_auto_lock_hidden(section, filt);
        if section != NavSection::Search {
            search_input.set(String::new());
        }
        open_person_id.set(None);
        nav.set(section);
        filter.set(filt);
        active_album_id.set(None);
        active_folder.set(None);
        show_dupes.set(false);
    };

    let header_title = move || -> String {
        match nav.get() {
            NavSection::Photos => filter.get().label().to_string(),
            NavSection::Explore => "Explore & Ask".to_string(),
            NavSection::People => "People & Pets".to_string(),
            NavSection::Places => "Places".to_string(),
            NavSection::Albums => {
                if active_album_id.get().is_some() {
                    "Album".to_string()
                } else if let Some(fa) = active_folder.get() {
                    fa.title
                } else {
                    "Albums".to_string()
                }
            }
            NavSection::Studio => "Edit Studio".to_string(),
            NavSection::Utilities => if show_dupes.get() { "Duplicates".to_string() } else { "Utilities".to_string() },
            NavSection::Drives => "Drives & Devices".to_string(),
            NavSection::Bugs => "Bug Reports".to_string(),
            NavSection::Support => "Support FOTOSK".to_string(),
            NavSection::Search => format!("Search · {}", search_query.get()),
        }
    };

    view! {
        <div
            id="app"
            class=move || {
                let mut cls = String::from("fc-root fc-app app");
                if sidebar_collapsed.get() {
                    cls.push_str(" side-collapsed");
                }
                if nav.get() == NavSection::Places {
                    cls.push_str(" is-places-fullbleed");
                }
                cls
            }
            data-rail-slot=move || rail_slot.get().id()
            data-rail-collapsed=move || if sidebar_collapsed.get() { "true" } else { "false" }
            data-content-inset=move || if content_inset.get() { "true" } else { "false" }
        >
            <a class="fc-skip" href="#canvas">"Skip to photos"</a>
            <div class="fc-canvas-grain" aria-hidden="true" />
            <div class="fc-win-drag" data-tauri-drag-region="" aria-hidden="true" />
            <div class="fc-sr-only" aria-live="polite">
                {move || format!("Navigation rail · {}", rail_slot.get().label())}
            </div>

            <main class="fc-canvas" id="canvas" tabindex="-1">
                <div class="fc-canvas__viewport">
                    {move || match nav.get() {
                        NavSection::Photos => view! {
                            <TimelineView
                                filter=filter.into()
                                grid_mode=grid_mode.into()
                                browse_level=browse_level.into()
                                row_height=row_height.into()
                                refresh_tick=refresh_tick.into()
                                on_set_browse_level=Callback::new(move |l| browse_level.set(l))
                                on_open_lightbox=open_lightbox
                                on_mutated=move |_| {
                                    refresh_tick.update(|n| *n += 1);
                                    refresh_shell();
                                }
                                on_open_drives=move |_| navigate_to(NavSection::Drives, TimelineFilter::Library)
                            />
                        }.into_any(),

                        NavSection::Explore => view! {
                            <ExploreView
                                on_open_lightbox=open_lightbox
                                on_search_tag=move |tag: String| {
                                    search_input.set(tag.clone());
                                    search_query.set(tag);
                                    nav.set(NavSection::Search);
                                }
                                on_mutated=move |_| {
                                    refresh_tick.update(|n| *n += 1);
                                    refresh_shell();
                                }
                            />
                        }.into_any(),

                        NavSection::People => view! {
                            <PeopleGridView
                                search_query=people_search_query
                                open_cluster_id=open_person_id
                                on_clear_search=Callback::new(move |_| {
                                    search_input.set(String::new());
                                    open_person_id.set(None);
                                })
                                on_search_all_photos=Callback::new(move |q: String| {
                                    search_input.set(q.clone());
                                    search_query.set(q);
                                    open_person_id.set(None);
                                    nav.set(NavSection::Search);
                                })
                                on_open_lightbox=open_lightbox
                                on_mutated=move |_| {
                                    refresh_tick.update(|n| *n += 1);
                                    refresh_shell();
                                }
                            />
                        }.into_any(),

                        NavSection::Places => view! {
                            <PlacesMapView
                                focus_target=map_focus.into()
                                on_back=move |_| navigate_to(NavSection::Photos, TimelineFilter::Library)
                                on_open_lightbox=open_lightbox
                            />
                        }.into_any(),

                        NavSection::Albums => {
                            if let Some(aid) = active_album_id.get() {
                                view! {
                                    <AlbumDetailView
                                        album_id=aid
                                        on_back=move |_| active_album_id.set(None)
                                        on_deleted=move |_| {
                                            active_album_id.set(None);
                                            refresh_shell();
                                        }
                                        on_open_lightbox=open_lightbox
                                    />
                                }.into_any()
                            } else if let Some(fa) = active_folder.get() {
                                view! {
                                    <FolderAlbumDetailView
                                        folder=fa
                                        on_back=move |_| active_folder.set(None)
                                        on_pinned_to_album=move |aid| {
                                            active_folder.set(None);
                                            active_album_id.set(Some(aid));
                                            refresh_shell();
                                        }
                                        on_open_lightbox=open_lightbox
                                    />
                                }.into_any()
                            } else {
                                view! {
                                    <AlbumsView
                                        on_open_album=move |aid| active_album_id.set(Some(aid))
                                        on_open_folder=move |fa| active_folder.set(Some(fa))
                                        on_navigate_filter=move |f| navigate_to(NavSection::Photos, f)
                                        on_go_library=move |_| navigate_to(NavSection::Photos, TimelineFilter::Library)
                                    />
                                }.into_any()
                            }
                        }

                        NavSection::Studio => view! {
                            <StudioView open_studio_id=studio_open_id />
                        }.into_any(),

                        NavSection::Utilities => {
                            if show_dupes.get() {
                                view! {
                                    <DuplicatesView
                                        on_open_lightbox=open_lightbox
                                        on_mutated=move |_| {
                                            refresh_tick.update(|n| *n += 1);
                                            refresh_shell();
                                        }
                                    />
                                }.into_any()
                            } else {
                                view! {
                                    <UtilitiesView
                                        on_open_filter=move |f| navigate_to(NavSection::Photos, f)
                                        on_open_duplicates=move |_| show_dupes.set(true)
                                        on_open_drives=move |_| navigate_to(NavSection::Drives, TimelineFilter::Library)
                                    />
                                }.into_any()
                            }
                        }

                        NavSection::Drives => view! {
                            <DrivesView
                                on_mutated=move |_| {
                                    refresh_tick.update(|n| *n += 1);
                                    refresh_shell();
                                }
                            />
                        }.into_any(),

                        NavSection::Bugs => view! { <BugReportsView /> }.into_any(),
                        NavSection::Support => view! { <SupportView /> }.into_any(),

                        NavSection::Search => view! {
                            <SearchView
                                query=search_query.into()
                                on_select_query=move |q: String| {
                                    search_input.set(q.clone());
                                    search_query.set(q);
                                }
                                on_open_lightbox=open_lightbox
                                on_open_person=Callback::new(move |cid: String| {
                                    search_input.set(String::new());
                                    open_person_id.set(Some(cid));
                                    nav.set(NavSection::People);
                                })
                            />
                        }.into_any(),
                    }}
                </div>
            </main>

            <div class="fc-snap-layer" aria-hidden="true" />
            <div class="fc-drag-shield" aria-hidden="true" />

            <header
                node_ref=topbar_ref
                class="fc-topbar fc-glass"
                id="topbar"
                data-chrome="library"
            >
                <button
                    type="button"
                    class="fc-topbar__drag"
                    data-drag-handle=""
                    data-tip="Drag bar to move · Double-click to reset"
                    title="Move top control capsule (double-click to reset)"
                    aria-label="Move top toolbar"
                >
                    <span />
                </button>
                <button
                    type="button"
                    data-testid="toggle-sidebar-btn"
                    class="fc-icon-btn fc-topbar__summon"
                    data-tip="Compact / Expand Sidebar (⌘\\)"
                    title=r"Toggle compact sidebar rail (Cmd+\)"
                    aria-label="Toggle sidebar"
                    on:click=move |_| sidebar_collapsed.update(|v| *v = !*v)
                >
                    <Icon name="sidebar" size=13 />
                </button>

                {move || if nav.get() == NavSection::Photos {
                    view! {
                        <>
                            <span class="ap-title fc-sr-only">{header_title}</span>
                            <div class="fc-seg timeline-segmented" role="tablist" aria-label="Timeline granularity">
                                {[
                                    (TimelineBrowseLevel::Years, "Years"),
                                    (TimelineBrowseLevel::Months, "Months"),
                                    (TimelineBrowseLevel::Days, "Days"),
                                    (TimelineBrowseLevel::All, "All Photos"),
                                ].into_iter().map(|(lvl, lbl)| view! {
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected=move || if browse_level.get() == lvl { "true" } else { "false" }
                                        class=move || if browse_level.get() == lvl { "is-active" } else { "" }
                                        on:click=move |_| browse_level.set(lvl)
                                    >{lbl}</button>
                                }).collect_view()}
                            </div>

                            <hr class="fc-divider-vertical" />

                            <div class="fc-zoom">
                                <button
                                    type="button"
                                    class="fc-btn fc-btn--icon fc-btn--sm fc-btn--ghost"
                                    aria-label="Smaller thumbnails"
                                    title="Smaller thumbnails (Cmd+-)"
                                    on:click=move |_| row_height.update(|h| *h = (*h - 24.0).max(96.0))
                                >
                                    <Icon name="photos" size=12 />
                                </button>
                                <input
                                    class="fc-slider"
                                    type="range"
                                    min="96"
                                    max="280"
                                    step="12"
                                    prop:value=move || row_height.get()
                                    style=move || format!("--slider-fill:{:.1}%", ((row_height.get() - 96.0) / 184.0 * 100.0).clamp(0.0, 100.0))
                                    on:input=move |ev| {
                                        if let Ok(v) = event_target_value(&ev).parse::<f64>() {
                                            row_height.set(v);
                                        }
                                    }
                                    aria-label="Grid thumbnail size"
                                />
                                <button
                                    type="button"
                                    class=move || if grid_mode.get() == TimelineGridMode::Square { "fc-btn fc-btn--icon fc-btn--sm is-on timeline-grid-toggle is-square" } else { "fc-btn fc-btn--icon fc-btn--sm fc-btn--ghost timeline-grid-toggle" }
                                    aria-label="Toggle Aspect Ratio vs Square Grid"
                                    title="Toggle Aspect Ratio vs Square Grid"
                                    on:click=move |_| grid_mode.update(|g| *g = if *g == TimelineGridMode::Ar { TimelineGridMode::Square } else { TimelineGridMode::Ar })
                                >
                                    <Icon name=if grid_mode.get() == TimelineGridMode::Ar { "aspectRect" } else { "apps" } size=12 />
                                </button>
                            </div>

                            <hr class="fc-divider-vertical" />

                            <select
                                data-testid="timeline-sort-select"
                                class="fc-topbar-select"
                                aria-label="Sort order"
                                title="Sort photos"
                                prop:value=move || b_sort.sort_mode.get()
                                on:change=move |ev| b_sort.sort_mode.set(event_target_value(&ev))
                            >
                                <option value="newest">"Newest"</option>
                                <option value="oldest">"Oldest"</option>
                                <option value="filename">"A–Z"</option>
                            </select>
                            <select
                                data-testid="timeline-year-select"
                                class="fc-topbar-select"
                                aria-label="Filter by year"
                                title="Filter by year (photos & videos)"
                                prop:value=move || b_year.year_filter.get()
                                on:change=move |ev| b_year.year_filter.set(event_target_value(&ev))
                            >
                                <option value="all">"All Yrs"</option>
                                {move || {
                                    b_years_list
                                        .available_years
                                        .get()
                                        .into_iter()
                                        .map(|y| {
                                            let y_val = y.clone();
                                            view! { <option value=y_val>{y}</option> }
                                        })
                                        .collect_view()
                                }}
                            </select>
                            <select
                                data-testid="timeline-month-select"
                                class="fc-topbar-select"
                                aria-label="Filter by month"
                                title="Filter by month (photos & videos)"
                                prop:value=move || b_month.month_filter.get()
                                on:change=move |ev| b_month.month_filter.set(event_target_value(&ev))
                            >
                                <option value="all">"All Mo"</option>
                                <option value="01">"Jan"</option>
                                <option value="02">"Feb"</option>
                                <option value="03">"Mar"</option>
                                <option value="04">"Apr"</option>
                                <option value="05">"May"</option>
                                <option value="06">"Jun"</option>
                                <option value="07">"Jul"</option>
                                <option value="08">"Aug"</option>
                                <option value="09">"Sep"</option>
                                <option value="10">"Oct"</option>
                                <option value="11">"Nov"</option>
                                <option value="12">"Dec"</option>
                            </select>
                            <select
                                data-testid="timeline-subfilter-select"
                                class="fc-topbar-select"
                                aria-label="Filter items"
                                title="Filter media type"
                                prop:value=move || b_sub.sub_filter.get()
                                on:change=move |ev| b_sub.sub_filter.set(event_target_value(&ev))
                            >
                                <option value="all">"All"</option>
                                <option value="photos">"Photos"</option>
                                <option value="videos">"Videos"</option>
                                <option value="favorites">"Favorites"</option>
                                <option value="edited">"Edited"</option>
                            </select>
                        </>
                    }.into_any()
                } else {
                    view! {
                        <div class="fc-topbar__ctx">
                            <span class="ap-title fc-topbar__view">{header_title}</span>
                            {move || app_status.get().map(|st| view! {
                                <span class="fc-topbar__count tnum">
                                    {format!("{} · {}/{} drives", format_comma_int(st.media_count), st.online_volumes_count, st.volumes_count)}
                                </span>
                            })}
                        </div>
                    }.into_any()
                }}

                {move || b_select.grid_supports_select.get().then(|| view! {
                    <button
                        type="button"
                        data-testid="toggle-select-mode-btn"
                        class=move || if b_toggle_sel.active_select_mode.get() { "fc-topbar__action is-active" } else { "fc-topbar__action" }
                        title="Select photos (click or drag across grid · Esc to cancel)"
                        on:click=move |_| {
                            let cur = b_toggle_sel.active_select_mode.get_untracked();
                            if cur {
                                if let Some(cb) = b_toggle_sel.on_clear.get_value() {
                                    cb();
                                } else {
                                    b_toggle_sel.active_select_mode.set(false);
                                }
                            } else {
                                b_toggle_sel.active_select_mode.set(true);
                            }
                        }
                    >
                        {move || {
                            let cnt = b_toggle_sel.has_selection_count.get();
                            if b_toggle_sel.active_select_mode.get() {
                                if cnt > 0 { format!("Done ({cnt})") } else { "Done".to_string() }
                            } else {
                                "Select".to_string()
                            }
                        }}
                    </button>
                })}

                <button
                    type="button"
                    data-testid="shortcuts-btn"
                    class="fc-icon-btn"
                    style="width:24px;height:24px;font-size:11px;font-weight:600"
                    title="Keyboard & Selection Shortcuts (?)"
                    on:click=move |_| show_shortcuts.set(true)
                >"?"</button>

                <form
                    class="fc-field fc-search"
                    on:submit=move |ev| {
                        ev.prevent_default();
                        let q = search_input.get_untracked().trim().to_string();
                        if nav.get_untracked() == NavSection::People {
                            open_person_id.set(None);
                            return;
                        }
                        if !q.is_empty() {
                            search_query.set(q);
                            nav.set(NavSection::Search);
                        }
                    }
                >
                    <span class="fc-field__icon"><Icon name="search" size=12 /></span>
                    <input
                        node_ref=search_input_ref
                        type="search"
                        data-testid="global-search-input"
                        placeholder=move || if nav.get() == NavSection::People { "Search people…" } else { "Search…" }
                        aria-label=move || if nav.get() == NavSection::People { "Search people & pets" } else { "Search library" }
                        prop:value=move || search_input.get()
                        on:input=move |ev| {
                            let val = event_target_value(&ev);
                            search_input.set(val);
                            if nav.get_untracked() == NavSection::People && open_person_id.get_untracked().is_some() {
                                open_person_id.set(None);
                            }
                        }
                    />
                    <span class="fc-search__hint"><kbd class="fc-kbd">"⌘F"</kbd></span>
                </form>
            </header>

            <AppleSidebar
                section=nav.read_only()
                photos_filter=filter.read_only()
                utilities_dup_mode=show_dupes.read_only()
                collapsed=sidebar_collapsed.read_only()
                theme=theme.read_only()
                rail_slot=rail_slot
                content_inset=content_inset
                on_select=Callback::new(move |(sec, opts): (NavSection, SidebarSelectOpts)| {
                    open_person_id.set(None);
                    if sec != NavSection::Search {
                        search_input.set(String::new());
                    }
                    if let Some(f) = opts.filter {
                        navigate_to(sec, f);
                    } else {
                        maybe_auto_lock_hidden(sec, TimelineFilter::Library);
                        nav.set(sec);
                        active_album_id.set(None);
                        active_folder.set(None);
                        show_dupes.set(opts.duplicates);
                    }
                })
                on_toggle_theme=Callback::new(move |_| {
                    let next = if theme.get_untracked() == "dark" { "light" } else { "dark" };
                    set_root_theme(next);
                    theme.set(next.to_string());
                })
                on_diagnostics=Callback::new(move |_| show_diagnostics.set(true))
                on_show_shortcuts=Callback::new(move |_| show_shortcuts.set(true))
                on_show_setup=Callback::new(move |_| show_setup.set(true))
                on_open_cloud=Callback::new(move |_| {
                    drives_sub_tab.set("cloud");
                    navigate_to(NavSection::Drives, TimelineFilter::Library);
                })
            />

            <footer node_ref=dock_ref class="fc-dock fc-glass" id="dock" data-testid="smart-scan-dock" aria-label="Smart Scan">
                <span class="fc-dock__grip" data-drag-handle="" title="Move bottom dock" aria-hidden="true">
                    <span />
                </span>
                {move || {
                    let ss = bg_smart_scan.get();
                    let ss_run = ss.as_ref().is_some_and(|x| x.running);
                    let sub_run = bg_tier_a.get().is_some_and(|x| x.running)
                        || bg_people.get().is_some_and(|x| x.running)
                        || bg_dupes.get().is_some_and(|x| x.running)
                        || bg_rt.get().is_some_and(|x| x.scanning);
                    let running = ss_run || sub_run;
                    let pct = ss.as_ref().map(|x| x.overall_pct).unwrap_or(0);
                    view! {
                        <button
                            type="button"
                            data-testid="smart-scan-btn"
                            class="fc-scan"
                            data-running=if running { "true" } else { "false" }
                            title="One click: sync connected drives, index scenes & text, detect faces, and check duplicates"
                            on:click=move |_| {
                                spawn_local(async move {
                                    if running {
                                        if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_stop").await {
                                            bg_smart_scan.set(Some(st));
                                        }
                                        let _ = tauri_call_unit("drives_stop_scan").await;
                                        let _ = tauri_call_unit("ai_stop_tier_a").await;
                                        let _ = tauri_call_unit("people_stop_scan").await;
                                        let _ = tauri_call_unit("dupes_stop_scan").await;
                                    } else {
                                        let _ = tauri_call_unit("smart_scan_run").await;
                                    }
                                });
                            }
                        >
                            <Icon name=if running { "stop" } else { "scan" } size=13 />
                            <span>{if running { "Stop Scan" } else { "Smart Scan" }}</span>
                            {running.then(|| view! { <span class="fc-scan__pct tnum">{format!("{pct}%")}</span> })}
                        </button>
                    }
                }}

                <ol class="fc-pipeline" aria-label="Pipeline stages">
                    {move || {
                        let ss = bg_smart_scan.get();
                        let stg_idx = ss.as_ref().filter(|s| s.running).map(|s| s.stage_index).unwrap_or(0);
                        let ss_done = ss.as_ref().is_some_and(|s| s.done && !s.running && !s.cancelled);
                        let rt_on = bg_rt.get().is_some_and(|x| x.scanning);
                        let ai_t = bg_tier_a.get();
                        let ai_on = ai_t.as_ref().is_some_and(|x| x.running);
                        let ai_pct = ai_t.as_ref().filter(|x| x.total > 0).map(|x| ((x.processed * 100) / x.total).clamp(0, 100)).unwrap_or(0);
                        let ppl = bg_people.get();
                        let ppl_on = ppl.as_ref().is_some_and(|x| x.running);
                        let ppl_pct = ppl.as_ref().filter(|x| x.total_online_eligible > 0).map(|x| ((x.scanned_online * 100) / x.total_online_eligible).clamp(0, 100)).unwrap_or(0);
                        let dup = bg_dupes.get();
                        let dup_on = dup.as_ref().is_some_and(|x| x.running);
                        let dup_pct = dup.as_ref().filter(|x| x.total > 0).map(|x| ((x.processed * 100) / x.total).clamp(0, 100)).unwrap_or(0);
                        let ss_pct = ss.as_ref().map(|x| x.overall_pct.clamp(0, 100)).unwrap_or(0);

                        let d_act = stg_idx == 1 || rt_on;
                        let s_act = stg_idx == 2 || ai_on;
                        let p_act = stg_idx == 3 || ppl_on;
                        let u_act = stg_idx == 4 || dup_on;

                        let d_done = ss_done || stg_idx > 1 || (!rt_on && drives_snap.get().volumes.iter().any(|v| v.is_online));
                        let s_done = ss_done || stg_idx > 2 || ai_t.as_ref().is_some_and(|x| !x.running && x.done);
                        let p_done = ss_done || stg_idx > 3 || ppl.as_ref().is_some_and(|x| !x.running && x.remaining_online == 0 && x.total_online_eligible > 0);
                        let u_done = ss_done || dup.as_ref().is_some_and(|x| !x.running && x.done);

                        view! {
                            <>
                                <li>
                                    <button type="button"
                                        class=if d_act { "fc-stage is-active" } else if d_done { "fc-stage is-done" } else { "fc-stage" }
                                        on:click=move |_| navigate_to(NavSection::Drives, TimelineFilter::Library)
                                        title="Open Drives & Devices"
                                    >
                                        <span class="fc-stage__icon"><Icon name="drives" size=13 /></span>
                                        <span class="fc-stage__label">"Drives"</span>
                                        <span class="fc-stage__bar"><i style=format!("--pct:{}%", if d_act { ss_pct.max(25) } else if d_done { 100 } else { 0 }) /></span>
                                    </button>
                                </li>
                                <li>
                                    <button type="button"
                                        class=if s_act { "fc-stage is-active" } else if s_done { "fc-stage is-done" } else { "fc-stage" }
                                        on:click=move |_| navigate_to(NavSection::Explore, TimelineFilter::Library)
                                        title="Open Explore & Scenes"
                                    >
                                        <span class="fc-stage__icon"><Icon name="photos" size=13 /></span>
                                        <span class="fc-stage__label">"Scenes"</span>
                                        <span class="fc-stage__bar"><i style=format!("--pct:{}%", if s_act { ai_pct.max(ss_pct).max(12) } else if s_done { 100 } else { 0 }) /></span>
                                    </button>
                                </li>
                                <li>
                                    <button type="button"
                                        class=if p_act { "fc-stage is-active" } else if p_done { "fc-stage is-done" } else { "fc-stage" }
                                        on:click=move |_| navigate_to(NavSection::People, TimelineFilter::Library)
                                        title="Open People & Pets"
                                    >
                                        <span class="fc-stage__icon"><Icon name="people" size=13 /></span>
                                        <span class="fc-stage__label">"Faces"</span>
                                        <span class="fc-stage__bar"><i style=format!("--pct:{}%", if p_act { ppl_pct.max(ss_pct).max(12) } else if p_done { 100 } else { 0 }) /></span>
                                    </button>
                                </li>
                                <li>
                                    <button type="button"
                                        class=if u_act { "fc-stage is-active" } else if u_done { "fc-stage is-done" } else { "fc-stage" }
                                        on:click=move |_| {
                                            maybe_auto_lock_hidden(NavSection::Utilities, TimelineFilter::Library);
                                            nav.set(NavSection::Utilities);
                                            show_dupes.set(true);
                                        }
                                        title="Open Duplicates"
                                    >
                                        <span class="fc-stage__icon"><Icon name="copy" size=13 /></span>
                                        <span class="fc-stage__label">"Dupes"</span>
                                        <span class="fc-stage__bar"><i style=format!("--pct:{}%", if u_act { dup_pct.max(ss_pct).max(12) } else if u_done { 100 } else { 0 }) /></span>
                                    </button>
                                </li>
                            </>
                        }
                    }}
                </ol>

                {move || {
                    let ss = bg_smart_scan.get();
                    let cache_warm = bg_cache.get().filter(|c| c.warming);
                    let online_cnt = app_status.get().map(|s| s.online_volumes_count).unwrap_or_else(|| {
                        drives_snap.get().volumes.iter().filter(|v| v.is_online && v.is_external).count() as i64
                    });

                    if let Some(s) = ss.as_ref().filter(|x| x.running) {
                        view! {
                            <div class="fc-dock__status tnum" id="dockStatus">
                                <span class="fc-dot fc-dot--pulse" />
                                <b>{format!("{} · {}%", s.stage_label, s.overall_pct)}</b>
                            </div>
                        }.into_any()
                    } else if let Some(cw) = cache_warm {
                        view! {
                            <div class="fc-dock__status tnum" id="dockStatus">
                                <span class="fc-dot fc-dot--amber" />
                                <b>{format!("Offline Cache {}/{}", format_comma_int(cw.warm_processed), format_comma_int(cw.warm_total))}</b>
                                <button
                                    type="button"
                                    class="fc-btn fc-btn--xs fc-btn--danger"
                                    on:click=move |_| spawn_local(async { let _ = tauri_call_unit("drives_stop_offline_cache").await; })
                                >"Stop"</button>
                            </div>
                        }.into_any()
                    } else if online_cnt > 0 {
                        view! {
                            <div class="fc-dock__status tnum" id="dockStatus">
                                <span class="fc-dot" />
                                <b>{format!("{online_cnt} Drive{} Synced", if online_cnt == 1 { "" } else { "s" })}</b>
                                <span class="fc-dock__text">"· All Clear"</span>
                            </div>
                        }.into_any()
                    } else {
                        view! {
                            <div class="fc-dock__status is-warn tnum" id="dockStatus">
                                <span class="fc-dot fc-dot--amber" />
                                <b>"Cached Mode"</b>
                                <span class="fc-dock__text">"· Connect Drive"</span>
                            </div>
                        }.into_any()
                    }
                }}
            </footer>

            {move || lightbox_id.get().map(|mid| {
                let sig = Signal::derive(move || lightbox_id.get().unwrap_or_default());
                let init_info = grid_bridge.open_with_info.get_untracked();
                grid_bridge.open_with_info.set(false);
                let _ = mid;
                view! {
                    <LightboxModal
                        media_id=sig
                        initial_show_info=init_info
                        on_close=move |_| lightbox_id.set(None)
                        on_navigate=move |delta| {
                            let cur = lightbox_id.get_untracked().unwrap_or_default();
                            let q = lightbox_queue.get_untracked();
                            if let Some(idx) = q.iter().position(|x| x == &cur) {
                                let next_idx = idx as i32 + delta;
                                if next_idx >= 0 && (next_idx as usize) < q.len() {
                                    lightbox_id.set(Some(q[next_idx as usize].clone()));
                                }
                            }
                        }
                        on_mutated=move |_| {
                            refresh_tick.update(|n| *n += 1);
                            refresh_shell();
                        }
                        on_open_on_map=move |(lat, lon, z)| {
                            lightbox_id.set(None);
                            map_focus.set(Some(MapJumpTarget { lat, lon, zoom: Some(z) }));
                            nav.set(NavSection::Places);
                        }
                        on_open_studio=Callback::new(move |sid: String| {
                            lightbox_id.set(None);
                            studio_open_id.set(Some(sid));
                            nav.set(NavSection::Studio);
                        })
                    />
                }
            })}

            {move || show_setup.get().then(|| view! {
                <SetupGuideModal
                    on_close=Callback::new(move |_| show_setup.set(false))
                    on_go_to_drives=Callback::new(move |_| {
                        show_setup.set(false);
                        navigate_to(NavSection::Drives, TimelineFilter::Library);
                    })
                />
            })}

            {move || show_diagnostics.get().then(|| view! {
                <DiagnosticsModal
                    on_close=Callback::new(move |_| show_diagnostics.set(false))
                    on_open_setup=Callback::new(move |_| {
                        show_diagnostics.set(false);
                        show_setup.set(true);
                    })
                    on_open_cloud=Callback::new(move |_| {
                        show_diagnostics.set(false);
                        drives_sub_tab.set("cloud");
                        navigate_to(NavSection::Drives, TimelineFilter::Library);
                    })
                />
            })}

            {move || show_shortcuts.get().then(|| view! {
                <KeyboardShortcutsModal on_close=Callback::new(move |_| show_shortcuts.set(false)) />
            })}

            {move || slideshow_ids.get().map(|ids| view! {
                <SlideshowModal media_ids=ids on_close=Callback::new(move |_| slideshow_ids.set(None)) />
            })}
        </div>
    }
}

async fn audit_sleep_ms(ms: i32) {
    let p = js_sys::Promise::new(&mut |resolve, _| {
        if let Some(w) = web_sys::window() {
            let _ = w.set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
        }
    });
    let _ = wasm_bindgen_futures::JsFuture::from(p).await;
}

fn audit_text(doc: &web_sys::Document, sel: &str) -> String {
    doc.query_selector(sel)
        .ok()
        .flatten()
        .and_then(|e| e.text_content())
        .unwrap_or_default()
}

fn audit_count(doc: &web_sys::Document, sel: &str) -> usize {
    doc.query_selector_all(sel).map(|n| n.length() as usize).unwrap_or(0)
}

fn audit_real_click(doc: &web_sys::Document, sel: &str) -> serde_json::Value {
    let Some(el) = doc.query_selector(sel).ok().flatten() else {
        return serde_json::json!({ "selector": sel, "found": false });
    };
    el.scroll_into_view();
    let rect = el.get_bounding_client_rect();
    let cx = rect.left() + rect.width() * 0.5;
    let cy = rect.top() + rect.height() * 0.5;
    let hit = doc.element_from_point(cx as f32, cy as f32);
    let hit_inside = hit
        .as_ref()
        .map(|h| el.contains(Some(h.unchecked_ref())))
        .unwrap_or(false);
    let hit_desc = hit
        .as_ref()
        .map(|h| {
            let cls = h.get_attribute("class").unwrap_or_default();
            format!("{}.{cls}", h.tag_name())
        })
        .unwrap_or_else(|| "none".to_string());
    let target: web_sys::Element = hit.unwrap_or_else(|| el.clone());

    for ev_name in ["mousedown", "mouseup", "click"] {
        let init = web_sys::MouseEventInit::new();
        init.set_bubbles(true);
        init.set_cancelable(true);
        init.set_button(0);
        init.set_client_x(cx as i32);
        init.set_client_y(cy as i32);
        if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict(ev_name, &init) {
            let _ = target.dispatch_event(&me);
        }
    }
    serde_json::json!({
        "selector": sel,
        "found": true,
        "w": rect.width().round(),
        "h": rect.height().round(),
        "hitInside": hit_inside,
        "hitTarget": hit_desc,
    })
}

fn audit_elem_desc(el: &web_sys::Element) -> String {
    let tag = el.tag_name().to_lowercase();
    let tid = el.get_attribute("data-testid").unwrap_or_default();
    let cls = el.get_attribute("class").unwrap_or_default();
    let txt: String = el
        .text_content()
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let short_txt: String = txt.chars().take(28).collect();
    if !tid.is_empty() {
        format!("{tag}[data-testid={tid}] ({short_txt})")
    } else if !cls.is_empty() {
        format!("{tag}.{cls} ({short_txt})")
    } else {
        format!("{tag} ({short_txt})")
    }
}

fn audit_inspect_layout(doc: &web_sys::Document) -> serde_json::Value {
    let mut controls: Vec<(web_sys::Element, f64, f64, f64, f64)> = Vec::new();
    let win = web_sys::window();
    let vw = win
        .as_ref()
        .and_then(|w| w.inner_width().ok())
        .and_then(|v| v.as_f64())
        .unwrap_or(1440.0);
    let vh = win
        .as_ref()
        .and_then(|w| w.inner_height().ok())
        .and_then(|v| v.as_f64())
        .unwrap_or(900.0);

    // Scope inspection to the topmost active overlay when open so background chrome isn't compared against modal/editor controls.
    let mut overlay_root: Option<web_sys::Element> = None;
    for ov_sel in [".ed-root", ".slideshow-backdrop", ".loc-modal-backdrop", ".modal-backdrop", "[data-testid='lightbox-modal']"] {
        if let Ok(list) = doc.query_selector_all(ov_sel) {
            for idx in (0..list.length()).rev() {
                if let Some(el) = list.get(idx).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
                    let r = el.get_bounding_client_rect();
                    if r.width() > 40.0 && r.height() > 40.0 {
                        overlay_root = Some(el);
                        break;
                    }
                }
            }
        }
        if overlay_root.is_some() {
            break;
        }
    }

    let query_nodes = if let Some(ref ov) = overlay_root {
        ov.query_selector_all("button, select, input, .ap-pill, .ed-seg, .ed-zoom-pill, .mp-card")
    } else {
        doc.query_selector_all(
            ".fc-topbar button, .fc-topbar select, .fc-topbar input, .fc-rail button, .fc-dock button, .fc-slot-menu button, .fc-utilities-flyout button, .ap-pill, .tab-row button, .people-toolbar button, .people-toolbar select, .selection-bar button, .places-view > button, .places-mode-pill button, .places-view .apple-search-pill, .bugs-tabs-bar button, .album-create-bar button, .album-create-bar input",
        )
    };

    if let Ok(nodes) = query_nodes {
        for i in 0..nodes.length() {
            let Some(el) = nodes.get(i).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) else {
                continue;
            };
            let r = el.get_bounding_client_rect();
            if r.width() < 2.0 || r.height() < 2.0 {
                continue;
            }
            if r.right() <= 0.0 || r.left() >= vw || r.bottom() <= 0.0 || r.top() >= vh {
                continue;
            }
            if let Some(cs) = win.as_ref().and_then(|w| w.get_computed_style(&el).ok()).flatten() {
                let vis = cs.get_property_value("visibility").unwrap_or_default();
                let op: f64 = cs.get_property_value("opacity").ok().and_then(|s| s.parse().ok()).unwrap_or(1.0);
                if vis == "hidden" || op < 0.05 {
                    continue;
                }
            }
            // Clip element bounds against any scrollable/overflow-clipping ancestor so off-fold scrolled cards are excluded cleanly.
            let mut l = r.left();
            let mut t = r.top();
            let mut rt = r.right();
            let mut b = r.bottom();
            let mut hidden_by_ancestor = false;
            let mut cur = el.parent_element();
            while let Some(anc) = cur {
                if anc.get_attribute("data-open").as_deref() == Some("false") {
                    hidden_by_ancestor = true;
                    break;
                }
                if let Some(acs) = win.as_ref().and_then(|w| w.get_computed_style(&anc).ok()).flatten() {
                    let oy = acs.get_property_value("overflow-y").unwrap_or_default();
                    let ox = acs.get_property_value("overflow-x").unwrap_or_default();
                    let clip_y = matches!(oy.as_str(), "auto" | "scroll" | "hidden" | "clip");
                    let clip_x = matches!(ox.as_str(), "auto" | "scroll" | "hidden" | "clip");
                    if clip_x || clip_y {
                        let ar = anc.get_bounding_client_rect();
                        if clip_x {
                            l = l.max(ar.left());
                            rt = rt.min(ar.right());
                        }
                        if clip_y {
                            t = t.max(ar.top());
                            b = b.min(ar.bottom());
                        }
                        if rt - l <= 1.0 || b - t <= 1.0 {
                            hidden_by_ancestor = true;
                            break;
                        }
                    }
                }
                if overlay_root.as_ref().map(|ov| ov.is_same_node(Some(anc.unchecked_ref()))).unwrap_or(false) {
                    break;
                }
                cur = anc.parent_element();
            }
            if hidden_by_ancestor {
                continue;
            }
            controls.push((el, l, t, rt, b));
        }
    }

    let mut overlaps = Vec::new();
    for i in 0..controls.len() {
        for j in (i + 1)..controls.len() {
            let (ref a, al, at, ar, ab) = controls[i];
            let (ref b, bl, bt, br, bb) = controls[j];
            if a.contains(Some(b.unchecked_ref())) || b.contains(Some(a.unchecked_ref())) {
                continue;
            }
            let ix = ar.min(br) - al.max(bl);
            let iy = ab.min(bb) - at.max(bt);
            if ix > 2.0 && iy > 2.0 {
                overlaps.push(serde_json::json!({
                    "a": audit_elem_desc(a),
                    "b": audit_elem_desc(b),
                    "overlapW": ix.round(),
                    "overlapH": iy.round(),
                    "aRect": [al.round(), at.round(), ar.round(), ab.round()],
                    "bRect": [bl.round(), bt.round(), br.round(), bb.round()],
                }));
            }
        }
    }

    let mut clipped = Vec::new();
    for (el, l, _t, r, _b) in &controls {
        let cls = el.get_attribute("class").unwrap_or_default();
        if cls.contains("truncate") || cls.contains("mp-card") || el.tag_name().eq_ignore_ascii_case("INPUT") {
            continue;
        }
        let sw = el.scroll_width();
        let cw = el.client_width();
        if cw > 0 && sw > cw + 3 {
            clipped.push(serde_json::json!({
                "el": audit_elem_desc(el),
                "scrollW": sw,
                "clientW": cw,
            }));
        }
        if *r > vw + 1.0 || *l < -1.0 {
            clipped.push(serde_json::json!({
                "el": audit_elem_desc(el),
                "offscreen": [l.round() as i32, r.round() as i32, vw as i32],
            }));
        }
    }

    let mut container_overflow = Vec::new();
    let bar_selectors: &[&str] = if overlay_root.is_some() {
        &[".ed-topbar", ".lightbox-header", ".loc-editor-modal", ".modal"]
    } else {
        &[".fc-topbar", ".fc-rail", ".fc-dock", ".selection-bar"]
    };
    for bar_sel in bar_selectors {
        if let Some(bar) = doc.query_selector(bar_sel).ok().flatten() {
            let br = bar.get_bounding_client_rect();
            if br.width() > 0.0 {
                for (el, _l, _t, _r, _b) in &controls {
                    let raw = el.get_bounding_client_rect();
                    if bar.contains(Some(el.unchecked_ref()))
                        && !el.is_same_node(Some(bar.unchecked_ref()))
                        && (raw.right() > br.right() + 2.0 || raw.left() < br.left() - 2.0)
                    {
                        container_overflow.push(serde_json::json!({
                            "bar": bar_sel,
                            "child": audit_elem_desc(el),
                            "barRect": [br.left().round(), br.right().round()],
                            "childRect": [raw.left().round(), raw.right().round()],
                        }));
                    }
                }
            }
        }
    }

    let mut broken_imgs = 0usize;
    let mut visible_imgs = 0usize;
    if let Ok(imgs) = doc.query_selector_all("img") {
        for i in 0..imgs.length() {
            if let Some(img) = imgs.get(i).and_then(|n| n.dyn_into::<web_sys::HtmlImageElement>().ok()) {
                let r = img.get_bounding_client_rect();
                if r.width() > 4.0 && r.height() > 4.0 && r.bottom() > 0.0 && r.top() < vh {
                    visible_imgs += 1;
                    if img.complete() && img.natural_width() == 0 {
                        broken_imgs += 1;
                    }
                }
            }
        }
    }

    serde_json::json!({
        "viewport": [vw.round(), vh.round()],
        "overlapCount": overlaps.len(),
        "overlaps": overlaps,
        "clippedCount": clipped.len(),
        "clipped": clipped,
        "containerOverflowCount": container_overflow.len(),
        "containerOverflow": container_overflow,
        "visibleImgs": visible_imgs,
        "brokenImgs": broken_imgs,
    })
}

async fn audit_capture(step_name: &str, width: Option<u32>, height: Option<u32>) {
    let _ = crate::tauri::tauri_invoke_unit(
        "app_audit_capture",
        &serde_json::json!({ "name": step_name, "width": width, "height": height }),
    )
    .await;
}

async fn run_wkwebview_ui_audit() {
    let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
        return;
    };
    audit_sleep_ms(1800).await;
    let _ = crate::tauri::tauri_invoke_unit(
        "app_log_diag",
        &serde_json::json!({ "kind": "audit", "message": "starting full WKWebView UI audit" }),
    )
    .await;

    let mut layout_checks: Vec<serde_json::Value> = Vec::new();
    let mut record_shot = async |shot_name: &str, width: Option<u32>, height: Option<u32>| {
        if width.is_some() && height.is_some() {
            audit_capture(shot_name, width, height).await;
            audit_sleep_ms(250).await;
        } else {
            audit_capture(shot_name, None, None).await;
        }
        let mut chk = audit_inspect_layout(&doc);
        if let Some(obj) = chk.as_object_mut() {
            obj.insert("shot".to_string(), serde_json::json!(shot_name));
        }
        crate::sync_diag("audit_layout", &chk.to_string());
        layout_checks.push(chk);
    };

    // Baseline Library at 1440x900 and minimum supported 1080x760 + collapsed sidebar
    record_shot("01_library_1440", Some(1440), Some(900)).await;

    // Verify floating Navigation & Drive Rail movable snap zones + free-roam + reset
    let _ = audit_real_click(&doc, "[data-testid='rail-slot-menu-btn']");
    audit_sleep_ms(180).await;
    let _ = audit_real_click(&doc, "[data-testid='slot-btn-right-top']");
    audit_sleep_ms(380).await;
    let rail_moved_right = doc
        .query_selector(".fc-app[data-rail-slot='right-top']")
        .ok()
        .flatten()
        .is_some();
    record_shot("01b_rail_right_top", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='rail-slot-menu-btn']");
    audit_sleep_ms(160).await;
    let _ = audit_real_click(&doc, "[data-testid='slot-btn-free']");
    audit_sleep_ms(180).await;
    let _ = audit_real_click(&doc, "[data-testid='rail-slot-menu-btn']");
    audit_sleep_ms(160).await;
    let _ = audit_real_click(&doc, "[data-testid='slot-btn-reset']");
    audit_sleep_ms(380).await;
    let rail_reset_left = doc
        .query_selector(".fc-app[data-rail-slot='left-mid']")
        .ok()
        .flatten()
        .is_some();

    record_shot("02_library_1080", Some(1080), Some(760)).await;
    let _ = audit_real_click(&doc, "[data-testid='toggle-sidebar-btn']");
    audit_sleep_ms(300).await;
    record_shot("03_library_1080_collapsed", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='nav-utilities-toggle']");
    audit_sleep_ms(220).await;
    record_shot("03b_collapsed_utilities_flyout", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='nav-utilities-toggle']");
    audit_sleep_ms(160).await;
    let _ = audit_real_click(&doc, "[data-testid='toggle-sidebar-btn']");
    audit_sleep_ms(300).await;
    audit_capture("00_restore_1440", Some(1440), Some(900)).await;
    audit_sleep_ms(250).await;

    // Library Years -> Months -> Days -> All Photos
    if let Ok(seg_btns) = doc.query_selector_all(".timeline-segmented button") {
        if let Some(b0) = seg_btns.get(0).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
            let r = b0.get_bounding_client_rect();
            let mi = web_sys::MouseEventInit::new();
            mi.set_bubbles(true); mi.set_button(0);
            mi.set_client_x((r.left() + r.width() * 0.5) as i32);
            mi.set_client_y((r.top() + r.height() * 0.5) as i32);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                let _ = b0.dispatch_event(&me);
            }
            audit_sleep_ms(450).await;
            record_shot("04_library_years", None, None).await;
        }
        if let Some(b1) = seg_btns.get(1).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
            let r = b1.get_bounding_client_rect();
            let mi = web_sys::MouseEventInit::new();
            mi.set_bubbles(true); mi.set_button(0);
            mi.set_client_x((r.left() + r.width() * 0.5) as i32);
            mi.set_client_y((r.top() + r.height() * 0.5) as i32);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                let _ = b1.dispatch_event(&me);
            }
            audit_sleep_ms(450).await;
            record_shot("05_library_months", None, None).await;
            // Verify clicking a Month summary card (prefer 2026-01 if present) opens Days with visible tiles (never blank)
            let target_card = doc
                .query_selector(".timeline-summary-card[data-month-key='2026-01']")
                .ok()
                .flatten()
                .or_else(|| doc.query_selector(".timeline-summary-card").ok().flatten());
            if let Some(card) = target_card {
                let r = card.get_bounding_client_rect();
                let mi = web_sys::MouseEventInit::new();
                mi.set_bubbles(true); mi.set_button(0);
                mi.set_client_x((r.left() + r.width() * 0.5) as i32);
                mi.set_client_y((r.top() + r.height() * 0.5) as i32);
                if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                    let _ = card.dispatch_event(&me);
                }
                audit_sleep_ms(950).await;
                let act_yr = doc
                    .query_selector(".date-scrubber")
                    .ok()
                    .flatten()
                    .and_then(|el| el.get_attribute("data-active-year"))
                    .unwrap_or_default();
                let tile_cnt = doc.query_selector_all(".photo-tile").map(|l| l.length()).unwrap_or(0);
                crate::sync_diag(
                    "months_click_to_days",
                    &format!("activeYear={act_yr}, visibleTiles={tile_cnt}"),
                );
                record_shot("05b_months_click_to_days", None, None).await;
            }
        }
        if let Some(b2) = seg_btns.get(2).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
            let r = b2.get_bounding_client_rect();
            let mi = web_sys::MouseEventInit::new();
            mi.set_bubbles(true); mi.set_button(0);
            mi.set_client_x((r.left() + r.width() * 0.5) as i32);
            mi.set_client_y((r.top() + r.height() * 0.5) as i32);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                let _ = b2.dispatch_event(&me);
            }
            audit_sleep_ms(500).await;
        }
    }

    // Expand collapsible Utilities drawer before iterating media & utility views
    let _ = audit_real_click(&doc, "[data-testid='nav-utilities-toggle']");
    audit_sleep_ms(220).await;

    let steps: [(&str, &str, i32); 22] = [
        ("24_duplicates", "[data-testid='nav-utility-duplicates']", 1200),
        ("11_people_grid", "[data-testid='nav-people']", 800),
        ("07_explore_categories", "[data-testid='nav-explore']", 600),
        ("09_explore_ask_photos", "[data-testid='explore-tab-ask']", 450),
        ("10_explore_ai_models", "[data-testid='explore-tab-ai']", 650),
        ("15_places_satellite", "[data-testid='nav-places']", 1000),
        ("18_albums", "[data-testid='nav-albums']", 600),
        ("27b_studio", "[data-testid='nav-studio']", 600),
        ("20_videos", "[data-testid='nav-media-videos']", 550),
        ("21_portrait", "[data-testid='nav-media-portrait']", 550),
        ("22_screenshots", "[data-testid='nav-media-screenshots']", 550),
        ("23_raw", "[data-testid='nav-media-raw']", 550),
        ("25_documents", "[data-testid='nav-utility-documents']", 550),
        ("26_hidden", "[data-testid='nav-utility-hidden']", 550),
        ("27_trash", "[data-testid='nav-utility-trash']", 550),
        ("28_drives_library", "[data-testid='nav-drives']", 750),
        ("28c_drives_cloud_settings", "[data-testid='drives-tab-cloud']", 500),
        ("29_drives_phone", "[data-testid='drives-tab-phone']", 450),
        ("30_drives_arrange", "[data-testid='drives-tab-arrange']", 450),
        ("31_utilities", "[data-testid='nav-utilities']", 450),
        ("34_bugs_browse", "[data-testid='nav-bugs']", 600),
        ("36_support", "[data-testid='nav-support']", 450),
    ];

    let mut trace = Vec::new();
    let mut dup_show_more = serde_json::Value::Null;
    let mut person_detail = serde_json::Value::Null;
    for (shot, sel, wait_ms) in steps {
        let before = audit_text(&doc, ".ap-title");
        let t0 = js_sys::Date::now();
        let click_info = audit_real_click(&doc, sel);
        audit_sleep_ms(wait_ms).await;
        let dt_ms = (js_sys::Date::now() - t0).round();
        let after = audit_text(&doc, ".ap-title");
        let dup_cards = audit_count(&doc, ".dup-card");
        let people_cards = audit_count(&doc, ".person-card");
        let empty_cnt = audit_count(&doc, ".empty-state");
        let has_fault = doc.get_element_by_id("fotosk-runtime-fault-banner").is_some();
        let fault_text = audit_text(&doc, "#fotosk-runtime-fault-banner");

        record_shot(shot, None, None).await;

        if sel == "[data-testid='nav-places']" {
            let _ = audit_real_click(&doc, "[data-testid='map-by-place-btn']");
            audit_sleep_ms(450).await;
            record_shot("16_places_by_place", None, None).await;
            let _ = audit_real_click(&doc, "[data-testid='places-mode-grid']");
            audit_sleep_ms(450).await;
            record_shot("17_places_grid", None, None).await;
            let _ = audit_real_click(&doc, "[data-testid='places-mode-satellite']");
            audit_sleep_ms(300).await;
            record_shot("15b_places_1080", Some(1080), Some(760)).await;
            audit_capture("00_restore_1440_places", Some(1440), Some(900)).await;
            audit_sleep_ms(220).await;
        }
        if sel == "[data-testid='nav-albums']" {
            if doc.query_selector(".album-card").ok().flatten().is_some() {
                let _ = audit_real_click(&doc, ".album-card");
                audit_sleep_ms(450).await;
                record_shot("19_album_detail", None, None).await;
                let _ = audit_real_click(&doc, "[data-testid='album-back-btn']");
                audit_sleep_ms(250).await;
            }
        }
        if sel == "[data-testid='nav-studio']" {
            record_shot("27c_studio_1080", Some(1080), Some(760)).await;
            audit_capture("00_restore_1440_studio", Some(1440), Some(900)).await;
            audit_sleep_ms(200).await;
            let _ = audit_real_click(&doc, "[data-testid='studio-add-library-btn']");
            audit_sleep_ms(350).await;
            record_shot("27d_studio_picker", None, None).await;
            let _ = audit_real_click(&doc, "[data-testid='studio-library-picker'] .btn-ghost");
            audit_sleep_ms(180).await;
        }
        if sel == "[data-testid='nav-drives']" {
            record_shot("28b_drives_1080", Some(1080), Some(760)).await;
            audit_capture("00_restore_1440_drives", Some(1440), Some(900)).await;
            audit_sleep_ms(220).await;
        }
        if sel == "[data-testid='nav-bugs']" {
            let _ = audit_real_click(&doc, "[data-testid='bugs-tab-report']");
            audit_sleep_ms(350).await;
            record_shot("35_bugs_report", None, None).await;
        }
        if sel == "[data-testid='nav-utility-duplicates']" && dup_cards > 0 {
            let set_top_click = audit_real_click(&doc, "[data-testid^='dup-set-top-']:not(.is-keeper)");
            audit_sleep_ms(300).await;
            let cards_after_top_pick = audit_count(&doc, ".dup-card");
            if let Ok(Some(sent)) = doc.query_selector(".auto-load-sentinel") {
                let _ = sent.scroll_into_view();
            }
            audit_sleep_ms(350).await;
            let after_sm = audit_count(&doc, ".dup-card");
            dup_show_more = serde_json::json!({
                "setTopPickClick": set_top_click,
                "cardsBeforeTopPick": dup_cards,
                "cardsAfterTopPick": cards_after_top_pick,
                "setTopPickNonDestructive": cards_after_top_pick == dup_cards,
                "autoLoadedMore": after_sm > cards_after_top_pick,
                "beforeCount": dup_cards,
                "afterCount": after_sm,
            });
        }
        if sel == "[data-testid='nav-people']" && people_cards > 0 {
            let mut people_search_ok = false;
            let mut people_search_count = 0usize;
            if let Some(inp) = doc.query_selector("[data-testid='global-search-input']").ok().flatten() {
                if let Ok(hi) = inp.clone().dyn_into::<web_sys::HtmlInputElement>() {
                    hi.set_value("gun");
                    let ev_i = web_sys::EventInit::new();
                    ev_i.set_bubbles(true);
                    if let Ok(ev) = web_sys::Event::new_with_event_init_dict("input", &ev_i) {
                        let _ = inp.dispatch_event(&ev);
                    }
                    if let Some(frm) = doc.query_selector("form.fc-search").ok().flatten() {
                        let sub_i = web_sys::EventInit::new();
                        sub_i.set_bubbles(true);
                        sub_i.set_cancelable(true);
                        if let Ok(sub_ev) = web_sys::Event::new_with_event_init_dict("submit", &sub_i) {
                            let _ = frm.dispatch_event(&sub_ev);
                        }
                    }
                    audit_sleep_ms(250).await;
                    people_search_count = audit_count(&doc, "[data-testid^='person-card-']");
                    people_search_ok = doc.query_selector("[data-testid='people-grid-view']").ok().flatten().is_some()
                        && doc.query_selector("[data-testid='search-view']").ok().flatten().is_none()
                        && people_search_count > 0
                        && people_search_count < people_cards;
                    record_shot("11b_people_search", None, None).await;
                    let _ = audit_real_click(&doc, "[data-testid='people-clear-search-btn']");
                    audit_sleep_ms(200).await;
                }
            }
            let pc_click = audit_real_click(&doc, "[data-testid^='person-card-']");
            audit_sleep_ms(450).await;
            let detail_open = doc.query_selector("[data-testid='person-detail-view']").ok().flatten().is_some();
            record_shot("12_person_detail", None, None).await;
            let _ = audit_real_click(&doc, "[data-testid='open-merge-picker-btn']");
            audit_sleep_ms(350).await;
            let merge_total = audit_count(&doc, "[data-testid^='merge-candidate-']");
            let merge_bad_badges = doc
                .query_selector_all("[data-testid^='merge-match-pct-']")
                .ok()
                .map(|nl| {
                    let mut bad = 0usize;
                    for i in 0..nl.length() {
                        if let Some(el) = nl.get(i).and_then(|n| n.text_content()) {
                            if el.contains("possible") || el.contains("low") {
                                bad += 1;
                            }
                        }
                    }
                    bad
                })
                .unwrap_or(0);
            record_shot("14_person_merge_picker", None, None).await;
            let _ = audit_real_click(&doc, ".modal .btn-ghost");
            audit_sleep_ms(150).await;
            let back_click = audit_real_click(&doc, ".back-link");
            audit_sleep_ms(250).await;
            let grid_back = doc.query_selector("[data-testid='people-grid-view']").ok().flatten().is_some();
            person_detail = serde_json::json!({
                "peopleSearchOk": people_search_ok,
                "peopleSearchCount": people_search_count,
                "cardClick": pc_click,
                "detailOpen": detail_open,
                "mergeTotalVisible": merge_total,
                "mergeBadBadges": merge_bad_badges,
                "backClick": back_click,
                "gridRestored": grid_back,
            });
        }
        let rec = serde_json::json!({
            "step": sel,
            "click": click_info,
            "before": before,
            "after": after,
            "dtMs": dt_ms,
            "dupCards": dup_cards,
            "peopleCards": people_cards,
            "emptyStates": empty_cnt,
            "hasFault": has_fault,
            "faultText": fault_text,
        });
        crate::sync_diag("audit_step", &rec.to_string());
        trace.push(rec);
    }

    // Test Library Diagnostics modal open & close
    let _ = audit_real_click(&doc, "[data-testid='diagnostics-btn']");
    audit_sleep_ms(450).await;
    let diag_open = doc.query_selector("[aria-label='Library Diagnostics']").ok().flatten().is_some();
    record_shot("32_diagnostics_modal", None, None).await;
    let _ = audit_real_click(&doc, "[aria-label='Library Diagnostics'] .btn");
    audit_sleep_ms(200).await;
    let diag_closed = doc.query_selector("[aria-label='Library Diagnostics']").ok().flatten().is_none();

    // Return to Library & test Light theme -> back to Dark -> Select Mode + SelectionActionBar + Shortcuts + Lightbox + Editor
    let _ = audit_real_click(&doc, "[data-testid='nav-photos']");
    audit_sleep_ms(900).await;
    let _ = audit_real_click(&doc, "[data-testid='theme-toggle-btn']");
    audit_sleep_ms(300).await;
    record_shot("06_library_light_theme", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='theme-toggle-btn']");
    audit_sleep_ms(300).await;

    // Exercise window drag region mousedown (verifies Tauri start_dragging ACL no longer throws unhandled_rejection)
    if let Some(hdr) = doc.query_selector(".fc-win-drag").ok().flatten() {
        let hr = hdr.get_bounding_client_rect();
        let h_init = web_sys::MouseEventInit::new();
        h_init.set_bubbles(true);
        h_init.set_cancelable(true);
        h_init.set_button(0);
        h_init.set_client_x((hr.left() + 20.0) as i32);
        h_init.set_client_y((hr.top() + 10.0) as i32);
        if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("mousedown", &h_init) {
            let _ = hdr.dispatch_event(&me);
        }
        if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("mouseup", &h_init) {
            let _ = hdr.dispatch_event(&me);
        }
    }
    audit_sleep_ms(150).await;

    // Toggle Select mode -> click tile #0 -> Shift+Click tile #3
    let _ = audit_real_click(&doc, "[data-testid='toggle-select-mode-btn']");
    audit_sleep_ms(150).await;
    let mut select_mode_count_1 = 0usize;
    let mut shift_range_count = 0usize;
    let mut opened_lb_during_select = true;
    let mut marquee_selected = 0usize;
    let mut marquee_saw_box = false;

    if let Ok(tiles) = doc.query_selector_all("[data-media-id]") {
        if let Some(n0) = tiles.get(0).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
            let r0 = n0.get_bounding_client_rect();
            let mi = web_sys::MouseEventInit::new();
            mi.set_bubbles(true);
            mi.set_cancelable(true);
            mi.set_button(0);
            mi.set_client_x((r0.left() + r0.width() * 0.5) as i32);
            mi.set_client_y((r0.top() + r0.height() * 0.5) as i32);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                let _ = n0.dispatch_event(&me);
            }
            audit_sleep_ms(150).await;
            select_mode_count_1 = audit_count(&doc, "[data-media-id].is-selected");
            opened_lb_during_select = doc.query_selector("[data-testid='lightbox-modal']").ok().flatten().is_some();
        }
        if let Some(n3) = tiles.get(3).and_then(|n| n.dyn_into::<web_sys::Element>().ok()) {
            let r3 = n3.get_bounding_client_rect();
            let mi = web_sys::MouseEventInit::new();
            mi.set_bubbles(true);
            mi.set_cancelable(true);
            mi.set_button(0);
            mi.set_shift_key(true);
            mi.set_client_x((r3.left() + r3.width() * 0.5) as i32);
            mi.set_client_y((r3.top() + r3.height() * 0.5) as i32);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("click", &mi) {
                let _ = n3.dispatch_event(&me);
            }
            audit_sleep_ms(200).await;
            shift_range_count = audit_count(&doc, "[data-media-id].is-selected");
            record_shot("04b_select_bar_1440", None, None).await;
            record_shot("04c_select_bar_1080", Some(1080), Some(760)).await;
            audit_capture("00_restore_1440b", Some(1440), Some(900)).await;
            audit_sleep_ms(200).await;
        }
    }

    // Press Esc to clear selection cleanly
    if let Some(win) = web_sys::window() {
        let ki = web_sys::KeyboardEventInit::new();
        ki.set_bubbles(true);
        ki.set_key("Escape");
        if let Ok(ke) = web_sys::KeyboardEvent::new_with_keyboard_event_init_dict("keydown", &ki) {
            let _ = win.dispatch_event(&ke);
        }
    }
    audit_sleep_ms(150).await;
    let cleared_count = audit_count(&doc, "[data-media-id].is-selected");

    // Marquee drag across tiles [0..2] on .timeline-scroll
    if let (Some(scroll_el), Ok(tiles)) = (
        doc.query_selector(".timeline-scroll").ok().flatten(),
        doc.query_selector_all("[data-media-id]"),
    ) {
        if let (Some(t0), Some(t2)) = (
            tiles.get(0).and_then(|n| n.dyn_into::<web_sys::Element>().ok()),
            tiles.get(2).and_then(|n| n.dyn_into::<web_sys::Element>().ok()),
        ) {
            let r0 = t0.get_bounding_client_rect();
            let r2 = t2.get_bounding_client_rect();
            let x0 = (r0.left() + 6.0) as i32;
            let y0 = (r0.top() + 6.0) as i32;
            let x1 = (r2.right() - 6.0) as i32;
            let y1 = (r2.bottom() - 6.0) as i32;
            let md = web_sys::MouseEventInit::new();
            md.set_bubbles(true); md.set_cancelable(true); md.set_button(0);
            md.set_client_x(x0); md.set_client_y(y0);
            if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("mousedown", &md) {
                let _ = scroll_el.dispatch_event(&me);
            }
            if let Some(win) = web_sys::window() {
                let mm = web_sys::MouseEventInit::new();
                mm.set_bubbles(true); mm.set_cancelable(true); mm.set_button(0);
                mm.set_client_x(x1); mm.set_client_y(y1);
                if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("mousemove", &mm) {
                    let _ = win.dispatch_event(&me);
                }
                audit_sleep_ms(60).await;
                marquee_saw_box = doc.query_selector("[data-testid='marquee-selection-box']").ok().flatten().is_some();
                let mu = web_sys::MouseEventInit::new();
                mu.set_bubbles(true); mu.set_cancelable(true); mu.set_button(0);
                mu.set_client_x(x1); mu.set_client_y(y1);
                if let Ok(me) = web_sys::MouseEvent::new_with_mouse_event_init_dict("mouseup", &mu) {
                    let _ = win.dispatch_event(&me);
                }
            }
            audit_sleep_ms(120).await;
            marquee_selected = audit_count(&doc, "[data-media-id].is-selected");
        }
    }

    // Slideshow from selection action bar -> close slideshow
    let _ = audit_real_click(&doc, "[data-testid='selection-slideshow-btn']");
    audit_sleep_ms(400).await;
    let slideshow_open = doc.query_selector("[data-testid='slideshow-modal']").ok().flatten().is_some();
    record_shot("37b_slideshow_modal", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='slideshow-close-btn']");
    audit_sleep_ms(150).await;
    let _ = audit_real_click(&doc, "[data-testid='selection-clear-btn']");
    audit_sleep_ms(120).await;

    // Keyboard Shortcuts modal (? button) -> close
    let _ = audit_real_click(&doc, "[data-testid='shortcuts-btn']");
    audit_sleep_ms(250).await;
    let shortcuts_open = doc.query_selector("[data-testid='keyboard-shortcuts-modal']").ok().flatten().is_some();
    record_shot("37_shortcuts_modal", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='shortcuts-close-btn']");
    audit_sleep_ms(150).await;

    // Test opening Lightbox + Inspector + 1080x760 + Location Modal + Editor cleanly
    let lb_click = audit_real_click(&doc, "[data-testid^='tl-tile-']");
    audit_sleep_ms(650).await;
    let lb_open = doc.query_selector("[data-testid='lightbox-modal']").ok().flatten().is_some();
    let _ = audit_real_click(&doc, "[data-testid='lightbox-info-btn']");
    audit_sleep_ms(350).await;
    let info_open = doc.query_selector("[data-testid='lightbox-info-panel']").ok().flatten().is_some();
    record_shot("38_lightbox_info", None, None).await;
    let info_loc_has_map = doc.query_selector("[data-testid='info-location-map']").ok().flatten().is_some();
    let info_loc_has_paste = doc.query_selector("[data-testid='info-loc-paste-input']").ok().flatten().is_some();
    let lb_no_dup_loc_btn = doc.query_selector("[data-testid='lightbox-location-btn']").ok().flatten().is_none();
    if let Some(inp) = doc.query_selector("[data-testid='info-loc-paste-input']").ok().flatten() {
        if let Ok(hi) = inp.clone().dyn_into::<web_sys::HtmlInputElement>() {
            hi.set_value("27.500030, 75.172930");
            let ev_i = web_sys::EventInit::new();
            ev_i.set_bubbles(true);
            if let Ok(ev) = web_sys::Event::new_with_event_init_dict("input", &ev_i) {
                let _ = inp.dispatch_event(&ev);
            }
            audit_sleep_ms(220).await;
        }
    }
    let info_pin_visible = doc.query_selector(".info-picker-wrap .loc-drop-pin").ok().flatten().is_some();
    record_shot("38b_lightbox_1080", Some(1080), Some(760)).await;
    audit_capture("00_restore_1440_lb", Some(1440), Some(900)).await;
    audit_sleep_ms(220).await;
    let _ = audit_real_click(&doc, "[data-testid='info-expand-loc-btn']");
    audit_sleep_ms(500).await;
    let modal_pin_visible = doc.query_selector(".loc-editor-modal .loc-drop-pin").ok().flatten().is_some();
    record_shot("39_location_editor_modal", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='location-editor-cancel']");
    audit_sleep_ms(180).await;
    let _ = audit_real_click(&doc, "[data-testid='lightbox-edit-btn']");
    audit_sleep_ms(500).await;
    let editor_open = doc.query_selector("[data-testid='photo-editor'], .ed-root").ok().flatten().is_some();
    record_shot("40_photo_editor", None, None).await;

    // Interactive verify: dragging an Adjustment slider AND dragging a Tone Curve point continuously
    let mut slider_dragged = false;
    let mut curve_dragged = false;
    if let Some(sl) = doc.query_selector(".ed-slider").ok().flatten() {
        let before_val = sl
            .query_selector(".ed-slider-value")
            .ok()
            .flatten()
            .and_then(|v| v.text_content())
            .unwrap_or_default();
        let r = sl.get_bounding_client_rect();
        let md = web_sys::PointerEventInit::new();
        md.set_bubbles(true); md.set_cancelable(true); md.set_button(0);
        md.set_client_x((r.left() + r.width() * 0.5) as i32);
        md.set_client_y((r.top() + r.height() * 0.5) as i32);
        if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointerdown", &md) {
            let _ = sl.dispatch_event(&pe);
        }
        if let Some(win) = web_sys::window() {
            let mm = web_sys::PointerEventInit::new();
            mm.set_bubbles(true); mm.set_cancelable(true); mm.set_button(0);
            mm.set_client_x((r.left() + r.width() * 0.78) as i32);
            mm.set_client_y((r.top() + r.height() * 0.5) as i32);
            if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointermove", &mm) {
                let _ = win.dispatch_event(&pe);
            }
            let mu = web_sys::PointerEventInit::new();
            mu.set_bubbles(true); mu.set_cancelable(true); mu.set_button(0);
            mu.set_client_x((r.left() + r.width() * 0.78) as i32);
            mu.set_client_y((r.top() + r.height() * 0.5) as i32);
            if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointerup", &mu) {
                let _ = win.dispatch_event(&pe);
            }
        }
        audit_sleep_ms(120).await;
        let after_val = doc
            .query_selector(".ed-slider .ed-slider-value")
            .ok()
            .flatten()
            .and_then(|v| v.text_content())
            .unwrap_or_default();
        slider_dragged = !after_val.is_empty() && after_val != before_val;
    }
    let _ = audit_real_click(&doc, ".ed-section[data-section='curves'] .ed-sec-head");
    audit_sleep_ms(160).await;
    if let Some(hist) = doc.query_selector(".ed-histogram").ok().flatten() {
        let before_pts = hist
            .query_selector("svg path, svg polyline")
            .ok()
            .flatten()
            .and_then(|e| e.get_attribute("d"))
            .unwrap_or_default();
        let r = hist.get_bounding_client_rect();
        let md = web_sys::PointerEventInit::new();
        md.set_bubbles(true); md.set_cancelable(true); md.set_button(0);
        md.set_client_x((r.left() + r.width() * 0.45) as i32);
        md.set_client_y((r.top() + r.height() * 0.55) as i32);
        if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointerdown", &md) {
            let _ = hist.dispatch_event(&pe);
        }
        if let Some(win) = web_sys::window() {
            let mm = web_sys::PointerEventInit::new();
            mm.set_bubbles(true); mm.set_cancelable(true); mm.set_button(0);
            mm.set_client_x((r.left() + r.width() * 0.5) as i32);
            mm.set_client_y((r.top() + r.height() * 0.25) as i32);
            if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointermove", &mm) {
                let _ = win.dispatch_event(&pe);
            }
            let mu = web_sys::PointerEventInit::new();
            mu.set_bubbles(true); mu.set_cancelable(true); mu.set_button(0);
            mu.set_client_x((r.left() + r.width() * 0.5) as i32);
            mu.set_client_y((r.top() + r.height() * 0.25) as i32);
            if let Ok(pe) = web_sys::PointerEvent::new_with_event_init_dict("pointerup", &mu) {
                let _ = win.dispatch_event(&pe);
            }
        }
        audit_sleep_ms(120).await;
        let after_pts = doc
            .query_selector(".ed-histogram svg path, .ed-histogram svg polyline")
            .ok()
            .flatten()
            .and_then(|e| e.get_attribute("d"))
            .unwrap_or_default();
        curve_dragged = !after_pts.is_empty() && after_pts != before_pts;
    }

    let _ = audit_real_click(&doc, "[data-testid='editor-mode-filters']");
    audit_sleep_ms(220).await;
    let _ = audit_real_click(&doc, "[data-testid='editor-filter-golden-glow']");
    audit_sleep_ms(320).await;
    record_shot("40c_editor_looks", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='looks-tab-my']");
    audit_sleep_ms(220).await;
    record_shot("40d_editor_my_looks", None, None).await;
    let _ = audit_real_click(&doc, "[data-testid='editor-mode-adjust']");
    audit_sleep_ms(180).await;
    record_shot("40b_editor_1080", Some(1080), Some(760)).await;

    // Exercise reverting edits & closing editor -> closing lightbox cleanly (verifies zero disposed-signal panics)
    let _ = audit_real_click(&doc, "[data-testid='editor-revert-btn']");
    audit_sleep_ms(350).await;
    if doc.query_selector("[data-testid='photo-editor']").ok().flatten().is_some() {
        let _ = audit_real_click(&doc, ".ed-done-btn");
        audit_sleep_ms(350).await;
    }
    if doc.query_selector("[data-testid='lightbox-close']").ok().flatten().is_some() {
        let _ = audit_real_click(&doc, "[data-testid='lightbox-close']");
        audit_sleep_ms(250).await;
    }

    let report = serde_json::json!({
        "steps": trace,
        "layoutChecks": layout_checks,
        "dupShowMore": dup_show_more,
        "personDetail": person_detail,
        "diagnostics": { "diagOpen": diag_open, "diagClosed": diag_closed },
        "movableRail": { "movedRightTop": rail_moved_right, "resetLeftMid": rail_reset_left },
        "selectionParity": {
            "selectModeCount1": select_mode_count_1,
            "openedLbDuringSelect": opened_lb_during_select,
            "shiftRangeCount": shift_range_count,
            "clearedCount": cleared_count,
            "marqueeSawBox": marquee_saw_box,
            "marqueeSelected": marquee_selected,
            "slideshowOpen": slideshow_open,
            "shortcutsOpen": shortcuts_open,
        },
        "lightbox": {
            "tileClick": lb_click,
            "lbOpen": lb_open,
            "infoOpen": info_open,
            "infoLocHasMap": info_loc_has_map,
            "infoLocHasPaste": info_loc_has_paste,
            "noDupLocBtn": lb_no_dup_loc_btn,
            "infoPinVisible": info_pin_visible,
            "modalPinVisible": modal_pin_visible,
            "editorOpen": editor_open,
            "sliderDragged": slider_dragged,
            "curveDragged": curve_dragged,
        },
        "finalFault": audit_text(&doc, "#fotosk-runtime-fault-banner"),
    });
    let _ = crate::tauri::tauri_invoke_unit(
        "app_finish_ui_audit",
        &serde_json::json!({ "report": report }),
    )
    .await;
}

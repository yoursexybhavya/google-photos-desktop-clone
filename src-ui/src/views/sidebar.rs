use leptos::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::crystal_motion::{use_crystal_rail, Pos, Slot};
use crate::icons::Icon;
use crate::models::{DrivesSnapshot, HiddenLockStatus, NavSection, TimelineFilter, VolumeRecord};
use crate::tauri::{tauri_call, tauri_listen};

fn format_free_compact(vol: &VolumeRecord) -> String {
    if !vol.is_online {
        return "Offline".into();
    }
    if let Some(fb) = vol.free_bytes {
        let gb = (fb as f64) / (1024.0 * 1024.0 * 1024.0);
        if gb >= 10.0 {
            return format!("{} GB free", gb.round() as i64);
        }
        let s = format!("{gb:.1}");
        return format!("{} GB free", s.strip_suffix(".0").unwrap_or(&s));
    }
    "Online".into()
}

fn used_ratio(vol: &VolumeRecord) -> f64 {
    match (vol.total_bytes, vol.free_bytes) {
        (Some(tot), Some(free)) if tot > 0 => ((tot - free).max(0) as f64 / tot as f64).clamp(0.04, 0.98),
        _ => 0.0,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SidebarSelectOpts {
    pub filter: Option<TimelineFilter>,
    pub duplicates: bool,
}

#[component]
pub fn AppleSidebar(
    section: ReadSignal<NavSection>,
    photos_filter: ReadSignal<TimelineFilter>,
    utilities_dup_mode: ReadSignal<bool>,
    collapsed: ReadSignal<bool>,
    theme: ReadSignal<String>,
    rail_slot: RwSignal<Slot>,
    content_inset: RwSignal<bool>,
    on_select: Callback<(NavSection, SidebarSelectOpts)>,
    on_toggle_theme: Callback<()>,
    on_diagnostics: Callback<()>,
    on_show_shortcuts: Callback<()>,
    on_show_setup: Callback<()>,
    #[prop(optional)] on_open_cloud: Option<Callback<()>>,
) -> impl IntoView {
    let volumes = RwSignal::new(Vec::<VolumeRecord>::new());
    let util_open = RwSignal::new(false);
    let slot_menu_open = RwSignal::new(false);
    let rail_ref = NodeRef::<leptos::html::Aside>::new();

    let hidden_lock = use_context::<RwSignal<HiddenLockStatus>>()
        .unwrap_or_else(|| RwSignal::new(HiddenLockStatus::default()));
    let drives_sub_tab = use_context::<RwSignal<&'static str>>();

    let on_snap = Callback::new(move |(slot, _pos): (Slot, Pos)| {
        rail_slot.set(slot);
    });
    let rail_handle = use_crystal_rail(rail_ref, Slot::LeftMid, "fotosk.crystal.rail", Some(on_snap));

    let load_drives = move || {
        spawn_local(async move {
            if let Ok(snap) = tauri_call::<DrivesSnapshot>("drives_list").await {
                let ext: Vec<VolumeRecord> = snap.volumes.iter().filter(|v| v.is_external).cloned().collect();
                let list = if !ext.is_empty() { ext } else { snap.volumes.into_iter().take(2).collect() };
                volumes.set(list);
            }
        });
    };
    load_drives();
    let drv_listen = StoredValue::new_local(tauri_listen::<()>("drives:updated", move |_| load_drives()));
    on_cleanup(move || drv_listen.update_value(|v| *v = None));

    // Expand Utilities drawer automatically when entering Utilities/media views ONLY while uncollapsed
    Effect::new(move |_| {
        let sec = section.get();
        let pf = photos_filter.get();
        let is_sub = sec == NavSection::Utilities
            || utilities_dup_mode.get()
            || (sec == NavSection::Photos && pf != TimelineFilter::Library);
        if is_sub && !collapsed.get() {
            util_open.set(true);
        } else if collapsed.get() {
            util_open.set(false);
        }
    });

    let go_photos = move |f: TimelineFilter| {
        if collapsed.get_untracked() {
            util_open.set(false);
        }
        on_select.run((NavSection::Photos, SidebarSelectOpts { filter: Some(f), duplicates: false }));
    };
    let go_sec = move |s: NavSection, dup: bool| {
        if collapsed.get_untracked() {
            util_open.set(false);
        }
        on_select.run((s, SidebarSelectOpts { filter: None, duplicates: dup }));
    };

    let pin_slot = move |s: Slot| {
        slot_menu_open.set(false);
        if let Some(island) = rail_handle.get_value() {
            island.apply_slot(s, false);
        }
    };

    let pin_buttons: [(Slot, &str, &str); 7] = [
        (Slot::LeftTop, "L·Top", "slot-btn-left-top"),
        (Slot::LeftMid, "L·Mid", "slot-btn-left-mid"),
        (Slot::LeftBottom, "L·Bot", "slot-btn-left-bottom"),
        (Slot::RightTop, "R·Top", "slot-btn-right-top"),
        (Slot::RightMid, "R·Mid", "slot-btn-right-mid"),
        (Slot::RightBottom, "R·Bot", "slot-btn-right-bottom"),
        (Slot::Free, "Free", "slot-btn-free"),
    ];

    view! {
        <>
            <aside
                node_ref=rail_ref
                class="fc-rail fc-glass"
                id="rail"
                data-slot=move || rail_slot.get().id()
                data-drawer="inline"
                data-collapsed=move || if collapsed.get() { "true" } else { "false" }
                aria-label="Primary navigation"
            >
                <div
                    class="fc-rail__chrome"
                    data-drag-handle=""
                    role="button"
                    tabindex="0"
                    title="Drag anywhere or double-click to reset (Alt+1..6 to snap)"
                    aria-label="Move navigation rail. Drag, or press Alt plus 1 to 6 or arrow keys."
                >
                    <div class="fc-grip" aria-hidden="true"><span /></div>
                    <button
                        type="button"
                        data-testid="rail-slot-menu-btn"
                        class=move || if slot_menu_open.get() { "fc-icon-btn fc-rail__pin is-on" } else { "fc-icon-btn fc-rail__pin" }
                        data-tip="Pin or Move Sidebar (Alt+1..6)"
                        title="Pin or dock floating sidebar (Alt+1..6)"
                        aria-label="Snap position menu"
                        aria-expanded=move || if slot_menu_open.get() { "true" } else { "false" }
                        on:click=move |_| slot_menu_open.update(|v| *v = !*v)
                    >
                        <Icon name="sliders" size=12 />
                    </button>
                </div>

                <div class="fc-rail__scroll fc-scroll">
                    <nav class="fc-rail__nav" aria-label="Sections">
                        <button
                            type="button"
                            data-testid="nav-photos"
                            class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Library { "fc-nav is-current" } else { "fc-nav" }
                            aria-current=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Library { Some("page") } else { None }
                            on:click=move |_| go_photos(TimelineFilter::Library)
                            title="Library"
                        >
                            <span class="fc-nav__icon"><Icon name="photoStack" size=15 /></span>
                            <span class="fc-nav__label">"Library"</span>
                        </button>

                        <button
                            type="button"
                            data-testid="nav-explore"
                            class=move || if section.get() == NavSection::Explore { "fc-nav is-current" } else { "fc-nav" }
                            on:click=move |_| go_sec(NavSection::Explore, false)
                            title="Explore & Ask"
                        >
                            <span class="fc-nav__icon"><Icon name="explore" size=15 /></span>
                            <span class="fc-nav__label">"Explore"</span>
                        </button>

                        <button
                            type="button"
                            data-testid="nav-people"
                            class=move || if section.get() == NavSection::People { "fc-nav is-current" } else { "fc-nav" }
                            on:click=move |_| go_sec(NavSection::People, false)
                            title="People & Pets"
                        >
                            <span class="fc-nav__icon"><Icon name="people" size=15 /></span>
                            <span class="fc-nav__label">"People"</span>
                        </button>

                        <button
                            type="button"
                            data-testid="nav-places"
                            class=move || if section.get() == NavSection::Places { "fc-nav is-current" } else { "fc-nav" }
                            on:click=move |_| go_sec(NavSection::Places, false)
                            title="Places"
                        >
                            <span class="fc-nav__icon"><Icon name="places" size=15 /></span>
                            <span class="fc-nav__label">"Places"</span>
                        </button>

                        <button
                            type="button"
                            data-testid="nav-albums"
                            class=move || if section.get() == NavSection::Albums { "fc-nav is-current" } else { "fc-nav" }
                            on:click=move |_| go_sec(NavSection::Albums, false)
                            title="Albums"
                        >
                            <span class="fc-nav__icon"><Icon name="albums" size=15 /></span>
                            <span class="fc-nav__label">"Albums"</span>
                        </button>

                        <button
                            type="button"
                            data-testid="nav-studio"
                            class=move || if section.get() == NavSection::Studio { "fc-nav is-current" } else { "fc-nav" }
                            on:click=move |_| go_sec(NavSection::Studio, false)
                            title="Isolated Edit Studio (Photos & Videos)"
                        >
                            <span class="fc-nav__icon"><Icon name="sliders" size=15 /></span>
                            <span class="fc-nav__label">"Edit Studio"</span>
                        </button>

                        <div class="fc-rail__group">
                            <button
                                type="button"
                                data-testid="nav-utilities-toggle"
                                class=move || if section.get() == NavSection::Utilities { "fc-nav is-current" } else { "fc-nav" }
                                aria-expanded=move || if util_open.get() { "true" } else { "false" }
                                on:click=move |_| util_open.update(|v| *v = !*v)
                                title="Media filters & library tools"
                            >
                                <span class="fc-nav__icon"><Icon name="utilities" size=15 /></span>
                                <span class="fc-nav__label">"Utilities"</span>
                                <span class="fc-nav__chevron"><Icon name="chevronRight" size=11 /></span>
                            </button>

                            <div
                                class="fc-rail__drawer fc-glass fc-glass--strong"
                                id="utilitiesDrawer"
                                data-open=move || if util_open.get() { "true" } else { "false" }
                                role="menu"
                                aria-label="Utilities"
                            >
                                <p class="fc-caption">"Media & tools"</p>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-utilities"
                                    class=move || if section.get() == NavSection::Utilities && !utilities_dup_mode.get() { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_sec(NavSection::Utilities, false)
                                >
                                    <span class="fc-nav__icon"><Icon name="utilities" size=14 /></span>
                                    <span class="fc-nav__label">"Overview"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-media-videos"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Videos { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Videos)
                                >
                                    <span class="fc-nav__icon"><Icon name="video" size=14 /></span>
                                    <span class="fc-nav__label">"Videos"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-media-portrait"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Portrait { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Portrait)
                                >
                                    <span class="fc-nav__icon"><Icon name="portrait" size=14 /></span>
                                    <span class="fc-nav__label">"Portrait"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-media-screenshots"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Screenshots { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Screenshots)
                                >
                                    <span class="fc-nav__icon"><Icon name="viewfinder" size=14 /></span>
                                    <span class="fc-nav__label">"Screenshots"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-media-raw"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Raw { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Raw)
                                >
                                    <span class="fc-nav__icon"><Icon name="rawMark" size=14 /></span>
                                    <span class="fc-nav__label">"RAW"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-utility-duplicates"
                                    class=move || if section.get() == NavSection::Utilities && utilities_dup_mode.get() { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_sec(NavSection::Utilities, true)
                                >
                                    <span class="fc-nav__icon"><Icon name="copy" size=14 /></span>
                                    <span class="fc-nav__label">"Duplicates"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-utility-documents"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Documents { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Documents)
                                >
                                    <span class="fc-nav__icon"><Icon name="doc" size=14 /></span>
                                    <span class="fc-nav__label">"Documents"</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-utility-hidden"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Archive { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Archive)
                                >
                                    <span class="fc-nav__icon"><Icon name="eyeSlash" size=14 /></span>
                                    <span class="fc-nav__label">"Hidden"</span>
                                    <span class="fc-nav__lock" aria-hidden="true">
                                        {move || view! { <Icon name=if hidden_lock.get().locked { "lock" } else { "unlock" } size=11 /> }}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    data-testid="nav-utility-trash"
                                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Trash { "fc-nav is-current" } else { "fc-nav" }
                                    on:click=move |_| go_photos(TimelineFilter::Trash)
                                >
                                    <span class="fc-nav__icon"><Icon name="trash" size=14 /></span>
                                    <span class="fc-nav__label">"Recently Deleted"</span>
                                </button>
                                <div class="fc-rail__drawer-hint">
                                    <Icon name="keyboard" size=11 />
                                    <span>"Alt + 1–6 to pin rail"</span>
                                </div>
                            </div>
                        </div>
                    </nav>

                    <hr class="fc-rule-fade" />

                    <section class="fc-rail__drives" aria-label="Drives and devices">
                        <div class="fc-rail__section-head">
                            <p class="fc-caption">"Drives & devices"</p>
                            <span class="fc-meta-sm tnum">{move || volumes.get().len().to_string()}</span>
                        </div>
                        {move || volumes.get().into_iter().take(3).map(|vol| {
                            let fs_lbl = if !vol.fs_type.is_empty() && vol.fs_type != "unknown" {
                                vol.fs_type.to_uppercase()
                            } else {
                                "DRIVE".to_string()
                            };
                            let free_str = format_free_compact(&vol);
                            let pct = used_ratio(&vol);
                            let is_on = vol.is_online;
                            let title = format!("{} · {} · {}", vol.display_name, fs_lbl, free_str);
                            let ring_cls = if pct > 0.9 {
                                "fc-ring fc-ring--rose fc-drive__ring"
                            } else if pct > 0.78 {
                                "fc-ring fc-ring--amber fc-drive__ring"
                            } else {
                                "fc-ring fc-drive__ring"
                            };
                            view! {
                                <button
                                    type="button"
                                    class="fc-drive"
                                    on:click=move |_| {
                                        if let Some(tab) = drives_sub_tab { tab.set("library"); }
                                        go_sec(NavSection::Drives, false);
                                    }
                                    title=title
                                >
                                    <span class="fc-drive__icon"><Icon name="drives" size=14 /></span>
                                    <span class="fc-drive__text">
                                        <span class="fc-drive__name">{vol.display_name}</span>
                                        <span class="fc-drive__fs tnum">{format!("{fs_lbl} · {free_str}")}</span>
                                    </span>
                                    <span
                                        class="fc-drive__dot"
                                        data-online=if is_on { "true" } else { "false" }
                                        aria-label=if is_on { "Online" } else { "Offline" }
                                    />
                                    <svg class=ring_cls width="18" height="18" viewBox="0 0 20 20" style="--ring-circ:44">
                                        <circle class="fc-ring__track" cx="10" cy="10" r="7" />
                                        <circle
                                            class="fc-ring__value"
                                            cx="10"
                                            cy="10"
                                            r="7"
                                            style=format!("--ring-pct:{pct:.2}")
                                        />
                                    </svg>
                                </button>
                            }
                        }).collect_view()}
                        <button
                            type="button"
                            data-testid="nav-drives"
                            class=move || {
                                let in_cloud = drives_sub_tab.map(|t| t.get() == "cloud").unwrap_or(false);
                                if section.get() == NavSection::Drives && !in_cloud {
                                    "fc-nav fc-drive__manage is-current"
                                } else {
                                    "fc-nav fc-drive__manage"
                                }
                            }
                            on:click=move |_| {
                                if let Some(tab) = drives_sub_tab { tab.set("library"); }
                                go_sec(NavSection::Drives, false);
                            }
                        >
                            <span class="fc-nav__icon"><Icon name="plus" size=14 /></span>
                            <span class="fc-nav__label">"Manage drives & phone"</span>
                        </button>
                        <button
                            type="button"
                            data-testid="nav-cloud-settings"
                            class=move || {
                                let in_cloud = drives_sub_tab.map(|t| t.get() == "cloud").unwrap_or(false);
                                if section.get() == NavSection::Drives && in_cloud {
                                    "fc-nav fc-drive__manage is-current"
                                } else {
                                    "fc-nav fc-drive__manage"
                                }
                            }
                            on:click=move |_| {
                                if let Some(cb) = on_open_cloud {
                                    cb.run(());
                                } else {
                                    if let Some(tab) = drives_sub_tab { tab.set("cloud"); }
                                    go_sec(NavSection::Drives, false);
                                }
                            }
                        >
                            <span class="fc-nav__icon"><Icon name="cloud" size=14 /></span>
                            <span class="fc-nav__label">"Online Cloud Drives"</span>
                        </button>
                    </section>
                </div>

                <footer class="fc-rail__foot">
                    <div class="fc-rail__foot-actions">
                        <button
                            type="button"
                            class="fc-icon-btn"
                            data-testid="theme-toggle-btn"
                            aria-label="Toggle appearance"
                            data-tip=move || if theme.get() == "dark" { "Light Theme" } else { "Dark Theme" }
                            title=move || if theme.get() == "dark" { "Switch to Frosted Alabaster light mode" } else { "Switch to Smoked Crystal dark mode" }
                            on:click=move |_| on_toggle_theme.run(())
                        >
                            {move || view! { <Icon name=if theme.get() == "dark" { "sun" } else { "moon" } size=13 /> }}
                        </button>
                        <button
                            type="button"
                            class="fc-icon-btn"
                            data-testid="rail-shortcuts-btn"
                            aria-label="Keyboard shortcuts"
                            data-tip="Shortcuts (?)"
                            title="Keyboard & Rail Shortcuts (?)"
                            on:click=move |_| on_show_shortcuts.run(())
                        >
                            <Icon name="keyboard" size=13 />
                        </button>
                        <button
                            type="button"
                            class=move || if content_inset.get() { "fc-icon-btn is-active" } else { "fc-icon-btn" }
                            data-testid="content-inset-toggle-btn"
                            aria-label="Toggle photo clear margin"
                            data-tip=move || if content_inset.get() { "Margin: Clear of Rail" } else { "Margin: Edge-to-Edge" }
                            title="Reserve margin beside docked sidebar so photos never sit under it"
                            aria-pressed=move || if content_inset.get() { "true" } else { "false" }
                            on:click=move |_| content_inset.update(|v| *v = !*v)
                        >
                            <Icon name="sidebar" size=13 />
                        </button>
                        <span class="fc-rail__foot-spacer" />
                        <button
                            type="button"
                            class="fc-icon-btn"
                            data-testid="nav-support"
                            aria-label="Support FOTOSK"
                            data-tip="Buy Me a Coffee"
                            title="Support FOTOSK"
                            on:click=move |_| go_sec(NavSection::Support, false)
                        >
                            <Icon name="coffee" size=13 />
                        </button>
                        <button
                            type="button"
                            class="fc-icon-btn"
                            data-testid="nav-bugs"
                            aria-label="Bug Reports"
                            data-tip="Bug Reports"
                            title="Bug Reports"
                            on:click=move |_| go_sec(NavSection::Bugs, false)
                        >
                            <Icon name="bug" size=13 />
                        </button>
                        <button
                            type="button"
                            class="fc-icon-btn"
                            data-testid="diagnostics-btn"
                            aria-label="Diagnostics"
                            data-tip="Diagnostics"
                            title="System & Index Diagnostics"
                            on:click=move |_| on_diagnostics.run(())
                        >
                            <Icon name="pulse" size=13 />
                        </button>
                    </div>
                    <button
                        type="button"
                        data-testid="open-setup-signature-btn"
                        class="fc-signature fc-signature--button"
                        title="Open Setup Guide & Offline AI"
                        aria-label="Open Setup Guide"
                        on:click=move |_| on_show_setup.run(())
                    >"SMOKED CRYSTAL"</button>
                </footer>
            </aside>

            <div
                class="fc-utilities-flyout fc-glass fc-glass--strong"
                data-testid="utilities-flyout"
                data-open=move || if collapsed.get() && util_open.get() { "true" } else { "false" }
                role="menu"
                aria-label="Utilities menu"
            >
                <p class="fc-caption">"Media & tools"</p>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Utilities && !utilities_dup_mode.get() { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_sec(NavSection::Utilities, false)
                >
                    <span class="fc-nav__icon"><Icon name="utilities" size=14 /></span>
                    <span class="fc-nav__label">"Overview"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Videos { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Videos)
                >
                    <span class="fc-nav__icon"><Icon name="video" size=14 /></span>
                    <span class="fc-nav__label">"Videos"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Portrait { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Portrait)
                >
                    <span class="fc-nav__icon"><Icon name="portrait" size=14 /></span>
                    <span class="fc-nav__label">"Portrait"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Screenshots { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Screenshots)
                >
                    <span class="fc-nav__icon"><Icon name="viewfinder" size=14 /></span>
                    <span class="fc-nav__label">"Screenshots"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Raw { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Raw)
                >
                    <span class="fc-nav__icon"><Icon name="rawMark" size=14 /></span>
                    <span class="fc-nav__label">"RAW"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Utilities && utilities_dup_mode.get() { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_sec(NavSection::Utilities, true)
                >
                    <span class="fc-nav__icon"><Icon name="copy" size=14 /></span>
                    <span class="fc-nav__label">"Duplicates"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Documents { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Documents)
                >
                    <span class="fc-nav__icon"><Icon name="doc" size=14 /></span>
                    <span class="fc-nav__label">"Documents"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Archive { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Archive)
                >
                    <span class="fc-nav__icon"><Icon name="eyeSlash" size=14 /></span>
                    <span class="fc-nav__label">"Hidden"</span>
                </button>
                <button
                    type="button"
                    role="menuitem"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Trash { "fc-nav is-current" } else { "fc-nav" }
                    on:click=move |_| go_photos(TimelineFilter::Trash)
                >
                    <span class="fc-nav__icon"><Icon name="trash" size=14 /></span>
                    <span class="fc-nav__label">"Recently Deleted"</span>
                </button>
            </div>

            <div
                class="fc-slot-menu fc-glass fc-glass--strong"
                id="slotMenu"
                data-open=move || if slot_menu_open.get() { "true" } else { "false" }
                role="menu"
                aria-label="Pin navigation rail position"
            >
                {pin_buttons.into_iter().map(|(sl, lbl, tid)| {
                    view! {
                        <button
                            type="button"
                            data-testid=tid
                            aria-pressed=move || if rail_slot.get() == sl { "true" } else { "false" }
                            on:click=move |_| pin_slot(sl)
                        >{lbl}</button>
                    }
                }).collect_view()}
                <button
                    type="button"
                    class="fc-slot-menu__reset"
                    data-testid="slot-btn-reset"
                    on:click=move |_| pin_slot(Slot::LeftMid)
                >"Reset"</button>
            </div>
        </>
    }
}

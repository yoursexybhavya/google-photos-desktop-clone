use leptos::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::icons::Icon;
use crate::models::{
    DrivesSnapshot, HiddenLockStatus, NavSection, SmartScanStatus, TimelineFilter, VolumeRecord,
};
use crate::tauri::{tauri_call, tauri_call_unit, tauri_listen};

fn format_free_compact(vol: &VolumeRecord) -> String {
    if let Some(fb) = vol.free_bytes {
        let gb = (fb as f64) / (1024.0 * 1024.0 * 1024.0);
        if gb >= 10.0 {
            return format!("{} GB", gb.round() as i64);
        }
        let s = format!("{gb:.1}");
        return format!("{} GB", s.strip_suffix(".0").unwrap_or(&s));
    }
    if vol.is_online { "Online".into() } else { "Offline".into() }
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
    on_select: Callback<(NavSection, SidebarSelectOpts)>,
    on_toggle_theme: Callback<()>,
    on_diagnostics: Callback<()>,
) -> impl IntoView {
    let volumes = RwSignal::new(Vec::<VolumeRecord>::new());
    let help_open = RwSignal::new(false);
    let hidden_lock = use_context::<RwSignal<HiddenLockStatus>>()
        .unwrap_or_else(|| RwSignal::new(HiddenLockStatus::default()));
    let smart_scan = use_context::<RwSignal<Option<SmartScanStatus>>>()
        .unwrap_or_else(|| RwSignal::new(None));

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

    let go_photos = move |f: TimelineFilter| {
        on_select.run((NavSection::Photos, SidebarSelectOpts { filter: Some(f), duplicates: false }));
    };
    let go_sec = move |s: NavSection, dup: bool| {
        on_select.run((s, SidebarSelectOpts { filter: None, duplicates: dup }));
    };

    view! {
        <nav
            class=move || if collapsed.get() { "app-sidebar is-collapsed" } else { "app-sidebar" }
            aria-label="Primary navigation"
            data-collapsed=move || if collapsed.get() { "true" } else { "false" }
        >
            <div class="ap-side-scroll" data-tauri-drag-region>
                <button type="button" data-testid="nav-photos"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Library { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Library) title="Library">
                    <span class="nav-ic"><Icon name="photoStack" size=15 /></span>
                    <span class="truncate">"Library"</span>
                </button>
                <button type="button" data-testid="nav-explore"
                    class=move || if section.get() == NavSection::Explore { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_sec(NavSection::Explore, false) title="Explore & Ask">
                    <span class="nav-ic"><Icon name="explore" size=15 /></span>
                    <span class="truncate">"Explore & Ask"</span>
                </button>
                <button type="button" data-testid="nav-people"
                    class=move || if section.get() == NavSection::People { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_sec(NavSection::People, false) title="People & Pets">
                    <span class="nav-ic"><Icon name="people" size=15 /></span>
                    <span class="truncate">"People & Pets"</span>
                </button>
                <button type="button" data-testid="nav-places"
                    class=move || if section.get() == NavSection::Places { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_sec(NavSection::Places, false) title="Places">
                    <span class="nav-ic"><Icon name="places" size=15 /></span>
                    <span class="truncate">"Places"</span>
                </button>
                <button type="button" data-testid="nav-albums"
                    class=move || if section.get() == NavSection::Albums { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_sec(NavSection::Albums, false) title="Albums">
                    <span class="nav-ic"><Icon name="albums" size=15 /></span>
                    <span class="truncate">"Albums"</span>
                </button>

                <div class="ap-section">"MEDIA"</div>
                <button type="button" data-testid="nav-media-videos"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Videos { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Videos) title="Videos">
                    <span class="nav-ic"><Icon name="video" size=15 /></span>
                    <span class="truncate">"Videos"</span>
                </button>
                <button type="button" data-testid="nav-media-portrait"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Portrait { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Portrait) title="Portrait">
                    <span class="nav-ic"><Icon name="portrait" size=15 /></span>
                    <span class="truncate">"Portrait"</span>
                </button>
                <button type="button" data-testid="nav-media-screenshots"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Screenshots { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Screenshots) title="Screenshots">
                    <span class="nav-ic"><Icon name="viewfinder" size=15 /></span>
                    <span class="truncate">"Screenshots"</span>
                </button>
                <button type="button" data-testid="nav-media-raw"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Raw { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Raw) title="RAW">
                    <span class="nav-ic"><Icon name="rawMark" size=15 /></span>
                    <span class="truncate">"RAW"</span>
                </button>

                <div class="ap-section">"UTILITIES"</div>
                <button type="button" data-testid="nav-utility-duplicates"
                    class=move || if section.get() == NavSection::Utilities && utilities_dup_mode.get() { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_sec(NavSection::Utilities, true) title="Duplicates">
                    <span class="nav-ic"><Icon name="copy" size=15 /></span>
                    <span class="truncate">"Duplicates"</span>
                </button>
                <button type="button" data-testid="nav-utility-documents"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Documents { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Documents) title="Documents">
                    <span class="nav-ic"><Icon name="doc" size=15 /></span>
                    <span class="truncate">"Documents"</span>
                </button>
                <button type="button" data-testid="nav-utility-hidden"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Archive { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Archive) title="Hidden & Archive (⌘L)">
                    <span class="nav-ic"><Icon name="eyeSlash" size=15 /></span>
                    <span class="truncate">"Hidden"</span>
                    <span class="nav-lock-ic" aria-hidden="true">
                        {move || view! { <Icon name=if hidden_lock.get().locked { "lock" } else { "unlock" } size=12 /> }}
                    </span>
                </button>
                <button type="button" data-testid="nav-utility-trash"
                    class=move || if section.get() == NavSection::Photos && photos_filter.get() == TimelineFilter::Trash { "nav-item is-active" } else { "nav-item" }
                    on:click=move |_| go_photos(TimelineFilter::Trash) title="Recently Deleted">
                    <span class="nav-ic"><Icon name="trash" size=15 /></span>
                    <span class="truncate">"Recently Deleted"</span>
                </button>

                <button
                    type="button"
                    data-testid="smart-scan-btn"
                    class=move || {
                        if smart_scan.get().is_some_and(|s| s.running) {
                            "studio-smart-scan-btn is-scanning"
                        } else {
                            "studio-smart-scan-btn"
                        }
                    }
                    title="One click: sync connected drives, index scenes & text, detect faces, and check duplicates"
                    on:click=move |_| {
                        let running = smart_scan.get_untracked().is_some_and(|s| s.running);
                        spawn_local(async move {
                            if running {
                                if let Ok(st) = tauri_call::<SmartScanStatus>("smart_scan_stop").await {
                                    smart_scan.set(Some(st));
                                }
                            } else {
                                let _ = tauri_call_unit("smart_scan_run").await;
                            }
                        });
                    }
                >
                    <span class="nav-ic"><Icon name="scan" size=14 /></span>
                    <span class="truncate">
                        {move || match smart_scan.get() {
                            Some(s) if s.running => format!("Stop Scan ({}%)", s.overall_pct),
                            _ => "Smart Scan Library".to_string(),
                        }}
                    </span>
                </button>
            </div>

            <div class="studio-drives-pinned">
                <div class="ap-section" style="margin-top:0">"DRIVES & DEVICES"</div>
                {move || volumes.get().into_iter().take(3).map(|vol| {
                    let fs_lbl = if !vol.fs_type.is_empty() && vol.fs_type != "unknown" {
                        format!(" ({})", vol.fs_type.to_uppercase())
                    } else { String::new() };
                    let free_str = format_free_compact(&vol);
                    let title = format!("{}{} · {}", vol.display_name, fs_lbl, free_str);
                    let is_on = vol.is_online;
                    view! {
                        <button type="button" class="nav-item studio-drive-row" on:click=move |_| go_sec(NavSection::Drives, false) title=title>
                            <span class="nav-ic"><Icon name="drives" size=14 /></span>
                            <span class="studio-drive-text tnum truncate">
                                <span class="studio-drive-name">{format!("{}{}", vol.display_name, fs_lbl)}</span>
                                <span class="studio-drive-free">{format!(" · {free_str}")}</span>
                            </span>
                            <span class=if is_on { "studio-dot is-on" } else { "studio-dot is-off" } aria-label=if is_on { "Online" } else { "Offline" } />
                        </button>
                    }
                }).collect_view()}
                <button type="button" data-testid="nav-drives"
                    class=move || if section.get() == NavSection::Drives { "nav-item studio-drive-manage is-active" } else { "nav-item studio-drive-manage" }
                    on:click=move |_| go_sec(NavSection::Drives, false)>
                    <span class="nav-ic"><Icon name="plus" size=14 /></span>
                    <span class="truncate">"Manage Drives & Phone"</span>
                </button>
            </div>

            <div class="sidebar-foot">
                <div class="app-brand">
                    <span class="brand-mark">
                        <img src="./assets/icon.png" alt="FOTOSK" data-testid="app-brand-icon" class="brand-icon-img" />
                    </span>
                    <span class="studio-brand-text">
                        <b>"FOTOSK"</b>
                        <span class="studio-ver-pill tnum">"v0.5"</span>
                    </span>
                </div>
                <div class="ap-foot-actions">
                    <button type="button" data-testid="theme-toggle-btn" aria-label="Toggle theme"
                        title=move || if theme.get() == "dark" { "Switch to light theme" } else { "Switch to dark theme" }
                        on:click=move |_| on_toggle_theme.run(())>
                        {move || view! { <Icon name=if theme.get() == "dark" { "sun" } else { "moon" } size=14 /> }}
                    </button>
                    <button type="button" data-testid="sidebar-help-btn" aria-label="More & Support"
                        title="Diagnostics, Utilities, Bug Reports & Support"
                        aria-expanded=move || if help_open.get() { "true" } else { "false" }
                        on:click=move |_| help_open.update(|v| *v = !*v)>
                        <Icon name="info" size=14 />
                    </button>
                </div>

                {move || help_open.get().then(|| view! {
                    <div class="ap-help-popover" role="menu">
                        <button type="button" role="menuitem" data-testid="nav-utilities"
                            on:click=move |_| { help_open.set(false); go_sec(NavSection::Utilities, false); }>
                            <Icon name="utilities" size=14 />"All Utilities & Archive"
                        </button>
                        <button type="button" role="menuitem" data-testid="diagnostics-btn"
                            on:click=move |_| { help_open.set(false); on_diagnostics.run(()); }>
                            <Icon name="pulse" size=14 />"Library Diagnostics"
                        </button>
                        <button type="button" role="menuitem" data-testid="nav-bugs"
                            on:click=move |_| { help_open.set(false); go_sec(NavSection::Bugs, false); }>
                            <Icon name="bug" size=14 />"Bug Reports"
                        </button>
                        <button type="button" role="menuitem" data-testid="nav-support"
                            on:click=move |_| { help_open.set(false); go_sec(NavSection::Support, false); }>
                            <Icon name="coffee" size=14 />"Buy Me a Coffee"
                        </button>
                    </div>
                })}
            </div>
        </nav>
    }
}

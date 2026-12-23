use leptos::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::components::SelectionActionBar;
use crate::icons::Icon;
use crate::models::{
    AlbumRecord, AlbumsOverview, ExportResult, FolderAlbumRecord, SmartCollectionCounts,
    TimelineFilter, TimelineItemDescriptor,
};
use crate::selection::{
    install_marquee_drag, register_grid_shortcuts, ClientRectBox, GridShortcutsBridge,
    MarqueeOverlay, SelectionController,
};
use crate::tauri::{format_comma_int, tauri_call, tauri_invoke, tauri_invoke_unit};

fn initial_letter(s: &str) -> String {
    s.chars()
        .find(|c| !c.is_whitespace())
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_else(|| "A".to_string())
}

#[derive(Clone)]
struct SmartDef {
    id: &'static str,
    title: &'static str,
    subtitle: &'static str,
    icon: &'static str,
    filter: TimelineFilter,
    count: i64,
}

fn smart_cards(c: &SmartCollectionCounts) -> Vec<SmartDef> {
    vec![
        SmartDef {
            id: "favorites",
            title: "Favorites",
            subtitle: "Starred photos & videos",
            icon: "star",
            filter: TimelineFilter::Favorites,
            count: c.favorites,
        },
        SmartDef {
            id: "videos",
            title: "Videos",
            subtitle: "Clips & Live movies",
            icon: "video",
            filter: TimelineFilter::Videos,
            count: c.videos,
        },
        SmartDef {
            id: "portrait",
            title: "Portrait",
            subtitle: "People & pet portrait shots",
            icon: "user",
            filter: TimelineFilter::Portrait,
            count: c.portrait,
        },
        SmartDef {
            id: "raw",
            title: "RAW",
            subtitle: "DNG, NEF, CR2, ARW & RAF",
            icon: "layers",
            filter: TimelineFilter::Raw,
            count: c.raw,
        },
        SmartDef {
            id: "screenshots",
            title: "Screenshots",
            subtitle: "Screen captures & UI grabs",
            icon: "scan",
            filter: TimelineFilter::Screenshots,
            count: c.screenshots,
        },
        SmartDef {
            id: "documents",
            title: "Documents & Text",
            subtitle: "Receipts, notes & scans",
            icon: "doc",
            filter: TimelineFilter::Documents,
            count: c.documents,
        },
        SmartDef {
            id: "captured",
            title: "Captured by Me",
            subtitle: "Camera & phone originals",
            icon: "photos",
            filter: TimelineFilter::CapturedByMe,
            count: c.captured_by_me,
        },
        SmartDef {
            id: "recently_added",
            title: "Recently Saved",
            subtitle: "Newly indexed items",
            icon: "importBox",
            filter: TimelineFilter::RecentlyAdded,
            count: c.recently_added,
        },
        SmartDef {
            id: "recently_edited",
            title: "Recently Edited",
            subtitle: "Non-destructive adjustments",
            icon: "sliders",
            filter: TimelineFilter::RecentlyEdited,
            count: c.recently_edited,
        },
        SmartDef {
            id: "archive",
            title: "Archive",
            subtitle: "Hidden from main library",
            icon: "archive",
            filter: TimelineFilter::Archive,
            count: c.archive,
        },
        SmartDef {
            id: "trash",
            title: "Recently Deleted",
            subtitle: "Recoverable trashed items",
            icon: "trash",
            filter: TimelineFilter::Trash,
            count: c.trash,
        },
    ]
}

#[component]
pub fn AlbumsView(
    #[prop(into)] on_open_album: Callback<String>,
    #[prop(into)] on_open_folder: Callback<FolderAlbumRecord>,
    #[prop(into)] on_navigate_filter: Callback<TimelineFilter>,
    #[prop(into)] on_go_library: Callback<()>,
) -> impl IntoView {
    let overview = RwSignal::new(None::<AlbumsOverview>);
    let loading = RwSignal::new(true);
    let title_input = RwSignal::new(String::new());
    let creating = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let refresh_tick = RwSignal::new(0u64);

    Effect::new(move |_| {
        let _ = refresh_tick.get();
        loading.set(true);
        spawn_local(async move {
            match tauri_call::<AlbumsOverview>("albums_get_overview").await {
                Ok(ov) => {
                    overview.set(Some(ov));
                    error.set(None);
                }
                Err(err) => {
                    // Fallback to basic albums_list if overview fails
                    if let Ok(list) = tauri_call::<Vec<AlbumRecord>>("albums_list").await {
                        overview.set(Some(AlbumsOverview {
                            virtual_albums: list,
                            folder_albums: Vec::new(),
                            smart_counts: SmartCollectionCounts::default(),
                        }));
                    } else {
                        error.set(Some(err));
                    }
                }
            }
            loading.set(false);
        });
    });

    let handle_create = move || {
        if creating.get_untracked() {
            return;
        }
        let raw = title_input.get_untracked();
        let trimmed = raw.trim().to_string();
        let final_title = if trimmed.is_empty() {
            let count = overview
                .get_untracked()
                .map(|o| o.virtual_albums.len() + 1)
                .unwrap_or(1);
            format!("Untitled Album {count}")
        } else {
            trimmed
        };
        creating.set(true);
        error.set(None);
        spawn_local(async move {
            match tauri_invoke::<_, AlbumRecord>(
                "albums_create",
                &serde_json::json!({
                    "title": final_title,
                    "description": serde_json::Value::Null,
                    "initialMediaIds": serde_json::Value::Null,
                }),
            )
            .await
            {
                Ok(created) => {
                    title_input.set(String::new());
                    refresh_tick.update(|n| *n += 1);
                    on_open_album.run(created.album_id);
                }
                Err(err) => error.set(Some(err)),
            }
            creating.set(false);
        });
    };

    view! {
        <div data-testid="albums-view" class="page-scroll">
            <div class="page-head">
                <div>
                    <h2>"Albums"</h2>
                    <div class="muted">"Virtual collections, smart library filters, and folders indexed from your drives"</div>
                </div>
            </div>

            <form
                on:submit=move |ev| {
                    ev.prevent_default();
                    handle_create();
                }
                class="album-create-bar"
            >
                <input
                    data-testid="new-album-input"
                    type="text"
                    class="input"
                    placeholder="New virtual album name (e.g. Rajasthan Trip 2025)…"
                    prop:value=move || title_input.get()
                    on:input=move |ev| title_input.set(event_target_value(&ev))
                    style="max-width:360px"
                />
                <button
                    type="submit"
                    data-testid="new-album-btn"
                    class="btn btn-primary"
                    disabled=move || creating.get()
                >
                    <Icon name="plus" size=15 />
                    <span>{move || if creating.get() { "Creating…" } else { "New Album" }}</span>
                </button>
                <button
                    type="button"
                    class="btn btn-ghost"
                    on:click=move |_| on_go_library.run(())
                    title="Select photos in Library to add into an album"
                >
                    <Icon name="photos" size=14 />
                    <span>"Pick Photos from Library"</span>
                </button>
            </form>

            {move || error.get().map(|err| view! { <div class="note error" style="margin-bottom:14px">{err}</div> })}

            {move || {
                if loading.get() && overview.get().is_none() {
                    return view! { <div class="loading-box">"Loading albums…"</div> }.into_any();
                }
                let Some(ov) = overview.get() else {
                    return view! { <div class="empty-card">"No albums loaded yet."</div> }.into_any();
                };

                let smarts = smart_cards(&ov.smart_counts);

                view! {
                    <div>
                        <section style="margin-bottom:28px">
                            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
                                <div class="sec-h" style="margin-bottom:0">
                                    {format!("My Virtual Albums ({})", ov.virtual_albums.len())}
                                </div>
                            </div>
                            {if ov.virtual_albums.is_empty() {
                                view! {
                                    <div class="empty-card" data-testid="virtual-albums-empty" style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
                                        <span>"No custom virtual albums yet. Click “New Album”, pick photos in Library, or pin any folder album below."</span>
                                        <button type="button" class="btn btn-sm btn-primary" on:click=move |_| handle_create()>
                                            <Icon name="plus" size=13 />
                                            "Create First Album"
                                        </button>
                                    </div>
                                }.into_any()
                            } else {
                                view! {
                                    <div data-testid="albums-grid" class="albums-grid">
                                        {ov.virtual_albums.into_iter().map(|a| {
                                            let aid = a.album_id.clone();
                                            let aid_click = aid.clone();
                                            let aid_del = aid.clone();
                                            let title = a.title.clone();
                                            let title_alt = title.clone();
                                            let init = initial_letter(&title);
                                            let testid = format!("album-card-{aid}");
                                            view! {
                                                <div class="album-card" data-testid=testid>
                                                    <div class="ac-cover" on:click=move |_| on_open_album.run(aid_click.clone()) style="cursor:pointer">
                                                        {match a.cover_thumb_url {
                                                            Some(url) => view! { <img src=url alt=title_alt loading="lazy" /> }.into_any(),
                                                            None => view! {
                                                                <div class="ac-empty"><span>{init}</span></div>
                                                            }.into_any(),
                                                        }}
                                                    </div>
                                                    <div class="ac-meta" style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                                                        <div on:click=move |_| on_open_album.run(aid.clone()) style="cursor:pointer;min-width:0;flex:1">
                                                            <div class="ac-title">{title}</div>
                                                            <div class="ac-count tnum">{format!("{} items", format_comma_int(a.item_count))}</div>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            class="btn btn-ghost btn-sm"
                                                            title="Delete virtual album (keeps original photos on drive)"
                                                            on:click=move |_| {
                                                                let id = aid_del.clone();
                                                                spawn_local(async move {
                                                                    if tauri_invoke_unit("albums_delete", &serde_json::json!({ "albumId": id })).await.is_ok() {
                                                                        refresh_tick.update(|n| *n += 1);
                                                                    }
                                                                });
                                                            }
                                                        >
                                                            <Icon name="trash" size=13 />
                                                        </button>
                                                    </div>
                                                </div>
                                            }
                                        }).collect_view()}
                                    </div>
                                }.into_any()
                            }}
                        </section>

                        {(!ov.folder_albums.is_empty()).then(|| view! {
                            <section style="margin-bottom:28px">
                                <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:12px">
                                    <div class="sec-h" style="margin-bottom:0">
                                        {format!("Folder & Takeout Albums ({})", ov.folder_albums.len())}
                                    </div>
                                    <span class="muted" style="font-size:12px">
                                        "Auto-discovered from your drives & Google Takeout folders — zero extra disk space"
                                    </span>
                                </div>
                                <div data-testid="folder-albums-grid" class="albums-grid">
                                    {ov.folder_albums.into_iter().map(|fa| {
                                        let fa_click = fa.clone();
                                        let testid = format!("folder-album-{}", fa.folder_key);
                                        let title = fa.title.clone();
                                        let sub = format!("{} · {} items", fa.volume_name, format_comma_int(fa.item_count));
                                        let init = initial_letter(&title);
                                        view! {
                                            <button
                                                type="button"
                                                data-testid=testid
                                                class="album-card"
                                                on:click=move |_| on_open_folder.run(fa_click.clone())
                                            >
                                                <div class="ac-cover">
                                                    {match fa.cover_thumb_url {
                                                        Some(url) => view! { <img src=url alt=title.clone() loading="lazy" /> }.into_any(),
                                                        None => view! { <div class="ac-empty"><span>{init}</span></div> }.into_any(),
                                                    }}
                                                    <span class="ac-folder-badge">
                                                        {fa.subtitle.clone()}
                                                    </span>
                                                </div>
                                                <div class="ac-meta">
                                                    <div class="ac-title">{title}</div>
                                                    <div class="ac-count tnum">{sub}</div>
                                                </div>
                                            </button>
                                        }
                                    }).collect_view()}
                                </div>
                            </section>
                        })}

                        <section>
                            <div class="sec-h">"Smart & Media Albums"</div>
                            <div data-testid="smart-albums-grid" class="util-grid">
                                {smarts.into_iter().map(|sc| {
                                    let testid = format!("smart-album-{}", sc.id);
                                    let filt = sc.filter;
                                    view! {
                                        <button
                                            type="button"
                                            data-testid=testid
                                            class="util-card"
                                            on:click=move |_| on_navigate_filter.run(filt)
                                        >
                                            <div class="uc-top">
                                                <span class="uc-ic"><Icon name=sc.icon size=18 /></span>
                                                <span class="tnum" style="font-size:18px;font-weight:700">
                                                    {format_comma_int(sc.count)}
                                                </span>
                                            </div>
                                            <div class="uc-title">{sc.title}</div>
                                            <div class="uc-sub">{sc.subtitle}</div>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        </section>
                    </div>
                }.into_any()
            }}
        </div>
    }
}

#[component]
pub fn FolderAlbumDetailView(
    folder: FolderAlbumRecord,
    #[prop(into)] on_back: Callback<()>,
    #[prop(into)] on_pinned_to_album: Callback<String>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
) -> impl IntoView {
    let items = RwSignal::new(Vec::<TimelineItemDescriptor>::new());
    let loading = RwSignal::new(true);
    let pinning = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let fkey = folder.folder_key.clone();
    let ftitle = folder.title.clone();
    let reload_tick = RwSignal::new(0u64);
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let scroll_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let visible_limit = RwSignal::new(80usize);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));

    Effect::new(move |_| {
        let _ = reload_tick.get();
        let key = fkey.clone();
        loading.set(true);
        spawn_local(async move {
            match tauri_invoke::<_, Vec<TimelineItemDescriptor>>(
                "albums_get_folder_items",
                &serde_json::json!({ "folderKey": key, "limit": 600 }),
            )
            .await
            {
                Ok(list) => items.set(list),
                Err(err) => error.set(Some(err)),
            }
            loading.set(false);
        });
    });

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || items.get_untracked().iter().map(|i| i.id.clone()).collect()),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        Callback::new(move |_| reload_tick.update(|n| *n += 1)),
    );
    install_marquee_drag(scroll_ref, sel, marquee_rect);

    let fk_pin = folder.folder_key.clone();
    let ft_pin = folder.title.clone();
    let handle_pin = move |_| {
        if pinning.get_untracked() {
            return;
        }
        pinning.set(true);
        let key = fk_pin.clone();
        let title = ft_pin.clone();
        spawn_local(async move {
            match tauri_invoke::<_, AlbumRecord>(
                "albums_save_folder_as_album",
                &serde_json::json!({ "folderKey": key, "title": title }),
            )
            .await
            {
                Ok(created) => on_pinned_to_album.run(created.album_id),
                Err(err) => error.set(Some(err)),
            }
            pinning.set(false);
        });
    };

    view! {
        <div
            node_ref=scroll_ref
            data-testid="folder-album-detail-view"
            class=move || if sel.select_mode.get() { "page-scroll select-mode-on" } else { "page-scroll" }
        >
            <SelectionActionBar
                sel=sel
                on_mutated=move |_| reload_tick.update(|n| *n += 1)
                on_open_slideshow=start_slideshow
            />
            <MarqueeOverlay rect=marquee_rect />
            <div class="sub-head">
                <button type="button" data-testid="album-back-btn" class="btn btn-sm" on:click=move |_| on_back.run(())>
                    <Icon name="chevronLeft" size=15 />
                    "Albums"
                </button>
                <div style="flex:1;min-width:0">
                    <h2 style="margin:0;font-size:20px">{ftitle}</h2>
                    <div class="muted" style="font-size:12px">
                        {format!("{} · {} · {} items", folder.volume_name, folder.rel_prefix, format_comma_int(folder.item_count))}
                    </div>
                </div>
                <button
                    type="button"
                    data-testid="pin-folder-album-btn"
                    class="btn btn-sm btn-primary"
                    disabled=move || pinning.get()
                    on:click=handle_pin
                >
                    <Icon name="plus" size=14 />
                    <span>{move || if pinning.get() { "Saving Virtual Album…" } else { "Pin to My Albums" }}</span>
                </button>
            </div>

            {move || error.get().map(|err| view! { <div class="note error" style="margin-bottom:12px">{err}</div> })}

            {move || {
                if loading.get() {
                    return view! { <div class="loading-box">"Loading folder photos…"</div> }.into_any();
                }
                let list = items.get();
                let total_items = list.len();
                let lim = visible_limit.get().min(total_items);
                let ids = std::rc::Rc::new(list.iter().map(|i| i.id.clone()).collect::<Vec<String>>());
                if list.is_empty() {
                    return view! { <div class="empty-card">"No visible photos found in this folder."</div> }.into_any();
                }
                view! {
                    <div style="display:flex;flex-direction:column;gap:14px">
                        <div class="person-grid">
                            {list.into_iter().take(lim).enumerate().map(|(idx, it)| {
                                let iid = it.id.clone();
                                let iid_attr = it.id.clone();
                                let iid_sel = it.id.clone();
                                let iid_cls = it.id.clone();
                                let iid_chk = it.id.clone();
                                let all_ids = std::rc::Rc::clone(&ids);
                                let all_ids2 = std::rc::Rc::clone(&ids);
                                let load_attr = if idx < 36 { "eager" } else { "lazy" };
                                view! {
                                    <div
                                        class=move || if sel.selected_ids.get().contains(&iid_cls) { "tl-tile is-selected" } else { "tl-tile" }
                                        data-media-id=iid_attr
                                        on:click=move |ev| {
                                            let id_c = iid.clone();
                                            let list = (*all_ids).clone();
                                            sel.handle_tile_click(&id_c, &list, &ev, || {
                                                on_open_lightbox.run((iid.clone(), (*all_ids).clone()));
                                            });
                                        }
                                    >
                                        <img src=it.thumb_url loading=load_attr decoding="async" draggable="false" alt="" />
                                        <button
                                            type="button"
                                            class=move || if sel.selected_ids.get().contains(&iid_chk) { "sel-check is-on" } else { "sel-check" }
                                            aria-label="Select item"
                                            on:click=move |ev| {
                                                ev.stop_propagation();
                                                sel.toggle_single(&iid_sel, &(*all_ids2), ev.shift_key());
                                            }
                                        />
                                        {it.is_offline.then(|| view! { <span class="badge-offline" title="Cached preview — drive offline"><Icon name="cloud" size=10 /></span> })}
                                        {it.is_fav.then(|| view! { <span class="badge-fav">"★"</span> })}
                                        {(it.media_type == "video").then(|| view! { <span class="badge-pill">"▶ Video"</span> })}
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                        {(lim < total_items).then(|| view! {
                            <div style="display:flex;justify-content:center;padding:8px 0">
                                <button
                                    type="button"
                                    class="btn btn-sm"
                                    on:click=move |_| visible_limit.update(|n| *n += 120)
                                >{format!("Show more ({} remaining)", format_comma_int((total_items - lim) as i64))}</button>
                            </div>
                        })}
                    </div>
                }.into_any()
            }}
        </div>
    }
}

#[component]
pub fn AlbumDetailView(
    album_id: String,
    #[prop(into)] on_back: Callback<()>,
    #[prop(into)] on_deleted: Callback<()>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
) -> impl IntoView {
    let album = RwSignal::new(None::<AlbumRecord>);
    let items = RwSignal::new(Vec::<TimelineItemDescriptor>::new());
    let loading = RwSignal::new(true);
    let title_draft = RwSignal::new(String::new());
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let selected = sel.selected_ids;
    let scroll_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let visible_limit = RwSignal::new(80usize);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));
    let export_msg = RwSignal::new(None::<String>);
    let error = RwSignal::new(None::<String>);
    let confirm_delete = RwSignal::new(false);
    let refresh_tick = RwSignal::new(0u64);
    let aid_effect = album_id.clone();

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || items.get_untracked().iter().map(|i| i.id.clone()).collect()),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        Callback::new(move |_| refresh_tick.update(|n| *n += 1)),
    );
    install_marquee_drag(scroll_ref, sel, marquee_rect);

    Effect::new(move |_| {
        let _ = refresh_tick.get();
        let id = aid_effect.clone();
        loading.set(true);
        spawn_local(async move {
            let list = tauri_call::<Vec<AlbumRecord>>("albums_list").await.unwrap_or_default();
            if let Some(found) = list.into_iter().find(|a| a.album_id == id) {
                title_draft.set(found.title.clone());
                album.set(Some(found));
            }
            match tauri_invoke::<_, Vec<TimelineItemDescriptor>>(
                "albums_get_items",
                &serde_json::json!({ "albumId": id }),
            )
            .await
            {
                Ok(it) => items.set(it),
                Err(err) => error.set(Some(err)),
            }
            loading.set(false);
        });
    });

    let aid_sort = album_id.clone();
    let aid_exp = album_id.clone();
    let aid_ren = album_id.clone();
    let aid_del = album_id.clone();
    let aid_rem = album_id.clone();

    view! {
        <div
            node_ref=scroll_ref
            data-testid="album-detail-view"
            class=move || if sel.select_mode.get() { "page-scroll select-mode-on" } else { "page-scroll" }
        >
            <MarqueeOverlay rect=marquee_rect />
            <div class="sub-head">
                <button type="button" data-testid="album-back-btn" class="btn btn-sm" on:click=move |_| on_back.run(())>
                    <Icon name="chevronLeft" size=15 />
                    "Albums"
                </button>
                <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:0">
                    <input
                        data-testid="album-rename-input"
                        type="text"
                        class="input input-compact"
                        prop:value=move || title_draft.get()
                        on:input=move |ev| title_draft.set(event_target_value(&ev))
                        style="max-width:260px;font-weight:700"
                    />
                    <button
                        type="button"
                        data-testid="album-rename-btn"
                        class="btn btn-sm"
                        on:click=move |_| {
                            let title = title_draft.get_untracked().trim().to_string();
                            if title.is_empty() {
                                return;
                            }
                            let id = aid_ren.clone();
                            spawn_local(async move {
                                match tauri_invoke_unit(
                                    "albums_rename",
                                    &serde_json::json!({ "albumId": id, "title": title, "description": serde_json::Value::Null }),
                                ).await {
                                    Ok(()) => refresh_tick.update(|n| *n += 1),
                                    Err(e) => error.set(Some(e)),
                                }
                            });
                        }
                    >
                        "Rename"
                    </button>
                </div>

                <select
                    data-testid="album-sort-select"
                    class="select"
                    prop:value=move || album.get().map(|a| a.sort_mode).unwrap_or_else(|| "capture_desc".to_string())
                    on:change=move |ev| {
                        let mode = event_target_value(&ev);
                        let id = aid_sort.clone();
                        spawn_local(async move {
                            let _ = tauri_invoke_unit(
                                "albums_set_sort",
                                &serde_json::json!({ "albumId": id, "sortMode": mode }),
                            ).await;
                            refresh_tick.update(|n| *n += 1);
                        });
                    }
                >
                    <option value="capture_desc">"Date · Newest first"</option>
                    <option value="capture_asc">"Date · Oldest first"</option>
                    <option value="added_desc">"Added · Latest first"</option>
                </select>

                <button
                    type="button"
                    data-testid="album-slideshow-btn"
                    class="btn btn-sm"
                    on:click=move |_| {
                        let list: Vec<String> = items.get_untracked().into_iter().map(|i| i.id).collect();
                        if !list.is_empty() {
                            start_slideshow.run(list);
                        }
                    }
                >
                    <Icon name="play" size=14 />"Slideshow"
                </button>

                <button
                    type="button"
                    data-testid="album-export-btn"
                    class="btn btn-sm btn-primary"
                    on:click=move |_| {
                        let id = aid_exp.clone();
                        spawn_local(async move {
                            export_msg.set(Some("Picking destination folder…".to_string()));
                            if let Ok(Some(dest)) = tauri_call::<Option<String>>("export_pick_destination").await {
                                export_msg.set(Some("Exporting originals (APFS zero-copy where possible)…".to_string()));
                                match tauri_invoke::<_, ExportResult>(
                                    "export_album",
                                    &serde_json::json!({ "albumId": id, "destDir": dest }),
                                ).await {
                                    Ok(res) => export_msg.set(Some(format!(
                                        "Exported {} files ({} APFS cloned, {} copied, {} offline skipped) to {}",
                                        res.exported_count, res.apfs_cloned_count, res.copied_count, res.skipped_offline_count, res.dest_dir
                                    ))),
                                    Err(err) => error.set(Some(err)),
                                }
                            } else {
                                export_msg.set(None);
                            }
                        });
                    }
                >
                    <Icon name="export" size=14 />
                    "Export Originals"
                </button>

                {move || {
                    if confirm_delete.get() {
                        let id = aid_del.clone();
                        view! {
                            <div style="display:flex;gap:6px">
                                <button
                                    type="button"
                                    data-testid="confirm-delete-album-btn"
                                    class="btn btn-sm btn-danger"
                                    on:click=move |_| {
                                        let id2 = id.clone();
                                        spawn_local(async move {
                                            if tauri_invoke_unit("albums_delete", &serde_json::json!({ "albumId": id2 })).await.is_ok() {
                                                on_deleted.run(());
                                            }
                                        });
                                    }
                                >
                                    "Confirm Delete"
                                </button>
                                <button type="button" class="btn btn-sm" on:click=move |_| confirm_delete.set(false)>"Cancel"</button>
                            </div>
                        }.into_any()
                    } else {
                        view! {
                            <button type="button" data-testid="album-delete-btn" class="btn btn-sm btn-danger" on:click=move |_| confirm_delete.set(true)>
                                <Icon name="trash" size=14 />
                                "Delete Album"
                            </button>
                        }.into_any()
                    }
                }}
            </div>

            {move || export_msg.get().map(|m| view! { <div class="note good" style="margin-bottom:12px">{m}</div> })}
            {move || error.get().map(|e| view! { <div class="note error" style="margin-bottom:12px">{e}</div> })}

            {
                let id_rem = aid_rem.clone();
                view! {
                    <SelectionActionBar
                        sel=sel
                        on_remove_from_album=Callback::new(move |ids: Vec<String>| {
                            let id2 = id_rem.clone();
                            spawn_local(async move {
                                if tauri_invoke_unit("albums_remove_items", &serde_json::json!({ "albumId": id2, "mediaIds": ids })).await.is_ok() {
                                    sel.clear();
                                    refresh_tick.update(|n| *n += 1);
                                }
                            });
                        })
                        on_mutated=move |_| refresh_tick.update(|n| *n += 1)
                        on_open_slideshow=start_slideshow
                    />
                }
            }

            {move || {
                if loading.get() {
                    return view! { <div class="loading-box">"Loading album items…"</div> }.into_any();
                }
                let list = items.get();
                let total_items = list.len();
                let lim = visible_limit.get().min(total_items);
                let ids = std::rc::Rc::new(list.iter().map(|i| i.id.clone()).collect::<Vec<String>>());
                if list.is_empty() {
                    return view! {
                        <div class="empty-card">
                            "This virtual album is empty. Select photos in your Library timeline and click “+ Album”, or pin a Folder Album."
                        </div>
                    }.into_any();
                }
                view! {
                    <div style="display:flex;flex-direction:column;gap:14px">
                        <div class="person-grid">
                            {list.into_iter().take(lim).enumerate().map(|(idx, it)| {
                                let iid = it.id.clone();
                                let iid_attr = it.id.clone();
                                let iid_sel = it.id.clone();
                                let iid_cls = it.id.clone();
                                let iid_chk = it.id.clone();
                                let all_ids = std::rc::Rc::clone(&ids);
                                let all_ids2 = std::rc::Rc::clone(&ids);
                                let is_sel = move || selected.get().contains(&iid_cls);
                                let load_attr = if idx < 36 { "eager" } else { "lazy" };
                                view! {
                                    <div
                                        class=move || if is_sel() { "tl-tile is-selected" } else { "tl-tile" }
                                        data-media-id=iid_attr
                                        on:click=move |ev| {
                                            let id_c = iid.clone();
                                            let list = (*all_ids).clone();
                                            sel.handle_tile_click(&id_c, &list, &ev, || {
                                                on_open_lightbox.run((iid.clone(), (*all_ids).clone()));
                                            });
                                        }
                                    >
                                        <img src=it.thumb_url loading=load_attr decoding="async" draggable="false" alt="" />
                                        <button
                                            type="button"
                                            class=move || if selected.get().contains(&iid_chk) { "sel-check is-on" } else { "sel-check" }
                                            aria-label="Select item"
                                            on:click=move |ev| {
                                                ev.stop_propagation();
                                                sel.toggle_single(&iid_sel, &(*all_ids2), ev.shift_key());
                                            }
                                        />
                                        {(it.media_type == "video").then(|| view! { <span class="badge-pill">"▶"</span> })}
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                        {(lim < total_items).then(|| view! {
                            <div style="display:flex;justify-content:center;padding:8px 0">
                                <button
                                    type="button"
                                    class="btn btn-sm"
                                    on:click=move |_| visible_limit.update(|n| *n += 120)
                                >{format!("Show more ({} remaining)", format_comma_int((total_items - lim) as i64))}</button>
                            </div>
                        })}
                    </div>
                }.into_any()
            }}
        </div>
    }
}

#[component]
pub fn AddToAlbumModal(
    media_ids: Vec<String>,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_done: Callback<String>,
) -> impl IntoView {
    let albums = RwSignal::new(Vec::<AlbumRecord>::new());
    let new_title = RwSignal::new(String::new());
    let busy = RwSignal::new(false);
    let err_msg = RwSignal::new(None::<String>);
    let count = media_ids.len();

    Effect::new(move |_| {
        spawn_local(async move {
            if let Ok(list) = tauri_call::<Vec<AlbumRecord>>("albums_list").await {
                albums.set(list);
            }
        });
    });

    let ids_create = media_ids.clone();
    let ids_list = StoredValue::new(media_ids);

    view! {
        <div class="modal-backdrop" on:click=move |_| on_close.run(())>
            <div class="modal" role="dialog" aria-label="Add to Album" data-testid="add-to-album-modal" on:click=move |ev| ev.stop_propagation()>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                    <h3 style="margin:0">{format!("Add {count} item{} to Album", if count == 1 { "" } else { "s" })}</h3>
                    <button type="button" class="btn btn-sm" on:click=move |_| on_close.run(())>
                        <Icon name="x" size=14 />
                    </button>
                </div>

                <form
                    on:submit=move |ev| {
                        ev.prevent_default();
                        if busy.get_untracked() {
                            return;
                        }
                        let t = new_title.get_untracked().trim().to_string();
                        if t.is_empty() {
                            return;
                        }
                        busy.set(true);
                        let mids = ids_create.clone();
                        spawn_local(async move {
                            match tauri_invoke::<_, AlbumRecord>(
                                "albums_create",
                                &serde_json::json!({ "title": t, "description": serde_json::Value::Null, "initialMediaIds": mids }),
                            ).await {
                                Ok(a) => on_done.run(a.album_id),
                                Err(e) => err_msg.set(Some(e)),
                            }
                            busy.set(false);
                        });
                    }
                    class="album-create-bar"
                    style="margin-bottom:12px"
                >
                    <input
                        data-testid="modal-new-album-input"
                        type="text"
                        class="input"
                        placeholder="Create new virtual album with selected items…"
                        prop:value=move || new_title.get()
                        on:input=move |ev| new_title.set(event_target_value(&ev))
                    />
                    <button type="submit" class="btn btn-primary btn-sm" disabled=move || busy.get()>
                        "Create & Add"
                    </button>
                </form>

                {move || err_msg.get().map(|e| view! { <div class="note error" style="margin-bottom:10px">{e}</div> })}

                <div style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow:auto">
                    {move || albums.get().into_iter().map(|a| {
                        let aid = a.album_id.clone();
                        let aid_cb = aid.clone();
                        view! {
                            <button
                                type="button"
                                class="btn"
                                style="justify-content:space-between"
                                disabled=move || busy.get()
                                on:click=move |_| {
                                    let id = aid.clone();
                                    let id_cb = aid_cb.clone();
                                    let mids = ids_list.get_value();
                                    busy.set(true);
                                    spawn_local(async move {
                                        match tauri_invoke_unit(
                                            "albums_add_items",
                                            &serde_json::json!({ "albumId": id, "mediaIds": mids }),
                                        ).await {
                                            Ok(()) => on_done.run(id_cb),
                                            Err(e) => err_msg.set(Some(e)),
                                        }
                                        busy.set(false);
                                    });
                                }
                            >
                                <span>{a.title}</span>
                                <span class="muted tnum">{format!("{} items", format_comma_int(a.item_count))}</span>
                            </button>
                        }
                    }).collect_view()}
                </div>
            </div>
        </div>
    }
}

#[component]
pub fn UtilitiesView(
    #[prop(into)] on_open_filter: Callback<TimelineFilter>,
    #[prop(into)] on_open_duplicates: Callback<()>,
    #[prop(into)] on_open_drives: Callback<()>,
) -> impl IntoView {
    let counts = RwSignal::new(SmartCollectionCounts::default());

    Effect::new(move |_| {
        spawn_local(async move {
            if let Ok(c) = tauri_call::<SmartCollectionCounts>("collections_get_counts").await {
                counts.set(c);
            }
        });
    });

    view! {
        <div data-testid="utilities-view" class="page-scroll">
            <div class="page-head">
                <div>
                    <h2>"Utilities"</h2>
                    <div class="muted">"Library cleanup, exact duplicates, offline cache, and archive management"</div>
                </div>
            </div>

            {move || {
                let c = counts.get();
                view! {
                    <div class="util-grid">
                        <button type="button" data-testid="util-duplicates" class="util-card" on:click=move |_| on_open_duplicates.run(())>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="duplicate" size=18 /></span>
                                <span class="muted">"Review"</span>
                            </div>
                            <div class="uc-title">"Duplicates"</div>
                            <div class="uc-sub">"SHA-256 exact & visual near-duplicates"</div>
                        </button>

                        <button type="button" class="util-card" on:click=move |_| on_open_filter.run(TimelineFilter::Documents)>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="doc" size=18 /></span>
                                <span class="tnum" style="font-weight:700">{format_comma_int(c.documents)}</span>
                            </div>
                            <div class="uc-title">"Documents & Receipts"</div>
                            <div class="uc-sub">"On-device OCR text & paper scans"</div>
                        </button>

                        <button type="button" class="util-card" on:click=move |_| on_open_filter.run(TimelineFilter::Screenshots)>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="scan" size=18 /></span>
                                <span class="tnum" style="font-weight:700">{format_comma_int(c.screenshots)}</span>
                            </div>
                            <div class="uc-title">"Screenshots"</div>
                            <div class="uc-sub">"Screen captures & PNG frames"</div>
                        </button>

                        <button type="button" class="util-card" on:click=move |_| on_open_filter.run(TimelineFilter::Archive)>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="eyeSlash" size=18 /></span>
                                <span class="tnum" style="font-weight:700">{format_comma_int(c.archive)}</span>
                            </div>
                            <div class="uc-title">"Hidden & Archive"</div>
                            <div class="uc-sub">"Hidden items kept off main timeline (⌘L)"</div>
                        </button>

                        <button type="button" class="util-card" on:click=move |_| on_open_filter.run(TimelineFilter::Trash)>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="trash" size=18 /></span>
                                <span class="tnum" style="font-weight:700">{format_comma_int(c.trash)}</span>
                            </div>
                            <div class="uc-title">"Recently Deleted"</div>
                            <div class="uc-sub">"Restore items or review trash"</div>
                        </button>

                        <button type="button" class="util-card" on:click=move |_| on_open_drives.run(())>
                            <div class="uc-top">
                                <span class="uc-ic"><Icon name="drives" size=18 /></span>
                                <span class="muted">"Storage"</span>
                            </div>
                            <div class="uc-title">"Drives, Phones & Offline Cache"</div>
                            <div class="uc-sub">"Copy iPhone/Android media, arrange drives, and warm previews"</div>
                        </button>
                    </div>
                }
            }}
        </div>
    }
}

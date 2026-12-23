use leptos::prelude::*;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::SelectionActionBar;
use crate::icons::Icon;
use crate::models::{
    LocationSearchHit, MapBounds, MapConfig, MapJumpTarget, PlaceCluster, PlaceDirectoryEntry,
    PlacesTimelineItem,
};
use crate::selection::{
    install_marquee_drag, register_grid_shortcuts, ClientRectBox, GridShortcutsBridge,
    MarqueeOverlay, SelectionController,
};
use crate::tauri::{format_comma_int, tauri_call, tauri_invoke, tauri_listen};

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn initPlacesMap(
        container: &web_sys::HtmlElement,
        map_config_json: &str,
        center_lon: f64,
        center_lat: f64,
        zoom: f64,
        on_load: &js_sys::Function,
        on_move_end: &js_sys::Function,
        on_rotate: &js_sys::Function,
        on_zoom: &js_sys::Function,
    ) -> i32;

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn setPlacesMode(
        id: i32,
        mode: &str,
        map_config_json: &str,
        clusters_json: &str,
        on_pin_click: &js_sys::Function,
    );

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn syncPlacesMarkers(id: i32, clusters_json: &str, on_pin_click: &js_sys::Function);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn flyTo(id: i32, lon: f64, lat: f64, zoom: f64, duration: i32);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn jumpTo(id: i32, lon: f64, lat: f64, zoom: f64);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn easeTo(id: i32, zoom: f64, bearing: f64, pitch: f64, duration: i32);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn zoomIn(id: i32);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn zoomOut(id: i32);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn destroy(id: i32);
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewportMsg {
    zoom: f64,
    bearing: f64,
    min_lat: f64,
    max_lat: f64,
    min_lon: f64,
    max_lon: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinClickPayload {
    lat: f64,
    lon: f64,
    zoom: f64,
    cover_media_id: String,
}

fn has_map_host() -> bool {
    web_sys::window()
        .and_then(|w| js_sys::Reflect::get(&w, &JsValue::from_str("__FOTOSK_MAP__")).ok())
        .map(|v| !v.is_undefined() && !v.is_null())
        .unwrap_or(false)
}

#[component]
pub fn PlacesMapView(
    focus_target: Signal<Option<MapJumpTarget>>,
    #[prop(into)] on_back: Callback<()>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
) -> impl IntoView {
    let container_ref = NodeRef::<leptos::html::Div>::new();
    let map_id = RwSignal::new(None::<i32>);
    let view_mode = RwSignal::new("satellite");
    let map_config = RwSignal::new(None::<MapConfig>);
    let clusters = RwSignal::new(Vec::<PlaceCluster>::new());
    let bearing_deg = RwSignal::new(0.0f64);
    let zoom_level = RwSignal::new(2.35f64);
    let show_legal = RwSignal::new(false);

    let search_query = RwSignal::new(String::new());
    let search_open = RwSignal::new(false);
    let search_results = RwSignal::new(Vec::<LocationSearchHit>::new());

    let by_place_open = RwSignal::new(false);
    let place_sort = RwSignal::new("name");
    let place_filter = RwSignal::new(String::new());
    let directory = RwSignal::new(Vec::<PlaceDirectoryEntry>::new());
    let selected_place = RwSignal::new(None::<PlaceDirectoryEntry>);
    let selected_items = RwSignal::new(Vec::<PlacesTimelineItem>::new());
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let places_grid_ref = NodeRef::<leptos::html::Div>::new();
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));

    Effect::new(move |_| {
        spawn_local(async move {
            if let Ok(cfg) = tauri_call::<MapConfig>("places_get_map_config").await {
                map_config.set(Some(cfg));
            }
        });
    });

    let refresh_directory = move || {
        spawn_local(async move {
            if let Ok(list) = tauri_invoke::<_, Vec<PlaceDirectoryEntry>>(
                "places_get_directory",
                &serde_json::json!({ "includeEstimated": false }),
            )
            .await
            {
                directory.set(list);
            }
        });
    };

    Effect::new(move |_| {
        if (by_place_open.get() || view_mode.get() == "grid") && directory.get_untracked().is_empty() {
            refresh_directory();
        }
    });

    let fetch_clusters = move |vp_json: String| {
        let Ok(vp) = serde_json::from_str::<ViewportMsg>(&vp_json) else {
            return;
        };
        zoom_level.set(vp.zoom);
        let bounds = if vp.zoom < 4.5 {
            MapBounds { min_lat: -85.0, max_lat: 85.0, min_lon: -180.0, max_lon: 180.0 }
        } else {
            MapBounds { min_lat: vp.min_lat, max_lat: vp.max_lat, min_lon: vp.min_lon, max_lon: vp.max_lon }
        };
        spawn_local(async move {
            if let Ok(cls) = tauri_invoke::<_, Vec<PlaceCluster>>(
                "places_get_clusters",
                &serde_json::json!({ "bounds": bounds, "zoom": vp.zoom, "includeEstimated": false }),
            )
            .await
            {
                clusters.set(cls);
            }
        });
    };

    let pin_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(String)>>);
    let make_pin_cb = move || {
        let cb = Closure::<dyn FnMut(String)>::new(move |json_str: String| {
            let Ok(payload) = serde_json::from_str::<PinClickPayload>(&json_str) else {
                return;
            };
            let pad = if payload.zoom >= 17.0 { 0.002 } else { 0.03 };
            spawn_local(async move {
                if let Ok(items) = tauri_invoke::<_, Vec<PlacesTimelineItem>>(
                    "places_get_viewport_items",
                    &serde_json::json!({
                        "bounds": {
                            "minLat": payload.lat - pad,
                            "maxLat": payload.lat + pad,
                            "minLon": payload.lon - pad,
                            "maxLon": payload.lon + pad,
                        },
                        "includeEstimated": false,
                        "limit": 120,
                        "offset": 0,
                    }),
                )
                .await
                {
                    let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
                    let active = if ids.contains(&payload.cover_media_id) {
                        payload.cover_media_id
                    } else {
                        ids.first().cloned().unwrap_or(payload.cover_media_id)
                    };
                    on_open_lightbox.run((active, ids));
                }
            });
        });
        pin_cb_store.set_value(Some(cb));
    };

    let load_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(String)>>);
    let move_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(String)>>);
    let rot_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(f64)>>);
    let zoom_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(f64)>>);

    Effect::new(move |_| {
        let Some(cfg) = map_config.get() else {
            return;
        };
        let Some(el) = container_ref.get() else {
            return;
        };
        if !has_map_host() || map_id.get_untracked().is_some() {
            return;
        }
        let Ok(cfg_json) = serde_json::to_string(&cfg) else {
            return;
        };
        make_pin_cb();
        let tgt = focus_target.get_untracked();
        let (lon, lat, z) = tgt.map(|t| (t.lon, t.lat, t.zoom.unwrap_or(17.0))).unwrap_or((73.0, 26.25, 2.35));

        let cb_load = Closure::<dyn FnMut(String)>::new(move |vp: String| {
            fetch_clusters(vp);
            if tgt.is_none() {
                spawn_local(async move {
                    if let Ok(gcls) = tauri_invoke::<_, Vec<PlaceCluster>>(
                        "places_get_clusters",
                        &serde_json::json!({
                            "bounds": { "minLat": -85.0, "maxLat": 85.0, "minLon": -180.0, "maxLon": 180.0 },
                            "zoom": 2.0,
                            "includeEstimated": false,
                        }),
                    ).await {
                        if let Some(top) = gcls.iter().max_by_key(|c| c.count) {
                            if let Some(mid) = map_id.get_untracked() {
                                jumpTo(mid, top.lon, top.lat, 2.35);
                            }
                        }
                        clusters.set(gcls);
                    }
                });
            }
        });
        let cb_move = Closure::<dyn FnMut(String)>::new(move |vp: String| fetch_clusters(vp));
        let cb_rot = Closure::<dyn FnMut(f64)>::new(move |b: f64| bearing_deg.set(b));
        let cb_zoom = Closure::<dyn FnMut(f64)>::new(move |zm: f64| zoom_level.set(zm));

        let html: &web_sys::HtmlElement = &el;
        let id = initPlacesMap(
            html,
            &cfg_json,
            lon,
            lat,
            z,
            cb_load.as_ref().unchecked_ref(),
            cb_move.as_ref().unchecked_ref(),
            cb_rot.as_ref().unchecked_ref(),
            cb_zoom.as_ref().unchecked_ref(),
        );
        load_cb_store.set_value(Some(cb_load));
        move_cb_store.set_value(Some(cb_move));
        rot_cb_store.set_value(Some(cb_rot));
        zoom_cb_store.set_value(Some(cb_zoom));
        map_id.set(Some(id));
    });

    // Switch Map / Satellite cleanly
    Effect::new(move |_| {
        let mode = view_mode.get();
        if mode == "grid" {
            return;
        }
        let Some(id) = map_id.get() else {
            return;
        };
        let Some(cfg) = map_config.get() else {
            return;
        };
        let Ok(cfg_json) = serde_json::to_string(&cfg) else {
            return;
        };
        let cls_json = serde_json::to_string(&clusters.get_untracked()).unwrap_or_else(|_| "[]".to_string());
        pin_cb_store.with_value(|opt| {
            if let Some(cb) = opt.as_ref() {
                setPlacesMode(id, mode, &cfg_json, &cls_json, cb.as_ref().unchecked_ref());
            }
        });
    });

    // Sync markers whenever clusters refresh
    Effect::new(move |_| {
        let cls = clusters.get();
        let Some(id) = map_id.get() else {
            return;
        };
        let cls_json = serde_json::to_string(&cls).unwrap_or_else(|_| "[]".to_string());
        pin_cb_store.with_value(|opt| {
            if let Some(cb) = opt.as_ref() {
                syncPlacesMarkers(id, &cls_json, cb.as_ref().unchecked_ref());
            }
        });
    });

    // Fly to explicit focus target when requested from Photo InfoPanel
    Effect::new(move |_| {
        let Some(tgt) = focus_target.get() else {
            return;
        };
        if view_mode.get_untracked() == "grid" {
            view_mode.set("satellite");
        }
        if let Some(id) = map_id.get_untracked() {
            flyTo(id, tgt.lon, tgt.lat, tgt.zoom.unwrap_or(17.0), 900);
        }
    });

    // Refresh on drive scan updates
    let drv_listener = StoredValue::new_local(tauri_listen::<serde_json::Value>("drives:updated", move |_| {
        refresh_directory();
    }));

    on_cleanup(move || {
        if let Some(id) = map_id.get_untracked() {
            destroy(id);
        }
        drv_listener.update_value(|v| *v = None);
        pin_cb_store.update_value(|v| *v = None);
        load_cb_store.update_value(|v| *v = None);
        move_cb_store.update_value(|v| *v = None);
        rot_cb_store.update_value(|v| *v = None);
        zoom_cb_store.update_value(|v| *v = None);
    });

    Effect::new(move |_| {
        if !search_open.get() {
            return;
        }
        let q = search_query.get();
        spawn_local(async move {
            if let Ok(hits) = tauri_invoke::<_, Vec<LocationSearchHit>>(
                "places_search_locations",
                &serde_json::json!({ "query": q, "limit": 10 }),
            ).await {
                search_results.set(hits);
            }
        });
    });

    let open_place = move |p: PlaceDirectoryEntry| {
        sel.clear();
        if let Some(id) = map_id.get_untracked() {
            if view_mode.get_untracked() != "grid" && p.lat.is_finite() && p.lon.is_finite() {
                flyTo(id, p.lon, p.lat, 12.2, 900);
            }
        }
        selected_place.set(Some(p.clone()));
        spawn_local(async move {
            if let Ok(list) = tauri_invoke::<_, Vec<PlacesTimelineItem>>(
                "places_get_city_items",
                &serde_json::json!({ "country": p.country, "city": p.city, "includeEstimated": false, "region": p.region }),
            ).await {
                selected_items.set(list);
            }
        });
    };

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || selected_items.get_untracked().into_iter().map(|i| i.id).collect()),
        on_open_lightbox,
        RwSignal::new(false),
        RwSignal::new(false),
        Callback::new(|_| {}),
    );
    install_marquee_drag(places_grid_ref, sel, marquee_rect);

    let sorted_places = move || -> Vec<PlaceDirectoryEntry> {
        let q = place_filter.get().trim().to_lowercase();
        let mut list: Vec<PlaceDirectoryEntry> = directory
            .get()
            .into_iter()
            .filter(|p| {
                q.is_empty()
                    || p.city.to_lowercase().contains(&q)
                    || p.region.to_lowercase().contains(&q)
                    || p.country.to_lowercase().contains(&q)
            })
            .collect();
        if place_sort.get() == "name" {
            list.sort_by(|a, b| a.city.to_lowercase().cmp(&b.city.to_lowercase()));
        } else {
            list.sort_by(|a, b| b.count.cmp(&a.count));
        }
        list
    };

    view! {
        <div
            data-testid="places-view"
            class=move || if sel.select_mode.get() { "places-view apple-maps-fullbleed select-mode-on" } else { "places-view apple-maps-fullbleed" }
        >
            <SelectionActionBar
                sel=sel
                on_mutated=Callback::new(|_| {})
                on_open_slideshow=start_slideshow
            />
            <MarqueeOverlay rect=marquee_rect />
            <div
                node_ref=container_ref
                data-testid="places-map-container"
                class=move || if view_mode.get() == "grid" { "map-shell-full is-hidden" } else { "map-shell-full" }
            />

            <button
                type="button"
                data-testid="map-back-btn"
                class="apple-glass-btn apple-back-btn"
                on:click=move |_| {
                    if view_mode.get_untracked() == "grid" && selected_place.get_untracked().is_some() {
                        selected_place.set(None);
                        selected_items.set(Vec::new());
                    } else if view_mode.get_untracked() != "grid" && zoom_level.get_untracked() > 4.2 {
                        if let Some(id) = map_id.get_untracked() {
                            easeTo(id, 2.35, 0.0, 0.0, 600);
                        }
                    } else {
                        on_back.run(());
                    }
                }
            >
                <Icon name="chevronLeft" size=16 />
            </button>

            <div class="places-mode-pill" data-testid="places-mode-switcher" role="tablist">
                {[("map", "Map"), ("satellite", "Satellite"), ("grid", "Grid")].into_iter().map(|(m, lbl)| {
                    view! {
                        <button
                            type="button"
                            role="tab"
                            data-testid=format!("places-mode-{m}")
                            class=move || if view_mode.get() == m { "is-active" } else { "" }
                            on:click=move |_| view_mode.set(m)
                        >{lbl}</button>
                    }
                }).collect_view()}
            </div>

            {move || (view_mode.get() != "grid").then(|| view! {
                <>
                    <button
                        type="button"
                        data-testid="map-by-place-btn"
                        class=move || if by_place_open.get() { "apple-glass-pill apple-by-place-btn is-open" } else { "apple-glass-pill apple-by-place-btn" }
                        on:click=move |_| by_place_open.update(|v| *v = !*v)
                    >
                        <Icon name="places" size=14 /><span>"By Place"</span>
                    </button>

                    {move || by_place_open.get().then(|| view! {
                        <aside class="apple-by-place-drawer" data-testid="places-by-name-drawer">
                            {move || if let Some(sp) = selected_place.get() {
                                let list = selected_items.get();
                                let ids: Vec<String> = list.iter().map(|i| i.id.clone()).collect();
                                view! {
                                    <>
                                        <div class="abp-head">
                                            <button type="button" class="abp-back" on:click=move |_| { selected_place.set(None); selected_items.set(Vec::new()); }>
                                                <Icon name="chevronLeft" size=14 />"All Places"
                                            </button>
                                            <div class="abp-place-meta">
                                                <strong>{sp.city}</strong>
                                                <small>{format!("{}, {} · {}", sp.region, sp.country, format_comma_int(sp.count))}</small>
                                            </div>
                                        </div>
                                        <div class="abp-photos-grid">
                                            {let ids = std::rc::Rc::new(ids);
                                            list.into_iter().take(120).map(|it| {
                                                let id = it.id.clone();
                                                let ord = std::rc::Rc::clone(&ids);
                                                view! {
                                                    <button type="button" class="abp-photo-tile" on:click=move |_| on_open_lightbox.run((id.clone(), (*ord).clone()))>
                                                        <img src=it.thumb_url loading="lazy" alt="" />
                                                    </button>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </>
                                }.into_any()
                            } else {
                                view! {
                                    <>
                                        <div class="abp-controls">
                                            <input
                                                type="search"
                                                data-testid="by-place-filter"
                                                class="abp-filter"
                                                placeholder="Filter place names…"
                                                prop:value=move || place_filter.get()
                                                on:input=move |ev| place_filter.set(event_target_value(&ev))
                                            />
                                            <div class="abp-sort-tabs">
                                                <button type="button" class=move || if place_sort.get() == "name" { "is-active" } else { "" } on:click=move |_| place_sort.set("name")>"Name A–Z"</button>
                                                <button type="button" class=move || if place_sort.get() == "count" { "is-active" } else { "" } on:click=move |_| place_sort.set("count")>"Most Photos"</button>
                                            </div>
                                        </div>
                                        <div class="abp-list">
                                            {sorted_places().into_iter().map(|p| {
                                                let p2 = p.clone();
                                                view! {
                                                    <button type="button" data-testid="by-place-row" class="abp-row" on:click=move |_| open_place(p2.clone())>
                                                        <img class="abp-thumb" src=p.cover_thumb_url loading="lazy" alt="" />
                                                        <div class="abp-row-text">
                                                            <strong>{p.city}</strong>
                                                            <small>{format!("{}, {}", p.region, p.country)}</small>
                                                        </div>
                                                        <span class="abp-count tnum">{format_comma_int(p.count)}</span>
                                                    </button>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </>
                                }.into_any()
                            }}
                        </aside>
                    })}

                    <div class="apple-search-anchor">
                        <form
                            on:submit=move |ev| {
                                ev.prevent_default();
                                if let Some(first) = search_results.get_untracked().first() {
                                    if let Some(id) = map_id.get_untracked() {
                                        flyTo(id, first.lon, first.lat, 12.0, 900);
                                    }
                                    search_open.set(false);
                                }
                            }
                            class="apple-glass-pill apple-search-pill"
                        >
                            <Icon name="search" size=14 />
                            <input
                                type="search"
                                data-testid="map-search-input"
                                placeholder="Search"
                                prop:value=move || search_query.get()
                                on:focus=move |_| search_open.set(true)
                                on:input=move |ev| {
                                    search_query.set(event_target_value(&ev));
                                    search_open.set(true);
                                }
                            />
                        </form>
                        {move || (search_open.get() && !search_results.get().is_empty()).then(|| view! {
                            <div class="apple-search-popover" data-testid="map-search-results">
                                {search_results.get().into_iter().map(|hit| {
                                    let name = hit.name.clone();
                                    let la = hit.lat;
                                    let lo = hit.lon;
                                    view! {
                                        <button type="button" class="apple-search-row" on:click=move |_| {
                                            search_query.set(name.clone());
                                            search_open.set(false);
                                            if let Some(id) = map_id.get_untracked() {
                                                flyTo(id, lo, la, 12.0, 900);
                                            }
                                        }>
                                            <span class="asr-ic"><Icon name="places" size=14 /></span>
                                            <span class="asr-text"><strong>{hit.name}</strong><small>{hit.subtitle}</small></span>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        })}
                    </div>

                    <div class="apple-bottomright-controls">
                        <button
                            type="button"
                            data-testid="map-compass-btn"
                            class="apple-glass-btn apple-compass-btn"
                            on:click=move |_| if let Some(id) = map_id.get_untracked() { easeTo(id, zoom_level.get_untracked(), 0.0, 0.0, 350); }
                        >
                            <span class="compass-needle" style=move || format!("transform:rotate({:.1}deg)", -bearing_deg.get())>"N"</span>
                        </button>
                        <div class="apple-glass-pill apple-zoom-capsule">
                            <button type="button" data-testid="map-zoom-in" on:click=move |_| if let Some(id) = map_id.get_untracked() { zoomIn(id); }>"+"</button>
                            <span class="zoom-sep" />
                            <button type="button" data-testid="map-zoom-out" on:click=move |_| if let Some(id) = map_id.get_untracked() { zoomOut(id); }>"−"</button>
                        </div>
                    </div>

                    <div class="apple-legal-anchor">
                        <button type="button" data-testid="map-legal-btn" class="apple-legal-link" on:click=move |_| show_legal.update(|v| *v = !*v)>"Legal"</button>
                        {move || show_legal.get().then(|| map_config.get().map(|cfg| view! {
                            <div class="apple-legal-popover">{cfg.attribution_text}</div>
                        }))}
                    </div>
                </>
            })}

            {move || (view_mode.get() == "grid").then(|| view! {
                <div class="places-grid-view" data-testid="places-grid-view">
                    <div class="places-grid-header">
                        <input
                            type="search"
                            data-testid="places-grid-filter"
                            class="places-grid-filter"
                            placeholder="Filter place names…"
                            prop:value=move || place_filter.get()
                            on:input=move |ev| place_filter.set(event_target_value(&ev))
                        />
                    </div>
                    {if let Some(sp) = selected_place.get() {
                        let list = selected_items.get();
                        let ids: Vec<String> = list.iter().map(|i| i.id.clone()).collect();
                        view! {
                            <div class="places-grid-drawer">
                                <div class="places-grid-header">
                                    <button type="button" class="places-grid-back" on:click=move |_| selected_place.set(None)>
                                        <Icon name="chevronLeft" size=14 />"All Places"
                                    </button>
                                    <strong>{sp.city}</strong>
                                </div>
                                <div node_ref=places_grid_ref class="places-grid-photos">
                                    {let ids = std::rc::Rc::new(ids);
                                    list.into_iter().take(120).map(|it| {
                                        let id = it.id.clone();
                                        let id_attr = it.id.clone();
                                        let id_cls = it.id.clone();
                                        let id_sel = it.id.clone();
                                        let id_chk = it.id.clone();
                                        let ord = std::rc::Rc::clone(&ids);
                                        let ord2 = std::rc::Rc::clone(&ids);
                                        view! {
                                            <div
                                                role="button"
                                                data-media-id=id_attr
                                                class=move || if sel.selected_ids.get().contains(&id_cls) { "places-grid-tile tl-tile is-selected" } else { "places-grid-tile tl-tile" }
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
                                            </div>
                                        }
                                    }).collect_view()}
                                </div>
                            </div>
                        }.into_any()
                    } else {
                        view! {
                            <div class="places-grid-cards">
                                {sorted_places().into_iter().map(|p| {
                                    let p2 = p.clone();
                                    view! {
                                        <button type="button" class="places-grid-card" on:click=move |_| open_place(p2.clone())>
                                            <div class="places-grid-card-thumb">
                                                <img src=p.cover_thumb_url loading="lazy" alt="" />
                                                <span class="places-grid-count tnum">{format_comma_int(p.count)}</span>
                                            </div>
                                            <div class="places-grid-card-meta">
                                                <strong>{p.city}</strong>
                                                <small>{format!("{}, {}", p.region, p.country)}</small>
                                            </div>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        }.into_any()
                    }}
                </div>
            })}
        </div>
    }
}

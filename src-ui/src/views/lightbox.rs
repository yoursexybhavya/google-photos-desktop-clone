use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::WindowTrafficLights;
use crate::icons::Icon;
use crate::models::{
    CopyImageResult, DownloadItemResult, ExtractLocationResult, ExtractedLocationCandidate,
    LocationSearchHit, MapConfig, MediaDetail, RevealInFinderResult,
};
use crate::tauri::{
    copy_text_clipboard, dispatch_window_event, format_bytes, format_duration,
    format_local_datetime, tauri_call, tauri_invoke, tauri_invoke_unit, AliveGuard,
};
use crate::views::editor::PhotoEditor;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn initPickerMap(
        container: &web_sys::HtmlElement,
        map_config_json: &str,
        lat: f64,
        lon: f64,
        has_init: bool,
        on_pick: &js_sys::Function,
    ) -> i32;

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn setPickerPin(id: i32, lat: f64, lon: f64, valid: bool, pan_to: bool);

    #[wasm_bindgen(js_namespace = ["window", "__FOTOSK_MAP__"])]
    fn destroy(id: i32);
}

fn has_map_host() -> bool {
    web_sys::window()
        .and_then(|w| js_sys::Reflect::get(&w, &JsValue::from_str("__FOTOSK_MAP__")).ok())
        .map(|v| !v.is_undefined() && !v.is_null())
        .unwrap_or(false)
}

fn extract_lat_lon_prefix(segment: &str) -> Option<(f64, f64)> {
    let mut nums = Vec::new();
    for tok in segment.split(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-')) {
        if tok.is_empty() || tok == "-" || tok == "." {
            continue;
        }
        if let Ok(v) = tok.parse::<f64>() {
            nums.push(v);
            if nums.len() == 2 {
                break;
            }
        } else {
            break;
        }
    }
    if nums.len() == 2 && nums[0].is_finite() && nums[1].is_finite() && nums[0].abs() <= 90.0 && nums[1].abs() <= 180.0 {
        Some((nums[0], nums[1]))
    } else {
        None
    }
}

pub(crate) fn parse_coordinate_pair(raw: &str) -> Option<(f64, f64)> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(p3) = s.find("!3d") {
        let rest = &s[p3 + 3..];
        if let Some((la_s, tail)) = rest.split_once("!4d") {
            let lo_s = tail.split('!').next().unwrap_or(tail);
            if let (Ok(la), Ok(lo)) = (la_s.parse::<f64>(), lo_s.parse::<f64>()) {
                if la.is_finite() && lo.is_finite() && la.abs() <= 90.0 && lo.abs() <= 180.0 {
                    return Some((la, lo));
                }
            }
        }
    }
    for marker in ["@", "q=", "query=", "ll="] {
        if let Some(idx) = s.find(marker) {
            if let Some(pair) = extract_lat_lon_prefix(&s[idx + marker.len()..]) {
                return Some(pair);
            }
        }
    }
    // Check simple decimal "lat, lon" or "lat lon"
    let cleaned = s.replace(',', " ");
    let parts: Vec<&str> = cleaned.split_whitespace().collect();
    if parts.len() == 2 {
        if let (Ok(lat), Ok(lon)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
            if lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0 {
                return Some((lat, lon));
            }
        }
    }
    // Simple DMS token parser: extract deg/min/sec before N/S and E/W
    let upper = s.to_uppercase();
    let mut lat_val: Option<f64> = None;
    let mut lon_val: Option<f64> = None;
    for chunk in upper.split(|c: char| c == ',' || c == ';') {
        let mut cur_nums = Vec::new();
        let mut buf = String::new();
        let mut hemi = None;
        for ch in chunk.chars() {
            if ch.is_ascii_digit() || ch == '.' || ch == '-' {
                buf.push(ch);
            } else {
                if !buf.is_empty() {
                    if let Ok(n) = buf.parse::<f64>() {
                        cur_nums.push(n);
                    }
                    buf.clear();
                }
                if matches!(ch, 'N' | 'S' | 'E' | 'W') {
                    hemi = Some(ch);
                }
            }
        }
        if !buf.is_empty() {
            if let Ok(n) = buf.parse::<f64>() {
                cur_nums.push(n);
            }
        }
        if let Some(h) = hemi {
            let deg = *cur_nums.first().unwrap_or(&0.0);
            let min = *cur_nums.get(1).unwrap_or(&0.0);
            let sec = *cur_nums.get(2).unwrap_or(&0.0);
            let mut v = deg.abs() + min / 60.0 + sec / 3600.0;
            if h == 'S' || h == 'W' {
                v = -v;
            }
            if matches!(h, 'N' | 'S') {
                lat_val = Some(v);
            } else {
                lon_val = Some(v);
            }
        }
    }
    match (lat_val, lon_val) {
        (Some(la), Some(lo)) if la.abs() <= 90.0 && lo.abs() <= 180.0 => Some((la, lo)),
        _ => None,
    }
}

fn mini_map_tile(lat: f64, lon: f64, template: &str) -> (String, String, String) {
    let zoom = 15u32;
    let n = (1u64 << zoom) as f64;
    let clat = lat.clamp(-85.05, 85.05);
    let x_f = ((lon + 180.0) / 360.0) * n;
    let lat_rad = clat.to_radians();
    let y_f = ((1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) / 2.0) * n;
    let max_i = (n - 1.0) as i64;
    let x = (x_f.floor() as i64).clamp(0, max_i);
    let y = (y_f.floor() as i64).clamp(0, max_i);
    let left = format!("{:.2}%", ((x_f - x as f64) * 100.0).clamp(8.0, 92.0));
    let top = format!("{:.2}%", ((y_f - y as f64) * 100.0).clamp(10.0, 90.0));
    let url = template
        .replace("{z}", &zoom.to_string())
        .replace("{x}", &x.to_string())
        .replace("{y}", &y.to_string());
    (url, left, top)
}

fn geo_source_badge(src: Option<&str>) -> &'static str {
    match src {
        Some("exif") => "EXIF GPS",
        Some("quicktime") => "QuickTime",
        Some("takeout_json") => "Takeout",
        Some("manual") => "Manual",
        Some("extracted") => "Extracted",
        Some("estimated_temporal") | Some("estimated_folder") => "Estimated",
        _ => "Indexed",
    }
}

#[component]
pub fn LocationEditorModal(
    media_id: String,
    filename: String,
    initial_lat: Option<f64>,
    initial_lon: Option<f64>,
    initial_place: Option<String>,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_saved: Callback<MediaDetail>,
) -> impl IntoView {
    let map_el_ref = NodeRef::<leptos::html::Div>::new();
    let map_id = RwSignal::new(None::<i32>);
    let lat_text = RwSignal::new(initial_lat.map(|v| format!("{v:.6}")).unwrap_or_default());
    let lon_text = RwSignal::new(initial_lon.map(|v| format!("{v:.6}")).unwrap_or_default());
    let place_label = RwSignal::new(initial_place.unwrap_or_default());
    let search_input = RwSignal::new(String::new());
    let hits = RwSignal::new(Vec::<LocationSearchHit>::new());
    let save_source = RwSignal::new("manual".to_string());
    let extract_msg = RwSignal::new(None::<String>);
    let extract_good = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let busy = RwSignal::new(false);
    let map_config = RwSignal::new(None::<MapConfig>);
    let guard = AliveGuard::new();

    let g_cfg = guard.clone();
    Effect::new(move |_| {
        let g = g_cfg.clone();
        spawn_local(async move {
            if let Ok(cfg) = tauri_call::<MapConfig>("places_get_map_config").await {
                if g.alive() {
                    let _ = map_config.try_set(Some(cfg));
                }
            }
        });
    });

    // Mount picker map once config & DOM ready
    let pick_cb_store = StoredValue::new_local(None::<Closure<dyn FnMut(f64, f64)>>);
    let pan_on_pin_change = RwSignal::new(false);
    Effect::new(move |_| {
        let Some(cfg) = map_config.get() else {
            return;
        };
        let Some(el) = map_el_ref.get() else {
            return;
        };
        if !has_map_host() || map_id.get_untracked().is_some() {
            return;
        }
        let Ok(cfg_json) = serde_json::to_string(&cfg) else {
            return;
        };
        let start_lat = initial_lat.unwrap_or(26.5);
        let start_lon = initial_lon.unwrap_or(74.5);
        let cb = Closure::<dyn FnMut(f64, f64)>::new(move |lat: f64, lon: f64| {
            let _ = pan_on_pin_change.try_set(false);
            let _ = lat_text.try_set(format!("{lat:.6}"));
            let _ = lon_text.try_set(format!("{lon:.6}"));
            let _ = save_source.try_set("manual".to_string());
            let _ = error.try_set(None);
        });
        let html: &web_sys::HtmlElement = &el;
        let id = initPickerMap(
            html,
            &cfg_json,
            start_lat,
            start_lon,
            initial_lat.is_some() && initial_lon.is_some(),
            cb.as_ref().unchecked_ref(),
        );
        pick_cb_store.set_value(Some(cb));
        map_id.set(Some(id));
    });

    Effect::new(move |_| {
        let Some(id) = map_id.get() else {
            return;
        };
        let la = lat_text.get().trim().parse::<f64>();
        let lo = lon_text.get().trim().parse::<f64>();
        let pan = pan_on_pin_change.get_untracked();
        if let (Ok(lat), Ok(lon)) = (la, lo) {
            if lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0 {
                setPickerPin(id, lat, lon, true, pan);
                return;
            }
        }
        setPickerPin(id, 0.0, 0.0, false, false);
    });

    on_cleanup(move || {
        if let Some(id) = map_id.try_get_untracked().flatten() {
            destroy(id);
        }
        let _ = pick_cb_store.try_set_value(None);
    });

    let g_srch = guard.clone();
    Effect::new(move |_| {
        let q = search_input.get();
        if q.trim().is_empty() || parse_coordinate_pair(&q).is_some() {
            hits.set(Vec::new());
            return;
        }
        let g = g_srch.clone();
        spawn_local(async move {
            if let Ok(list) = tauri_invoke::<_, Vec<LocationSearchHit>>(
                "places_search_locations",
                &serde_json::json!({ "query": q, "limit": 8 }),
            )
            .await
            {
                if g.alive() {
                    let _ = hits.try_set(list);
                }
            }
        });
    });

    let mid_extract = media_id.clone();
    let mid_save = media_id.clone();
    let mid_clear = media_id.clone();

    view! {
        <div class="loc-modal-backdrop" on:click=move |_| on_close.run(())>
            <div
                class="loc-editor-modal"
                role="dialog"
                aria-label="Edit Location & Coordinates"
                data-testid="location-editor-modal"
                on:click=move |ev| ev.stop_propagation()
            >
                <div class="loc-modal-head">
                    <div>
                        <h3>"Edit Location"</h3>
                        <div class="muted" style="font-size:12px">{filename}</div>
                    </div>
                    <div style="display:flex;gap:8px">
                        <button
                            type="button"
                            data-testid="loc-modal-extract-btn"
                            disabled=move || busy.get()
                            class="btn btn-sm btn-accent-ghost"
                            on:click={
                                let g_ext = guard.clone();
                                move |_| {
                                    let id = mid_extract.clone();
                                    let _ = busy.try_set(true);
                                    let _ = extract_msg.try_set(None);
                                    let g = g_ext.clone();
                                    spawn_local(async move {
                                        let res = tauri_invoke::<_, ExtractLocationResult>(
                                            "media_extract_location",
                                            &serde_json::json!({ "mediaId": id }),
                                        ).await;
                                        if !g.alive() { return; }
                                        let _ = busy.try_set(false);
                                        match res {
                                            Ok(res) if res.found => {
                                                if let Some(c) = res.candidate {
                                                    let _ = pan_on_pin_change.try_set(true);
                                                    let _ = lat_text.try_set(format!("{:.6}", c.lat));
                                                    let _ = lon_text.try_set(format!("{:.6}", c.lon));
                                                    if let Some(city) = c.city {
                                                        let _ = place_label.try_set(city);
                                                    }
                                                    let _ = save_source.try_set("extracted".to_string());
                                                    let _ = extract_good.try_set(true);
                                                    let _ = extract_msg.try_set(Some(c.detail));
                                                }
                                            }
                                            Ok(_) => {
                                                let _ = extract_good.try_set(false);
                                                let _ = extract_msg.try_set(Some("No embedded GPS, text clue, or nearby timestamped photo found.".to_string()));
                                            }
                                            Err(e) => { let _ = error.try_set(Some(e)); }
                                        }
                                    });
                                }
                            }
                        >
                            <Icon name="scan" size=14 />
                            <span>{move || if busy.get() { "Extracting…" } else { "Extract from Photo" }}</span>
                        </button>
                        <button type="button" class="btn btn-sm" on:click=move |_| on_close.run(()) aria-label="Close">
                            <Icon name="x" size=14 />
                        </button>
                    </div>
                </div>

                <form
                    class="loc-modal-body"
                    on:submit={
                        let g_sv = guard.clone();
                        move |ev| {
                            ev.prevent_default();
                            let la = lat_text.get_untracked().trim().parse::<f64>();
                            let lo = lon_text.get_untracked().trim().parse::<f64>();
                            let (lat, lon) = match (la, lo) {
                                (Ok(a), Ok(b)) if a.is_finite() && b.is_finite() && a.abs() <= 90.0 && b.abs() <= 180.0 => (a, b),
                                _ => {
                                    if let Some((a, b)) = parse_coordinate_pair(&search_input.get_untracked()) {
                                        (a, b)
                                    } else {
                                        error.set(Some("Enter valid coordinates: Latitude [-90..90], Longitude [-180..180].".to_string()));
                                        return;
                                    }
                                }
                            };
                            let id = mid_save.clone();
                            let lbl = place_label.get_untracked().trim().to_string();
                            let src = save_source.get_untracked();
                            let _ = busy.try_set(true);
                            let g = g_sv.clone();
                            spawn_local(async move {
                                let res = tauri_invoke::<_, Option<MediaDetail>>(
                                    "media_set_location",
                                    &serde_json::json!({
                                        "mediaId": id,
                                        "input": {
                                            "lat": lat,
                                            "lon": lon,
                                            "placeLabel": if lbl.is_empty() { serde_json::Value::Null } else { serde_json::json!(lbl) },
                                            "source": src,
                                        }
                                    }),
                                ).await;
                                if !g.alive() { return; }
                                let _ = busy.try_set(false);
                                match res {
                                    Ok(Some(updated)) => {
                                        on_saved.run(updated);
                                        on_close.run(());
                                    }
                                    Ok(None) => { let _ = error.try_set(Some("Item not found.".to_string())); }
                                    Err(e) => { let _ = error.try_set(Some(e)); }
                                }
                            });
                        }
                    }
                >
                    <div class="loc-search-wrap">
                        <input
                            type="text"
                            data-testid="loc-search-input"
                            class="input"
                            placeholder="Search city or paste coordinates (e.g. 27.50003, 75.17293 or Google Maps link)"
                            prop:value=move || search_input.get()
                            on:input=move |ev| {
                                let v = event_target_value(&ev);
                                search_input.set(v.clone());
                                if let Some((la, lo)) = parse_coordinate_pair(&v) {
                                    pan_on_pin_change.set(true);
                                    lat_text.set(format!("{la:.6}"));
                                    lon_text.set(format!("{lo:.6}"));
                                    save_source.set("manual".to_string());
                                }
                            }
                        />
                        {move || {
                            let list = hits.get();
                            (!list.is_empty()).then(|| view! {
                                <div class="loc-hits-list">
                                    {list.into_iter().map(|h| {
                                        let hname = h.name.clone();
                                        let is_c = h.source == "coordinates";
                                        view! {
                                            <button
                                                type="button"
                                                class="loc-hit-item"
                                                on:click=move |_| {
                                                    pan_on_pin_change.set(true);
                                                    lat_text.set(format!("{:.6}", h.lat));
                                                    lon_text.set(format!("{:.6}", h.lon));
                                                    if !is_c {
                                                        place_label.set(hname.clone());
                                                    }
                                                    save_source.set("manual".to_string());
                                                    hits.set(Vec::new());
                                                }
                                            >
                                                <strong>{h.name.clone()}</strong>
                                                <span class="muted">{h.subtitle}</span>
                                            </button>
                                        }
                                    }).collect_view()}
                                </div>
                            })
                        }}
                    </div>

                    {move || extract_msg.get().map(|m| view! {
                        <div class=if extract_good.get() { "note good" } else { "note" }>{m}</div>
                    })}
                    {move || error.get().map(|e| view! { <div class="note error">{e}</div> })}

                    <div class="loc-coords-grid">
                        <label>
                            <span>"Latitude"</span>
                            <input
                                type="text"
                                data-testid="loc-lat-input"
                                class="input tnum"
                                prop:value=move || lat_text.get()
                                on:input=move |ev| {
                                    pan_on_pin_change.set(true);
                                    lat_text.set(event_target_value(&ev));
                                    save_source.set("manual".to_string());
                                }
                                placeholder="27.500030"
                            />
                        </label>
                        <label>
                            <span>"Longitude"</span>
                            <input
                                type="text"
                                data-testid="loc-lon-input"
                                class="input tnum"
                                prop:value=move || lon_text.get()
                                on:input=move |ev| {
                                    pan_on_pin_change.set(true);
                                    lon_text.set(event_target_value(&ev));
                                    save_source.set("manual".to_string());
                                }
                                placeholder="75.172930"
                            />
                        </label>
                        <label>
                            <span>"Place label (optional)"</span>
                            <input
                                type="text"
                                data-testid="loc-place-input"
                                class="input"
                                prop:value=move || place_label.get()
                                on:input=move |ev| place_label.set(event_target_value(&ev))
                                placeholder="Auto from coordinates"
                            />
                        </label>
                    </div>

                    <div class="loc-picker-wrap">
                        <div node_ref=map_el_ref class="loc-picker-map" />
                        <div class="loc-picker-hint">"Click anywhere on satellite map or drag the pin to set exact spot"</div>
                    </div>

                    <div class="loc-modal-foot">
                        <div>
                            {(initial_lat.is_some() && initial_lon.is_some()).then(|| {
                                let id = mid_clear.clone();
                                view! {
                                    <button
                                        type="button"
                                        data-testid="loc-clear-btn"
                                        disabled=move || busy.get()
                                        class="btn btn-sm btn-danger"
                                        on:click={
                                            let g_clr = guard.clone();
                                            move |_| {
                                                let id2 = id.clone();
                                                let _ = busy.try_set(true);
                                                let g = g_clr.clone();
                                                spawn_local(async move {
                                                    let res = tauri_invoke::<_, Option<MediaDetail>>(
                                                        "media_clear_location",
                                                        &serde_json::json!({ "mediaId": id2 }),
                                                    ).await;
                                                    if !g.alive() { return; }
                                                    let _ = busy.try_set(false);
                                                    if let Ok(Some(u)) = res {
                                                        on_saved.run(u);
                                                        on_close.run(());
                                                    }
                                                });
                                            }
                                        }
                                    >
                                        "Remove Location"
                                    </button>
                                }
                            })}
                        </div>
                        <div style="display:flex;gap:8px">
                            <button type="button" data-testid="location-editor-cancel" class="btn btn-sm btn-ghost" on:click=move |_| on_close.run(())>"Cancel"</button>
                            <button type="submit" data-testid="loc-save-btn" disabled=move || busy.get() class="btn btn-sm btn-primary">
                                {move || if busy.get() { "Saving…" } else { "Save Location" }}
                            </button>
                        </div>
                    </div>
                </form>
            </div>
        </div>
    }
}

#[component]
pub fn InfoPanel(
    detail: MediaDetail,
    show_editor: RwSignal<bool>,
    editor_seed: RwSignal<Option<(f64, f64, String)>>,
    #[prop(into)] on_detail_updated: Callback<MediaDetail>,
    #[prop(into)] on_open_on_map: Callback<(f64, f64, f64)>,
    #[prop(into)] on_close: Callback<()>,
) -> impl IntoView {
    let map_config = RwSignal::new(None::<MapConfig>);
    let copied = RwSignal::new(false);
    let extracting = RwSignal::new(false);
    let candidate = RwSignal::new(None::<ExtractedLocationCandidate>);
    let extract_note = RwSignal::new(None::<String>);
    let storage_busy = RwSignal::new(false);
    let storage_feedback = RwSignal::new(None::<String>);

    let title_input = RwSignal::new(detail.title.clone().unwrap_or_default());
    let caption_input = RwSignal::new(detail.caption.clone().unwrap_or_default());
    let keywords = RwSignal::new(detail.keywords.clone());
    let kw_draft = RwSignal::new(String::new());
    let offset_input = RwSignal::new(detail.date_offset_sec.to_string());
    let saving_meta = RwSignal::new(false);
    let meta_saved = RwSignal::new(None::<String>);
    let guard = AliveGuard::new();

    let info_map_ref = NodeRef::<leptos::html::Div>::new();
    let info_map_id = RwSignal::new(None::<i32>);
    let info_pick_cb = StoredValue::new_local(None::<Closure<dyn FnMut(f64, f64)>>);
    let info_pan_pin = RwSignal::new(false);
    let has_gps_init = detail.gps_lat.is_some() && detail.gps_lon.is_some();
    let loc_coord_draft = RwSignal::new(match (detail.gps_lat, detail.gps_lon) {
        (Some(la), Some(lo)) => format!("{la:.6}, {lo:.6}"),
        _ => String::new(),
    });
    let loc_label_draft = RwSignal::new(detail.place_city.clone().unwrap_or_default());
    let loc_hits = RwSignal::new(Vec::<LocationSearchHit>::new());
    let loc_saving = RwSignal::new(false);
    let loc_feedback = RwSignal::new(None::<String>);

    let g_cfg = guard.clone();
    Effect::new(move |_| {
        let g = g_cfg.clone();
        spawn_local(async move {
            if let Ok(cfg) = tauri_call::<MapConfig>("places_get_map_config").await {
                if g.alive() {
                    let _ = map_config.try_set(Some(cfg));
                }
            }
        });
    });

    let init_la = detail.gps_lat;
    let init_lo = detail.gps_lon;
    Effect::new(move |_| {
        let Some(cfg) = map_config.get() else { return; };
        let Some(el) = info_map_ref.get() else { return; };
        if !has_map_host() || info_map_id.get_untracked().is_some() {
            return;
        }
        let Ok(cfg_json) = serde_json::to_string(&cfg) else { return; };
        let s_lat = init_la.unwrap_or(26.5);
        let s_lon = init_lo.unwrap_or(74.5);
        let cb = Closure::<dyn FnMut(f64, f64)>::new(move |lat: f64, lon: f64| {
            let _ = info_pan_pin.try_set(false);
            let _ = loc_coord_draft.try_set(format!("{lat:.6}, {lon:.6}"));
            let _ = copied.try_set(false);
            let _ = loc_feedback.try_set(None);
        });
        let html: &web_sys::HtmlElement = &el;
        let id = initPickerMap(
            html,
            &cfg_json,
            s_lat,
            s_lon,
            has_gps_init,
            cb.as_ref().unchecked_ref(),
        );
        info_pick_cb.set_value(Some(cb));
        info_map_id.set(Some(id));
    });

    Effect::new(move |_| {
        let Some(id) = info_map_id.get() else { return; };
        let raw = loc_coord_draft.get();
        let pan = info_pan_pin.get_untracked();
        if let Some((la, lo)) = parse_coordinate_pair(&raw) {
            setPickerPin(id, la, lo, true, pan);
        } else {
            setPickerPin(id, 0.0, 0.0, false, false);
        }
    });

    on_cleanup(move || {
        if let Some(id) = info_map_id.try_get_untracked().flatten() {
            destroy(id);
        }
        let _ = info_pick_cb.try_set_value(None);
    });

    let g_loc_srch = guard.clone();
    Effect::new(move |_| {
        let q = loc_coord_draft.get();
        let trimmed = q.trim().to_string();
        if trimmed.is_empty() || parse_coordinate_pair(&trimmed).is_some() {
            loc_hits.set(Vec::new());
            return;
        }
        let g = g_loc_srch.clone();
        spawn_local(async move {
            if let Ok(list) = tauri_invoke::<_, Vec<LocationSearchHit>>(
                "places_search_locations",
                &serde_json::json!({ "query": trimmed, "limit": 6 }),
            )
            .await
            {
                if g.alive() && loc_coord_draft.try_get_untracked().map(|x| x.trim() == trimmed).unwrap_or(false) {
                    let _ = loc_hits.try_set(list);
                }
            }
        });
    });

    let camera = [detail.camera_make.as_deref(), detail.camera_model.as_deref()]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");

    let mut specs = Vec::new();
    if let Some(ex) = &detail.exif {
        if let Some(f) = ex.f_number {
            specs.push(format!("f/{f}"));
        }
        if let Some(t) = ex.exposure_time {
            if t >= 1.0 {
                specs.push(format!("{t:.1}s"));
            } else if t > 0.0 {
                specs.push(format!("1/{:.0}s", (1.0 / t).round()));
            }
        }
        if let Some(fl) = ex.focal_length {
            specs.push(format!("{:.0} mm", fl));
        }
        if let Some(iso) = ex.iso {
            specs.push(format!("ISO {iso:.0}"));
        }
    }

    let mut file_parts = Vec::new();
    if detail.width > 0 && detail.height > 0 {
        file_parts.push(format!("{} × {}", detail.width, detail.height));
    }
    if detail.duration_ms.unwrap_or(0) > 0 {
        file_parts.push(format_duration(detail.duration_ms));
    }
    file_parts.push(format_bytes(detail.size_bytes));
    let ext = detail.extension.trim_start_matches('.').to_uppercase();
    file_parts.push(if ext.is_empty() { detail.media_type.to_uppercase() } else { ext });

    let place_label = [detail.place_city.as_deref(), detail.place_region.as_deref(), detail.place_country.as_deref()]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let has_gps = detail.gps_lat.is_some() && detail.gps_lon.is_some();

    let mid_meta = detail.media_id.clone();
    let mid_ext = detail.media_id.clone();
    let mid_apply = detail.media_id.clone();
    let mid_loc_save = detail.media_id.clone();
    let mid_loc_clear = detail.media_id.clone();
    let mid_copy = detail.media_id.clone();
    let mid_save = detail.media_id.clone();
    let mid_rev = detail.media_id.clone();

    view! {
        <aside data-testid="lightbox-info-panel" class="info-panel">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <h3>"Info"</h3>
                <button type="button" class="info-mini-btn" on:click=move |_| on_close.run(()) aria-label="Close Inspector">
                    <Icon name="x" size=12 />
                </button>
            </div>

            <div class="info-block">
                <div class="ib-title">{format_local_datetime(detail.capture_ts_utc)}</div>
                <div class="ib-sub">
                    {format!("Date source: {}", detail.date_source)}
                    {(detail.date_offset_sec != 0).then(|| format!(" · Offset {}s", detail.date_offset_sec))}
                </div>
            </div>

            <div class="info-block">
                <div class="ib-title">{detail.title.clone().unwrap_or_else(|| detail.filename.clone())}</div>
                <div class="ib-row tnum">{file_parts.join(" · ")}</div>
            </div>

            <div class="info-block">
                <form
                    class="info-edit-form"
                    on:submit={
                        let g_m = guard.clone();
                        move |ev| {
                            ev.prevent_default();
                            if saving_meta.get_untracked() {
                                return;
                            }
                            let mut kws = keywords.get_untracked();
                            for extra in kw_draft.get_untracked().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                                if !kws.contains(&extra) {
                                    kws.push(extra);
                                }
                            }
                            let next_off = offset_input.get_untracked().trim().parse::<i64>().unwrap_or(0);
                            let t = title_input.get_untracked().trim().to_string();
                            let c = caption_input.get_untracked().trim().to_string();
                            let id = mid_meta.clone();
                            let g = g_m.clone();
                            saving_meta.set(true);
                            spawn_local(async move {
                                let res = tauri_invoke::<_, Option<MediaDetail>>(
                                    "media_update_metadata",
                                    &serde_json::json!({
                                        "mediaId": id,
                                        "input": {
                                            "title": if t.is_empty() { serde_json::Value::Null } else { serde_json::json!(t) },
                                            "caption": if c.is_empty() { serde_json::Value::Null } else { serde_json::json!(c) },
                                            "keywords": kws,
                                            "dateOffsetSec": next_off,
                                        }
                                    }),
                                ).await;
                                if !g.alive() { return; }
                                let _ = saving_meta.try_set(false);
                                if let Ok(Some(updated)) = res {
                                    let _ = keywords.try_set(updated.keywords.clone());
                                    let _ = kw_draft.try_set(String::new());
                                    let _ = meta_saved.try_set(Some("Saved".to_string()));
                                    on_detail_updated.run(updated);
                                }
                            });
                        }
                    }
                >
                    <div class="ib-title">"Metadata"</div>
                    <label class="ib-sub">
                        "Title"
                        <input
                            type="text"
                            data-testid="info-title-input"
                            class="info-edit-input"
                            prop:value=move || title_input.get()
                            on:input=move |ev| title_input.set(event_target_value(&ev))
                        />
                    </label>
                    <label class="ib-sub">
                        "Description"
                        <textarea
                            data-testid="info-caption-input"
                            class="info-edit-input"
                            rows="2"
                            prop:value=move || caption_input.get()
                            on:input=move |ev| caption_input.set(event_target_value(&ev))
                        />
                    </label>
                    {detail.ai_caption.clone().map(|aic| view! {
                        <div class="info-caption">{format!("AI: {aic}")}</div>
                    })}
                    <label class="ib-sub">
                        "Keywords"
                        <input
                            type="text"
                            data-testid="info-keywords-input"
                            class="info-edit-input"
                            placeholder="Add keywords…"
                            prop:value=move || kw_draft.get()
                            on:input=move |ev| kw_draft.set(event_target_value(&ev))
                        />
                    </label>
                    <div class="ib-sub">"Date/Time Offset (sec)"</div>
                    <div class="info-offset-row">
                        <input
                            type="number"
                            data-testid="info-date-offset-input"
                            class="info-edit-input tnum"
                            prop:value=move || offset_input.get()
                            on:input=move |ev| offset_input.set(event_target_value(&ev))
                        />
                        <button type="button" class="info-mini-btn" on:click=move |_| {
                            let cur = offset_input.get_untracked().trim().parse::<i64>().unwrap_or(0);
                            offset_input.set((cur - 3600).to_string());
                        }>"-1h"</button>
                        <button type="button" class="info-mini-btn" on:click=move |_| {
                            let cur = offset_input.get_untracked().trim().parse::<i64>().unwrap_or(0);
                            offset_input.set((cur + 3600).to_string());
                        }>"+1h"</button>
                    </div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                        <button type="submit" data-testid="info-metadata-save-btn" disabled=move || saving_meta.get() class="info-mini-btn is-accent">
                            {move || if saving_meta.get() { "Saving…" } else { "Save Metadata" }}
                        </button>
                        {move || meta_saved.get().map(|s| view! { <span data-testid="info-metadata-saved" class="info-save-status">{s}</span> })}
                    </div>
                </form>
            </div>

            {(!camera.is_empty() || !specs.is_empty()).then(|| view! {
                <div class="info-block">
                    <div class="ib-title">{if camera.is_empty() { "Camera Metadata".to_string() } else { camera }}</div>
                    {(!specs.is_empty()).then(|| view! { <div class="ib-sub tnum">{specs.join(" · ")}</div> })}
                </div>
            })}

            <div class="info-block" data-testid="info-location-section">
                <div class="info-loc-head">
                    <div class="ib-title" style="margin-bottom:0">"Location"</div>
                    <div class="info-loc-btns">
                        {has_gps.then(|| view! {
                            <button
                                type="button"
                                data-testid="info-view-on-map-btn"
                                class="info-mini-btn"
                                on:click=move |_| {
                                    if let (Some(la), Some(lo)) = (detail.gps_lat, detail.gps_lon) {
                                        on_open_on_map.run((la, lo, 17.0));
                                    }
                                }
                            >
                                "Open Map"
                            </button>
                        })}
                        <button
                            type="button"
                            data-testid="info-expand-loc-btn"
                            class="info-mini-btn"
                            on:click=move |_| {
                                let seed = parse_coordinate_pair(&loc_coord_draft.get_untracked())
                                    .map(|(la, lo)| (la, lo, loc_label_draft.get_untracked().trim().to_string()));
                                editor_seed.set(seed);
                                show_editor.set(true);
                            }
                        >
                            "Expand"
                        </button>
                    </div>
                </div>

                {if has_gps {
                    view! {
                        <div class="info-place-row" style="margin-top:6px">
                            <span class="ib-row">{if place_label.is_empty() { "Custom Coordinates".to_string() } else { place_label }}</span>
                            <span class="info-source-tag">{geo_source_badge(detail.geo_source.as_deref())}</span>
                        </div>
                    }.into_any()
                } else {
                    view! {
                        <div class="ib-sub" style="margin:4px 0 6px">"Click map or paste Google Maps coordinates to pin location"</div>
                    }.into_any()
                }}

                <div class="loc-search-wrap">
                    <form
                        class="info-loc-paste-form"
                        on:submit={
                            let g_ls = guard.clone();
                            let id_save = mid_loc_save.clone();
                            move |ev| {
                                ev.prevent_default();
                                let raw = loc_coord_draft.get_untracked();
                                let Some((lat, lon)) = parse_coordinate_pair(&raw) else {
                                    loc_feedback.set(Some("Paste coordinates like 27.500030, 75.172930 or click map".to_string()));
                                    return;
                                };
                                let lbl = loc_label_draft.get_untracked().trim().to_string();
                                let id = id_save.clone();
                                let g = g_ls.clone();
                                let _ = loc_saving.try_set(true);
                                let _ = loc_feedback.try_set(None);
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, Option<MediaDetail>>(
                                        "media_set_location",
                                        &serde_json::json!({
                                            "mediaId": id,
                                            "input": {
                                                "lat": lat,
                                                "lon": lon,
                                                "placeLabel": if lbl.is_empty() { serde_json::Value::Null } else { serde_json::json!(lbl) },
                                                "source": "manual",
                                            }
                                        }),
                                    ).await;
                                    if !g.alive() { return; }
                                    let _ = loc_saving.try_set(false);
                                    match res {
                                        Ok(Some(u)) => {
                                            let _ = loc_feedback.try_set(Some("Location saved".to_string()));
                                            on_detail_updated.run(u);
                                        }
                                        Ok(None) => { let _ = loc_feedback.try_set(Some("Item not found".to_string())); }
                                        Err(e) => { let _ = loc_feedback.try_set(Some(e)); }
                                    }
                                });
                            }
                        }
                    >
                        <input
                            type="text"
                            data-testid="info-loc-paste-input"
                            class="info-edit-input tnum"
                            placeholder="Paste coords (27.500030, 75.172930) or city…"
                            prop:value=move || loc_coord_draft.get()
                            on:input=move |ev| {
                                let v = event_target_value(&ev);
                                if parse_coordinate_pair(&v).is_some() {
                                    info_pan_pin.set(true);
                                }
                                loc_coord_draft.set(v);
                                copied.set(false);
                                loc_feedback.set(None);
                            }
                        />
                        <button
                            type="button"
                            data-testid="copy-coords-btn"
                            class="info-mini-btn"
                            disabled=move || parse_coordinate_pair(&loc_coord_draft.get()).is_none()
                            on:click={
                                let g_cp = guard.clone();
                                move |_| {
                                    if let Some((la, lo)) = parse_coordinate_pair(&loc_coord_draft.get_untracked()) {
                                        let formatted = format!("{la:.6}, {lo:.6}");
                                        let g = g_cp.clone();
                                        spawn_local(async move {
                                            if copy_text_clipboard(&formatted).await && g.alive() {
                                                let _ = copied.try_set(true);
                                            }
                                        });
                                    }
                                }
                            }
                        >
                            {move || if copied.get() { "Copied" } else { "Copy" }}
                        </button>
                        <button
                            type="submit"
                            data-testid="info-loc-save-btn"
                            class="info-mini-btn is-accent"
                            disabled=move || loc_saving.get() || parse_coordinate_pair(&loc_coord_draft.get()).is_none()
                        >
                            {move || if loc_saving.get() { "…" } else { "Save" }}
                        </button>
                    </form>

                    {move || {
                        let list = loc_hits.get();
                        (!list.is_empty()).then(|| view! {
                            <div class="loc-hits-list">
                                {list.into_iter().map(|h| {
                                    let hname = h.name.clone();
                                    let is_c = h.source == "coordinates";
                                    view! {
                                        <button
                                            type="button"
                                            class="loc-hit-item"
                                            on:click=move |_| {
                                                info_pan_pin.set(true);
                                                loc_coord_draft.set(format!("{:.6}, {:.6}", h.lat, h.lon));
                                                if !is_c {
                                                    loc_label_draft.set(hname.clone());
                                                }
                                                loc_hits.set(Vec::new());
                                            }
                                        >
                                            <strong>{h.name.clone()}</strong>
                                            <span class="muted">{h.subtitle}</span>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        })
                    }}
                </div>

                {if has_map_host() {
                    view! {
                        <div class="info-picker-wrap">
                            <div node_ref=info_map_ref data-testid="info-location-map" class="info-picker-map" />
                        </div>
                    }.into_any()
                } else if has_gps {
                    let (la, lo) = (detail.gps_lat.unwrap_or(0.0), detail.gps_lon.unwrap_or(0.0));
                    view! {
                        <button type="button" class="info-map-btn" on:click=move |_| on_open_on_map.run((la, lo, 17.0))>
                            <div class="info-map">
                                {move || map_config.get().map(|cfg| {
                                    let (url, left, top) = mini_map_tile(la, lo, &cfg.satellite_tile_url);
                                    view! {
                                        <>
                                            <img src=url alt="" class="info-map-tile" />
                                            <span class="pin" style=format!("left:{left};top:{top}") />
                                        </>
                                    }
                                })}
                            </div>
                        </button>
                    }.into_any()
                } else {
                    view! { <></> }.into_any()
                }}

                {move || loc_feedback.get().map(|m| view! { <div class="ib-sub" style="margin-bottom:6px;color:var(--accent-ink)">{m}</div> })}

                <div class="info-extract-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <button
                        type="button"
                        data-testid="extract-location-btn"
                        disabled=move || extracting.get()
                        class="info-mini-btn is-accent"
                        on:click={
                            let g_ex = guard.clone();
                            move |_| {
                                let id = mid_ext.clone();
                                let _ = extracting.try_set(true);
                                let _ = extract_note.try_set(None);
                                let g = g_ex.clone();
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, ExtractLocationResult>(
                                        "media_extract_location",
                                        &serde_json::json!({ "mediaId": id }),
                                    ).await;
                                    if !g.alive() { return; }
                                    let _ = extracting.try_set(false);
                                    match res {
                                        Ok(res) if res.found => {
                                            if let Some(c) = res.candidate {
                                                let _ = info_pan_pin.try_set(true);
                                                let _ = loc_coord_draft.try_set(format!("{:.6}, {:.6}", c.lat, c.lon));
                                                if let Some(ref city) = c.city {
                                                    let _ = loc_label_draft.try_set(city.clone());
                                                }
                                                let _ = extract_note.try_set(Some(c.detail.clone()));
                                                let _ = candidate.try_set(Some(c));
                                            }
                                        }
                                        Ok(_) => {
                                            let _ = candidate.try_set(None);
                                            let _ = extract_note.try_set(Some("No embedded GPS, text clue, or nearby timestamped photo found.".to_string()));
                                        }
                                        Err(e) => { let _ = extract_note.try_set(Some(e)); }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="scan" size=12 />
                        {move || if extracting.get() { "Extracting…" } else { "Extract Location" }}
                    </button>
                    {has_gps.then(|| {
                        let id_cl = mid_loc_clear.clone();
                        let g_rm = guard.clone();
                        view! {
                            <button
                                type="button"
                                data-testid="info-loc-remove-btn"
                                class="info-mini-btn"
                                disabled=move || loc_saving.get()
                                on:click=move |_| {
                                    let id = id_cl.clone();
                                    let _ = loc_saving.try_set(true);
                                    let g = g_rm.clone();
                                    spawn_local(async move {
                                        let res = tauri_invoke::<_, Option<MediaDetail>>(
                                            "media_clear_location",
                                            &serde_json::json!({ "mediaId": id }),
                                        ).await;
                                        if !g.alive() { return; }
                                        let _ = loc_saving.try_set(false);
                                        if let Ok(Some(u)) = res {
                                            let _ = loc_coord_draft.try_set(String::new());
                                            let _ = loc_feedback.try_set(Some("Location removed".to_string()));
                                            on_detail_updated.run(u);
                                        }
                                    });
                                }
                            >"Remove"</button>
                        }
                    })}
                </div>

                {{
                    let g_extract_note = guard.clone();
                    move || extract_note.get().map(|note| {
                    let cand = candidate.get();
                    let id = mid_apply.clone();
                    let g_ext_row = g_extract_note.clone();
                    view! {
                        <div class="info-extract-result" data-testid="extract-location-result">
                            <div class="ib-sub">{note}</div>
                            {cand.map(|c| {
                                let id2 = id.clone();
                                let g_ap = g_ext_row.clone();
                                view! {
                                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px">
                                        <span class="ib-sub tnum">{format!("{:.5}, {:.5}", c.lat, c.lon)}</span>
                                        <button
                                            type="button"
                                            data-testid="apply-extracted-location-btn"
                                            class="info-mini-btn is-accent"
                                            on:click={
                                                let g_ap = g_ap.clone();
                                                move |_| {
                                                    let id3 = id2.clone();
                                                    let cc = c.clone();
                                                    let g = g_ap.clone();
                                                    spawn_local(async move {
                                                        let res = tauri_invoke::<_, Option<MediaDetail>>(
                                                            "media_set_location",
                                                            &serde_json::json!({
                                                                "mediaId": id3,
                                                                "input": { "lat": cc.lat, "lon": cc.lon, "placeLabel": cc.city, "source": "extracted" }
                                                            }),
                                                        ).await;
                                                        if !g.alive() { return; }
                                                        if let Ok(Some(u)) = res {
                                                            let _ = candidate.try_set(None);
                                                            let _ = extract_note.try_set(Some("Saved extracted location.".to_string()));
                                                            on_detail_updated.run(u);
                                                        }
                                                    });
                                                }
                                            }
                                        >"Save"</button>
                                    </div>
                                }
                            })}
                        </div>
                    }
                })}}
            </div>

            <div class="info-block">
                <div class="ib-title">"Source Storage"</div>
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
                    <span>{detail.volume_name.clone()}</span>
                    <span class=if detail.presence_state == "online" { "info-pill online" } else { "info-pill offline" }>
                        {if detail.presence_state == "online" {
                            "Online"
                        } else if detail.presence_state == "drive_offline" {
                            "Drive Offline (Cached)"
                        } else {
                            "File Missing (Cached)"
                        }}
                    </span>
                </div>
                <div class="ib-sub code">{detail.relative_path.clone()}</div>
                <div class="info-storage-actions">
                    {(detail.media_type != "video").then(|| {
                        let id = mid_copy.clone();
                        view! {
                            <button
                                type="button"
                                data-testid="info-copy-original-btn"
                                class="info-mini-btn"
                                disabled=move || storage_busy.get()
                                on:click={
                                    let g_cp_o = guard.clone();
                                    move |_| {
                                        let id2 = id.clone();
                                        storage_busy.set(true);
                                        let g = g_cp_o.clone();
                                        spawn_local(async move {
                                            let res = tauri_invoke::<_, CopyImageResult>("media_copy_image", &serde_json::json!({ "mediaId": id2 })).await;
                                            if !g.alive() { return; }
                                            let _ = storage_busy.try_set(false);
                                            if let Ok(res) = res {
                                                let _ = storage_feedback.try_set(Some(if res.ok {
                                                    "Copied original image".to_string()
                                                } else {
                                                    res.message.unwrap_or_else(|| "Copy failed".to_string())
                                                }));
                                            }
                                        });
                                    }
                                }
                            >
                                <Icon name="copy" size=12 />"Copy Original"
                            </button>
                        }
                    })}
                    <button
                        type="button"
                        data-testid="info-save-original-btn"
                        class="info-mini-btn is-accent"
                        disabled=move || storage_busy.get()
                        on:click={
                            let g_sv_o = guard.clone();
                            move |_| {
                                let id = mid_save.clone();
                                storage_busy.set(true);
                                let g = g_sv_o.clone();
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, DownloadItemResult>("media_download_item", &serde_json::json!({ "mediaId": id })).await;
                                    if !g.alive() { return; }
                                    let _ = storage_busy.try_set(false);
                                    if let Ok(res) = res {
                                        if !res.canceled.unwrap_or(false) {
                                            let _ = storage_feedback.try_set(Some(if res.ok {
                                                format!("Saved to {}", res.saved_path.unwrap_or_else(|| "device".to_string()))
                                            } else {
                                                res.message.unwrap_or_else(|| "Save failed".to_string())
                                            }));
                                        }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="download" size=12 />{if crate::tauri::is_macos() { "Save to Mac" } else { "Save to PC" }}
                    </button>
                    {(detail.presence_state == "online").then(|| {
                        let id = mid_rev.clone();
                        view! {
                            <button
                                type="button"
                                data-testid="info-reveal-finder-btn"
                                class="info-mini-btn"
                                on:click=move |_| {
                                    let id2 = id.clone();
                                    spawn_local(async move {
                                        let _: Result<RevealInFinderResult, _> = tauri_invoke("media_reveal_in_finder", &serde_json::json!({ "mediaId": id2 })).await;
                                    });
                                }
                            >
                                <Icon name="folder" size=12 />{if crate::tauri::is_macos() { "Reveal in Finder" } else { "Reveal in Explorer" }}
                            </button>
                        }
                    })}
                </div>
                {move || storage_feedback.get().map(|m| view! { <div class="ib-sub" style="margin-top:6px;color:var(--accent-ink)">{m}</div> })}
            </div>
        </aside>
    }
}

#[component]
pub fn LightboxModal(
    media_id: Signal<String>,
    #[prop(default = false)] initial_show_info: bool,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_navigate: Callback<i32>,
    #[prop(into)] on_mutated: Callback<()>,
    #[prop(into)] on_open_on_map: Callback<(f64, f64, f64)>,
    #[prop(optional)] on_open_studio: Option<Callback<String>>,
) -> impl IntoView {
    let detail = RwSignal::new(None::<MediaDetail>);
    let loading = RwSignal::new(true);
    let load_error = RwSignal::new(None::<String>);
    let media_error = RwSignal::new(None::<String>);
    let action_notice = RwSignal::new(None::<String>);
    let notice_seq = RwSignal::new(0u64);
    let lb_guard = AliveGuard::new();
    let g_flash = lb_guard.clone();
    let flash_notice = Callback::new(move |msg: String| {
        if !g_flash.alive() {
            return;
        }
        let next_seq = notice_seq.try_get_untracked().unwrap_or(0).wrapping_add(1);
        let _ = notice_seq.try_set(next_seq);
        let _ = action_notice.try_set(Some(msg));
        if let Some(win) = web_sys::window() {
            let g_t = g_flash.clone();
            let cb = Closure::once(move || {
                if g_t.alive() && notice_seq.try_get_untracked() == Some(next_seq) {
                    let _ = action_notice.try_set(None);
                }
            });
            let _ = win.set_timeout_with_callback_and_timeout_and_arguments_0(
                cb.as_ref().unchecked_ref(),
                2200,
            );
            cb.forget();
        }
    });
    let show_info = RwSignal::new(initial_show_info);
    let show_editor = RwSignal::new(false);
    let editor_seed = RwSignal::new(None::<(f64, f64, String)>);
    let is_editing = RwSignal::new(false);
    let keep_editing = RwSignal::new(false);
    let show_help = RwSignal::new(false);
    let pinned_live = RwSignal::new(false);
    let hover_live = RwSignal::new(false);
    let video_loading = RwSignal::new(false);
    let preview_loaded = RwSignal::new(false);
    let active_member_id = RwSignal::new(String::new());
    let detail_rev = RwSignal::new(0u64);

    Effect::new(move |_| {
        let mid = media_id.get();
        let _ = detail_rev.get();
        active_member_id.set(mid.clone());
        if !keep_editing.get_untracked() {
            is_editing.set(false);
        } else {
            keep_editing.set(false);
        }
        pinned_live.set(false);
        hover_live.set(false);
        editor_seed.set(None);
        detail.set(None);
        action_notice.set(None);
        loading.set(true);
        load_error.set(None);
        media_error.set(None);
        preview_loaded.set(false);

        let g_det = lb_guard.clone();
        spawn_local(async move {
            let res = tauri_invoke::<_, Option<MediaDetail>>(
                "timeline_get_detail",
                &serde_json::json!({ "mediaId": mid }),
            )
            .await;
            if !g_det.alive() { return; }
            match res {
                Ok(Some(d)) => { let _ = detail.try_set(Some(d)); }
                Ok(None) => { let _ = load_error.try_set(Some("Media item not found.".to_string())); }
                Err(e) => { let _ = load_error.try_set(Some(e)); }
            }
            let _ = loading.try_set(false);
        });
    });

    // Keyboard shortcuts
    let key_listener = StoredValue::new_local(None::<Closure<dyn FnMut(web_sys::KeyboardEvent)>>);
    Effect::new(move |_| {
        let Some(win) = web_sys::window() else {
            return;
        };
        let cb = Closure::<dyn FnMut(web_sys::KeyboardEvent)>::new(move |ev: web_sys::KeyboardEvent| {
            if is_editing.get_untracked() {
                if ev.key() == "Escape" {
                    ev.prevent_default();
                    is_editing.set(false);
                }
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
            match ev.key().as_str() {
                "Escape" => {
                    ev.prevent_default();
                    if show_editor.get_untracked() {
                        show_editor.set(false);
                    } else if show_help.get_untracked() {
                        show_help.set(false);
                    } else {
                        on_close.run(());
                    }
                }
                "ArrowLeft" => {
                    ev.prevent_default();
                    on_navigate.run(-1);
                }
                "ArrowRight" => {
                    ev.prevent_default();
                    on_navigate.run(1);
                }
                "i" | "I" => {
                    show_info.update(|v| *v = !*v);
                }
                "?" => {
                    show_help.update(|v| *v = !*v);
                }
                "." => {
                    if let Some(d) = detail.get_untracked() {
                        let next = !d.is_favorite;
                        spawn_local(async move {
                            if tauri_invoke_unit("timeline_set_favorite", &serde_json::json!({ "mediaIds": [d.media_id], "value": next })).await.is_ok() {
                                detail_rev.update(|n| *n += 1);
                                on_mutated.run(());
                            }
                        });
                    }
                }
                "r" | "R" if ev.meta_key() || ev.ctrl_key() => {
                    ev.prevent_default();
                    if let Some(d) = detail.get_untracked() {
                        if d.media_type != "video" {
                            spawn_local(async move {
                                if tauri_invoke_unit("media_quick_rotate", &serde_json::json!({ "mediaIds": [d.media_id], "deltaDeg": -90 })).await.is_ok() {
                                    detail_rev.update(|n| *n += 1);
                                    on_mutated.run(());
                                }
                            });
                        }
                    }
                }
                "e" | "E" => {
                    if detail.get_untracked().map(|d| d.media_type != "video").unwrap_or(false) {
                        is_editing.set(true);
                    }
                }
                " " | "Spacebar" => {
                    ev.prevent_default();
                    on_close.run(());
                }
                _ => {}
            }
        });
        let _ = win.add_event_listener_with_callback("keydown", cb.as_ref().unchecked_ref());
        key_listener.set_value(Some(cb));
    });
    on_cleanup(move || {
        key_listener.update_value(|opt| {
            if let Some(cb) = opt.take() {
                if let Some(win) = web_sys::window() {
                    let _ = win.remove_event_listener_with_callback("keydown", cb.as_ref().unchecked_ref());
                }
            }
        });
    });

    view! {
        <div data-testid="lightbox-modal" role="dialog" aria-modal="true" class="lightbox">
            <header class="lightbox-header">
                <WindowTrafficLights class="ap-traffic-lightbox" />
                <div class="lb-group">
                    <button type="button" data-testid="lightbox-close" class="lb-btn" on:click=move |_| on_close.run(())>
                        <Icon name="chevronLeft" size=15 />
                        "Back"<span class="lb-back-hint" style="opacity:0.6">" (Esc)"</span>
                    </button>
                    <span class="lb-filename">{move || detail.get().map(|d| d.filename).unwrap_or_else(|| "Loading…".to_string())}</span>
                    {move || detail.get().filter(|d| d.presence_state != "online").map(|d| {
                        let msg = if d.presence_state == "drive_offline" {
                            "Drive Offline · Cached Preview"
                        } else {
                            "File Missing · Cached Preview"
                        };
                        view! {
                            <span data-testid="lightbox-offline-badge" class="info-pill offline">
                                <Icon name="cloud" size=12 />{msg}
                            </span>
                        }
                    })}
                </div>

                <div class="lb-toolbar">
                    <button
                        type="button"
                        data-testid="lightbox-copy-btn"
                        class="lb-btn"
                        disabled=move || detail.get().map(|d| d.media_type == "video").unwrap_or(true)
                        on:click=move |_| {
                            if let Some(d) = detail.get_untracked() {
                                spawn_local(async move {
                                    if let Ok(r) = tauri_invoke::<_, CopyImageResult>("media_copy_image", &serde_json::json!({ "mediaId": d.media_id })).await {
                                        if r.ok {
                                            flash_notice.run("Copied image to clipboard".to_string());
                                        }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="copy" size=14 />"Copy"
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-download-btn"
                        class="lb-btn"
                        disabled=move || detail.get().is_none()
                        on:click=move |_| {
                            if let Some(d) = detail.get_untracked() {
                                spawn_local(async move {
                                    if let Ok(r) = tauri_invoke::<_, DownloadItemResult>("media_download_item", &serde_json::json!({ "mediaId": d.media_id })).await {
                                        if r.ok {
                                            flash_notice.run(if crate::tauri::is_macos() {
                                                "Saved original file to Mac".to_string()
                                            } else {
                                                "Saved original file to PC".to_string()
                                            });
                                        }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="download" size=14 />"Save"
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-favorite-btn"
                        class=move || if detail.get().map(|d| d.is_favorite).unwrap_or(false) { "lb-btn fav is-on" } else { "lb-btn fav" }
                        disabled=move || detail.get().is_none()
                        on:click=move |_| {
                            if let Some(d) = detail.get_untracked() {
                                let next = !d.is_favorite;
                                spawn_local(async move {
                                    if tauri_invoke_unit("timeline_set_favorite", &serde_json::json!({ "mediaIds": [d.media_id], "value": next })).await.is_ok() {
                                        detail.update(|opt| if let Some(x) = opt { x.is_favorite = next; });
                                        on_mutated.run(());
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="star" size=14 />
                        {move || if detail.get().map(|d| d.is_favorite).unwrap_or(false) { "Favorited" } else { "Favorite" }}
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-edit-btn"
                        class=move || if detail.get().map(|d| d.has_edits).unwrap_or(false) { "lb-btn is-on" } else { "lb-btn" }
                        disabled=move || detail.get().is_none()
                        on:click=move |_| {
                            action_notice.set(None);
                            if let Some(d) = detail.get_untracked() {
                                if d.media_type == "video" {
                                    let mid = d.media_id.clone();
                                    spawn_local(async move {
                                        if let Ok(added) = tauri_invoke::<_, Vec<crate::models::StudioItemRecord>>(
                                            "studio_add_library_items",
                                            &serde_json::json!({ "mediaIds": [mid] }),
                                        ).await {
                                            if let Some(rec) = added.into_iter().next() {
                                                if let Some(cb) = on_open_studio {
                                                    cb.run(rec.studio_id);
                                                    return;
                                                }
                                            }
                                            flash_notice.run("Added video to Edit Studio".to_string());
                                        }
                                    });
                                    return;
                                }
                            }
                            is_editing.set(true);
                        }
                    >
                        <Icon name="edit" size=14 />
                        {move || if detail.get().map(|d| d.has_edits).unwrap_or(false) { "Edited" } else { "Edit" }}
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-studio-btn"
                        class="lb-btn"
                        title="Open in Edit Studio"
                        disabled=move || detail.get().is_none()
                        on:click=move |_| {
                            if let Some(d) = detail.get_untracked() {
                                let mid = d.media_id.clone();
                                spawn_local(async move {
                                    match tauri_invoke::<_, Vec<crate::models::StudioItemRecord>>(
                                        "studio_add_library_items",
                                        &serde_json::json!({ "mediaIds": [mid] }),
                                    ).await {
                                        Ok(added) => {
                                            if let Some(rec) = added.into_iter().next() {
                                                if let Some(cb) = on_open_studio {
                                                    cb.run(rec.studio_id);
                                                    return;
                                                }
                                            }
                                            flash_notice.run("Added to Edit Studio".to_string());
                                        }
                                        Err(e) => flash_notice.run(format!("Studio error: {e}")),
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="sliders" size=14 />"Studio"
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-info-btn"
                        class=move || if show_info.get() { "lb-btn is-on" } else { "lb-btn" }
                        on:click=move |_| show_info.update(|v| *v = !*v)
                    >
                        <Icon name="info" size=14 />"Info"
                    </button>

                    <button
                        type="button"
                        data-testid="lightbox-trash-btn"
                        class="lb-btn danger"
                        disabled=move || detail.get().is_none()
                        on:click=move |_| {
                            if let Some(d) = detail.get_untracked() {
                                let next = !d.is_trashed;
                                spawn_local(async move {
                                    if tauri_invoke_unit("timeline_set_trashed", &serde_json::json!({ "mediaIds": [d.media_id], "value": next })).await.is_ok() {
                                        on_mutated.run(());
                                        on_close.run(());
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="trash" size=14 />"Trash"
                    </button>
                </div>
            </header>

            <div class="lb-stage">
                <div class="lb-viewport">
                    {move || action_notice.get().map(|n| view! {
                        <div class="lb-action-toast" data-testid="lightbox-action-toast">
                            <Icon name="check" size=13 /><span>{n}</span>
                        </div>
                    })}

                    <button type="button" data-testid="lightbox-prev-btn" class="lb-nav prev" on:click=move |_| on_navigate.run(-1)>
                        <Icon name="chevronLeft" size=22 />
                    </button>

                    {move || {
                        if loading.get() && detail.get().is_none() {
                            return view! { <div class="muted" style="font-size:13px">"Loading media…"</div> }.into_any();
                        }
                        if let Some(err) = load_error.get().or_else(|| media_error.get()) {
                            return view! {
                                <div data-testid="lightbox-media-fallback" class="lb-fallback">
                                    <Icon name="info" size=28 />
                                    <div class="muted">{err}</div>
                                </div>
                            }.into_any();
                        }
                        let Some(d) = detail.get() else {
                            return view! { <div class="muted">"Unavailable"</div> }.into_any();
                        };
                        let offline = d.presence_state != "online";
                        let play_live = !offline && (pinned_live.get() || hover_live.get());
                        let is_vid = d.media_type == "video";

                        if is_vid && !offline {
                            view! {
                                <>
                                    <video
                                        data-testid="lightbox-video"
                                        src=d.original_url
                                        poster=d.preview_url
                                        controls
                                        autoplay
                                        playsinline
                                        class="lb-media"
                                        on:canplay=move |_| video_loading.set(false)
                                        on:playing=move |_| video_loading.set(false)
                                        on:error=move |_| {
                                            video_loading.set(false);
                                            media_error.set(Some("Unable to play video file.".to_string()));
                                        }
                                    />
                                    {move || video_loading.get().then(|| view! {
                                        <div class="lb-offline-notice" data-testid="lightbox-video-loading">
                                            <span class="loading-spin" />
                                            <span>"Preparing video playback…"</span>
                                        </div>
                                    })}
                                </>
                            }.into_any()
                        } else if play_live && d.live_video_url.is_some() {
                            let lurl = d.live_video_url.unwrap_or_default();
                            view! {
                                <video
                                    data-testid="lightbox-live-video"
                                    src=lurl
                                    poster=d.preview_url
                                    autoplay
                                    loop
                                    muted
                                    playsinline
                                    class="lb-media"
                                />
                            }.into_any()
                        } else {
                            view! {
                                <img
                                    data-testid="lightbox-image"
                                    src=d.preview_url
                                    alt=d.filename
                                    class="lb-media"
                                    on:load=move |_| preview_loaded.set(true)
                                    on:error=move |_| media_error.set(Some("Failed to load preview image.".to_string()))
                                />
                            }.into_any()
                        }
                    }}

                    <button type="button" data-testid="lightbox-next-btn" class="lb-nav next" on:click=move |_| on_navigate.run(1)>
                        <Icon name="chevronRight" size=22 />
                    </button>
                </div>

                {move || show_info.get().then(|| detail.get().map(|d| view! {
                    <InfoPanel
                        detail=d
                        show_editor=show_editor
                        editor_seed=editor_seed
                        on_close=move |_| show_info.set(false)
                        on_detail_updated=move |updated| {
                            detail.set(Some(updated));
                            on_mutated.run(());
                        }
                        on_open_on_map=move |(la, lo, z)| {
                            on_close.run(());
                            on_open_on_map.run((la, lo, z));
                            dispatch_window_event("fotosk:jump-to-map", Some(&format!(r#"{{"lat":{la},"lon":{lo},"zoom":{z}}}"#)));
                        }
                    />
                }))}

                {move || show_editor.get().then(|| detail.get().map(|d| {
                    let seed = editor_seed.get_untracked();
                    let init_lat = seed.as_ref().map(|s| s.0).or(d.gps_lat);
                    let init_lon = seed.as_ref().map(|s| s.1).or(d.gps_lon);
                    let init_place = seed
                        .as_ref()
                        .map(|s| s.2.clone())
                        .filter(|s| !s.is_empty())
                        .or(d.place_city);
                    view! {
                        <LocationEditorModal
                            media_id=d.media_id
                            filename=d.filename
                            initial_lat=init_lat
                            initial_lon=init_lon
                            initial_place=init_place
                            on_close=move |_| show_editor.set(false)
                            on_saved=move |updated| {
                                editor_seed.set(None);
                                detail.set(Some(updated));
                                on_mutated.run(());
                            }
                        />
                    }
                }))}

                {move || show_help.get().then(|| view! {
                    <div class="kb-help" on:click=move |_| show_help.set(false)>
                        <div class="kb-card" on:click=move |ev| ev.stop_propagation()>
                            <h4>"Keyboard Shortcuts"</h4>
                            <div><code>"← / →"</code>" Previous / Next photo"</div>
                            <div><code>"I"</code>" Toggle Inspector"</div>
                            <div><code>"E"</code>" Edit Photo"</div>
                            <div><code>"Space / Esc"</code>" Close Lightbox"</div>
                        </div>
                    </div>
                })}
            </div>

            {move || is_editing.get().then(|| detail.get().map(|d| view! {
                <PhotoEditor
                    media_id=d.media_id.clone()
                    initial_detail=d
                    on_step_media=Callback::new(move |delta| {
                        keep_editing.set(true);
                        on_navigate.run(delta);
                    })
                    on_close=move |_| is_editing.set(false)
                    on_saved=move |opt_d| {
                        if let Some(updated) = opt_d {
                            detail.set(Some(updated));
                        }
                        is_editing.set(false);
                        on_mutated.run(());
                    }
                />
            }))}
        </div>
    }
}

#[cfg(test)]
mod tests {
    use super::parse_coordinate_pair;

    #[test]
    fn parses_decimal_dms_and_google_maps_urls() {
        assert_eq!(parse_coordinate_pair("27.500030, 75.172930"), Some((27.500030, 75.172930)));
        assert_eq!(
            parse_coordinate_pair("https://www.google.com/maps/@26.238947,73.024309,15z"),
            Some((26.238947, 73.024309))
        );
        assert_eq!(
            parse_coordinate_pair("https://maps.google.com/?q=52.54734,13.35594"),
            Some((52.54734, 13.35594))
        );
        assert_eq!(
            parse_coordinate_pair("https://www.google.com/maps/place/x/data=!3d26.912434!4d75.787271"),
            Some((26.912434, 75.787271))
        );
        let dms = parse_coordinate_pair(r#"26°14'20"N, 73°01'27"E"#).expect("dms");
        assert!((dms.0 - 26.238889).abs() < 0.001 && (dms.1 - 73.024167).abs() < 0.001);
        assert_eq!(parse_coordinate_pair("Jodhpur Rajasthan"), None);
    }
}

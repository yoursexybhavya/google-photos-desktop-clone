use leptos::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::components::WindowTrafficLights;
use crate::icons::Icon;
use crate::models::{MediaDetail, SearchHit, StudioItemRecord, StudioVideoEditParams, TimelineItemDescriptor};
use crate::tauri::{tauri_call, tauri_invoke, tauri_invoke_unit, AliveGuard};
use crate::views::editor::PhotoEditor;
use crate::views::editor_panels::EdSlider;
use crate::views::editor_state::SliderDef;

const VIDEO_LOOKS: &[&str] = &[
    "Original",
    "Golden Glow",
    "Vintage Glow",
    "Venice",
    "Vivid",
    "Mono",
    "Noir",
];

fn studio_item_to_media_detail(item: &StudioItemRecord) -> MediaDetail {
    MediaDetail {
        media_id: item.studio_id.clone(),
        filename: item.filename.clone(),
        extension: item.extension.clone(),
        sniffed_mime: item.sniffed_mime.clone(),
        media_type: item.media_type.clone(),
        size_bytes: item.size_bytes,
        width: item.width,
        height: item.height,
        duration_ms: item.duration_ms,
        capture_ts_utc: None,
        tz_offset_sec: None,
        date_source: "studio".to_string(),
        gps_lat: None,
        gps_lon: None,
        gps_alt_m: None,
        geo_source: None,
        geo_confidence: None,
        place_city: None,
        place_region: None,
        place_country: None,
        camera_make: None,
        camera_model: None,
        exif: None,
        is_favorite: false,
        is_archived: false,
        is_trashed: false,
        presence_state: "online".to_string(),
        volume_name: if item.source_media_id.is_some() {
            "Library Pick".to_string()
        } else {
            "Device Import".to_string()
        },
        relative_path: item.source_path.clone().unwrap_or_default(),
        preview_url: item.preview_url.clone(),
        original_url: item.original_url.clone(),
        live_video_url: None,
        stack_members: Vec::new(),
        title: None,
        caption: None,
        ai_caption: None,
        keywords: Vec::new(),
        date_offset_sec: 0,
        has_edits: item.has_edits,
        edit_state_json: item.edit_state_json.clone(),
        unedited_preview_url: item.unedited_preview_url.clone(),
        last_edited_at: item.last_edited_at,
    }
}

pub fn format_studio_duration(ms: Option<i64>) -> String {
    let total_sec = (ms.unwrap_or(0) / 1000).max(0);
    let m = total_sec / 60;
    let s = total_sec % 60;
    format!("{m:02}:{s:02}")
}

pub fn parse_video_params(json_opt: Option<&str>) -> StudioVideoEditParams {
    json_opt
        .and_then(|s| serde_json::from_str::<StudioVideoEditParams>(s).ok())
        .unwrap_or_default()
}

pub fn compute_video_preview_filter(vp: &StudioVideoEditParams) -> String {
    let mut brightness = (1.0 + vp.exposure * 0.45 + vp.fade * 0.14).clamp(0.25, 2.2);
    let mut contrast = (1.0 + vp.contrast * 0.65 - vp.fade * 0.18).clamp(0.35, 2.4);
    let mut saturate = (1.0 + vp.saturation * 0.9).clamp(0.0, 2.6);
    let mut sepia = if vp.warmth > 0.0 { (vp.warmth * 0.35).clamp(0.0, 0.55) } else { 0.0 };
    let mut hue = if vp.warmth < 0.0 { vp.warmth * 16.0 } else { vp.warmth * -4.0 };

    match vp.look_name.as_str() {
        "Golden Glow" => {
            brightness = (brightness * 1.07).clamp(0.25, 2.2);
            saturate = (saturate * 1.22).clamp(0.0, 2.6);
            sepia = sepia.max(0.18);
        }
        "Vintage Glow" => {
            contrast = (contrast * 0.92).clamp(0.35, 2.4);
            saturate = (saturate * 0.85).clamp(0.0, 2.6);
            sepia = sepia.max(0.26);
        }
        "Venice" => {
            contrast = (contrast * 1.12).clamp(0.35, 2.4);
            saturate = (saturate * 1.14).clamp(0.0, 2.6);
            hue -= 6.0;
        }
        "Vivid" => {
            contrast = (contrast * 1.18).clamp(0.35, 2.4);
            saturate = (saturate * 1.38).clamp(0.0, 2.6);
        }
        "Mono" => {
            saturate = 0.0;
        }
        "Noir" => {
            saturate = 0.0;
            contrast = (contrast * 1.35).clamp(0.35, 2.4);
            brightness = (brightness * 0.94).clamp(0.25, 2.2);
        }
        _ => {}
    }

    format!(
        "brightness({brightness:.3}) contrast({contrast:.3}) saturate({saturate:.3}) sepia({sepia:.3}) hue-rotate({hue:.1}deg)"
    )
}

pub fn compute_video_transform(vp: &StudioVideoEditParams) -> String {
    let sx = if vp.flip_h { -1 } else { 1 };
    let sy = if vp.flip_v { -1 } else { 1 };
    let rot = vp.rotation.rem_euclid(360);
    format!("rotate({rot}deg) scale({sx}, {sy})")
}

pub fn video_grade_changed(vp: &StudioVideoEditParams) -> bool {
    vp.trim_start_sec.abs() > 0.01
        || vp.trim_end_sec.abs() > 0.01
        || vp.rotation.rem_euclid(360) != 0
        || vp.flip_h
        || vp.flip_v
        || vp.mute_audio
        || vp.exposure.abs() > 0.001
        || vp.contrast.abs() > 0.001
        || vp.saturation.abs() > 0.001
        || vp.warmth.abs() > 0.001
        || vp.fade.abs() > 0.001
        || vp.vignette.abs() > 0.001
        || (!vp.look_name.is_empty() && vp.look_name != "Original")
}

#[component]
fn StudioLibraryPickerModal(
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_added: Callback<Vec<StudioItemRecord>>,
) -> impl IntoView {
    let query = RwSignal::new(String::new());
    let media_filter = RwSignal::new("all");
    let items = RwSignal::new(Vec::<TimelineItemDescriptor>::new());
    let loading = RwSignal::new(true);
    let picked = RwSignal::new(std::collections::HashSet::<String>::new());
    let busy = RwSignal::new(false);
    let err = RwSignal::new(None::<String>);
    let guard = AliveGuard::new();

    let guard_load = guard.clone();
    let load_items = Callback::new(move |(q, sub): (String, &'static str)| {
        let _ = loading.try_set(true);
        let _ = err.try_set(None);
        let g = guard_load.clone();
        spawn_local(async move {
            let trimmed = q.trim().to_string();
            if trimmed.is_empty() {
                let sub_arg = if sub == "all" { None } else { Some(sub.to_string()) };
                let res = tauri_invoke::<_, Vec<TimelineItemDescriptor>>(
                    "timeline_get_range",
                    &serde_json::json!({
                        "offset": 0,
                        "limit": 120,
                        "viewFilter": "library",
                        "subFilter": sub_arg,
                        "sortMode": "newest"
                    }),
                )
                .await;
                if !g.alive() { return; }
                match res {
                    Ok(list) => { let _ = items.try_set(list); }
                    Err(e) => { let _ = err.try_set(Some(e)); }
                }
            } else {
                let res = tauri_invoke::<_, Vec<SearchHit>>(
                    "ai_search",
                    &serde_json::json!({ "query": trimmed }),
                )
                .await;
                if !g.alive() { return; }
                match res {
                    Ok(hits) => {
                        let mapped = hits
                            .into_iter()
                            .filter(|h| sub == "all" || h.media_type == sub)
                            .map(|h| TimelineItemDescriptor {
                                id: h.id,
                                ts: h.ts,
                                tz_offset_sec: h.tz_offset_sec,
                                ar: h.ar,
                                media_type: h.media_type,
                                stack_id: h.stack_id,
                                stack_count: h.stack_count,
                                live_companion_id: h.live_companion_id,
                                is_fav: h.is_fav,
                                is_offline: h.is_offline,
                                duration_ms: h.duration_ms,
                                thumb_url: h.thumb_url,
                            })
                            .collect();
                        let _ = items.try_set(mapped);
                    }
                    Err(e) => { let _ = err.try_set(Some(e)); }
                }
            }
            let _ = loading.try_set(false);
        });
    });

    Effect::new(move |_| {
        load_items.run((String::new(), "all"));
    });

    view! {
        <div class="modal-backdrop" on:click=move |_| on_close.run(())>
            <div
                class="modal fc-glass studio-picker-modal"
                data-testid="studio-library-picker"
                on:click=move |ev| ev.stop_propagation()
            >
                <div class="modal-head">
                    <div>
                        <div class="modal-title">"Add Photos & Videos from Library"</div>
                        <div class="muted" style="font-size:12px">"Choose library items to bring into your Edit Studio workspace"</div>
                    </div>
                    <button type="button" class="btn-ghost" on:click=move |_| on_close.run(())>
                        <Icon name="x" size=15 />
                    </button>
                </div>

                <div class="studio-picker-controls">
                    <div class="studio-search-box">
                        <Icon name="search" size=14 />
                        <input
                            type="text"
                            placeholder="Search scenes, filenames, or keywords…"
                            prop:value=move || query.get()
                            on:input=move |ev| query.set(event_target_value(&ev))
                            on:keydown=move |ev| {
                                if ev.key() == "Enter" {
                                    load_items.run((query.get_untracked(), media_filter.get_untracked()));
                                }
                            }
                        />
                        <button
                            type="button"
                            class="btn-sm"
                            on:click=move |_| load_items.run((query.get_untracked(), media_filter.get_untracked()))
                        >
                            "Find"
                        </button>
                    </div>
                    <div class="studio-filter-pills">
                        <button
                            type="button"
                            class=move || if media_filter.get() == "all" { "ed-look-pill is-on" } else { "ed-look-pill" }
                            on:click=move |_| {
                                media_filter.set("all");
                                load_items.run((query.get_untracked(), "all"));
                            }
                        >"All"</button>
                        <button
                            type="button"
                            class=move || if media_filter.get() == "photos" { "ed-look-pill is-on" } else { "ed-look-pill" }
                            on:click=move |_| {
                                media_filter.set("photos");
                                load_items.run((query.get_untracked(), "photos"));
                            }
                        >"Photos"</button>
                        <button
                            type="button"
                            class=move || if media_filter.get() == "videos" { "ed-look-pill is-on" } else { "ed-look-pill" }
                            on:click=move |_| {
                                media_filter.set("videos");
                                load_items.run((query.get_untracked(), "videos"));
                            }
                        >"Videos"</button>
                    </div>
                </div>

                {move || err.get().map(|e| view! { <div class="muted" style="color:#f87171;font-size:12px">{e}</div> })}

                <div class="studio-picker-grid">
                    {move || {
                        if loading.get() {
                            return view! { <div class="muted" style="padding:24px">"Loading library items…"</div> }.into_any();
                        }
                        let list = items.get();
                        if list.is_empty() {
                            return view! { <div class="muted" style="padding:24px">"No matching photos or videos found."</div> }.into_any();
                        }
                        list.into_iter().map(|it| {
                            let id_click = it.id.clone();
                            let id_sel = it.id.clone();
                            let is_vid = it.media_type == "video";
                            view! {
                                <button
                                    type="button"
                                    class=move || if picked.get().contains(&id_sel) { "studio-pick-tile is-selected" } else { "studio-pick-tile" }
                                    on:click=move |_| {
                                        picked.update(|s| {
                                            if s.contains(&id_click) {
                                                s.remove(&id_click);
                                            } else {
                                                s.insert(id_click.clone());
                                            }
                                        });
                                    }
                                >
                                    <img src=it.thumb_url loading="lazy" alt="Library preview" />
                                    {is_vid.then(|| view! {
                                        <span class="studio-video-chip">
                                            <Icon name="play" size=10 />
                                            <span>{format_studio_duration(it.duration_ms)}</span>
                                        </span>
                                    })}
                                    <span class="studio-pick-check"><Icon name="check" size=12 /></span>
                                </button>
                            }
                        }).collect_view().into_any()
                    }}
                </div>

                <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px">
                    <span class="muted" style="font-size:12px">
                        {move || format!("{} selected", picked.get().len())}
                    </span>
                    <div style="display:flex;gap:8px">
                        <button type="button" class="btn-ghost" on:click=move |_| on_close.run(())>"Cancel"</button>
                        <button
                            type="button"
                            class="btn-primary"
                            data-testid="studio-picker-confirm-btn"
                            disabled=move || busy.get() || picked.get().is_empty()
                            on:click=move |_| {
                                let ids: Vec<String> = picked.get_untracked().into_iter().collect();
                                if ids.is_empty() { return; }
                                let _ = busy.try_set(true);
                                let g = guard.clone();
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, Vec<StudioItemRecord>>(
                                        "studio_add_library_items",
                                        &serde_json::json!({ "mediaIds": ids }),
                                    )
                                    .await;
                                    if !g.alive() { return; }
                                    let _ = busy.try_set(false);
                                    match res {
                                        Ok(added) => on_added.run(added),
                                        Err(e) => { let _ = err.try_set(Some(e)); }
                                    }
                                });
                            }
                        >
                            {move || if busy.get() { "Adding…".to_string() } else { format!("Add Selected ({})", picked.get().len()) }}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    }
}

#[component]
fn VideoStudioEditor(
    item: StudioItemRecord,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_saved: Callback<Option<StudioItemRecord>>,
    #[prop(into)] on_captured_frame: Callback<StudioItemRecord>,
) -> impl IntoView {
    let vp = RwSignal::new(parse_video_params(item.edit_state_json.as_deref()));
    let busy = RwSignal::new(false);
    let toast = RwSignal::new(None::<(String, bool)>);
    let video_ref = NodeRef::<leptos::html::Video>::new();
    let guard = AliveGuard::new();

    let dur_max = (item.duration_ms.unwrap_or(60_000) as f64 / 1000.0).max(5.0);
    let sid_save = item.studio_id.clone();
    let sid_revert = item.studio_id.clone();
    let sid_frame = item.studio_id.clone();
    let sid_export = item.studio_id.clone();

    let guard_save = guard.clone();
    let save_grade = Callback::new(move |close_after: bool| {
        let cur = vp.get_untracked();
        let json = serde_json::to_string(&cur).unwrap_or_default();
        let sid = sid_save.clone();
        let _ = busy.try_set(true);
        let g = guard_save.clone();
        spawn_local(async move {
            let res = tauri_invoke::<_, Option<StudioItemRecord>>(
                "studio_save_video_edit",
                &serde_json::json!({ "studioId": sid, "videoParamsJson": json }),
            )
            .await;
            if !g.alive() { return; }
            let _ = busy.try_set(false);
            match res {
                Ok(saved) => {
                    if !close_after {
                        let _ = toast.try_set(Some(("Video color grade & trim saved".to_string(), false)));
                    }
                    on_saved.run(saved);
                }
                Err(e) => { let _ = toast.try_set(Some((e, true))); }
            }
        });
    });

    view! {
        <div class="ed-root" data-testid="video-studio-editor">
            <div class="ed-topbar">
                <WindowTrafficLights />

                <div class="ed-topbar-left">
                    <button
                        type="button"
                        class="ed-revert-btn"
                        disabled=move || busy.get() || !video_grade_changed(&vp.get())
                        on:click={
                            let guard_rv = guard.clone();
                            move |_| {
                                let sid = sid_revert.clone();
                                let _ = busy.try_set(true);
                                let g = guard_rv.clone();
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, Option<StudioItemRecord>>(
                                        "studio_revert_edit",
                                        &serde_json::json!({ "studioId": sid }),
                                    )
                                    .await;
                                    if !g.alive() { return; }
                                    let _ = busy.try_set(false);
                                    match res {
                                        Ok(reverted) => {
                                            let _ = vp.try_set(StudioVideoEditParams::default());
                                            on_saved.run(reverted);
                                        }
                                        Err(e) => { let _ = toast.try_set(Some((e, true))); }
                                    }
                                });
                            }
                        }
                    >
                        "Revert Video"
                    </button>
                </div>

                <div class="ed-topbar-center">
                    <div class="ed-mode-capsule">
                        <span class="is-on" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px">
                            <Icon name="video" size=15 />
                            <span>"Video Studio · FFmpeg"</span>
                        </span>
                    </div>
                </div>

                <div class="ed-topbar-right">
                    <button
                        type="button"
                        class="btn-sm"
                        data-testid="studio-video-capture-btn"
                        disabled=move || busy.get()
                        on:click={
                            let guard_cap = guard.clone();
                            move |_| {
                                let ts = video_ref
                                    .get_untracked()
                                    .map(|el| el.current_time())
                                    .unwrap_or(0.0);
                                let sid = sid_frame.clone();
                                let g = guard_cap.clone();
                                let _ = busy.try_set(true);
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, StudioItemRecord>(
                                        "studio_capture_video_frame",
                                        &serde_json::json!({ "studioId": sid, "timestampSec": ts }),
                                    )
                                    .await;
                                    if !g.alive() { return; }
                                    let _ = busy.try_set(false);
                                    match res {
                                        Ok(rec) => {
                                            let _ = toast.try_set(Some((format!("Captured frame {} into Edit Studio", rec.filename), false)));
                                            on_captured_frame.run(rec);
                                        }
                                        Err(e) => { let _ = toast.try_set(Some((e, true))); }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="camera" size=14 />"Capture Frame"
                    </button>
                    <button
                        type="button"
                        class="btn-sm"
                        data-testid="studio-video-export-btn"
                        disabled=move || busy.get()
                        on:click={
                            let guard_exp = guard.clone();
                            move |_| {
                                let sid = sid_export.clone();
                                let params = vp.get_untracked();
                                let g = guard_exp.clone();
                                let _ = busy.try_set(true);
                                spawn_local(async move {
                                    let res = tauri_invoke::<_, Option<String>>(
                                        "studio_export_item",
                                        &serde_json::json!({ "studioId": sid, "videoParams": params }),
                                    )
                                    .await;
                                    if !g.alive() { return; }
                                    let _ = busy.try_set(false);
                                    match res {
                                        Ok(Some(path)) => { let _ = toast.try_set(Some((format!("Exported MP4 to {path}"), false))); }
                                        Ok(None) => {}
                                        Err(e) => { let _ = toast.try_set(Some((e, true))); }
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="download" size=14 />"Export MP4"
                    </button>
                    <button type="button" class="ed-done-btn" on:click=move |_| save_grade.run(true)>
                        {move || if busy.get() { "Saving…" } else { "Done" }}
                    </button>
                    <button type="button" class="ed-top-pill" on:click=move |_| on_close.run(())>"Back"</button>
                </div>
            </div>

            {move || toast.get().map(|(msg, is_err)| view! {
                <div class=if is_err { "ed-toast is-err" } else { "ed-toast" }>{msg}</div>
            })}

            <div class="ed-workspace">
                <div class="ed-canvas-wrap">
                    <div class="ed-stage" style="position:relative">
                        <video
                            node_ref=video_ref
                            data-testid="studio-video-player"
                            src=item.original_url.clone()
                            controls
                            playsinline
                            muted=move || vp.get().mute_audio
                            class="ed-video-preview"
                            style=move || {
                                let p = vp.get();
                                format!(
                                    "max-width:100%;max-height:100%;border-radius:12px;filter:{};transform:{};",
                                    compute_video_preview_filter(&p),
                                    compute_video_transform(&p),
                                )
                            }
                        />
                        {move || {
                            let vig = vp.get().vignette;
                            (vig > 0.01).then(|| view! {
                                <div
                                    class="ed-video-vignette"
                                    style=format!(
                                        "pointer-events:none;position:absolute;inset:0;background:radial-gradient(circle,transparent 48%,rgba(0,0,0,{:.2}) 100%);border-radius:12px;",
                                        (vig * 0.78).clamp(0.0, 0.85)
                                    )
                                />
                            })
                        }}
                    </div>
                </div>

                <aside class="ed-sidebar">
                    <div class="ed-sec-body" style="padding:14px;display:flex;flex-direction:column;gap:14px;overflow-y:auto">
                        <div class="ed-sidebar-hdr" style="padding:0 2px">
                            <span class="ed-engine-label">"VIDEO STUDIO · COLOR & TRIM"</span>
                        </div>

                        <div>
                            <div class="ed-sub-label" style="margin-bottom:6px">"Look Presets"</div>
                            <div class="ed-filter-chips" style="display:flex;flex-wrap:wrap;gap:6px">
                                {VIDEO_LOOKS.iter().map(|look| {
                                    let l = *look;
                                    view! {
                                        <button
                                            type="button"
                                            class=move || {
                                                let cur = vp.get().look_name;
                                                let active = if l == "Original" { cur.is_empty() || cur == "Original" } else { cur == l };
                                                if active { "ed-look-pill is-on" } else { "ed-look-pill" }
                                            }
                                            on:click=move |_| vp.update(|p| p.look_name = l.to_string())
                                        >
                                            {l}
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        </div>

                        <div>
                            <div class="ed-sub-label" style="margin-bottom:6px">"Color Grade"</div>
                            <EdSlider
                                def=SliderDef { key: "v_exp", label: "Exposure", min: -1.0, max: 1.0, step: 0.02, bipolar: true }
                                value=Signal::derive(move || vp.get().exposure)
                                on_change=move |v| vp.update(|p| p.exposure = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_con", label: "Contrast", min: -1.0, max: 1.0, step: 0.02, bipolar: true }
                                value=Signal::derive(move || vp.get().contrast)
                                on_change=move |v| vp.update(|p| p.contrast = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_sat", label: "Saturation", min: -1.0, max: 1.0, step: 0.02, bipolar: true }
                                value=Signal::derive(move || vp.get().saturation)
                                on_change=move |v| vp.update(|p| p.saturation = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_warm", label: "Warmth", min: -1.0, max: 1.0, step: 0.02, bipolar: true }
                                value=Signal::derive(move || vp.get().warmth)
                                on_change=move |v| vp.update(|p| p.warmth = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_fade", label: "Fade", min: 0.0, max: 1.0, step: 0.02, bipolar: false }
                                value=Signal::derive(move || vp.get().fade)
                                on_change=move |v| vp.update(|p| p.fade = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_vig", label: "Vignette", min: 0.0, max: 1.0, step: 0.02, bipolar: false }
                                value=Signal::derive(move || vp.get().vignette)
                                on_change=move |v| vp.update(|p| p.vignette = v)
                            />
                        </div>

                        <div>
                            <div class="ed-sub-label" style="margin-bottom:6px">"Trim & Geometry"</div>
                            <EdSlider
                                def=SliderDef { key: "v_t0", label: "Start (sec)", min: 0.0, max: dur_max, step: 0.5, bipolar: false }
                                value=Signal::derive(move || vp.get().trim_start_sec)
                                on_change=move |v| vp.update(|p| p.trim_start_sec = v)
                            />
                            <EdSlider
                                def=SliderDef { key: "v_t1", label: "End (0 = full)", min: 0.0, max: dur_max, step: 0.5, bipolar: false }
                                value=Signal::derive(move || vp.get().trim_end_sec)
                                on_change=move |v| vp.update(|p| p.trim_end_sec = v)
                            />
                            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
                                <button type="button" class="btn-sm" on:click=move |_| {
                                    if let Some(el) = video_ref.get_untracked() {
                                        let cur_t = el.current_time();
                                        vp.update(|p| p.trim_start_sec = (cur_t * 10.0).round() / 10.0);
                                    }
                                }>"Set Start = Now"</button>
                                <button type="button" class="btn-sm" on:click=move |_| {
                                    if let Some(el) = video_ref.get_untracked() {
                                        let cur_t = el.current_time();
                                        vp.update(|p| p.trim_end_sec = (cur_t * 10.0).round() / 10.0);
                                    }
                                }>"Set End = Now"</button>
                            </div>
                            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
                                <button type="button" class="btn-sm" on:click=move |_| vp.update(|p| p.rotation = (p.rotation + 90).rem_euclid(360))>
                                    <Icon name="rotateCw" size=13 />"Rotate 90°"
                                </button>
                                <button
                                    type="button"
                                    class=move || if vp.get().flip_h { "ed-look-pill is-on" } else { "ed-look-pill" }
                                    on:click=move |_| vp.update(|p| p.flip_h = !p.flip_h)
                                >"Flip H"</button>
                                <button
                                    type="button"
                                    class=move || if vp.get().flip_v { "ed-look-pill is-on" } else { "ed-look-pill" }
                                    on:click=move |_| vp.update(|p| p.flip_v = !p.flip_v)
                                >"Flip V"</button>
                                <button
                                    type="button"
                                    class=move || if vp.get().mute_audio { "ed-look-pill is-on" } else { "ed-look-pill" }
                                    on:click=move |_| vp.update(|p| p.mute_audio = !p.mute_audio)
                                >"Mute Audio"</button>
                            </div>
                        </div>
                    </div>
                </aside>
            </div>
        </div>
    }
}

#[component]
pub fn StudioView(
    #[prop(optional)] open_studio_id: Option<RwSignal<Option<String>>>,
) -> impl IntoView {
    let items = RwSignal::new(Vec::<StudioItemRecord>::new());
    let loading = RwSignal::new(true);
    let busy = RwSignal::new(false);
    let filter_kind = RwSignal::new("all");
    let query = RwSignal::new(String::new());
    let show_picker = RwSignal::new(false);
    let active_item = RwSignal::new(None::<StudioItemRecord>);
    let notice = RwSignal::new(None::<String>);
    let error = RwSignal::new(None::<String>);

    let refresh = move || {
        loading.set(true);
        let open_sig = open_studio_id;
        spawn_local(async move {
            match tauri_call::<Vec<StudioItemRecord>>("studio_list_items").await {
                Ok(list) => {
                    if let Some(sig) = open_sig {
                        if let Some(want_id) = sig.get_untracked() {
                            if let Some(found) = list.iter().find(|it| it.studio_id == want_id).cloned() {
                                active_item.set(Some(found));
                            }
                            sig.set(None);
                        }
                    }
                    items.set(list);
                }
                Err(e) => error.set(Some(e)),
            }
            loading.set(false);
        });
    };

    Effect::new(move |_| {
        refresh();
    });

    Effect::new(move |_| {
        if let Some(sig) = open_studio_id {
            if let Some(want_id) = sig.get() {
                let list = items.get_untracked();
                if let Some(found) = list.into_iter().find(|it| it.studio_id == want_id) {
                    active_item.set(Some(found));
                    sig.set(None);
                } else {
                    refresh();
                }
            }
        }
    });

    let filtered = Memo::new(move |_| {
        let f = filter_kind.get();
        let q = query.get().trim().to_lowercase();
        items
            .get()
            .into_iter()
            .filter(|it| match f {
                "photos" => it.media_type != "video",
                "videos" => it.media_type == "video",
                "edited" => it.has_edits,
                _ => true,
            })
            .filter(|it| q.is_empty() || it.filename.to_lowercase().contains(&q))
            .collect::<Vec<_>>()
    });

    view! {
        <div class="main-scroll studio-view" data-testid="studio-view">
            <section class="studio-hero fc-glass">
                <div class="studio-hero-copy">
                    <div class="studio-eyebrow">
                        <Icon name="sliders" size=13 />
                        <span>"ISOLATED DARKROOM & VIDEO SUITE"</span>
                    </div>
                    <h2 class="studio-title">"Edit Studio"</h2>
                    <p class="studio-sub">
                        "Import photos and videos from your device or pull picks from your library. Changes stay in Edit Studio until you export."
                    </p>
                </div>
                <div class="studio-hero-actions">
                    <button
                        type="button"
                        class="btn-primary"
                        data-testid="studio-import-device-btn"
                        disabled=move || busy.get()
                        on:click=move |_| {
                            busy.set(true);
                            error.set(None);
                            spawn_local(async move {
                                match tauri_call::<Vec<StudioItemRecord>>("studio_pick_and_import").await {
                                    Ok(added) if !added.is_empty() => {
                                        notice.set(Some(format!("Imported {} item(s) into Edit Studio", added.len())));
                                        refresh();
                                    }
                                    Ok(_) => {}
                                    Err(e) => error.set(Some(e)),
                                }
                                busy.set(false);
                            });
                        }
                    >
                        <Icon name="importBox" size=15 />
                        <span>{move || if busy.get() { "Importing…" } else { "+ Import from Device" }}</span>
                    </button>
                    <button
                        type="button"
                        class="btn-sm"
                        data-testid="studio-add-library-btn"
                        on:click=move |_| show_picker.set(true)
                    >
                        <Icon name="plus" size=15 />
                        <span>"Add from Library"</span>
                    </button>
                </div>
            </section>

            <div class="studio-toolbar fc-glass">
                <div class="studio-filter-pills">
                    <button
                        type="button"
                        class=move || if filter_kind.get() == "all" { "ed-look-pill is-on" } else { "ed-look-pill" }
                        on:click=move |_| filter_kind.set("all")
                    >{move || format!("All ({})", items.get().len())}</button>
                    <button
                        type="button"
                        class=move || if filter_kind.get() == "photos" { "ed-look-pill is-on" } else { "ed-look-pill" }
                        on:click=move |_| filter_kind.set("photos")
                    >{move || format!("Photos ({})", items.get().iter().filter(|x| x.media_type != "video").count())}</button>
                    <button
                        type="button"
                        class=move || if filter_kind.get() == "videos" { "ed-look-pill is-on" } else { "ed-look-pill" }
                        on:click=move |_| filter_kind.set("videos")
                    >{move || format!("Videos ({})", items.get().iter().filter(|x| x.media_type == "video").count())}</button>
                    <button
                        type="button"
                        class=move || if filter_kind.get() == "edited" { "ed-look-pill is-on" } else { "ed-look-pill" }
                        on:click=move |_| filter_kind.set("edited")
                    >{move || format!("Edited ({})", items.get().iter().filter(|x| x.has_edits).count())}</button>
                </div>

                <div class="studio-search-inline">
                    <Icon name="search" size=13 />
                    <input
                        type="text"
                        placeholder="Filter Studio items…"
                        prop:value=move || query.get()
                        on:input=move |ev| query.set(event_target_value(&ev))
                    />
                </div>
            </div>

            {move || notice.get().map(|n| view! { <div class="studio-banner">{n}</div> })}
            {move || error.get().map(|e| view! { <div class="studio-banner is-err">{e}</div> })}

            {move || {
                if loading.get() {
                    return view! { <div class="studio-empty-card fc-glass muted">"Loading Edit Studio…"</div> }.into_any();
                }
                let list = filtered.get();
                if list.is_empty() {
                    return view! {
                        <div class="studio-empty-card fc-glass" data-testid="studio-empty-card">
                            <Icon name="sliders" size=28 />
                            <h3>"Your Edit Studio is empty"</h3>
                            <p class="muted">
                                "Only photos and videos you explicitly import from your Mac/Windows device or pick from your library live here."
                            </p>
                            <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px">
                                <button type="button" class="btn-primary" on:click=move |_| {
                                    spawn_local(async move {
                                        if let Ok(added) = tauri_call::<Vec<StudioItemRecord>>("studio_pick_and_import").await {
                                            if !added.is_empty() {
                                                refresh();
                                            }
                                        }
                                    });
                                }>"+ Import from Device"</button>
                                <button type="button" class="btn-sm" on:click=move |_| show_picker.set(true)>"+ Add from Library"</button>
                            </div>
                        </div>
                    }.into_any();
                }
                view! {
                    <div class="studio-grid">
                        {list.into_iter().map(|it| {
                            let open_it = it.clone();
                            let export_it = it.clone();
                            let remove_sid = it.studio_id.clone();
                            let card_tid = format!("studio-card-{}", it.studio_id);
                            let is_vid = it.media_type == "video";
                            view! {
                                <article class="studio-card fc-glass" data-testid=card_tid>
                                    <div class="studio-card-thumb" on:click=move |_| active_item.set(Some(open_it.clone()))>
                                        <img src=it.thumb_url.clone() alt=it.filename.clone() loading="lazy" />
                                        {is_vid.then(|| view! {
                                            <span class="studio-video-chip">
                                                <Icon name="play" size=10 />
                                                <span>{format_studio_duration(it.duration_ms)}</span>
                                            </span>
                                        })}
                                        {it.has_edits.then(|| view! {
                                            <span class="studio-edit-pill">"Edited"</span>
                                        })}
                                    </div>
                                    <div class="studio-card-body">
                                        <div class="studio-card-name" title=it.filename.clone()>{it.filename.clone()}</div>
                                        <div class="studio-card-meta">
                                            <span>{if is_vid { "Video".to_string() } else { it.extension.clone() }}</span>
                                            <span>"·"</span>
                                            <span>{if it.source_media_id.is_some() { "Library" } else { "Device" }}</span>
                                        </div>
                                        <div class="studio-card-actions">
                                            <button
                                                type="button"
                                                class="btn-sm"
                                                on:click=move |_| {
                                                    let cur = export_it.clone();
                                                    let sid = cur.studio_id.clone();
                                                    let vp_opt = if cur.media_type == "video" {
                                                        Some(parse_video_params(cur.edit_state_json.as_deref()))
                                                    } else {
                                                        None
                                                    };
                                                    spawn_local(async move {
                                                        match tauri_invoke::<_, Option<String>>(
                                                            "studio_export_item",
                                                            &serde_json::json!({ "studioId": sid, "videoParams": vp_opt }),
                                                        )
                                                        .await
                                                        {
                                                            Ok(Some(p)) => notice.set(Some(format!("Exported to {p}"))),
                                                            Ok(None) => {}
                                                            Err(e) => error.set(Some(e)),
                                                        }
                                                    });
                                                }
                                            >"Export"</button>
                                            <button
                                                type="button"
                                                class="btn-ghost"
                                                on:click=move |_| {
                                                    let sid = remove_sid.clone();
                                                    spawn_local(async move {
                                                        let _ = tauri_invoke_unit("studio_remove_items", &serde_json::json!({ "studioIds": [sid] })).await;
                                                        refresh();
                                                    });
                                                }
                                            >"Remove"</button>
                                        </div>
                                    </div>
                                </article>
                            }
                        }).collect_view()}
                    </div>
                }.into_any()
            }}

            {move || show_picker.get().then(|| {
                let on_added_cb = Callback::new(move |added: Vec<StudioItemRecord>| {
                    show_picker.set(false);
                    notice.set(Some(format!("Added {} library item(s) to Edit Studio", added.len())));
                    refresh();
                });
                view! {
                    <StudioLibraryPickerModal
                        on_close=move |_| show_picker.set(false)
                        on_added=on_added_cb
                    />
                }
            })}

            {move || active_item.get().map(|cur| {
                if cur.media_type == "video" {
                    let on_saved_vid = Callback::new(move |opt_rec: Option<StudioItemRecord>| {
                        active_item.set(None);
                        if let Some(r) = opt_rec {
                            notice.set(Some(format!("Saved Studio video grade for {}", r.filename)));
                        }
                        refresh();
                    });
                    let on_cap_vid = Callback::new(move |_rec: StudioItemRecord| {
                        refresh();
                    });
                    view! {
                        <VideoStudioEditor
                            item=cur
                            on_close=move |_| active_item.set(None)
                            on_saved=on_saved_vid
                            on_captured_frame=on_cap_vid
                        />
                    }.into_any()
                } else {
                    let detail = studio_item_to_media_detail(&cur);
                    view! {
                        <PhotoEditor
                            media_id=cur.studio_id.clone()
                            initial_detail=detail
                            studio_mode=true
                            on_close=move |_| active_item.set(None)
                            on_saved=move |_| {
                                active_item.set(None);
                                refresh();
                            }
                            on_saved_studio=Callback::new(move |opt_rec: Option<StudioItemRecord>| {
                                active_item.set(None);
                                if let Some(r) = opt_rec {
                                    notice.set(Some(format!("Saved Studio edits for {}", r.filename)));
                                }
                                refresh();
                            })
                        />
                    }.into_any()
                }
            })}
        </div>
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_preview_filter_and_transform_reflect_edits() {
        let vp = StudioVideoEditParams {
            exposure: 0.25,
            contrast: 0.2,
            saturation: 0.3,
            rotation: 90,
            flip_h: true,
            look_name: "Golden Glow".to_string(),
            ..Default::default()
        };
        let css = compute_video_preview_filter(&vp);
        assert!(css.contains("brightness(") && css.contains("sepia("));
        assert_eq!(compute_video_transform(&vp), "rotate(90deg) scale(-1, 1)");
        assert!(video_grade_changed(&vp));
    }
}

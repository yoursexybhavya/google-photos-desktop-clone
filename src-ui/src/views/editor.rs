use fotosk_dsp::{apply_develop_rgba, auto_straighten_rgba, auto_tone_rgba};
use leptos::prelude::*;
use wasm_bindgen::closure::Closure;
use wasm_bindgen::Clamped;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::WindowTrafficLights;
use crate::icons::Icon;
use crate::models::{MediaDetail, StudioItemRecord};
use crate::tauri::{tauri_invoke, tauri_invoke_unit, AliveGuard};
use crate::views::editor_panels::{
    make_val_slider, ColorGradingSection, ColorMixerSection, CurvesWidget, EdSlider,
    InspectorSection, LooksPanel, MaskingSection, SnapshotsSection,
};
use crate::views::editor_state::{
    any_edited, aspect_ratio_value, default_editor_state, fit_aspect_crop,
    load_clipboard_settings, parse_saved_state, save_clipboard_settings, save_last_edits,
    to_develop_params, CropState, EditorMode, SliderDef, SpotMark, ASPECT_RATIOS, BOKEH_SHAPES,
    LIGHTROOM_PROFILES,
};

fn build_preview_buffer(html_img: &web_sys::HtmlImageElement) -> Option<(u32, u32, Vec<u8>)> {
    let nw = html_img.natural_width() as f64;
    let nh = html_img.natural_height() as f64;
    if nw <= 0.0 || nh <= 0.0 {
        return None;
    }
    let scale = (920.0 / nw.max(nh)).min(1.0);
    let pw = (nw * scale).round().max(2.0) as u32;
    let ph = (nh * scale).round().max(2.0) as u32;
    let doc = web_sys::window()?.document()?;
    let cv = doc
        .create_element("canvas")
        .ok()?
        .dyn_into::<web_sys::HtmlCanvasElement>()
        .ok()?;
    cv.set_width(pw);
    cv.set_height(ph);
    let ctx = cv
        .get_context("2d")
        .ok()??
        .dyn_into::<web_sys::CanvasRenderingContext2d>()
        .ok()?;
    ctx.draw_image_with_html_image_element_and_dw_and_dh(html_img, 0.0, 0.0, pw as f64, ph as f64)
        .ok()?;
    let data = ctx.get_image_data(0.0, 0.0, pw as f64, ph as f64).ok()?;
    Some((pw, ph, data.data().to_vec()))
}

#[component]
pub fn PhotoEditor(
    media_id: String,
    initial_detail: MediaDetail,
    #[prop(optional)] studio_mode: bool,
    #[prop(optional)] on_step_media: Option<Callback<i32>>,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_saved: Callback<Option<MediaDetail>>,
    #[prop(optional)] on_saved_studio: Option<Callback<Option<StudioItemRecord>>>,
) -> impl IntoView {
    let st = RwSignal::new(parse_saved_state(initial_detail.edit_state_json.as_deref()));
    let comparing = RwSignal::new(false);
    let busy = RwSignal::new(false);
    let menu_open = RwSignal::new(false);
    let show_info = RwSignal::new(false);
    let aspect_open = RwSignal::new(false);
    let toast = RwSignal::new(None::<(String, bool)>);
    let picking_red_eye = RwSignal::new(false);
    let picking_retouch = RwSignal::new(false);
    let img_loaded = RwSignal::new(false);
    let canvas_ready = RwSignal::new(false);
    let fav = RwSignal::new(initial_detail.is_favorite);
    let has_clipboard = RwSignal::new(load_clipboard_settings().is_some());
    let guard = AliveGuard::new();

    let img_ref = NodeRef::<leptos::html::Img>::new();
    let preview_canvas_ref = NodeRef::<leptos::html::Canvas>::new();
    let base_pixels = StoredValue::new_local(None::<(u32, u32, Vec<u8>)>);
    let raf_pending = StoredValue::new_local(false);

    let src_url_str = initial_detail
        .unedited_preview_url
        .clone()
        .unwrap_or_else(|| format!("{}&unedited=1", initial_detail.preview_url));
    let src_url = Signal::derive(move || src_url_str.clone());

    let guard_raf = guard.clone();
    let schedule_preview_render = Callback::new(move |_: ()| {
        if !guard_raf.alive() || raf_pending.try_get_value().unwrap_or(true) {
            return;
        }
        let _ = raf_pending.try_set_value(true);
        let Some(win) = web_sys::window() else {
            let _ = raf_pending.try_set_value(false);
            return;
        };
        let g = guard_raf.clone();
        let cb = Closure::once(move || {
            if !g.alive() {
                return;
            }
            let _ = raf_pending.try_set_value(false);
            if comparing.try_get_untracked().unwrap_or(true) {
                return;
            }
            let Some(cv_el) = preview_canvas_ref.try_get_untracked().flatten() else {
                return;
            };
            let cv: &web_sys::HtmlCanvasElement = &cv_el;
            let Some((pw, ph, mut rgba)) = base_pixels.try_with_value(|opt| opt.clone()).flatten() else {
                return;
            };
            let Some(cur_st) = st.try_get_untracked() else {
                return;
            };
            let dp = to_develop_params(&cur_st);
            apply_develop_rgba(&mut rgba, pw, ph, &dp);
            if cv.width() != pw {
                cv.set_width(pw);
            }
            if cv.height() != ph {
                cv.set_height(ph);
            }
            if let Ok(Some(ctx_obj)) = cv.get_context("2d") {
                if let Ok(ctx) = ctx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() {
                    if let Ok(img_data) = web_sys::ImageData::new_with_u8_clamped_array_and_sh(
                        Clamped(&rgba[..]),
                        pw,
                        ph,
                    ) {
                        let _ = ctx.put_image_data(&img_data, 0.0, 0.0);
                        let _ = canvas_ready.try_set(true);
                    }
                }
            }
        });
        let _ = win.request_animation_frame(cb.as_ref().unchecked_ref());
        cb.forget();
    });

    Effect::new(move |_| {
        let _ = st.get();
        let _ = img_loaded.get();
        let _ = comparing.get();
        if base_pixels.with_value(|opt| opt.is_some()) {
            schedule_preview_render.run(());
        }
    });

    let auto_adjust = Callback::new(move |_| {
        let Some((_, _, raw)) = base_pixels.with_value(|opt| opt.clone()) else {
            return;
        };
        let tone = auto_tone_rgba(&raw);
        st.update(|s| {
            s.values.insert("exposure".to_string(), tone.exposure as f64);
            s.values.insert("contrast".to_string(), tone.contrast as f64);
            s.values.insert("highlights".to_string(), tone.highlights as f64);
            s.values.insert("shadows".to_string(), tone.shadows as f64);
            s.values.insert("whites".to_string(), tone.whites as f64);
            s.values.insert("blacks".to_string(), tone.blacks as f64);
            s.values.insert("vibrance".to_string(), tone.vibrance as f64);
            if let Some(sec) = s.sections.get_mut("light") {
                sec.enabled = true;
                sec.auto = true;
            }
        });
        toast.set(Some(("Auto Tone applied (Rust DSP)".to_string(), false)));
    });

    let auto_straighten = move |_| {
        let Some((pw, ph, raw)) = base_pixels.with_value(|opt| opt.clone()) else {
            return;
        };
        let fix = auto_straighten_rgba(&raw, pw, ph);
        st.update(|s| s.crop.straighten = fix as f64);
        toast.set(Some((format!("Auto straighten {fix:+.1}°"), false)));
    };

    let mid_revert = media_id.clone();
    let guard_rev = guard.clone();
    let trigger_revert = Callback::new(move |id: String| {
        if busy.try_get_untracked().unwrap_or(true) {
            return;
        }
        let _ = busy.try_set(true);
        let g = guard_rev.clone();
        spawn_local(async move {
            if studio_mode {
                let res = tauri_invoke::<_, Option<StudioItemRecord>>(
                    "studio_revert_edit",
                    &serde_json::json!({ "studioId": id }),
                )
                .await;
                if !g.alive() {
                    return;
                }
                let _ = busy.try_set(false);
                match res {
                    Ok(r) => {
                        let _ = st.try_set(default_editor_state());
                        if let Some(cb) = on_saved_studio {
                            cb.run(r);
                        } else {
                            on_saved.run(None);
                        }
                    }
                    Err(e) => {
                        let _ = toast.try_set(Some((e, true)));
                    }
                }
            } else {
                let res = tauri_invoke::<_, Option<MediaDetail>>(
                    "media_revert_edit",
                    &serde_json::json!({ "mediaId": id }),
                )
                .await;
                if !g.alive() {
                    return;
                }
                let _ = busy.try_set(false);
                match res {
                    Ok(r) => {
                        let _ = st.try_set(default_editor_state());
                        on_saved.run(r);
                    }
                    Err(e) => {
                        let _ = toast.try_set(Some((e, true)));
                    }
                }
            }
        });
    });
    let mid_revert_btn = mid_revert.clone();
    let handle_revert = move || trigger_revert.run(mid_revert.clone());

    let mid_done = media_id.clone();
    let had_edits = initial_detail.has_edits;
    let guard_done = guard.clone();
    let handle_done = move |_| {
        if busy.try_get_untracked().unwrap_or(true) {
            return;
        }
        let cur = st.get_untracked();
        if !any_edited(&cur) {
            if had_edits {
                handle_revert();
            } else {
                on_close.run(());
            }
            return;
        }
        let Some(img_el) = img_ref.get() else {
            return;
        };
        let html_img: &web_sys::HtmlImageElement = &img_el;
        let nw = html_img.natural_width() as f64;
        let nh = html_img.natural_height() as f64;
        if nw <= 0.0 || nh <= 0.0 {
            toast.set(Some(("Image still loading…".to_string(), true)));
            return;
        }
        let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
            return;
        };
        let Ok(cv_raw) = doc.create_element("canvas") else {
            return;
        };
        let Ok(cv) = cv_raw.dyn_into::<web_sys::HtmlCanvasElement>() else {
            return;
        };
        let sw = (cur.crop.rect.w * nw).max(1.0);
        let sh = (cur.crop.rect.h * nh).max(1.0);
        let sx = cur.crop.rect.x * nw;
        let sy = cur.crop.rect.y * nh;
        let scale = (2400.0 / sw.max(sh)).min(1.0);
        let ew = (sw * scale).round().max(1.0) as u32;
        let eh = (sh * scale).round().max(1.0) as u32;
        cv.set_width(ew);
        cv.set_height(eh);
        let Ok(Some(ctx_obj)) = cv.get_context("2d") else {
            return;
        };
        let Ok(ctx) = ctx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() else {
            return;
        };
        ctx.save();
        let _ = ctx.translate(ew as f64 / 2.0, eh as f64 / 2.0);
        let _ = ctx.scale(scale, scale);
        let _ = ctx.rotate((cur.crop.rotation + cur.crop.straighten).to_radians());
        let _ = ctx.scale(
            if cur.crop.flip_h { -1.0 } else { 1.0 },
            if cur.crop.flip_v { -1.0 } else { 1.0 },
        );
        let _ = ctx.draw_image_with_html_image_element_and_sw_and_sh_and_dx_and_dy_and_dw_and_dh(
            html_img,
            sx,
            sy,
            sw,
            sh,
            -sw / 2.0,
            -sh / 2.0,
            sw,
            sh,
        );
        ctx.restore();

        if let Ok(img_data) = ctx.get_image_data(0.0, 0.0, ew as f64, eh as f64) {
            let mut vec_px = img_data.data().to_vec();
            let dp = to_develop_params(&cur);
            apply_develop_rgba(&mut vec_px, ew, eh, &dp);
            if let Ok(next_img) = web_sys::ImageData::new_with_u8_clamped_array_and_sh(
                Clamped(&vec_px[..]),
                ew,
                eh,
            ) {
                let _ = ctx.put_image_data(&next_img, 0.0, 0.0);
            }
        }

        let Ok(data_url) = cv.to_data_url_with_type_and_encoder_options("image/jpeg", &0.92.into()) else {
            toast.set(Some(("Failed to encode JPEG".to_string(), true)));
            return;
        };
        let state_json = serde_json::to_string(&cur).unwrap_or_default();
        save_last_edits(&cur);
        let id = mid_done.clone();
        let _ = busy.try_set(true);
        let g = guard_done.clone();
        spawn_local(async move {
            if studio_mode {
                let res = tauri_invoke::<_, Option<StudioItemRecord>>(
                    "studio_save_edit",
                    &serde_json::json!({ "studioId": id, "editStateJson": state_json, "renderedDataUrl": data_url }),
                )
                .await;
                if !g.alive() {
                    return;
                }
                let _ = busy.try_set(false);
                match res {
                    Ok(saved) => {
                        if let Some(cb) = on_saved_studio {
                            cb.run(saved);
                        } else {
                            on_saved.run(None);
                        }
                    }
                    Err(e) => {
                        let _ = toast.try_set(Some((e, true)));
                    }
                }
            } else {
                let res = tauri_invoke::<_, Option<MediaDetail>>(
                    "media_save_edit",
                    &serde_json::json!({ "mediaId": id, "editStateJson": state_json, "renderedDataUrl": data_url }),
                )
                .await;
                if !g.alive() {
                    return;
                }
                let _ = busy.try_set(false);
                match res {
                    Ok(saved) => on_saved.run(saved),
                    Err(e) => {
                        let _ = toast.try_set(Some((e, true)));
                    }
                }
            }
        });
    };

    let mid_fav = media_id.clone();

    let clip_style = move || {
        let s = st.get();
        format!(
            "clip-path:inset({:.2}% {:.2}% {:.2}% {:.2}%);",
            s.crop.rect.y * 100.0,
            (1.0 - s.crop.rect.x - s.crop.rect.w) * 100.0,
            (1.0 - s.crop.rect.y - s.crop.rect.h) * 100.0,
            s.crop.rect.x * 100.0
        )
    };

    let stage_click = move |ev: web_sys::MouseEvent, target_el: &web_sys::Element| {
        let r = target_el.get_bounding_client_rect();
        let nx = ((ev.client_x() as f64 - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
        let ny = ((ev.client_y() as f64 - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
        if picking_red_eye.get_untracked() {
            st.update(|s| s.red_eye_spots.push(SpotMark { x: nx, y: ny, r: 0.024 }));
            toast.set(Some(("Red-eye spot fixed".to_string(), false)));
        } else if picking_retouch.get_untracked() {
            st.update(|s| s.retouch_spots.push(SpotMark { x: nx, y: ny, r: 0.024 }));
            toast.set(Some(("Blemish healed".to_string(), false)));
        } else if let Some(mi) = st.get_untracked().selected_mask {
            st.update(|s| {
                if let Some(m) = s.masks.get_mut(mi) {
                    let dx = nx - m.x1;
                    let dy = ny - m.y1;
                    m.x1 = nx;
                    m.y1 = ny;
                    m.x2 = (m.x2 + dx).clamp(0.05, 0.98);
                    m.y2 = (m.y2 + dy).clamp(0.05, 0.98);
                }
            });
            toast.set(Some(("Repositioned active mask".to_string(), false)));
        }
    };

    let orig_ar = (initial_detail.width as f64 / (initial_detail.height.max(1) as f64)).max(0.2);

    view! {
        <div class="ed-root" data-testid="photo-editor" role="dialog" aria-label="Photo editor">
            <div class="ed-topbar">
                <WindowTrafficLights />

                <div class="ed-topbar-left">
                    <button
                        type="button"
                        class=move || if comparing.get() { "ed-compare-btn is-on" } else { "ed-compare-btn" }
                        data-testid="editor-compare-btn"
                        title="Compare with Original"
                        on:click=move |_| comparing.update(|v| *v = !*v)
                    >
                        <Icon name="compare" size=15 />
                    </button>
                    <button
                        type="button"
                        class="ed-revert-btn"
                        data-testid="editor-revert-btn"
                        disabled=move || busy.get() || !any_edited(&st.get())
                        on:click=move |_| trigger_revert.run(mid_revert_btn.clone())
                    >
                        "Revert to Original"
                    </button>
                    <div class="ed-zoom-pill">
                        <button type="button" on:click=move |_| st.update(|s| s.zoom = (s.zoom - 0.1).max(0.5))>"−"</button>
                        <span class="muted tnum" style="font-size:11px;padding:0 6px">{move || format!("{:.0}%", st.get().zoom * 100.0)}</span>
                        <button type="button" on:click=move |_| st.update(|s| s.zoom = (s.zoom + 0.1).min(3.0))>"+"</button>
                    </div>
                </div>

                <div class="ed-seg" role="tablist">
                    {[
                        (EditorMode::Adjust, "adjust", "Adjust"),
                        (EditorMode::Filters, "filters", "Looks"),
                        (EditorMode::Crop, "crop", "Crop"),
                        (EditorMode::Tools, "tools", "Tools"),
                    ].into_iter().map(|(m, mstr, lbl)| {
                        view! {
                            <button
                                type="button"
                                role="tab"
                                data-testid=format!("editor-mode-{mstr}")
                                class=move || if st.get().mode == m { "is-active" } else { "" }
                                on:click=move |_| st.update(|s| s.mode = m)
                            >
                                {lbl}
                            </button>
                        }
                    }).collect_view()}
                </div>

                <div class="ed-topbar-right">
                    <div class="ed-icon-capsule">
                        <button type="button" class=move || if menu_open.get() { "is-on" } else { "" } on:click=move |_| menu_open.update(|v| *v = !*v)>
                            <Icon name="ellipsis" size=17 />
                        </button>
                        <button type="button" class=move || if show_info.get() { "is-on" } else { "" } on:click=move |_| show_info.update(|v| *v = !*v)>
                            <Icon name="info" size=17 />
                        </button>
                        {(!studio_mode).then(|| {
                            let mid_f = mid_fav.clone();
                            view! {
                                <button
                                    type="button"
                                    class=move || if fav.get() { "is-on" } else { "" }
                                    on:click=move |_| {
                                        let next = !fav.get_untracked();
                                        fav.set(next);
                                        let id = mid_f.clone();
                                        spawn_local(async move {
                                            let _ = tauri_invoke_unit("timeline_set_favorite", &serde_json::json!({ "mediaIds": [id], "value": next })).await;
                                        });
                                    }
                                >
                                    <Icon name="heart" size=16 />
                                </button>
                            }
                        })}
                        <button type="button" title="Copy edit settings" on:click=move |_| {
                            save_clipboard_settings(&st.get_untracked());
                            has_clipboard.set(true);
                            toast.set(Some(("Copied edit settings".to_string(), false)));
                        }>
                            <Icon name="copy" size=15 />
                        </button>
                        <button
                            type="button"
                            title="Paste edit settings"
                            disabled=move || !has_clipboard.get()
                            on:click=move |_| {
                                if let Some(clip) = load_clipboard_settings() {
                                    let cur_crop = st.get_untracked().crop;
                                    let cur_snaps = st.get_untracked().snapshots;
                                    let mut next = clip;
                                    next.crop = cur_crop;
                                    next.snapshots = cur_snaps;
                                    st.set(next);
                                    toast.set(Some(("Pasted edit settings".to_string(), false)));
                                }
                            }
                        >
                            <Icon name="paste" size=15 />
                        </button>
                        <button type="button" title="Rotate 90°" on:click=move |_| st.update(|s| s.crop.rotation = (s.crop.rotation + 90.0) % 360.0)>
                            <Icon name="rotateCw" size=16 />
                        </button>
                        <button type="button" title="Auto Tone (Lightroom)" on:click=move |_| auto_adjust.run(())>
                            <Icon name="wand" size=16 />
                        </button>
                    </div>
                    <button type="button" class="ed-done-btn" data-testid="editor-done-btn" disabled=move || busy.get() on:click=handle_done>
                        {move || if busy.get() { "Saving…" } else { "Done" }}
                    </button>
                </div>

                {move || menu_open.get().then(|| view! {
                    <div class="ed-menu" role="menu" data-testid="editor-more-menu">
                        <button type="button" role="menuitem" data-testid="editor-cancel-btn" on:click=move |_| on_close.run(())>
                            <Icon name="x" size=13 />"Cancel & Discard"
                        </button>
                        <button type="button" role="menuitem" on:click=move |_| {
                            save_clipboard_settings(&st.get_untracked());
                            has_clipboard.set(true);
                            menu_open.set(false);
                            toast.set(Some(("Copied all Develop settings".to_string(), false)));
                        }>
                            <Icon name="copy" size=13 />"Copy Edit Settings"
                        </button>
                    </div>
                })}
            </div>

            <div class="ed-body">
                <div class=move || {
                    let c = st.get().mode == EditorMode::Crop;
                    format!("ed-stage{}{}", if c { " is-crop" } else { "" }, if comparing.get() { " is-comparing" } else { "" })
                }>
                    <div
                        class="ed-frame"
                        style=move || {
                            let s = st.get();
                            let deg = s.crop.rotation + s.crop.straighten;
                            let sx = if s.crop.flip_h { -1 } else { 1 };
                            let sy = if s.crop.flip_v { -1 } else { 1 };
                            format!("transform: scaleX({sx}) scaleY({sy}) rotate({deg:.1}deg) scale({:.3})", s.zoom)
                        }
                    >
                        <img
                            node_ref=img_ref
                            class="ed-img"
                            src=src_url
                            alt=""
                            crossorigin="anonymous"
                            style=move || {
                                let hide = canvas_ready.get() && !comparing.get();
                                if hide {
                                    "display:none".to_string()
                                } else {
                                    clip_style()
                                }
                            }
                            on:load=move |_| {
                                img_loaded.set(true);
                                if let Some(el) = img_ref.get() {
                                    let h_img: &web_sys::HtmlImageElement = &el;
                                    if let Some(buf) = build_preview_buffer(h_img) {
                                        base_pixels.set_value(Some(buf));
                                        schedule_preview_render.run(());
                                    }
                                }
                            }
                            on:click=move |ev: web_sys::MouseEvent| {
                                if let Some(el) = img_ref.get() {
                                    let rel: &web_sys::Element = &el;
                                    stage_click(ev, rel);
                                }
                            }
                        />
                        <canvas
                            node_ref=preview_canvas_ref
                            class="ed-img ed-preview-canvas"
                            style=move || {
                                let show = canvas_ready.get() && !comparing.get();
                                if show {
                                    clip_style()
                                } else {
                                    "display:none".to_string()
                                }
                            }
                            on:click=move |ev: web_sys::MouseEvent| {
                                if let Some(el) = preview_canvas_ref.get() {
                                    let rel: &web_sys::Element = &el;
                                    stage_click(ev, rel);
                                }
                            }
                        />
                    </div>

                    {move || comparing.get().then(|| view! {
                        <div class="ed-compare-pill">"Original"</div>
                    })}
                    {on_step_media.map(|step_cb| view! {
                        <div class="ed-filmstrip-bar">
                            <button type="button" class="ed-mini-pill" on:click=move |_| step_cb.run(-1)>
                                <Icon name="chevronLeft" size=12 />"Prev Photo"
                            </button>
                            <span class="ed-caption-mini">{initial_detail.filename.clone()}</span>
                            <button type="button" class="ed-mini-pill" on:click=move |_| step_cb.run(1)>
                                "Next Photo"<Icon name="chevronRight" size=12 />
                            </button>
                        </div>
                    })}
                    {move || show_info.get().then(|| view! {
                        <div class="ed-info-pop" role="note">
                            <b>{initial_detail.filename.clone()}</b>
                            <span>{format!("{} × {}", initial_detail.width, initial_detail.height)}</span>
                        </div>
                    })}
                    {move || (!img_loaded.get()).then(|| view! { <div class="ed-toast">"Loading photo…"</div> })}
                </div>

                <aside class="ed-inspector">
                    {
                        let mode_memo = Memo::new(move |_| st.get().mode);
                        let light_more = Memo::new(move |_| st.get().sections.get("light").map(|x| x.options_open).unwrap_or(false));
                        let color_more = Memo::new(move |_| st.get().sections.get("color").map(|x| x.options_open).unwrap_or(false));
                        move || match mode_memo.get() {
                        EditorMode::Adjust => view! {
                            <>
                                <div class="ed-insp-head">
                                    <span class="ed-insp-title">"Develop · Lightroom Engine"</span>
                                    <i class="ed-rule" />
                                </div>

                                <div class="ed-quick-bar">
                                    <button type="button" class="ed-quick-btn" data-testid="editor-auto-btn" on:click=move |_| auto_adjust.run(())>"Auto"</button>
                                    <button
                                        type="button"
                                        data-testid="editor-bw-btn"
                                        class=move || if st.get().bw_mode { "ed-quick-btn is-on" } else { "ed-quick-btn" }
                                        on:click=move |_| st.update(|s| s.bw_mode = !s.bw_mode)
                                    >"B&W"</button>
                                    <button
                                        type="button"
                                        data-testid="editor-hdr-btn"
                                        class=move || if st.get().hdr_mode { "ed-quick-btn is-on" } else { "ed-quick-btn" }
                                        on:click=move |_| st.update(|s| s.hdr_mode = !s.hdr_mode)
                                    >"HDR"</button>
                                    <select
                                        class="ed-profile-select"
                                        aria-label="Color Profile"
                                        prop:value=move || st.get().profile
                                        on:change=move |ev| {
                                            let p = event_target_value(&ev);
                                            st.update(|s| s.profile = p);
                                        }
                                    >
                                        {LIGHTROOM_PROFILES.iter().map(|&p| view! { <option value=p>{p}</option> }).collect_view()}
                                    </select>
                                </div>

                                <InspectorSection id="light" title="Light" icon="colorWheel" st=st has_options=true on_auto=auto_adjust>
                                    {make_val_slider(st, SliderDef { key: "exposure", label: "Exposure", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "contrast", label: "Contrast", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "highlights", label: "Highlights", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "shadows", label: "Shadows", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "whites", label: "Whites", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "blacks", label: "Blacks", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {move || light_more.get().then(|| view! {
                                        <>
                                            {make_val_slider(st, SliderDef { key: "brilliance", label: "Brilliance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                            {make_val_slider(st, SliderDef { key: "brightness", label: "Brightness", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                        </>
                                    })}
                                </InspectorSection>

                                <InspectorSection id="curves" title="Tone Curve" icon="curveBox" st=st has_auto=false>
                                    <CurvesWidget st=st src_url=src_url />
                                </InspectorSection>

                                <InspectorSection id="color" title="Color & White Balance" icon="dropper" st=st has_options=true has_auto=false>
                                    {make_val_slider(st, SliderDef { key: "warmth", label: "Temp", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "tint", label: "Tint", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "vibrance", label: "Vibrance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "saturation", label: "Saturation", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {move || color_more.get().then(|| view! {
                                        {make_val_slider(st, SliderDef { key: "cast", label: "Color Cast", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    })}
                                </InspectorSection>

                                <InspectorSection id="colorMixer" title="Color Mixer & Point" icon="selectiveColor" st=st has_auto=false>
                                    <ColorMixerSection st=st />
                                </InspectorSection>

                                <InspectorSection id="colorGrading" title="Color Grading" icon="halfCircle" st=st has_auto=false>
                                    <ColorGradingSection st=st />
                                </InspectorSection>

                                <InspectorSection id="effects" title="Effects" icon="definition" st=st has_auto=false>
                                    {make_val_slider(st, SliderDef { key: "texture", label: "Texture", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "clarity", label: "Clarity", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "dehaze", label: "Dehaze", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "glow", label: "Glow", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "fade", label: "Fade", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "halation", label: "Halation", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "vignetteAmount", label: "Vignette", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                    {make_val_slider(st, SliderDef { key: "vignetteMidpoint", label: "Midpoint", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "vignetteFeather", label: "Feather", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "grainAmount", label: "Grain", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "grainSize", label: "Grain Size", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "frameBorder", label: "Gallery Frame", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                </InspectorSection>

                                <InspectorSection id="detail" title="Detail" icon="triangleBlade" st=st has_auto=false>
                                    {make_val_slider(st, SliderDef { key: "sharpenIntensity", label: "Sharpening", min: 0.0, max: 150.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "sharpenRadius", label: "Radius", min: 0.5, max: 3.0, step: 0.1, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "sharpenDetail", label: "Detail", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "sharpenMasking", label: "Masking", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "noiseAmount", label: "Noise Reduction", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "noiseColor", label: "Color Noise NR", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                </InspectorSection>

                                <InspectorSection id="optics" title="Optics" icon="camera" st=st has_auto=false>
                                    <button
                                        type="button"
                                        class=move || if st.get().remove_ca { "ed-tool-chip is-on" } else { "ed-tool-chip" }
                                        on:click=move |_| st.update(|s| s.remove_ca = !s.remove_ca)
                                    >
                                        <Icon name="check" size=12 />"Remove Chromatic Aberration"
                                    </button>
                                    {make_val_slider(st, SliderDef { key: "defringe", label: "Defringe", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "distortion", label: "Distortion", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                                </InspectorSection>

                                <InspectorSection id="lensBlur" title="Lens Blur" icon="lensBlur" st=st has_auto=false>
                                    {make_val_slider(st, SliderDef { key: "lensBlurAmount", label: "Blur Amount", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                                    {make_val_slider(st, SliderDef { key: "lensFocalRange", label: "Focal Range", min: 5.0, max: 95.0, step: 1.0, bipolar: false }, "default")}
                                    <div class="ed-subtabs">
                                        {BOKEH_SHAPES.iter().map(|&b| view! {
                                            <button
                                                type="button"
                                                class=move || if st.get().lens_bokeh == b { "is-active" } else { "" }
                                                on:click=move |_| st.update(|s| s.lens_bokeh = b.to_string())
                                            >{b}</button>
                                        }).collect_view()}
                                    </div>
                                </InspectorSection>

                                <InspectorSection id="snapshots" title="Snapshots & Versions" icon="snapshot" st=st has_auto=false>
                                    <SnapshotsSection st=st />
                                </InspectorSection>

                                <button
                                    type="button"
                                    class="ed-reset-all"
                                    disabled=move || !any_edited(&st.get())
                                    on:click=move |_| st.set(default_editor_state())
                                >"Reset Adjustments"</button>
                            </>
                        }.into_any(),

                        EditorMode::Filters => view! {
                            <LooksPanel
                                st=st
                                src_url=src_url
                                on_customise=Callback::new(move |_| st.update(|s| s.mode = EditorMode::Adjust))
                                on_toast=Callback::new(move |m| toast.set(Some(m)))
                            />
                        }.into_any(),

                        EditorMode::Crop => view! {
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Crop & Geometry"</span><i class="ed-rule" /></div>
                                <div style="padding:10px 16px 14px;display:flex;flex-direction:column;gap:8px">
                                    <div class="ed-crop-rows">
                                        <EdSlider
                                            def=SliderDef { key: "straighten", label: "Straighten", min: -45.0, max: 45.0, step: 0.1, bipolar: true }
                                            value=Signal::derive(move || st.get().crop.straighten)
                                            variant="crop"
                                            icon_name="straightenIcon"
                                            on_change=move |v| st.update(|s| s.crop.straighten = v)
                                        />
                                        <EdSlider
                                            def=SliderDef { key: "vertical", label: "Vertical", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                            value=Signal::derive(move || st.get().crop.vertical)
                                            variant="crop"
                                            icon_name="tiltV"
                                            on_change=move |v| st.update(|s| s.crop.vertical = v)
                                        />
                                        <EdSlider
                                            def=SliderDef { key: "horizontal", label: "Horizontal", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                            value=Signal::derive(move || st.get().crop.horizontal)
                                            variant="crop"
                                            icon_name="tiltH"
                                            on_change=move |v| st.update(|s| s.crop.horizontal = v)
                                        />
                                        <button type="button" class="ed-plain-row" on:click=move |_| st.update(|s| s.crop.flip_h = !s.crop.flip_h)>
                                            <span class="ed-row-ic"><Icon name="flipH" size=14 /></span>"Flip Horizontal"
                                        </button>
                                        <button type="button" class="ed-plain-row" on:click=move |_| aspect_open.update(|v| *v = !*v)>
                                            <span class="ed-row-ic"><Icon name="cropMarks" size=14 /></span>"Aspect"
                                            <span class="ed-row-chev"><Icon name="chevronDown" size=9 /></span>
                                        </button>
                                        {move || aspect_open.get().then(|| view! {
                                            <div class="ed-aspect-list">
                                                {ASPECT_RATIOS.iter().map(|&a| view! {
                                                    <button
                                                        type="button"
                                                        class=move || if st.get().crop.aspect == a { "ed-aspect-item is-on" } else { "ed-aspect-item" }
                                                        on:click=move |_| st.update(|s| {
                                                            s.crop.aspect = a.to_string();
                                                            if let Some(ar) = aspect_ratio_value(a, orig_ar) {
                                                                s.crop.rect = fit_aspect_crop(initial_detail.width as f64, initial_detail.height as f64, ar);
                                                            }
                                                        })
                                                    >
                                                        <span class="ed-ck"><Icon name="check" size=11 /></span>{a}
                                                    </button>
                                                }).collect_view()}
                                            </div>
                                        })}
                                    </div>
                                    <div class="ed-crop-foot">
                                        <button type="button" on:click=auto_straighten>"Auto Straighten"</button>
                                        <button type="button" on:click=move |_| st.update(|s| s.crop = CropState::default())>"Reset"</button>
                                    </div>
                                </div>
                            </>
                        }.into_any(),

                        EditorMode::Tools => view! {
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Masking & Retouch"</span><i class="ed-rule" /></div>
                                <div style="padding:10px 16px;display:flex;flex-direction:column;gap:8px">
                                    <MaskingSection st=st />
                                    <div class="ed-caption-mini" style="margin-top:6px">"Healing, Red-Eye & Transform"</div>
                                    <button
                                        type="button"
                                        class=move || if picking_retouch.get() { "ed-tool-row is-on" } else { "ed-tool-row" }
                                        on:click=move |_| {
                                            picking_red_eye.set(false);
                                            picking_retouch.update(|v| *v = !*v);
                                        }
                                    >
                                        <span class="ed-row-ic"><Icon name="wand" size=14 /></span>
                                        {move || if picking_retouch.get() { "Heal Tool (Click Photo)" } else { "Spot Heal / Blemish" }}
                                    </button>
                                    <button
                                        type="button"
                                        class=move || if picking_red_eye.get() { "ed-tool-row is-on" } else { "ed-tool-row" }
                                        on:click=move |_| {
                                            picking_retouch.set(false);
                                            picking_red_eye.update(|v| *v = !*v);
                                        }
                                    >
                                        <span class="ed-row-ic"><Icon name="eye" size=14 /></span>
                                        {move || if picking_red_eye.get() { "Red-Eye (Click Photo)" } else { "Red-Eye Correction" }}
                                    </button>
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.flip_h = !s.crop.flip_h)>
                                        <span class="ed-row-ic"><Icon name="flipH" size=14 /></span>"Flip Horizontal"
                                    </button>
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.flip_v = !s.crop.flip_v)>
                                        <span class="ed-row-ic"><Icon name="flipV" size=14 /></span>"Flip Vertical"
                                    </button>
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.rotation = (s.crop.rotation + 90.0) % 360.0)>
                                        <span class="ed-row-ic"><Icon name="rotateCw" size=14 /></span>"Rotate 90°"
                                    </button>
                                    {move || (!st.get().red_eye_spots.is_empty() || !st.get().retouch_spots.is_empty()).then(|| view! {
                                        <button type="button" class="ed-reset-all" on:click=move |_| st.update(|s| {
                                            s.red_eye_spots.clear();
                                            s.retouch_spots.clear();
                                        })>"Clear All Heal & Red-Eye Spots"</button>
                                    })}
                                </div>
                            </>
                        }.into_any(),
                    }}
                </aside>
            </div>

            {move || toast.get().map(|(msg, is_err)| view! {
                <div class=if is_err { "ed-toast is-error" } else { "ed-toast" } role="status">{msg}</div>
            })}
        </div>
    }
}

use leptos::prelude::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use wasm_bindgen::closure::Closure;
use wasm_bindgen::JsCast;

struct ActiveWindowDrag {
    p_move: Closure<dyn FnMut(web_sys::PointerEvent)>,
    m_move: Closure<dyn FnMut(web_sys::MouseEvent)>,
    p_up: Closure<dyn FnMut(web_sys::PointerEvent)>,
    m_up: Closure<dyn FnMut(web_sys::MouseEvent)>,
    p_cancel: Closure<dyn FnMut(web_sys::PointerEvent)>,
}

/// Attaches smooth window-level drag listeners (pointer + mouse fallback) cleanly without
/// requiring fragile `setPointerCapture` across WKWebView scroll containers.
fn install_window_drag<FMove, FEnd>(on_move: FMove, on_end: FEnd)
where
    FMove: FnMut(f64, f64) + 'static,
    FEnd: FnMut() + 'static,
{
    let Some(win) = web_sys::window() else {
        return;
    };
    let move_fn = Rc::new(RefCell::new(on_move));
    let end_fn = Rc::new(RefCell::new(on_end));
    let last_xy = Rc::new(Cell::new((f64::NAN, f64::NAN)));
    let holder: Rc<RefCell<Option<ActiveWindowDrag>>> = Rc::new(RefCell::new(None));

    let teardown = {
        let holder = Rc::clone(&holder);
        let end_fn = Rc::clone(&end_fn);
        move || {
            if let Some(d) = holder.borrow_mut().take() {
                if let Some(w) = web_sys::window() {
                    let _ = w.remove_event_listener_with_callback("pointermove", d.p_move.as_ref().unchecked_ref());
                    let _ = w.remove_event_listener_with_callback("mousemove", d.m_move.as_ref().unchecked_ref());
                    let _ = w.remove_event_listener_with_callback("pointerup", d.p_up.as_ref().unchecked_ref());
                    let _ = w.remove_event_listener_with_callback("mouseup", d.m_up.as_ref().unchecked_ref());
                    let _ = w.remove_event_listener_with_callback("pointercancel", d.p_cancel.as_ref().unchecked_ref());
                    let drop_cb = Closure::once(move || drop(d));
                    let _ = w.set_timeout_with_callback_and_timeout_and_arguments_0(
                        drop_cb.as_ref().unchecked_ref(),
                        0,
                    );
                    drop_cb.forget();
                }
            }
            if let Ok(mut f) = end_fn.try_borrow_mut() {
                f();
            }
        }
    };

    let p_move = {
        let move_fn = Rc::clone(&move_fn);
        let last_xy = Rc::clone(&last_xy);
        Closure::<dyn FnMut(web_sys::PointerEvent)>::new(move |ev: web_sys::PointerEvent| {
            let x = ev.client_x() as f64;
            let y = ev.client_y() as f64;
            if last_xy.get() == (x, y) {
                return;
            }
            last_xy.set((x, y));
            if let Ok(mut f) = move_fn.try_borrow_mut() {
                f(x, y);
            }
        })
    };
    let m_move = {
        let move_fn = Rc::clone(&move_fn);
        let last_xy = Rc::clone(&last_xy);
        Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |ev: web_sys::MouseEvent| {
            let x = ev.client_x() as f64;
            let y = ev.client_y() as f64;
            if last_xy.get() == (x, y) {
                return;
            }
            last_xy.set((x, y));
            if let Ok(mut f) = move_fn.try_borrow_mut() {
                f(x, y);
            }
        })
    };
    let p_up = {
        let td = teardown.clone();
        Closure::<dyn FnMut(web_sys::PointerEvent)>::new(move |_| td())
    };
    let m_up = {
        let td = teardown.clone();
        Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |_| td())
    };
    let p_cancel = {
        let td = teardown;
        Closure::<dyn FnMut(web_sys::PointerEvent)>::new(move |_| td())
    };

    let _ = win.add_event_listener_with_callback("pointermove", p_move.as_ref().unchecked_ref());
    let _ = win.add_event_listener_with_callback("mousemove", m_move.as_ref().unchecked_ref());
    let _ = win.add_event_listener_with_callback("pointerup", p_up.as_ref().unchecked_ref());
    let _ = win.add_event_listener_with_callback("mouseup", m_up.as_ref().unchecked_ref());
    let _ = win.add_event_listener_with_callback("pointercancel", p_cancel.as_ref().unchecked_ref());

    *holder.borrow_mut() = Some(ActiveWindowDrag {
        p_move,
        m_move,
        p_up,
        m_up,
        p_cancel,
    });
}

use crate::icons::Icon;
use crate::views::editor_state::{
    apply_named_look, create_linear_mask, create_radial_mask, default_editor_state,
    find_discover_look, is_section_enabled, load_custom_looks, load_favorite_looks,
    load_last_edits, look_recipe_json, parse_saved_state, save_custom_looks, toggle_favorite_look,
    CurvePoint, EditSnapshot, EditorMode, EditorState, SavedLook, SectionState, SliderDef,
    DISCOVER_LOOKS, MIXER_CHANNELS,
};
use crate::wasm_dsp::{compute_rgb_histogram_64, curve_lut};

pub fn format_slider_val(def: SliderDef, value: f64) -> String {
    if matches!(def.key, "straighten" | "vertical" | "horizontal") {
        format!("{value:.1}°")
    } else if matches!(def.key, "sharpenRadius") {
        format!("{value:.1}")
    } else if def.min < 0.0 && value > 0.0 {
        format!("+{value:.0}")
    } else {
        format!("{value:.0}")
    }
}

#[component]
pub fn EdSlider(
    def: SliderDef,
    value: Signal<f64>,
    #[prop(into)] on_change: Callback<f64>,
    #[prop(default = "default")] variant: &'static str,
    #[prop(default = "")] icon_name: &'static str,
) -> impl IntoView {
    let track_ref = NodeRef::<leptos::html::Div>::new();
    let dragging = RwSignal::new(false);

    let apply_x = move |client_x: f64| {
        let Some(el) = track_ref.get() else {
            return;
        };
        let rect = el.get_bounding_client_rect();
        let ratio = if rect.width() > 0.0 {
            ((client_x - rect.left()) / rect.width()).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let raw = def.min + ratio * (def.max - def.min);
        let stepped = ((raw / def.step).round() * def.step).clamp(def.min, def.max);
        on_change.run(stepped);
    };

    let cls = move || {
        let vcls = match variant {
            "crop" => "ed-crop-slider",
            "ticks" => "ed-slider--ticks",
            other => other,
        };
        if dragging.get() {
            format!("ed-slider {vcls} is-dragging")
        } else {
            format!("ed-slider {vcls}")
        }
    };

    let geom = move || {
        let v = value.get().clamp(def.min, def.max);
        let pct = ((v - def.min) / (def.max - def.min).max(1e-6)) * 100.0;
        let (fl, fw) = if !def.bipolar {
            (0.0, pct)
        } else {
            let mid = (def.min + def.max) / 2.0;
            if v >= mid {
                (50.0, ((v - mid) / (def.max - mid).max(1e-6)) * 50.0)
            } else {
                let s = ((mid - v) / (mid - def.min).max(1e-6)) * 50.0;
                (50.0 - s, s)
            }
        };
        (pct, fl, fw, v)
    };

    view! {
        <div
            node_ref=track_ref
            class=cls
            role="slider"
            tabindex="0"
            aria-label=def.label
            on:dblclick=move |_| {
                let reset_v = if def.bipolar { (def.min + def.max) * 0.5 } else { def.min.max(0.0) };
                on_change.run(reset_v);
            }
            on:pointerdown=move |ev: web_sys::PointerEvent| {
                ev.prevent_default();
                dragging.set(true);
                apply_x(ev.client_x() as f64);
                install_window_drag(
                    move |cx, _cy| apply_x(cx),
                    move || dragging.set(false),
                );
            }
        >
            {(!icon_name.is_empty()).then(|| view! { <span class="ed-crop-ic"><Icon name=icon_name size=14 /></span> })}
            <div class="ed-slider-fill" style=move || {
                let (_, fl, fw, _) = geom();
                format!("left:{fl:.2}%;width:{fw:.2}%")
            } />
            {def.bipolar.then(|| view! { <span class="ed-slider-hairline" /> })}
            {(variant == "ticks").then(|| view! { <span class="ed-ticks" /> })}
            <span class=if variant == "ticks" { "ed-slider-label is-chip" } else { "ed-slider-label" }>{def.label}</span>
            <span class="ed-slider-value">{move || format_slider_val(def, geom().3)}</span>
            <div class="ed-slider-thumb" style=move || format!("left:{:.2}%", geom().0) />
        </div>
    }
}

pub fn make_val_slider(st: RwSignal<EditorState>, def: SliderDef, variant: &'static str) -> impl IntoView {
    let key = def.key;
    let sig = Signal::derive(move || st.get().values.get(key).copied().unwrap_or(0.0));
    view! {
        <EdSlider
            def=def
            value=sig
            variant=variant
            on_change=move |v| st.update(|s| {
                s.values.insert(key.to_string(), v);
            })
        />
    }
}

#[component]
pub fn InspectorSection(
    id: &'static str,
    title: &'static str,
    icon: &'static str,
    st: RwSignal<EditorState>,
    #[prop(default = true)] has_auto: bool,
    #[prop(default = false)] has_options: bool,
    #[prop(optional)] on_auto: Option<Callback<()>>,
    #[prop(optional)] on_reset: Option<Callback<()>>,
    children: Children,
) -> impl IntoView {
    let sec = move || {
        st.get().sections.get(id).cloned().unwrap_or(SectionState {
            open: true,
            enabled: true,
            auto: false,
            options_open: false,
        })
    };

    view! {
        <section class=move || if sec().open { "ed-section is-open" } else { "ed-section" } data-section=id>
            <button
                type="button"
                class="ed-sec-head"
                on:click=move |_| st.update(|s| {
                    if let Some(entry) = s.sections.get_mut(id) {
                        entry.open = !entry.open;
                    }
                })
            >
                <span class="ed-chev"><Icon name="chevronDown" size=9 /></span>
                <span class="ed-sec-ic"><Icon name=icon size=14 /></span>
                <span class="ed-sec-title">{title}</span>
                <span class="ed-sec-tools" on:click=move |ev| ev.stop_propagation()>
                    <button
                        type="button"
                        class="ed-reset-btn"
                        title=format!("Reset {title}")
                        on:click=move |_| {
                            if let Some(cb) = on_reset {
                                cb.run(());
                            } else {
                                let defaults = default_editor_state();
                                st.update(|s| {
                                    for k in crate::views::editor_state::section_keys(id) {
                                        let v = defaults.values.get(*k).copied().unwrap_or(0.0);
                                        s.values.insert((*k).to_string(), v);
                                    }
                                    if id == "curves" {
                                        s.curves = Default::default();
                                    } else if id == "redEye" {
                                        s.red_eye_spots.clear();
                                    } else if id == "colorMixer" {
                                        s.mixer = [Default::default(); 8];
                                        s.point_color_hue_shift = 0.0;
                                        s.point_color_sat_scale = 0.0;
                                        s.point_color_lum_scale = 0.0;
                                    } else if id == "colorGrading" {
                                        s.grade_shadows = Default::default();
                                        s.grade_midtones = Default::default();
                                        s.grade_highlights = Default::default();
                                        s.grade_blending = 50.0;
                                        s.grade_balance = 0.0;
                                    } else if id == "optics" {
                                        s.remove_ca = false;
                                    }
                                    if let Some(entry) = s.sections.get_mut(id) {
                                        entry.auto = false;
                                    }
                                });
                            }
                        }
                    >
                        <Icon name="refresh" size=13 />
                    </button>
                    {has_auto.then(|| view! {
                        <button
                            type="button"
                            class=move || if sec().auto { "ed-auto-chip is-on" } else { "ed-auto-chip" }
                            on:click=move |_| {
                                if let Some(cb) = on_auto {
                                    cb.run(());
                                } else {
                                    st.update(|s| {
                                        if let Some(entry) = s.sections.get_mut(id) {
                                            entry.auto = !entry.auto;
                                        }
                                    });
                                }
                            }
                        >"AUTO"</button>
                    })}
                    <button
                        type="button"
                        class=move || if is_section_enabled(&st.get(), id) { "ed-toggle is-on" } else { "ed-toggle" }
                        on:click=move |_| st.update(|s| {
                            if let Some(entry) = s.sections.get_mut(id) {
                                entry.enabled = !entry.enabled;
                            }
                        })
                    >
                        <Icon name="check" size=9 />
                    </button>
                </span>
            </button>
            <div class="ed-sec-body">
                {children()}
                {has_options.then(|| view! {
                    <button
                        type="button"
                        class=move || if sec().options_open { "ed-options is-open" } else { "ed-options" }
                        on:click=move |_| st.update(|s| {
                            if let Some(entry) = s.sections.get_mut(id) {
                                entry.options_open = !entry.options_open;
                            }
                        })
                    >
                        "More"<Icon name="chevronRight" size=8 />
                    </button>
                })}
            </div>
        </section>
    }
}

#[component]
pub fn CurvesWidget(st: RwSignal<EditorState>, src_url: Signal<String>) -> impl IntoView {
    let box_ref = NodeRef::<leptos::html::Div>::new();
    let hist_canvas_ref = NodeRef::<leptos::html::Canvas>::new();
    let drag_idx = RwSignal::new(None::<usize>);

    Effect::new(move |_| {
        let src = src_url.get();
        if src.is_empty() {
            return;
        }
        let Ok(img_el) = web_sys::HtmlImageElement::new() else {
            return;
        };
        img_el.set_cross_origin(Some("anonymous"));
        let canvas_ref = hist_canvas_ref;
        let img_clone = img_el.clone();
        let onload = Closure::<dyn FnMut()>::new(move || {
            let Some(cv) = canvas_ref.get() else {
                return;
            };
            let cv_el: &web_sys::HtmlCanvasElement = &cv;
            cv_el.set_width(256);
            cv_el.set_height(200);
            let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
                return;
            };
            let Ok(off_raw) = doc.create_element("canvas") else {
                return;
            };
            let Ok(off) = off_raw.dyn_into::<web_sys::HtmlCanvasElement>() else {
                return;
            };
            off.set_width(256);
            off.set_height(256);
            let Ok(Some(octx_obj)) = off.get_context("2d") else {
                return;
            };
            let Ok(octx) = octx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() else {
                return;
            };
            if octx
                .draw_image_with_html_image_element_and_dw_and_dh(&img_clone, 0.0, 0.0, 256.0, 256.0)
                .is_err()
            {
                return;
            }
            let Ok(img_data) = octx.get_image_data(0.0, 0.0, 256.0, 256.0) else {
                return;
            };
            let raw = img_data.data();
            let (r, g, b) = compute_rgb_histogram_64(&raw);
            let peak = (*r.iter().chain(g.iter()).chain(b.iter()).max().unwrap_or(&1)).max(1) as f64;
            let Ok(Some(cctx_obj)) = cv_el.get_context("2d") else {
                return;
            };
            let Ok(ctx) = cctx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() else {
                return;
            };
            ctx.clear_rect(0.0, 0.0, 256.0, 200.0);
            for (arr, color) in [
                (&r, "rgba(255, 92, 92, 0.34)"),
                (&g, "rgba(96, 235, 130, 0.30)"),
                (&b, "rgba(108, 158, 255, 0.34)"),
            ] {
                ctx.begin_path();
                ctx.move_to(0.0, 200.0);
                for (i, &v) in arr.iter().enumerate() {
                    let x = (i as f64 / 63.0) * 256.0;
                    let y = 200.0 - (v as f64 / peak) * 194.0 - 2.0;
                    ctx.line_to(x, y);
                }
                ctx.line_to(256.0, 200.0);
                ctx.close_path();
                ctx.set_fill_style_str(color);
                ctx.fill();
            }
        });
        img_el.set_onload(Some(onload.as_ref().unchecked_ref()));
        onload.forget();
        img_el.set_src(&src);
    });

    let curve_mode = Memo::new(move |_| st.get().curve_mode);
    let active_pts = move || -> Vec<CurvePoint> {
        let s = st.get_untracked();
        match s.curves.active.as_str() {
            "red" => s.curves.red,
            "green" => s.curves.green,
            "blue" => s.curves.blue,
            _ => s.curves.rgb,
        }
    };
    let active_pts_reactive = move || -> Vec<CurvePoint> {
        let s = st.get();
        match s.curves.active.as_str() {
            "red" => s.curves.red,
            "green" => s.curves.green,
            "blue" => s.curves.blue,
            _ => s.curves.rgb,
        }
    };

    let set_pts = move |next: Vec<CurvePoint>| {
        st.update(|s| match s.curves.active.as_str() {
            "red" => s.curves.red = next,
            "green" => s.curves.green = next,
            "blue" => s.curves.blue = next,
            _ => s.curves.rgb = next,
        });
    };

    let path_d = move || -> String {
        let pts: Vec<(f32, f32)> = active_pts_reactive().into_iter().map(|p| (p.x, p.y)).collect();
        let lut = curve_lut(&pts);
        let mut d = String::new();
        for i in 0..=64usize {
            let x = (i as f64 / 64.0) * 100.0;
            let li = ((i as f64 / 64.0) * 255.0).round().min(255.0) as usize;
            let y = (1.0 - (lut[li] as f64) / 255.0) * 100.0;
            if i == 0 {
                d.push_str(&format!("M{x:.2},{y:.2} "));
            } else {
                d.push_str(&format!("L{x:.2},{y:.2} "));
            }
        }
        d
    };

    let apply_curve_drag = move |idx: usize, client_x: f64, client_y: f64| {
        let Some(el) = box_ref.get_untracked() else {
            return;
        };
        let r = el.get_bounding_client_rect();
        let raw_x = ((client_x - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
        let raw_y = (1.0 - (client_y - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
        let mut pts = active_pts();
        let len = pts.len();
        if idx >= len {
            return;
        }
        let clamped_x = if idx == 0 {
            0.0
        } else if idx + 1 == len {
            1.0
        } else {
            let lo = pts[idx - 1].x + 0.015;
            let hi = pts[idx + 1].x - 0.015;
            raw_x.clamp(lo, hi.max(lo))
        };
        pts[idx].x = clamped_x;
        pts[idx].y = raw_y;
        set_pts(pts);
    };

    view! {
        <div class="ed-subtabs">
            <button
                type="button"
                class=move || if curve_mode.get() == "point" { "is-active" } else { "" }
                on:click=move |_| st.update(|s| s.curve_mode = "point".to_string())
            >"Point Curve"</button>
            <button
                type="button"
                class=move || if curve_mode.get() == "parametric" { "is-active" } else { "" }
                on:click=move |_| st.update(|s| s.curve_mode = "parametric".to_string())
            >"Parametric"</button>
        </div>

        {move || if curve_mode.get() == "parametric" {
            view! {
                <div style="display:flex;flex-direction:column;gap:6px">
                    {make_val_slider(st, SliderDef { key: "parametricHighlights", label: "Highlights", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                    {make_val_slider(st, SliderDef { key: "parametricLights", label: "Lights", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                    {make_val_slider(st, SliderDef { key: "parametricDarks", label: "Darks", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                    {make_val_slider(st, SliderDef { key: "parametricShadows", label: "Shadows", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default")}
                </div>
            }.into_any()
        } else {
            view! {
                <div class="ed-curves-wrap">
                    <div class="ed-curve-toolbar">
                        <div class="ed-curve-ch">
                            {[("rgb", "RGB"), ("red", "R"), ("green", "G"), ("blue", "B")].into_iter().map(|(val, lbl)| {
                                view! {
                                    <button
                                        type="button"
                                        class=move || if st.get().curves.active == val { "is-on" } else { "" }
                                        on:click=move |_| st.update(|s| s.curves.active = val.to_string())
                                    >{lbl}</button>
                                }
                            }).collect_view()}
                        </div>
                        <button type="button" class="ed-pick-add" title="Add control point" on:click=move |_| {
                            let mut pts = active_pts();
                            for (px, py) in [(0.25f32, 0.25f32), (0.75, 0.75), (0.35, 0.65), (0.65, 0.35)] {
                                if !pts.iter().any(|p| (p.x - px).abs() < 0.05) {
                                    pts.push(CurvePoint { x: px, y: py });
                                    pts.sort_by(|a, b| a.x.total_cmp(&b.x));
                                    set_pts(pts);
                                    break;
                                }
                            }
                        }>
                            <Icon name="plus" size=12 />
                        </button>
                    </div>
                    <div
                        node_ref=box_ref
                        class="ed-histogram"
                        on:pointerdown=move |ev: web_sys::PointerEvent| {
                            ev.prevent_default();
                            let Some(el) = box_ref.get() else { return; };
                            let r = el.get_bounding_client_rect();
                            let x = ((ev.client_x() as f64 - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
                            let y = (1.0 - (ev.client_y() as f64 - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
                            let mut pts = active_pts();
                            let active_idx = if let Some(hit) = pts.iter().position(|p| (p.x - x).abs() < 0.07 && (p.y - y).abs() < 0.09) {
                                hit
                            } else {
                                let clamped_x = x.clamp(0.02, 0.98);
                                pts.push(CurvePoint { x: clamped_x, y });
                                pts.sort_by(|a, b| a.x.total_cmp(&b.x));
                                let pos = pts.iter().position(|p| (p.x - clamped_x).abs() < 1e-4 && (p.y - y).abs() < 1e-4).unwrap_or(1);
                                set_pts(pts);
                                pos
                            };
                            drag_idx.set(Some(active_idx));
                            install_window_drag(
                                move |cx, cy| apply_curve_drag(active_idx, cx, cy),
                                move || drag_idx.set(None),
                            );
                        }
                        on:dblclick=move |_| set_pts(vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 1.0, y: 1.0 }])
                    >
                        <canvas node_ref=hist_canvas_ref aria-hidden="true" />
                        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                            <line class="ed-curve-diag" x1="0" y1="100" x2="100" y2="0" />
                            <path class="ed-curve-line" d=path_d />
                            {move || active_pts_reactive().into_iter().map(|p| view! {
                                <circle
                                    class="ed-curve-pt"
                                    cx=format!("{:.2}", p.x * 100.0)
                                    cy=format!("{:.2}", (1.0 - p.y) * 100.0)
                                    r="2.4"
                                />
                            }).collect_view()}
                        </svg>
                    </div>
                </div>
            }.into_any()
        }}
    }
}

#[component]
pub fn ColorMixerSection(st: RwSignal<EditorState>) -> impl IntoView {
    view! {
        <div class="ed-swatch-pill ed-mixer-dots">
            {MIXER_CHANNELS.iter().enumerate().map(|(i, &(cname, chex))| view! {
                <button
                    type="button"
                    title=cname
                    class=move || if st.get().mixer_channel == i { "ed-swatch is-on" } else { "ed-swatch" }
                    on:click=move |_| st.update(|s| {
                        s.mixer_channel = i;
                        s.point_color_hue = fotosk_dsp::MIXER_HUE_CENTERS[i] as f64;
                    })
                >
                    <i style=format!("background:{chex}") />
                </button>
            }).collect_view()}
        </div>
        <div class="ed-caption-mini">
            {move || format!("{} Channel · HSL Mixer", MIXER_CHANNELS.get(st.get().mixer_channel).map(|x| x.0).unwrap_or("Red"))}
        </div>
        <EdSlider
            def=SliderDef { key: "mixerHue", label: "Hue", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || st.get().mixer[st.get().mixer_channel.min(7)].hue as f64)
            variant="sel-hue"
            on_change=move |v| st.update(|s| {
                let idx = s.mixer_channel.min(7);
                s.mixer[idx].hue = v as f32;
            })
        />
        <EdSlider
            def=SliderDef { key: "mixerSat", label: "Saturation", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || st.get().mixer[st.get().mixer_channel.min(7)].sat as f64)
            variant="sel-sat"
            on_change=move |v| st.update(|s| {
                let idx = s.mixer_channel.min(7);
                s.mixer[idx].sat = v as f32;
            })
        />
        <EdSlider
            def=SliderDef { key: "mixerLum", label: "Luminance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || st.get().mixer[st.get().mixer_channel.min(7)].lum as f64)
            variant="sel-lum"
            on_change=move |v| st.update(|s| {
                let idx = s.mixer_channel.min(7);
                s.mixer[idx].lum = v as f32;
            })
        />
        <div class="ed-caption-mini" style="margin-top:4px">"Point Color Range"</div>
        <EdSlider
            def=SliderDef { key: "pointRange", label: "Range", min: 0.0, max: 100.0, step: 1.0, bipolar: false }
            value=Signal::derive(move || st.get().point_color_range)
            variant="default"
            on_change=move |v| st.update(|s| s.point_color_range = v)
        />
        <EdSlider
            def=SliderDef { key: "pointShift", label: "Point Shift", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || st.get().point_color_hue_shift)
            variant="default"
            on_change=move |v| st.update(|s| s.point_color_hue_shift = v)
        />
    }
}

#[component]
pub fn ColorGradingSection(st: RwSignal<EditorState>) -> impl IntoView {
    let get_zone = move || {
        let s = st.get();
        match s.grade_zone {
            0 => s.grade_shadows,
            2 => s.grade_highlights,
            _ => s.grade_midtones,
        }
    };

    view! {
        <div class="ed-subtabs">
            {[(0usize, "Shadows"), (1, "Midtones"), (2, "Highlights")].into_iter().map(|(zi, lbl)| {
                view! {
                    <button
                        type="button"
                        class=move || if st.get().grade_zone == zi { "is-active" } else { "" }
                        on:click=move |_| st.update(|s| s.grade_zone = zi)
                    >{lbl}</button>
                }
            }).collect_view()}
        </div>
        <EdSlider
            def=SliderDef { key: "gradeHue", label: "Hue °", min: 0.0, max: 360.0, step: 1.0, bipolar: false }
            value=Signal::derive(move || get_zone().hue as f64)
            variant="sel-hue"
            on_change=move |v| st.update(|s| match s.grade_zone {
                0 => s.grade_shadows.hue = v as f32,
                2 => s.grade_highlights.hue = v as f32,
                _ => s.grade_midtones.hue = v as f32,
            })
        />
        <EdSlider
            def=SliderDef { key: "gradeSat", label: "Saturation", min: 0.0, max: 100.0, step: 1.0, bipolar: false }
            value=Signal::derive(move || get_zone().sat as f64)
            variant="sel-sat"
            on_change=move |v| st.update(|s| match s.grade_zone {
                0 => s.grade_shadows.sat = v as f32,
                2 => s.grade_highlights.sat = v as f32,
                _ => s.grade_midtones.sat = v as f32,
            })
        />
        <EdSlider
            def=SliderDef { key: "gradeLum", label: "Luminance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || get_zone().lum as f64)
            variant="sel-lum"
            on_change=move |v| st.update(|s| match s.grade_zone {
                0 => s.grade_shadows.lum = v as f32,
                2 => s.grade_highlights.lum = v as f32,
                _ => s.grade_midtones.lum = v as f32,
            })
        />
        <EdSlider
            def=SliderDef { key: "gradeBlend", label: "Blending", min: 0.0, max: 100.0, step: 1.0, bipolar: false }
            value=Signal::derive(move || st.get().grade_blending)
            variant="default"
            on_change=move |v| st.update(|s| s.grade_blending = v)
        />
        <EdSlider
            def=SliderDef { key: "gradeBalance", label: "Balance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
            value=Signal::derive(move || st.get().grade_balance)
            variant="default"
            on_change=move |v| st.update(|s| s.grade_balance = v)
        />
    }
}

#[component]
pub fn MaskingSection(st: RwSignal<EditorState>) -> impl IntoView {
    let sel_mask = Memo::new(move |_| st.get().selected_mask);
    let mask_count = Memo::new(move |_| st.get().masks.len());
    view! {
        <div class="ed-mask-actions">
            <button
                type="button"
                class="ed-tool-chip"
                on:click=move |_| st.update(|s| {
                    let idx = s.masks.len() + 1;
                    s.masks.push(create_radial_mask(idx));
                    s.selected_mask = Some(idx - 1);
                })
            >
                <Icon name="maskRadial" size=13 />"+ Radial Mask"
            </button>
            <button
                type="button"
                class="ed-tool-chip"
                on:click=move |_| st.update(|s| {
                    let idx = s.masks.len() + 1;
                    s.masks.push(create_linear_mask(idx));
                    s.selected_mask = Some(idx - 1);
                })
            >
                <Icon name="maskLinear" size=13 />"+ Linear Grad"
            </button>
        </div>

        <div class="ed-mask-list">
            {move || st.get().masks.into_iter().enumerate().map(|(mi, m)| {
                let is_sel = move || st.get().selected_mask == Some(mi);
                view! {
                    <div class=move || if is_sel() { "ed-mask-card is-on" } else { "ed-mask-card" }>
                        <button type="button" class="ed-mask-name" on:click=move |_| st.update(|s| s.selected_mask = Some(mi))>
                            {m.name}
                        </button>
                        <button
                            type="button"
                            class="ed-mask-mini"
                            title="Invert Mask"
                            on:click=move |_| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.invert = !mm.invert; })
                        >
                            {if m.invert { "Inv" } else { "Norm" }}
                        </button>
                        <button
                            type="button"
                            class="ed-mask-mini"
                            title="Delete Mask"
                            on:click=move |_| st.update(|s| {
                                if mi < s.masks.len() { s.masks.remove(mi); }
                                s.selected_mask = if s.masks.is_empty() { None } else { Some(0) };
                            })
                        >
                            <Icon name="x" size=10 />
                        </button>
                    </div>
                }
            }).collect_view()}
        </div>

        {move || {
            let _cnt = mask_count.get();
            sel_mask.get().and_then(|mi| {
                st.get_untracked().masks.get(mi).map(|m| {
                    let m_name = m.name.clone();
                    view! {
                        <div class="ed-mask-sliders">
                            <EdSlider
                                def=SliderDef { key: "mExp", label: "Exposure", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                value=Signal::derive(move || st.get().masks.get(mi).map(|x| x.exposure as f64).unwrap_or(0.0))
                                on_change=move |v| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.exposure = v as f32; })
                            />
                            <EdSlider
                                def=SliderDef { key: "mCon", label: "Contrast", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                value=Signal::derive(move || st.get().masks.get(mi).map(|x| x.contrast as f64).unwrap_or(0.0))
                                on_change=move |v| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.contrast = v as f32; })
                            />
                            <EdSlider
                                def=SliderDef { key: "mClar", label: "Clarity", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                value=Signal::derive(move || st.get().masks.get(mi).map(|x| x.clarity as f64).unwrap_or(0.0))
                                on_change=move |v| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.clarity = v as f32; })
                            />
                            <EdSlider
                                def=SliderDef { key: "mSat", label: "Saturation", min: -100.0, max: 100.0, step: 1.0, bipolar: true }
                                value=Signal::derive(move || st.get().masks.get(mi).map(|x| x.saturation as f64).unwrap_or(0.0))
                                on_change=move |v| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.saturation = v as f32; })
                            />
                            <EdSlider
                                def=SliderDef { key: "mFeather", label: "Feather", min: 5.0, max: 100.0, step: 1.0, bipolar: false }
                                value=Signal::derive(move || st.get().masks.get(mi).map(|x| x.feather as f64).unwrap_or(50.0))
                                on_change=move |v| st.update(|s| if let Some(mm) = s.masks.get_mut(mi) { mm.feather = v as f32; })
                            />
                            <div class="ed-caption-mini">{move || st.get().masks.get(mi).map(|mm| format!("{} · Center ({:.0}%, {:.0}%)", mm.name, mm.x1 * 100.0, mm.y1 * 100.0)).unwrap_or_else(|| m_name.clone())}</div>
                        </div>
                    }
                })
            })
        }}
    }
}

#[component]
pub fn SnapshotsSection(st: RwSignal<EditorState>) -> impl IntoView {
    let draft_name = RwSignal::new(String::new());
    view! {
        <div class="ed-snap-add">
            <input
                type="text"
                class="input ed-snap-input"
                placeholder="Snapshot name…"
                prop:value=move || draft_name.get()
                on:input=move |ev| draft_name.set(event_target_value(&ev))
            />
            <button
                type="button"
                class="ed-mini-pill"
                on:click=move |_| st.update(|s| {
                    let existing = s.snapshots.clone();
                    let mut snap_copy = s.clone();
                    snap_copy.snapshots.clear();
                    if let Ok(json) = serde_json::to_string(&snap_copy) {
                        let nm = draft_name.get_untracked().trim().to_string();
                        let label = if nm.is_empty() { format!("Version {}", existing.len() + 1) } else { nm };
                        s.snapshots.push(EditSnapshot { name: label, state_json: json });
                        draft_name.set(String::new());
                    }
                })
            >
                "Save"
            </button>
        </div>
        <div class="ed-snap-list">
            {move || st.get().snapshots.into_iter().enumerate().map(|(si, snap)| {
                let sjson = snap.state_json.clone();
                view! {
                    <div class="ed-snap-chip">
                        <button
                            type="button"
                            class="ed-snap-apply"
                            on:click=move |_| {
                                let existing_snaps = st.get_untracked().snapshots;
                                let mut restored = parse_saved_state(Some(&sjson));
                                restored.snapshots = existing_snaps;
                                st.set(restored);
                            }
                        >
                            <Icon name="snapshot" size=12 />
                            {snap.name}
                        </button>
                        <button
                            type="button"
                            class="ed-mask-mini"
                            on:click=move |_| st.update(|s| {
                                if si < s.snapshots.len() { s.snapshots.remove(si); }
                            })
                        >
                            <Icon name="x" size=10 />
                        </button>
                    </div>
                }
            }).collect_view()}
        </div>
    }
}

/// Snapseed-inspired `MY LOOKS` & `DISCOVER` panel with glow, fade, gallery frame,
/// persistent Last Edits, custom saved looks, look info inspector, and Share JSON export.
#[component]
pub fn LooksPanel(
    st: RwSignal<EditorState>,
    src_url: Signal<String>,
    on_customise: Callback<()>,
    on_toast: Callback<(String, bool)>,
) -> impl IntoView {
    let tab = RwSignal::new("discover");
    let custom_looks = RwSignal::new(load_custom_looks());
    let fav_looks = RwSignal::new(load_favorite_looks());
    let only_favs = RwSignal::new(false);
    let info_open = RwSignal::new(false);
    let save_open = RwSignal::new(false);
    let draft_look = RwSignal::new(String::new());
    let last_edits = Signal::derive(move || load_last_edits());

    let save_current_as_look = move || {
        let nm = draft_look.get_untracked().trim().to_string();
        let existing = custom_looks.get_untracked();
        let name = if nm.is_empty() {
            format!("Look {}", existing.len() + 1)
        } else {
            nm
        };
        let mut next = existing;
        next.retain(|l| l.name != name);
        next.insert(
            0,
            SavedLook {
                name: name.clone(),
                state_json: look_recipe_json(&st.get_untracked()),
            },
        );
        save_custom_looks(&next);
        custom_looks.set(next);
        draft_look.set(String::new());
        save_open.set(false);
        on_toast.run((format!("Saved \"{name}\" to My Looks"), false));
    };

    let share_look = move |_| {
        let json = look_recipe_json(&st.get_untracked());
        if let Some(win) = web_sys::window() {
            let nav = win.navigator();
            let cb = nav.clipboard();
            let _ = cb.write_text(&json);
            on_toast.run(("Look recipe copied to clipboard".to_string(), false));
        }
    };

    let active_look_meta = Signal::derive(move || {
        let cur = st.get();
        if let Some(def) = find_discover_look(&cur.filter) {
            (def.name.to_string(), def.author.to_string(), def.summary.to_string())
        } else if cur.filter == "Original" {
            (
                "Original".to_string(),
                "@fotosk".to_string(),
                "Unfiltered camera rendition — tune glow, fade, or gallery frame anytime.".to_string(),
            )
        } else {
            (
                cur.filter.clone(),
                "@custom".to_string(),
                "Saved non-destructive recipe from My Looks.".to_string(),
            )
        }
    });

    view! {
        <div class="ed-looks-panel">
            <div class="ed-insp-head">
                <span class="ed-insp-title">"Looks & Presets"</span>
                <i class="ed-rule" />
            </div>

            <div class="ed-looks-toprow">
                <div class="ed-looks-seg" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        data-testid="looks-tab-my"
                        class=move || if tab.get() == "my" { "is-active" } else { "" }
                        on:click=move |_| tab.set("my")
                    >"MY LOOKS"</button>
                    <button
                        type="button"
                        role="tab"
                        data-testid="looks-tab-discover"
                        class=move || if tab.get() == "discover" { "is-active" } else { "" }
                        on:click=move |_| tab.set("discover")
                    >"DISCOVER"</button>
                </div>
                {move || (tab.get() == "discover").then(|| view! {
                    <button
                        type="button"
                        class=move || if only_favs.get() { "ed-look-fav-filter is-on" } else { "ed-look-fav-filter" }
                        title="Show Saved Favorites"
                        on:click=move |_| only_favs.update(|v| *v = !*v)
                    >
                        <Icon name="heart" size=12 />
                    </button>
                })}
                <button
                    type="button"
                    class=move || if info_open.get() { "ed-look-fav-filter is-on" } else { "ed-look-fav-filter" }
                    title="Look Details"
                    on:click=move |_| info_open.update(|v| *v = !*v)
                >
                    <Icon name="info" size=12 />
                </button>
            </div>

            {move || info_open.get().then(|| {
                let (nm, auth, sum) = active_look_meta.get();
                let cur = st.get();
                let g = cur.values.get("glow").copied().unwrap_or(0.0);
                let fd = cur.values.get("fade").copied().unwrap_or(0.0);
                let fr = cur.values.get("frameBorder").copied().unwrap_or(0.0);
                view! {
                    <div class="ed-look-detail">
                        <div class="ed-look-detail-head">
                            <strong>{nm}</strong>
                            <span>{auth}</span>
                        </div>
                        <p>{sum}</p>
                        <div class="ed-look-detail-metrics">
                            <span>{format!("Amount {:.0}%", cur.filter_strength)}</span>
                            <span>{format!("Glow {g:.0}")}</span>
                            <span>{format!("Fade {fd:.0}")}</span>
                            <span>{format!("Frame {fr:.0}")}</span>
                        </div>
                    </div>
                }
            })}

            {move || if tab.get() == "my" {
                let looks_list = custom_looks.get();
                let has_last = last_edits.get().is_some();
                view! {
                    <div class="ed-looks-my">
                        {move || if save_open.get() {
                            view! {
                                <div class="ed-looks-save-bar">
                                    <input
                                        type="text"
                                        class="input ed-snap-input"
                                        placeholder="Name your look…"
                                        prop:value=move || draft_look.get()
                                        on:input=move |ev| draft_look.set(event_target_value(&ev))
                                    />
                                    <button type="button" class="ed-mini-pill is-on" on:click=move |_| save_current_as_look()>"Save"</button>
                                    <button type="button" class="ed-mini-pill" on:click=move |_| save_open.set(false)><Icon name="x" size=12 /></button>
                                </div>
                            }.into_any()
                        } else {
                            view! {
                                <button
                                    type="button"
                                    class="ed-looks-cta"
                                    data-testid="looks-save-as-btn"
                                    on:click=move |_| save_open.set(true)
                                >
                                    <Icon name="plus" size=14 />
                                    <span>"SAVE AS LOOK"</span>
                                </button>
                            }.into_any()
                        }}

                        <div class="ed-looks-grid">
                            <button
                                type="button"
                                data-testid="editor-filter-original"
                                class=move || if st.get().filter == "Original" { "ed-look-card is-on" } else { "ed-look-card" }
                                on:click=move |_| st.update(|s| apply_named_look(s, "Original"))
                            >
                                <div class="ed-look-thumb">
                                    <img src=src_url alt="" />
                                </div>
                                <div class="ed-look-meta">
                                    <span class="ed-look-name">"Original"</span>
                                    <span class="ed-look-author">"Reset Look"</span>
                                </div>
                            </button>

                            <button
                                type="button"
                                class="ed-look-card is-current"
                                on:click=move |_| info_open.update(|v| *v = !*v)
                            >
                                <div class="ed-look-thumb">
                                    <img src=src_url alt="" />
                                </div>
                                <div class="ed-look-meta">
                                    <span class="ed-look-name">"Current"</span>
                                    <span class="ed-look-author">{move || st.get().filter}</span>
                                </div>
                            </button>

                            <button
                                type="button"
                                class="ed-look-card"
                                disabled=!has_last
                                on:click=move |_| {
                                    if let Some(raw) = load_last_edits() {
                                        let cur_crop = st.get_untracked().crop;
                                        let cur_snaps = st.get_untracked().snapshots;
                                        let mut restored = parse_saved_state(Some(&raw));
                                        restored.crop = cur_crop;
                                        restored.snapshots = cur_snaps;
                                        restored.mode = EditorMode::Filters;
                                        st.set(restored);
                                        on_toast.run(("Applied Last edits".to_string(), false));
                                    }
                                }
                            >
                                <div class="ed-look-thumb" style="filter: contrast(1.06) saturate(1.08)">
                                    <img src=src_url alt="" />
                                </div>
                                <div class="ed-look-meta">
                                    <span class="ed-look-name">"Last edits"</span>
                                    <span class="ed-look-author">{if has_last { "Ready" } else { "None yet" }}</span>
                                </div>
                            </button>

                            {looks_list.into_iter().map(|lk| {
                                let nm_apply = lk.name.clone();
                                let nm_del = lk.name.clone();
                                let lk_json = lk.state_json.clone();
                                view! {
                                    <div class=move || if st.get().filter == nm_apply { "ed-look-card is-on" } else { "ed-look-card" }>
                                        <button
                                            type="button"
                                            class="ed-look-thumb-btn"
                                            on:click={
                                                let j = lk_json.clone();
                                                move |_| {
                                                    let cur_crop = st.get_untracked().crop;
                                                    let cur_snaps = st.get_untracked().snapshots;
                                                    let mut restored = parse_saved_state(Some(&j));
                                                    restored.crop = cur_crop;
                                                    restored.snapshots = cur_snaps;
                                                    restored.mode = EditorMode::Filters;
                                                    st.set(restored);
                                                }
                                            }
                                        >
                                            <div class="ed-look-thumb">
                                                <img src=src_url alt="" />
                                            </div>
                                        </button>
                                        <div class="ed-look-meta-row">
                                            <button
                                                type="button"
                                                class="ed-look-meta-btn"
                                                on:click={
                                                    let j = lk_json;
                                                    move |_| {
                                                        let cur_crop = st.get_untracked().crop;
                                                        let cur_snaps = st.get_untracked().snapshots;
                                                        let mut restored = parse_saved_state(Some(&j));
                                                        restored.crop = cur_crop;
                                                        restored.snapshots = cur_snaps;
                                                        restored.mode = EditorMode::Filters;
                                                        st.set(restored);
                                                    }
                                                }
                                            >
                                                <span class="ed-look-name">{lk.name}</span>
                                                <span class="ed-look-author">"Saved Look"</span>
                                            </button>
                                            <button
                                                type="button"
                                                class="ed-look-del"
                                                title="Remove Look"
                                                on:click=move |_| {
                                                    let mut next = custom_looks.get_untracked();
                                                    next.retain(|x| x.name != nm_del);
                                                    save_custom_looks(&next);
                                                    custom_looks.set(next);
                                                }
                                            >
                                                <Icon name="x" size=10 />
                                            </button>
                                        </div>
                                    </div>
                                }
                            }).collect_view()}
                        </div>
                    </div>
                }.into_any()
            } else {
                let favs = fav_looks.get();
                let filter_fav = only_favs.get();
                view! {
                    <div class="ed-looks-grid">
                        <button
                            type="button"
                            data-testid="editor-filter-original"
                            class=move || if st.get().filter == "Original" { "ed-look-card is-on" } else { "ed-look-card" }
                            on:click=move |_| st.update(|s| apply_named_look(s, "Original"))
                        >
                            <div class="ed-look-thumb">
                                <img src=src_url alt="" />
                            </div>
                            <div class="ed-look-meta">
                                <span class="ed-look-name">"Original"</span>
                                <span class="ed-look-author">"Unfiltered"</span>
                            </div>
                        </button>

                        {DISCOVER_LOOKS.iter().filter(|d| !filter_fav || favs.iter().any(|f| f == d.name)).map(|def| {
                            let testid = format!("editor-filter-{}", def.name.to_lowercase().replace(' ', "-"));
                            let name_str = def.name;
                            let is_fav = favs.iter().any(|f| f == def.name);
                            view! {
                                <div class=move || if st.get().filter == name_str { "ed-look-card is-on" } else { "ed-look-card" }>
                                    <button
                                        type="button"
                                        data-testid=testid
                                        class="ed-look-thumb-btn"
                                        on:click=move |_| st.update(|s| apply_named_look(s, name_str))
                                    >
                                        <div class="ed-look-thumb">
                                            <img src=src_url style=format!("filter:{}", def.preview_css) alt="" />
                                        </div>
                                    </button>
                                    <div class="ed-look-meta-row">
                                        <button
                                            type="button"
                                            class="ed-look-meta-btn"
                                            on:click=move |_| st.update(|s| apply_named_look(s, name_str))
                                        >
                                            <span class="ed-look-name">{def.name}</span>
                                            <span class="ed-look-author">{format!("by {}", def.author)}</span>
                                        </button>
                                        <button
                                            type="button"
                                            class=if is_fav { "ed-look-heart is-fav" } else { "ed-look-heart" }
                                            title="Favorite Look"
                                            on:click=move |_| {
                                                fav_looks.set(toggle_favorite_look(name_str));
                                            }
                                        >
                                            <Icon name="heart" size=11 />
                                        </button>
                                    </div>
                                </div>
                            }
                        }).collect_view()}
                    </div>
                }.into_any()
            }}

            <div class="ed-looks-actions">
                <button type="button" class="ed-mini-pill" on:click=share_look>
                    <Icon name="share" size=12 />
                    <span>"Share"</span>
                </button>
                <button type="button" class="ed-mini-pill" on:click=move |_| on_customise.run(())>
                    <Icon name="sliders" size=12 />
                    <span>"Customise"</span>
                </button>
            </div>

            <div class="ed-looks-sliders">
                <EdSlider
                    def=SliderDef { key: "filterStrength", label: "Amount", min: 0.0, max: 100.0, step: 1.0, bipolar: false }
                    value=Signal::derive(move || st.get().filter_strength)
                    on_change=move |v| st.update(|s| s.filter_strength = v)
                />
                {make_val_slider(st, SliderDef { key: "glow", label: "Glow", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                {make_val_slider(st, SliderDef { key: "fade", label: "Fade", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
                {make_val_slider(st, SliderDef { key: "frameBorder", label: "Gallery Frame", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default")}
            </div>
        </div>
    }
}

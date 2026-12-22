use leptos::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::WindowTrafficLights;
use crate::icons::Icon;
use crate::models::MediaDetail;
use crate::tauri::{tauri_invoke, tauri_invoke_unit};
use crate::wasm_dsp::{
    apply_editor_pixels, auto_adjust_rgba, auto_straighten_rgba, compute_rgb_histogram_64,
    curve_lut,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditorMode {
    Adjust,
    Filters,
    Crop,
    Tools,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SectionState {
    pub open: bool,
    pub enabled: bool,
    pub auto: bool,
    pub options_open: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CurvesState {
    pub rgb: Vec<CurvePoint>,
    pub red: Vec<CurvePoint>,
    pub green: Vec<CurvePoint>,
    pub blue: Vec<CurvePoint>,
    pub active: String,
}

impl Default for CurvesState {
    fn default() -> Self {
        let diag = || vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 1.0, y: 1.0 }];
        Self {
            rgb: diag(),
            red: diag(),
            green: diag(),
            blue: diag(),
            active: "rgb".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CropRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CropState {
    pub rotation: f64,
    pub straighten: f64,
    pub vertical: f64,
    pub horizontal: f64,
    pub aspect: String,
    pub flip_h: bool,
    pub flip_v: bool,
    pub rect: CropRect,
    #[serde(default)]
    pub active: bool,
}

impl Default for CropState {
    fn default() -> Self {
        Self {
            rotation: 0.0,
            straighten: 0.0,
            vertical: 0.0,
            horizontal: 0.0,
            aspect: "Freeform".to_string(),
            flip_h: false,
            flip_v: false,
            rect: CropRect {
                x: 0.0,
                y: 0.0,
                w: 1.0,
                h: 1.0,
            },
            active: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpotMark {
    pub x: f32,
    pub y: f32,
    pub r: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ThumbsState {
    pub light: usize,
    pub color: usize,
    pub bw: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditorState {
    pub mode: EditorMode,
    pub sections: HashMap<String, SectionState>,
    pub values: HashMap<String, f64>,
    pub thumbs: ThumbsState,
    pub wb_mode: String,
    pub sel_swatch: usize,
    pub filter: String,
    pub filter_strength: f64,
    pub curves: CurvesState,
    pub crop: CropState,
    pub zoom: f64,
    #[serde(default)]
    pub red_eye_spots: Vec<SpotMark>,
    #[serde(default)]
    pub retouch_spots: Vec<SpotMark>,
}

#[derive(Clone, Copy)]
struct SliderDef {
    key: &'static str,
    label: &'static str,
    min: f64,
    max: f64,
    step: f64,
    bipolar: bool,
}

const FILTER_PRESETS: &[&str] = &[
    "Original",
    "Vivid",
    "Vivid Warm",
    "Vivid Cool",
    "Dramatic",
    "Dramatic Warm",
    "Dramatic Cool",
    "Mono",
    "Silvertone",
    "Noir",
];

const ASPECT_RATIOS: &[&str] = &[
    "Original", "Freeform", "Square", "16:9", "4:5", "5:7", "4:3", "3:5", "3:2", "Custom",
];

const SELECTIVE_SWATCHES: &[&str] = &[
    "#ff3b30", "#ffcc00", "#28cd41", "#32ade6", "#007aff", "#af52de",
];

fn default_editor_state() -> EditorState {
    let mut sections = HashMap::new();
    for (id, open) in [
        ("light", true),
        ("color", true),
        ("blackAndWhite", true),
        ("redEye", true),
        ("whiteBalance", true),
        ("curves", true),
        ("levels", false),
        ("definition", false),
        ("selective", true),
        ("noise", true),
        ("sharpen", true),
        ("vignette", false),
    ] {
        sections.insert(
            id.to_string(),
            SectionState {
                open,
                enabled: true,
                auto: false,
                options_open: false,
            },
        );
    }
    let mut values = HashMap::new();
    for k in [
        "brilliance",
        "exposure",
        "highlights",
        "shadows",
        "brightness",
        "contrast",
        "blackPoint",
        "saturation",
        "vibrance",
        "cast",
        "warmth",
        "tint",
        "hue",
        "selSaturation",
        "luminance",
        "noiseAmount",
        "sharpenIntensity",
        "sharpenEdges",
        "sharpenFalloff",
        "colorContrast",
        "bwGrain",
        "definitionAmount",
        "vignetteAmount",
    ] {
        values.insert(k.to_string(), 0.0);
    }
    values.insert("redEyeSize".to_string(), 40.0);
    values.insert("range".to_string(), 50.0);
    values.insert("levelsBlack".to_string(), 0.0);
    values.insert("levelsGamma".to_string(), 50.0);
    values.insert("levelsWhite".to_string(), 100.0);

    EditorState {
        mode: EditorMode::Adjust,
        sections,
        values,
        thumbs: ThumbsState::default(),
        wb_mode: "neutral-gray".to_string(),
        sel_swatch: 0,
        filter: "Original".to_string(),
        filter_strength: 100.0,
        curves: CurvesState::default(),
        crop: CropState::default(),
        zoom: 1.0,
        red_eye_spots: Vec::new(),
        retouch_spots: Vec::new(),
    }
}

fn parse_saved_state(raw: Option<&str>) -> EditorState {
    let base = default_editor_state();
    let Some(s) = raw else {
        return base;
    };
    let Ok(mut parsed) = serde_json::from_str::<EditorState>(s) else {
        return base;
    };
    for (k, v) in base.sections {
        parsed.sections.entry(k).or_insert(v);
    }
    for (k, v) in base.values {
        parsed.values.entry(k).or_insert(v);
    }
    if parsed.zoom <= 0.0 {
        parsed.zoom = 1.0;
    }
    parsed
}

fn is_identity_curve(pts: &[CurvePoint]) -> bool {
    pts.len() == 2
        && (pts[0].x - 0.0).abs() < 1e-4
        && (pts[0].y - 0.0).abs() < 1e-4
        && (pts[1].x - 1.0).abs() < 1e-4
        && (pts[1].y - 1.0).abs() < 1e-4
}

fn section_keys(id: &str) -> &'static [&'static str] {
    match id {
        "light" => &[
            "brilliance",
            "exposure",
            "highlights",
            "shadows",
            "brightness",
            "contrast",
            "blackPoint",
        ],
        "color" => &["saturation", "vibrance", "cast", "colorContrast"],
        "whiteBalance" => &["warmth", "tint"],
        "selective" => &["hue", "selSaturation", "luminance"],
        "noise" => &["noiseAmount"],
        "sharpen" => &["sharpenIntensity", "sharpenEdges", "sharpenFalloff"],
        "blackAndWhite" => &["bwGrain"],
        "definition" => &["definitionAmount"],
        "vignette" => &["vignetteAmount"],
        _ => &[],
    }
}

fn is_section_edited(st: &EditorState, id: &str) -> bool {
    if st.sections.get(id).map(|s| s.auto).unwrap_or(false) {
        return true;
    }
    if section_keys(id)
        .iter()
        .any(|k| st.values.get(*k).copied().unwrap_or(0.0).abs() > 1e-4)
    {
        return true;
    }
    match id {
        "light" => st.thumbs.light != 0,
        "color" => st.thumbs.color != 0,
        "blackAndWhite" => st.thumbs.bw != 0,
        "whiteBalance" => st.wb_mode != "neutral-gray",
        "levels" => {
            st.values.get("levelsBlack").copied().unwrap_or(0.0).abs() > 1e-4
                || (st.values.get("levelsGamma").copied().unwrap_or(50.0) - 50.0).abs() > 1e-4
                || (st.values.get("levelsWhite").copied().unwrap_or(100.0) - 100.0).abs() > 1e-4
        }
        "curves" => {
            !is_identity_curve(&st.curves.rgb)
                || !is_identity_curve(&st.curves.red)
                || !is_identity_curve(&st.curves.green)
                || !is_identity_curve(&st.curves.blue)
        }
        "redEye" => !st.red_eye_spots.is_empty(),
        _ => false,
    }
}

fn is_section_enabled(st: &EditorState, id: &str) -> bool {
    st.sections.get(id).map(|s| s.enabled).unwrap_or(false) && is_section_edited(st, id)
}

fn any_edited(st: &EditorState) -> bool {
    if st.filter != "Original" {
        return true;
    }
    let c = &st.crop;
    if c.rotation.abs() > 1e-4
        || c.straighten.abs() > 1e-4
        || c.vertical.abs() > 1e-4
        || c.horizontal.abs() > 1e-4
        || c.flip_h
        || c.flip_v
        || c.aspect != "Freeform"
        || c.rect.x.abs() > 0.002
        || c.rect.y.abs() > 0.002
        || (c.rect.w - 1.0).abs() > 0.002
        || (c.rect.h - 1.0).abs() > 0.002
    {
        return true;
    }
    if !st.red_eye_spots.is_empty() || !st.retouch_spots.is_empty() {
        return true;
    }
    [
        "light",
        "color",
        "blackAndWhite",
        "redEye",
        "whiteBalance",
        "curves",
        "levels",
        "definition",
        "selective",
        "noise",
        "sharpen",
        "vignette",
    ]
    .iter()
    .any(|id| is_section_edited(st, id))
}

fn preset_css(name: &str, strength: f64) -> String {
    let s = strength.clamp(0.0, 1.0);
    match name {
        "Vivid" => format!("saturate({:.3}) contrast({:.3})", 1.0 + 0.35 * s, 1.0 + 0.08 * s),
        "Vivid Warm" => format!(
            "saturate({:.3}) contrast({:.3}) sepia({:.3})",
            1.0 + 0.35 * s,
            1.0 + 0.08 * s,
            0.12 * s
        ),
        "Vivid Cool" => format!(
            "saturate({:.3}) contrast({:.3}) hue-rotate({:.2}deg) brightness({:.3})",
            1.0 + 0.3 * s,
            1.0 + 0.08 * s,
            -6.0 * s,
            1.0 + 0.02 * s
        ),
        "Dramatic" => format!("contrast({:.3}) brightness({:.3})", 1.0 + 0.45 * s, 1.0 - 0.06 * s),
        "Dramatic Warm" => format!(
            "contrast({:.3}) brightness({:.3}) sepia({:.3})",
            1.0 + 0.4 * s,
            1.0 - 0.05 * s,
            0.16 * s
        ),
        "Dramatic Cool" => format!(
            "contrast({:.3}) brightness({:.3}) hue-rotate({:.2}deg) saturate({:.3})",
            1.0 + 0.4 * s,
            1.0 - 0.05 * s,
            -6.0 * s,
            1.0 + 0.06 * s
        ),
        "Mono" => format!("grayscale({s:.3})"),
        "Silvertone" => format!(
            "grayscale({s:.3}) contrast({:.3}) brightness({:.3}) sepia({:.3})",
            1.0 + 0.1 * s,
            1.0 + 0.05 * s,
            0.18 * s
        ),
        "Noir" => format!("grayscale({s:.3}) contrast({:.3}) brightness({:.3})", 1.0 + 0.5 * s, 1.0 - 0.04 * s),
        _ => String::new(),
    }
}

fn thumb_css(kind: &str, idx: usize) -> &'static str {
    match kind {
        "light" => match idx {
            1 => "brightness(1.18)",
            2 => "brightness(0.86)",
            3 => "contrast(1.3) brightness(1.05)",
            4 => "contrast(1.25) brightness(0.9)",
            _ => "",
        },
        "color" => match idx {
            1 => "saturate(1.5)",
            2 => "saturate(0.6)",
            3 => "hue-rotate(12deg) saturate(1.2)",
            4 => "hue-rotate(-12deg) saturate(1.2)",
            _ => "",
        },
        _ => match idx {
            0 => "grayscale(1)",
            1 => "grayscale(1) contrast(1.4)",
            2 => "grayscale(1) brightness(1.15)",
            3 => "grayscale(1) contrast(1.2) brightness(0.9)",
            _ => "grayscale(1) sepia(0.35)",
        },
    }
}

fn build_css_filter(st: &EditorState) -> String {
    let mut parts = Vec::new();
    let p = preset_css(&st.filter, st.filter_strength / 100.0);
    if !p.is_empty() {
        parts.push(p);
    }
    let val = |k: &str| st.values.get(k).copied().unwrap_or(0.0);
    if is_section_enabled(st, "light") {
        if st.thumbs.light != 0 {
            parts.push(thumb_css("light", st.thumbs.light).to_string());
        }
        let ex = val("exposure");
        if ex != 0.0 {
            parts.push(format!("brightness({:.3})", 1.0 + ex / 220.0));
        }
        let br = val("brilliance");
        if br != 0.0 {
            parts.push(format!("contrast({:.3})", 1.0 + br / 320.0));
        }
        let hi = val("highlights");
        if hi != 0.0 {
            parts.push(format!("contrast({:.3})", 1.0 + hi / 640.0));
        }
        let sh = val("shadows");
        if sh != 0.0 {
            parts.push(format!("brightness({:.3})", 1.0 + sh / 640.0));
        }
        let bi = val("brightness");
        if bi != 0.0 {
            parts.push(format!("brightness({:.3})", 1.0 + bi / 300.0));
        }
        let co = val("contrast");
        if co != 0.0 {
            parts.push(format!("contrast({:.3})", 1.0 + co / 220.0));
        }
        let bp = val("blackPoint");
        if bp != 0.0 {
            parts.push(format!(
                "contrast({:.3}) brightness({:.3})",
                1.0 + bp / 500.0,
                1.0 - bp / 1200.0
            ));
        }
    }
    if is_section_enabled(st, "color") {
        if st.thumbs.color != 0 {
            parts.push(thumb_css("color", st.thumbs.color).to_string());
        }
        let sat = val("saturation");
        if sat != 0.0 {
            parts.push(format!("saturate({:.3})", 1.0 + sat / 110.0));
        }
        let vib = val("vibrance");
        if vib != 0.0 {
            parts.push(format!("saturate({:.3})", 1.0 + vib / 160.0));
        }
        let cast = val("cast");
        if cast != 0.0 {
            parts.push(format!("hue-rotate({:.2}deg)", cast / 22.0));
        }
        let cc = val("colorContrast");
        if cc != 0.0 {
            parts.push(format!("contrast({:.3})", 1.0 + cc / 240.0));
        }
    }
    if is_section_enabled(st, "blackAndWhite") {
        if st.thumbs.bw != 0 {
            parts.push(thumb_css("bw", st.thumbs.bw).to_string());
        }
        let bg = val("bwGrain");
        if bg > 0.0 {
            parts.push(format!("contrast({:.3})", 1.0 + bg / 1400.0));
        }
    }
    if is_section_enabled(st, "whiteBalance") {
        let w = val("warmth");
        if w > 0.0 {
            parts.push(format!("sepia({:.3})", w / 260.0));
        } else if w < 0.0 {
            parts.push(format!(
                "hue-rotate({:.2}deg) saturate({:.3})",
                w / 14.0,
                1.0 - w / 700.0
            ));
        }
        let t = val("tint");
        if t != 0.0 {
            parts.push(format!("hue-rotate({:.2}deg)", t / 9.0));
        }
    }
    if is_section_enabled(st, "selective") {
        let h = val("hue");
        let s = val("selSaturation");
        let l = val("luminance");
        if h != 0.0 {
            parts.push(format!("hue-rotate({:.2}deg)", h / 4.0));
        }
        if s != 0.0 {
            parts.push(format!("saturate({:.3})", 1.0 + s / 130.0));
        }
        if l != 0.0 {
            parts.push(format!("brightness({:.3})", 1.0 + l / 320.0));
        }
    }
    if is_section_enabled(st, "noise") && val("noiseAmount") > 0.0 {
        parts.push(format!("blur({:.3}px)", val("noiseAmount") / 340.0));
    }
    if is_section_enabled(st, "sharpen") && val("sharpenIntensity") > 0.0 {
        parts.push(format!("contrast({:.3})", 1.0 + val("sharpenIntensity") / 900.0));
    }
    if is_section_enabled(st, "definition") && val("definitionAmount") > 0.0 {
        parts.push(format!(
            "contrast({:.3}) saturate({:.3})",
            1.0 + val("definitionAmount") / 240.0,
            1.0 + val("definitionAmount") / 600.0
        ));
    }
    parts.join(" ")
}

fn format_slider_val(def: SliderDef, value: f64) -> String {
    if matches!(def.key, "straighten" | "vertical" | "horizontal") {
        format!("{value:.1}°")
    } else if def.min < 0.0 && value > 0.0 {
        format!("+{value:.0}")
    } else {
        format!("{value:.0}")
    }
}

#[component]
fn EdSlider(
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
            on:pointerdown=move |ev: web_sys::PointerEvent| {
                ev.prevent_default();
                if let Some(el) = track_ref.get() {
                    let h: &web_sys::Element = &el;
                    let _ = h.set_pointer_capture(ev.pointer_id());
                }
                dragging.set(true);
                apply_x(ev.client_x() as f64);
            }
            on:pointermove=move |ev: web_sys::PointerEvent| {
                if dragging.get() {
                    apply_x(ev.client_x() as f64);
                }
            }
            on:pointerup=move |ev: web_sys::PointerEvent| {
                if let Some(el) = track_ref.get() {
                    let h: &web_sys::Element = &el;
                    let _ = h.release_pointer_capture(ev.pointer_id());
                }
                dragging.set(false);
            }
            on:pointercancel=move |_| dragging.set(false)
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

#[component]
fn CurvesWidget(st: RwSignal<EditorState>, src_url: Signal<String>) -> impl IntoView {
    let box_ref = NodeRef::<leptos::html::Div>::new();
    let hist_canvas_ref = NodeRef::<leptos::html::Canvas>::new();
    let drag_idx = RwSignal::new(None::<usize>);

    // Draw real RGB histogram in pure Rust WASM
    Effect::new(move |_| {
        let src = src_url.get();
        if src.is_empty() {
            return;
        }
        let img = web_sys::HtmlImageElement::new().ok();
        let Some(img_el) = img else {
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
            let Ok(Some(doc)) = web_sys::window().map(|w| w.document()).ok_or(()) else {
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
            if octx.draw_image_with_html_image_element_and_dw_and_dh(&img_clone, 0.0, 0.0, 256.0, 256.0).is_err() {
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

    let active_pts = move || -> Vec<CurvePoint> {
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
        let pts: Vec<(f32, f32)> = active_pts().into_iter().map(|p| (p.x, p.y)).collect();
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

    view! {
        <div class="ed-curves-wrap">
            <select
                class="ed-select is-left"
                prop:value=move || st.get().curves.active
                on:change=move |ev| {
                    let ch = event_target_value(&ev);
                    st.update(|s| s.curves.active = ch);
                }
            >
                <option value="rgb">"RGB"</option>
                <option value="red">"Red"</option>
                <option value="green">"Green"</option>
                <option value="blue">"Blue"</option>
            </select>

            <div class="ed-curves-pick">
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
                    <Icon name="plus" size=13 />
                </button>
            </div>

            <div
                node_ref=box_ref
                class="ed-histogram"
                on:pointerdown=move |ev: web_sys::PointerEvent| {
                    let Some(el) = box_ref.get() else {
                        return;
                    };
                    let r = el.get_bounding_client_rect();
                    let x = ((ev.client_x() as f64 - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
                    let y = (1.0 - (ev.client_y() as f64 - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
                    let mut pts = active_pts();
                    if let Some(hit) = pts.iter().position(|p| (p.x - x).abs() < 0.06 && (p.y - y).abs() < 0.07) {
                        drag_idx.set(Some(hit));
                        let h: &web_sys::Element = &el;
                        let _ = h.set_pointer_capture(ev.pointer_id());
                    } else if !pts.iter().any(|p| (p.x - x).abs() < 0.04) {
                        pts.push(CurvePoint { x: x.clamp(0.03, 0.97), y: y.clamp(0.03, 0.97) });
                        pts.sort_by(|a, b| a.x.total_cmp(&b.x));
                        set_pts(pts);
                    }
                }
                on:pointermove=move |ev: web_sys::PointerEvent| {
                    let Some(idx) = drag_idx.get() else {
                        return;
                    };
                    let Some(el) = box_ref.get() else {
                        return;
                    };
                    let r = el.get_bounding_client_rect();
                    let x = ((ev.client_x() as f64 - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
                    let y = (1.0 - (ev.client_y() as f64 - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
                    let mut pts = active_pts();
                    if let Some(slot) = pts.get_mut(idx) {
                        slot.x = x;
                        slot.y = y;
                        set_pts(pts);
                    }
                }
                on:pointerup=move |_| drag_idx.set(None)
                on:dblclick=move |_| set_pts(vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 1.0, y: 1.0 }])
            >
                <canvas node_ref=hist_canvas_ref aria-hidden="true" />
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    <line class="ed-curve-diag" x1="0" y1="100" x2="100" y2="0" />
                    <path class="ed-curve-line" d=path_d />
                    {move || active_pts().into_iter().map(|p| view! {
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
    }
}

#[component]
fn InspectorSection(
    id: &'static str,
    title: &'static str,
    icon: &'static str,
    st: RwSignal<EditorState>,
    #[prop(default = true)] has_auto: bool,
    #[prop(default = false)] has_options: bool,
    #[prop(optional)] on_auto: Option<Callback<()>>,
    children: Children,
) -> impl IntoView {
    let sec = move || st.get().sections.get(id).cloned().unwrap_or(SectionState {
        open: true,
        enabled: true,
        auto: false,
        options_open: false,
    });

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
                            st.update(|s| {
                                for k in section_keys(id) {
                                    s.values.insert((*k).to_string(), 0.0);
                                }
                                if id == "light" { s.thumbs.light = 0; }
                                if id == "color" { s.thumbs.color = 0; }
                                if id == "blackAndWhite" { s.thumbs.bw = 0; }
                                if id == "whiteBalance" { s.wb_mode = "neutral-gray".to_string(); }
                                if id == "levels" {
                                    s.values.insert("levelsBlack".to_string(), 0.0);
                                    s.values.insert("levelsGamma".to_string(), 50.0);
                                    s.values.insert("levelsWhite".to_string(), 100.0);
                                }
                                if id == "curves" {
                                    s.curves = CurvesState::default();
                                }
                                if id == "redEye" {
                                    s.red_eye_spots.clear();
                                }
                                if let Some(entry) = s.sections.get_mut(id) {
                                    entry.auto = false;
                                }
                            });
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
                        "Options"<Icon name="chevronRight" size=8 />
                    </button>
                })}
            </div>
        </section>
    }
}

#[component]
pub fn PhotoEditor(
    media_id: String,
    initial_detail: MediaDetail,
    #[prop(into)] on_close: Callback<()>,
    #[prop(into)] on_saved: Callback<Option<MediaDetail>>,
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
    let fav = RwSignal::new(initial_detail.is_favorite);

    let img_ref = NodeRef::<leptos::html::Img>::new();

    let src_url_str = initial_detail
        .unedited_preview_url
        .clone()
        .unwrap_or_else(|| format!("{}&unedited=1", initial_detail.preview_url));
    let src_url = Signal::derive(move || src_url_str.clone());

    let slider_row = move |def: SliderDef, variant: &'static str, icon_name: &'static str| {
        let key = def.key;
        let sig = Signal::derive(move || st.get().values.get(key).copied().unwrap_or(0.0));
        view! {
            <EdSlider
                def=def
                value=sig
                variant=variant
                icon_name=icon_name
                on_change=move |v| st.update(|s| {
                    s.values.insert(key.to_string(), v);
                })
            />
        }
    };

    let auto_adjust = Callback::new(move |_| {
        let Some(img_el) = img_ref.get() else {
            return;
        };
        let html_img: &web_sys::HtmlImageElement = &img_el;
        if html_img.natural_width() == 0 {
            return;
        }
        let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
            return;
        };
        let Ok(off_raw) = doc.create_element("canvas") else {
            return;
        };
        let Ok(off) = off_raw.dyn_into::<web_sys::HtmlCanvasElement>() else {
            return;
        };
        off.set_width(128);
        off.set_height(128);
        let Ok(Some(ctx_obj)) = off.get_context("2d") else {
            return;
        };
        let Ok(ctx) = ctx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() else {
            return;
        };
        if ctx.draw_image_with_html_image_element_and_dw_and_dh(html_img, 0.0, 0.0, 128.0, 128.0).is_err() {
            return;
        }
        if let Ok(img_data) = ctx.get_image_data(0.0, 0.0, 128.0, 128.0) {
            let (exp, con, hi, sh) = auto_adjust_rgba(&img_data.data());
            st.update(|s| {
                s.values.insert("exposure".to_string(), exp as f64);
                s.values.insert("contrast".to_string(), con as f64);
                s.values.insert("highlights".to_string(), hi as f64);
                s.values.insert("shadows".to_string(), sh as f64);
                if let Some(sec) = s.sections.get_mut("light") {
                    sec.enabled = true;
                    sec.auto = true;
                }
            });
            toast.set(Some(("Auto adjusted light (WASM)".to_string(), false)));
        }
    });

    let auto_straighten = move |_| {
        let Some(img_el) = img_ref.get() else {
            return;
        };
        let html_img: &web_sys::HtmlImageElement = &img_el;
        if html_img.natural_width() == 0 {
            return;
        }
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
        let Ok(Some(ctx_obj)) = off.get_context("2d") else {
            return;
        };
        let Ok(ctx) = ctx_obj.dyn_into::<web_sys::CanvasRenderingContext2d>() else {
            return;
        };
        if ctx.draw_image_with_html_image_element_and_dw_and_dh(html_img, 0.0, 0.0, 256.0, 256.0).is_err() {
            return;
        }
        if let Ok(img_data) = ctx.get_image_data(0.0, 0.0, 256.0, 256.0) {
            let fix = auto_straighten_rgba(&img_data.data(), 256, 256);
            st.update(|s| s.crop.straighten = fix as f64);
            toast.set(Some((format!("Auto straighten {fix:+.1}° (WASM)"), false)));
        }
    };

    let mid_revert = media_id.clone();
    let mid_revert_btn = media_id.clone();
    let handle_revert = move || {
        if busy.get_untracked() {
            return;
        }
        busy.set(true);
        let id = mid_revert.clone();
        spawn_local(async move {
            match tauri_invoke::<_, Option<MediaDetail>>(
                "media_revert_edit",
                &serde_json::json!({ "mediaId": id }),
            )
            .await
            {
                Ok(reverted) => {
                    st.set(default_editor_state());
                    on_saved.run(reverted);
                }
                Err(e) => toast.set(Some((e, true))),
            }
            busy.set(false);
        });
    };

    let mid_done = media_id.clone();
    let had_edits = initial_detail.has_edits;
    let handle_done = move |_| {
        if busy.get_untracked() {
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
        let css = build_css_filter(&cur);
        if !css.is_empty() {
            ctx.set_filter(&css);
        }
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
        ctx.set_filter("none");

        let curves_on = is_section_enabled(&cur, "curves");
        let levels_on = is_section_enabled(&cur, "levels");
        let red_eyes: Vec<(f32, f32, f32)> = if st.get_untracked().sections.get("redEye").map(|s| s.enabled).unwrap_or(false) {
            cur.red_eye_spots.iter().map(|s| (s.x, s.y, s.r)).collect()
        } else {
            Vec::new()
        };
        let retouches: Vec<(f32, f32, f32)> = cur.retouch_spots.iter().map(|s| (s.x, s.y, s.r)).collect();

        if curves_on || levels_on || !red_eyes.is_empty() || !retouches.is_empty() {
            if let Ok(img_data) = ctx.get_image_data(0.0, 0.0, ew as f64, eh as f64) {
                let mut vec_px = img_data.data().to_vec();
                let mut r_lut = [0u8; 256];
                let mut g_lut = [0u8; 256];
                let mut b_lut = [0u8; 256];
                let luts = if curves_on || levels_on {
                    let b_pt = cur.values.get("levelsBlack").copied().unwrap_or(0.0) / 100.0;
                    let w_pt = (cur.values.get("levelsWhite").copied().unwrap_or(100.0) / 100.0).max(b_pt + 0.05);
                    let gamma = (50.0 / cur.values.get("levelsGamma").copied().unwrap_or(50.0).max(10.0)).clamp(0.25, 3.5);
                    let master = curve_lut(&cur.curves.rgb.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>());
                    let lr = curve_lut(&cur.curves.red.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>());
                    let lg = curve_lut(&cur.curves.green.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>());
                    let lb = curve_lut(&cur.curves.blue.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>());
                    for i in 0..256usize {
                        let base_v = if levels_on {
                            let n = (((i as f64) / 255.0 - b_pt) / (w_pt - b_pt)).clamp(0.0, 1.0);
                            (n.powf(gamma) * 255.0).round().clamp(0.0, 255.0) as usize
                        } else {
                            i
                        };
                        r_lut[i] = if curves_on { master[lr[base_v] as usize] } else { base_v as u8 };
                        g_lut[i] = if curves_on { master[lg[base_v] as usize] } else { base_v as u8 };
                        b_lut[i] = if curves_on { master[lb[base_v] as usize] } else { base_v as u8 };
                    }
                    Some((&r_lut, &g_lut, &b_lut))
                } else {
                    None
                };
                apply_editor_pixels(
                    &mut vec_px,
                    ew as usize,
                    eh as usize,
                    luts,
                    (cur.crop.rect.x as f32, cur.crop.rect.y as f32, cur.crop.rect.w as f32, cur.crop.rect.h as f32),
                    &red_eyes,
                    &retouches,
                );
                if let Ok(new_data) = web_sys::ImageData::new_with_u8_clamped_array_and_sh(
                    wasm_bindgen::Clamped(&vec_px),
                    ew,
                    eh,
                ) {
                    let _ = ctx.put_image_data(&new_data, 0.0, 0.0);
                }
            }
        }

        let Ok(data_url) = cv.to_data_url_with_type_and_encoder_options("image/jpeg", &JsValue::from_f64(0.92)) else {
            toast.set(Some(("Canvas export failed".to_string(), true)));
            return;
        };
        let state_json = serde_json::to_string(&cur).unwrap_or_else(|_| "{}".to_string());
        let id = mid_done.clone();
        busy.set(true);
        spawn_local(async move {
            match tauri_invoke::<_, Option<MediaDetail>>(
                "media_save_edit",
                &serde_json::json!({ "mediaId": id, "editStateJson": state_json, "renderedDataUrl": data_url }),
            )
            .await
            {
                Ok(saved) => on_saved.run(saved),
                Err(e) => toast.set(Some((e, true))),
            }
            busy.set(false);
        });
    };

    let mid_fav = media_id.clone();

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
                        on:click=move |_| {
                            let id = mid_revert_btn.clone();
                            busy.set(true);
                            spawn_local(async move {
                                let res = tauri_invoke::<_, Option<MediaDetail>>("media_revert_edit", &serde_json::json!({ "mediaId": id })).await;
                                if let Ok(r) = res {
                                    st.set(default_editor_state());
                                    on_saved.run(r);
                                }
                                busy.set(false);
                            });
                        }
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
                        (EditorMode::Filters, "filters", "Filters"),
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
                        <button
                            type="button"
                            class=move || if fav.get() { "is-on" } else { "" }
                            on:click=move |_| {
                                let next = !fav.get_untracked();
                                fav.set(next);
                                let id = mid_fav.clone();
                                spawn_local(async move {
                                    let _ = tauri_invoke_unit("timeline_set_favorite", &serde_json::json!({ "mediaIds": [id], "value": next })).await;
                                });
                            }
                        >
                            <Icon name="heart" size=16 />
                        </button>
                        <button type="button" on:click=move |_| st.update(|s| s.crop.rotation = (s.crop.rotation + 90.0) % 360.0)>
                            <Icon name="rotateCw" size=16 />
                        </button>
                        <button type="button" title="Auto adjust" on:click=move |_| auto_adjust.run(())>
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
                                if comparing.get() {
                                    return String::new();
                                }
                                let s = st.get();
                                let filt = build_css_filter(&s);
                                let clip = format!(
                                    "clip-path:inset({:.2}% {:.2}% {:.2}% {:.2}%);",
                                    s.crop.rect.y * 100.0,
                                    (1.0 - s.crop.rect.x - s.crop.rect.w) * 100.0,
                                    (1.0 - s.crop.rect.y - s.crop.rect.h) * 100.0,
                                    s.crop.rect.x * 100.0
                                );
                                if filt.is_empty() { clip } else { format!("filter:{filt};{clip}") }
                            }
                            on:load=move |_| img_loaded.set(true)
                            on:click=move |ev: web_sys::MouseEvent| {
                                let Some(el) = img_ref.get() else {
                                    return;
                                };
                                let r = el.get_bounding_client_rect();
                                let nx = ((ev.client_x() as f64 - r.left()) / r.width().max(1.0)).clamp(0.0, 1.0) as f32;
                                let ny = ((ev.client_y() as f64 - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0) as f32;
                                if picking_red_eye.get_untracked() {
                                    st.update(|s| s.red_eye_spots.push(SpotMark { x: nx, y: ny, r: 0.024 }));
                                    toast.set(Some(("Red-eye spot fixed".to_string(), false)));
                                } else if picking_retouch.get_untracked() {
                                    st.update(|s| s.retouch_spots.push(SpotMark { x: nx, y: ny, r: 0.024 }));
                                    toast.set(Some(("Spot retouched".to_string(), false)));
                                }
                            }
                        />
                    </div>

                    {move || show_info.get().then(|| view! {
                        <div class="ed-info-pop" role="note">
                            <b>{initial_detail.filename.clone()}</b>
                            <span>{format!("{} × {}", initial_detail.width, initial_detail.height)}</span>
                        </div>
                    })}
                    {move || (!img_loaded.get()).then(|| view! { <div class="ed-toast">"Loading photo…"</div> })}
                </div>

                <aside class="ed-inspector">
                    {move || match st.get().mode {
                        EditorMode::Adjust => view! {
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Adjust"</span><i class="ed-rule" /></div>

                                <InspectorSection id="light" title="Light" icon="colorWheel" st=st has_options=true on_auto=auto_adjust>
                                    <div class="ed-thumbs">
                                        {(0..5usize).map(|i| {
                                            let filt = thumb_css("light", i);
                                            view! {
                                                <button
                                                    type="button"
                                                    class=move || if st.get().thumbs.light == i { "ed-thumb is-active" } else { "ed-thumb" }
                                                    on:click=move |_| st.update(|s| s.thumbs.light = i)
                                                >
                                                    <span class="ed-thumb-img" style=format!("background-image:url({});filter:{filt}", src_url.get()) />
                                                    <span class="ed-thumb-tip">{if i == 0 { "None".to_string() } else { format!("+{i}") }}</span>
                                                </button>
                                            }
                                        }).collect_view()}
                                    </div>
                                    {slider_row(SliderDef { key: "brilliance", label: "Brilliance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "exposure", label: "Exposure", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "highlights", label: "Highlights", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "shadows", label: "Shadows", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "brightness", label: "Brightness", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {move || st.get().sections.get("light").map(|x| x.options_open).unwrap_or(false).then(|| view! {
                                        <>
                                            {slider_row(SliderDef { key: "contrast", label: "Contrast", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                            {slider_row(SliderDef { key: "blackPoint", label: "Black Point", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                        </>
                                    })}
                                </InspectorSection>

                                <InspectorSection id="color" title="Color" icon="colorWheel" st=st has_options=true>
                                    {slider_row(SliderDef { key: "saturation", label: "Saturation", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "vibrance", label: "Vibrance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "cast", label: "Cast", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="blackAndWhite" title="Black & White" icon="halfCircle" st=st has_options=true>
                                    <div class="ed-thumbs">
                                        {(0..5usize).map(|i| {
                                            let filt = thumb_css("bw", i);
                                            view! {
                                                <button
                                                    type="button"
                                                    class=move || if st.get().thumbs.bw == i { "ed-thumb is-active" } else { "ed-thumb" }
                                                    on:click=move |_| st.update(|s| s.thumbs.bw = i)
                                                >
                                                    <span class="ed-thumb-img" style=format!("background-image:url({});filter:{filt}", src_url.get()) />
                                                    <span class="ed-thumb-tip">{if i == 0 { "None".to_string() } else { format!("+{i}") }}</span>
                                                </button>
                                            }
                                        }).collect_view()}
                                    </div>
                                </InspectorSection>

                                <InspectorSection id="whiteBalance" title="White Balance" icon="dropper" st=st>
                                    {slider_row(SliderDef { key: "warmth", label: "Warmth", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                    {slider_row(SliderDef { key: "tint", label: "Tint", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="curves" title="Curves" icon="curveBox" st=st>
                                    <CurvesWidget st=st src_url=src_url />
                                </InspectorSection>

                                <InspectorSection id="levels" title="Levels" icon="levelsBox" st=st>
                                    {slider_row(SliderDef { key: "levelsBlack", label: "Black", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                    {slider_row(SliderDef { key: "levelsGamma", label: "Gamma", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                    {slider_row(SliderDef { key: "levelsWhite", label: "White", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="definition" title="Definition" icon="definition" st=st>
                                    {slider_row(SliderDef { key: "definitionAmount", label: "Amount", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="selective" title="Selective Color" icon="selectiveColor" st=st>
                                    <div class="ed-swatch-pill">
                                        {SELECTIVE_SWATCHES.iter().enumerate().map(|(i, c)| {
                                            view! {
                                                <button
                                                    type="button"
                                                    class=move || if st.get().sel_swatch == i { "ed-swatch is-on" } else { "ed-swatch" }
                                                    on:click=move |_| st.update(|s| s.sel_swatch = i)
                                                >
                                                    <i style=format!("background:{c}") />
                                                </button>
                                            }
                                        }).collect_view()}
                                    </div>
                                    {slider_row(SliderDef { key: "hue", label: "Hue", min: -180.0, max: 180.0, step: 1.0, bipolar: true }, "sel-hue", "")}
                                    {slider_row(SliderDef { key: "selSaturation", label: "Saturation", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "sel-sat", "")}
                                    {slider_row(SliderDef { key: "luminance", label: "Luminance", min: -100.0, max: 100.0, step: 1.0, bipolar: true }, "sel-lum", "")}
                                </InspectorSection>

                                <InspectorSection id="noise" title="Noise Reduction" icon="waveform" st=st>
                                    {slider_row(SliderDef { key: "noiseAmount", label: "Amount", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="sharpen" title="Sharpen" icon="triangleBlade" st=st>
                                    {slider_row(SliderDef { key: "sharpenIntensity", label: "Intensity", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
                                </InspectorSection>

                                <InspectorSection id="vignette" title="Vignette" icon="vignetteCircle" st=st>
                                    {slider_row(SliderDef { key: "vignetteAmount", label: "Amount", min: 0.0, max: 100.0, step: 1.0, bipolar: false }, "default", "")}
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
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Filters"</span><i class="ed-rule" /></div>
                                <div class="ed-filter-list">
                                    {FILTER_PRESETS.iter().map(|&name| {
                                        let css = preset_css(name, 1.0);
                                        let testid = format!("editor-filter-{}", name.to_lowercase().replace(' ', "-"));
                                        view! {
                                            <button
                                                type="button"
                                                data-testid=testid
                                                class=move || if st.get().filter == name { "ed-filter-row is-on" } else { "ed-filter-row" }
                                                on:click=move |_| st.update(|s| s.filter = name.to_string())
                                            >
                                                <img src=src_url alt="" style=if css.is_empty() { String::new() } else { format!("filter:{css}") } />
                                                <span>{name}</span>
                                            </button>
                                        }
                                    }).collect_view()}
                                </div>
                            </>
                        }.into_any(),

                        EditorMode::Crop => view! {
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Crop"</span><i class="ed-rule" /></div>
                                <div style="padding:10px 16px 14px">
                                    <div class="ed-crop-rows">
                                        <EdSlider
                                            def=SliderDef { key: "straighten", label: "Straighten", min: -45.0, max: 45.0, step: 0.1, bipolar: true }
                                            value=Signal::derive(move || st.get().crop.straighten)
                                            variant="crop"
                                            icon_name="straightenIcon"
                                            on_change=move |v| st.update(|s| s.crop.straighten = v)
                                        />
                                        <button type="button" class="ed-plain-row" on:click=move |_| st.update(|s| s.crop.flip_h = !s.crop.flip_h)>
                                            <span class="ed-row-ic"><Icon name="flipH" size=14 /></span>"Flip"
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
                                                        on:click=move |_| st.update(|s| s.crop.aspect = a.to_string())
                                                    >
                                                        <span class="ed-ck"><Icon name="check" size=11 /></span>{a}
                                                    </button>
                                                }).collect_view()}
                                            </div>
                                        })}
                                    </div>
                                    <div class="ed-crop-foot">
                                        <button type="button" on:click=auto_straighten>"Auto"</button>
                                        <button type="button" on:click=move |_| st.update(|s| s.crop = CropState::default())>"Reset"</button>
                                    </div>
                                </div>
                            </>
                        }.into_any(),

                        EditorMode::Tools => view! {
                            <>
                                <div class="ed-insp-head"><span class="ed-insp-title">"Tools"</span><i class="ed-rule" /></div>
                                <div style="padding:10px 16px">
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.flip_h = !s.crop.flip_h)>
                                        <span class="ed-row-ic"><Icon name="flipH" size=14 /></span>"Flip Horizontal"
                                    </button>
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.flip_v = !s.crop.flip_v)>
                                        <span class="ed-row-ic"><Icon name="flipV" size=14 /></span>"Flip Vertical"
                                    </button>
                                    <button type="button" class="ed-tool-row" on:click=move |_| st.update(|s| s.crop.rotation = (s.crop.rotation + 90.0) % 360.0)>
                                        <span class="ed-row-ic"><Icon name="rotateCw" size=14 /></span>"Rotate 90°"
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
                                        {move || if picking_red_eye.get() { "Red-Eye Tool (Click Photo)" } else { "Red-Eye" }}
                                    </button>
                                    <button
                                        type="button"
                                        class=move || if picking_retouch.get() { "ed-tool-row is-on" } else { "ed-tool-row" }
                                        on:click=move |_| {
                                            picking_red_eye.set(false);
                                            picking_retouch.update(|v| *v = !*v);
                                        }
                                    >
                                        <span class="ed-row-ic"><Icon name="wand" size=14 /></span>
                                        {move || if picking_retouch.get() { "Retouch Tool (Click Photo)" } else { "Spot Retouch" }}
                                    </button>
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

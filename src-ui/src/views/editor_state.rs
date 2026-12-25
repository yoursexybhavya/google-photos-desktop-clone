use fotosk_dsp::{
    ColorGradeZone as DspGradeZone, CurvePoint as DspCurvePoint, DevelopParams,
    MaskKind as DspMaskKind, MaskLayer as DspMaskLayer, MixerChannel as DspMixerChannel,
    SpotPoint as DspSpotPoint,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use wasm_bindgen::JsCast;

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
#[serde(default)]
pub struct CropState {
    pub rotation: f64,
    pub straighten: f64,
    pub vertical: f64,
    pub horizontal: f64,
    pub aspect: String,
    pub flip_h: bool,
    pub flip_v: bool,
    pub rect: CropRect,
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
pub struct EditSnapshot {
    pub name: String,
    pub state_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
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
    pub red_eye_spots: Vec<SpotMark>,
    pub retouch_spots: Vec<SpotMark>,
    // Adobe Lightroom parity extensions
    pub profile: String,
    pub hdr_mode: bool,
    pub bw_mode: bool,
    pub curve_mode: String, // "point" | "parametric"
    pub mixer: [DspMixerChannel; 8],
    pub mixer_channel: usize,
    pub point_color_hue: f64,
    pub point_color_hue_shift: f64,
    pub point_color_sat_scale: f64,
    pub point_color_lum_scale: f64,
    pub point_color_range: f64,
    pub grade_shadows: DspGradeZone,
    pub grade_midtones: DspGradeZone,
    pub grade_highlights: DspGradeZone,
    pub grade_blending: f64,
    pub grade_balance: f64,
    pub grade_zone: usize, // 0=Shadows, 1=Midtones, 2=Highlights
    pub remove_ca: bool,
    pub lens_bokeh: String,
    pub masks: Vec<DspMaskLayer>,
    pub selected_mask: Option<usize>,
    pub snapshots: Vec<EditSnapshot>,
}

impl Default for EditorState {
    fn default() -> Self {
        default_editor_state()
    }
}

#[derive(Clone, Copy)]
pub struct SliderDef {
    pub key: &'static str,
    pub label: &'static str,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub bipolar: bool,
}

pub const FILTER_PRESETS: &[&str] = &[
    "Original",
    "Golden Glow",
    "Vintage Glow",
    "Venice",
    "Faded Glow",
    "Morning",
    "Pop",
    "Accentuate",
    "Portrait",
    "Smooth",
    "Fine Art",
    "Bright",
    "Push",
    "Structure",
    "Silhouette",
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

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DiscoverLookDef {
    pub name: &'static str,
    pub author: &'static str,
    pub category: &'static str,
    pub summary: &'static str,
    pub preview_css: &'static str,
    pub glow: f64,
    pub fade: f64,
    pub frame_border: f64,
}

pub const DISCOVER_LOOKS: &[DiscoverLookDef] = &[
    DiscoverLookDef { name: "Golden Glow", author: "@captured", category: "Discover", summary: "Warm sunlit highlights, optical bloom halo & archival print border.", preview_css: "sepia(0.32) saturate(1.22) brightness(1.04)", glow: 42.0, fade: 8.0, frame_border: 38.0 },
    DiscoverLookDef { name: "Vintage Glow", author: "@niveedhy", category: "Discover", summary: "Nostalgic lifted shadows with warm amber highlight bloom.", preview_css: "sepia(0.38) contrast(0.92) brightness(1.05)", glow: 36.0, fade: 22.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Venice", author: "@cinetone", category: "Discover", summary: "Luminous coastal contrast with teal shadow depth.", preview_css: "contrast(1.08) saturate(1.16) hue-rotate(-6deg)", glow: 14.0, fade: 10.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Faded Glow", author: "@fotosk", category: "Discover", summary: "Soft matte black point with airy pastel highlight haze.", preview_css: "contrast(0.88) brightness(1.06) sepia(0.18)", glow: 28.0, fade: 26.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Morning", author: "@fotosk", category: "Discover", summary: "Crisp early-light warmth and gentle skin luminance.", preview_css: "brightness(1.08) saturate(1.12) sepia(0.14)", glow: 30.0, fade: 6.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Pop", author: "@snapseed", category: "Discover", summary: "Punchy contrast & color vibrance for travel and street.", preview_css: "contrast(1.24) saturate(1.36)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Accentuate", author: "@snapseed", category: "Discover", summary: "Shadow clarity recovery with vibrant mids and texture.", preview_css: "contrast(1.14) saturate(1.24) brightness(1.02)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Portrait", author: "@snapseed", category: "Discover", summary: "Warm natural skin tones with soft spotlight falloff.", preview_css: "saturate(1.06) brightness(1.04) sepia(0.1)", glow: 12.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Smooth", author: "@snapseed", category: "Discover", summary: "Gentle midtone rolloff and silky matte tonal curve.", preview_css: "contrast(0.95) brightness(1.03)", glow: 18.0, fade: 12.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Fine Art", author: "@snapseed", category: "Discover", summary: "Gallery monochrome toning with deep silver blacks.", preview_css: "grayscale(1) contrast(1.18) brightness(1.02)", glow: 0.0, fade: 4.0, frame_border: 24.0 },
    DiscoverLookDef { name: "Bright", author: "@snapseed", category: "Discover", summary: "High-key luminosity lift preserving clean highlights.", preview_css: "brightness(1.18) saturate(1.08)", glow: 16.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Push", author: "@snapseed", category: "Discover", summary: "Analog pushed film look with rich warm midrange punch.", preview_css: "contrast(1.26) saturate(1.18) sepia(0.14)", glow: 8.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Structure", author: "@snapseed", category: "Discover", summary: "Crisp micro-contrast emphasis across detail & textures.", preview_css: "contrast(1.28) brightness(1.0)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Silhouette", author: "@snapseed", category: "Discover", summary: "Crushed architectural shadows against radiant skies.", preview_css: "contrast(1.55) brightness(0.92)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Vivid", author: "@apple", category: "Apple", summary: "Vibrant daylight contrast and crisp blues & greens.", preview_css: "saturate(1.32) contrast(1.08)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Vivid Warm", author: "@apple", category: "Apple", summary: "Golden warmth layered over Vivid color response.", preview_css: "saturate(1.28) sepia(0.18)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Vivid Cool", author: "@apple", category: "Apple", summary: "Crisp arctic tint with heightened micro-saturation.", preview_css: "saturate(1.26) hue-rotate(-10deg)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Dramatic", author: "@apple", category: "Apple", summary: "Editorial film contrast with toned highlight rolloff.", preview_css: "contrast(1.24) saturate(0.88)", glow: 0.0, fade: 6.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Dramatic Warm", author: "@apple", category: "Apple", summary: "Warm obsidian editorial toning for moody scenes.", preview_css: "contrast(1.22) saturate(0.88) sepia(0.24)", glow: 0.0, fade: 6.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Dramatic Cool", author: "@apple", category: "Apple", summary: "Cool steel cinema grading with crisp blacks.", preview_css: "contrast(1.24) saturate(0.84) hue-rotate(-12deg)", glow: 0.0, fade: 6.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Mono", author: "@apple", category: "Apple", summary: "Balanced neutral black & white tonal response.", preview_css: "grayscale(1)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Silvertone", author: "@apple", category: "Apple", summary: "Cool selenium silver-gelatin monochrome print look.", preview_css: "grayscale(1) contrast(1.14)", glow: 0.0, fade: 4.0, frame_border: 0.0 },
    DiscoverLookDef { name: "Noir", author: "@apple", category: "Apple", summary: "Deep high-contrast classic noir silver blacks.", preview_css: "grayscale(1) contrast(1.42) brightness(0.95)", glow: 0.0, fade: 0.0, frame_border: 0.0 },
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedLook {
    pub name: String,
    pub state_json: String,
}

pub const LIGHTROOM_PROFILES: &[&str] = &[
    "Adobe Color",
    "Adobe Vivid",
    "Adobe Landscape",
    "Adobe Portrait",
    "Adobe Monochrome",
    "FOTOSK Neutral",
];

pub const BOKEH_SHAPES: &[&str] = &["Circle", "Pentagon", "Bubble"];

pub const ASPECT_RATIOS: &[&str] = &[
    "Original", "Freeform", "Square", "16:9", "4:5", "5:7", "4:3", "3:5", "3:2",
];

pub const MIXER_CHANNELS: &[(&str, &str)] = &[
    ("Red", "#ff453a"),
    ("Orange", "#ff9f0a"),
    ("Yellow", "#ffd60a"),
    ("Green", "#32d74b"),
    ("Aqua", "#64d2ff"),
    ("Blue", "#0a84ff"),
    ("Purple", "#bf5af2"),
    ("Magenta", "#ff375f"),
];

pub fn default_editor_state() -> EditorState {
    let mut sections = HashMap::new();
    for (id, open) in [
        ("light", true),
        ("curves", false),
        ("color", true),
        ("colorMixer", false),
        ("colorGrading", false),
        ("effects", true),
        ("detail", false),
        ("optics", false),
        ("lensBlur", false),
        ("snapshots", false),
        ("whiteBalance", true),
        ("blackAndWhite", false),
        ("levels", false),
        ("redEye", false),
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
        "whites",
        "blacks",
        "brightness",
        "contrast",
        "saturation",
        "vibrance",
        "cast",
        "warmth",
        "tint",
        "parametricHighlights",
        "parametricLights",
        "parametricDarks",
        "parametricShadows",
        "texture",
        "clarity",
        "dehaze",
        "vignetteAmount",
        "vignetteRoundness",
        "grainAmount",
        "sharpenIntensity",
        "sharpenMasking",
        "noiseAmount",
        "noiseContrast",
        "noiseColor",
        "defringe",
        "distortion",
        "lensBlurAmount",
        "fade",
        "halation",
        "glow",
        "frameBorder",
    ] {
        values.insert(k.to_string(), 0.0);
    }
    values.insert("levelsBlack".to_string(), 0.0);
    values.insert("levelsGamma".to_string(), 50.0);
    values.insert("levelsWhite".to_string(), 100.0);
    values.insert("vignetteMidpoint".to_string(), 50.0);
    values.insert("vignetteFeather".to_string(), 50.0);
    values.insert("grainSize".to_string(), 25.0);
    values.insert("grainRoughness".to_string(), 50.0);
    values.insert("sharpenRadius".to_string(), 1.0);
    values.insert("sharpenDetail".to_string(), 25.0);
    values.insert("noiseDetail".to_string(), 50.0);
    values.insert("lensFocalRange".to_string(), 50.0);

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
        profile: "Adobe Color".to_string(),
        hdr_mode: false,
        bw_mode: false,
        curve_mode: "point".to_string(),
        mixer: [DspMixerChannel::default(); 8],
        mixer_channel: 0,
        point_color_hue: 0.0,
        point_color_hue_shift: 0.0,
        point_color_sat_scale: 0.0,
        point_color_lum_scale: 0.0,
        point_color_range: 50.0,
        grade_shadows: DspGradeZone::default(),
        grade_midtones: DspGradeZone::default(),
        grade_highlights: DspGradeZone::default(),
        grade_blending: 50.0,
        grade_balance: 0.0,
        grade_zone: 1,
        remove_ca: false,
        lens_bokeh: "Circle".to_string(),
        masks: Vec::new(),
        selected_mask: None,
        snapshots: Vec::new(),
    }
}

pub fn parse_saved_state(raw: Option<&str>) -> EditorState {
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
    if parsed.profile.is_empty() {
        parsed.profile = "Adobe Color".to_string();
    }
    if parsed.lens_bokeh.is_empty() {
        parsed.lens_bokeh = "Circle".to_string();
    }
    if parsed.curve_mode.is_empty() {
        parsed.curve_mode = "point".to_string();
    }
    parsed
}

pub fn is_identity_curve(pts: &[CurvePoint]) -> bool {
    pts.len() == 2
        && (pts[0].x - 0.0).abs() < 1e-4
        && (pts[0].y - 0.0).abs() < 1e-4
        && (pts[1].x - 1.0).abs() < 1e-4
        && (pts[1].y - 1.0).abs() < 1e-4
}

pub fn section_keys(id: &str) -> &'static [&'static str] {
    match id {
        "light" => &[
            "brilliance",
            "exposure",
            "highlights",
            "shadows",
            "whites",
            "blacks",
            "brightness",
            "contrast",
        ],
        "color" => &["warmth", "tint", "saturation", "vibrance", "cast"],
        "curves" => &[
            "parametricHighlights",
            "parametricLights",
            "parametricDarks",
            "parametricShadows",
        ],
        "effects" => &[
            "texture",
            "clarity",
            "dehaze",
            "vignetteAmount",
            "grainAmount",
            "fade",
            "halation",
            "glow",
            "frameBorder",
        ],
        "detail" => &["sharpenIntensity", "noiseAmount", "noiseColor"],
        "optics" => &["defringe", "distortion"],
        "lensBlur" => &["lensBlurAmount"],
        "whiteBalance" => &["warmth", "tint"],
        _ => &[],
    }
}

pub fn is_section_edited(st: &EditorState, id: &str) -> bool {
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
        "light" => st.thumbs.light != 0 || st.hdr_mode || st.profile != "Adobe Color",
        "color" => st.thumbs.color != 0,
        "blackAndWhite" => st.thumbs.bw != 0 || st.bw_mode,
        "colorMixer" => {
            st.mixer.iter().any(|m| {
                m.hue.abs() > 1e-4 || m.sat.abs() > 1e-4 || m.lum.abs() > 1e-4
            }) || st.point_color_hue_shift.abs() > 1e-4
                || st.point_color_sat_scale.abs() > 1e-4
                || st.point_color_lum_scale.abs() > 1e-4
        }
        "colorGrading" => {
            st.grade_shadows.sat > 1e-3
                || st.grade_shadows.lum.abs() > 1e-3
                || st.grade_midtones.sat > 1e-3
                || st.grade_midtones.lum.abs() > 1e-3
                || st.grade_highlights.sat > 1e-3
                || st.grade_highlights.lum.abs() > 1e-3
        }
        "optics" => st.remove_ca,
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

pub fn is_section_enabled(st: &EditorState, id: &str) -> bool {
    st.sections.get(id).map(|s| s.enabled).unwrap_or(true) && is_section_edited(st, id)
}

pub fn any_edited(st: &EditorState) -> bool {
    if st.filter != "Original" || st.hdr_mode || st.bw_mode || st.profile != "Adobe Color" {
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
    if !st.red_eye_spots.is_empty()
        || !st.retouch_spots.is_empty()
        || st.masks.iter().any(|m| m.enabled)
    {
        return true;
    }
    [
        "light",
        "curves",
        "levels",
        "color",
        "whiteBalance",
        "colorMixer",
        "colorGrading",
        "effects",
        "detail",
        "optics",
        "lensBlur",
        "blackAndWhite",
        "redEye",
    ]
    .iter()
    .any(|id| is_section_edited(st, id))
}

fn map_pts(pts: &[CurvePoint]) -> Vec<DspCurvePoint> {
    pts.iter()
        .map(|p| DspCurvePoint { x: p.x, y: p.y })
        .collect()
}

pub fn to_develop_params(st: &EditorState) -> DevelopParams {
    let val = |k: &str| st.values.get(k).copied().unwrap_or(0.0) as f32;
    let enabled = |id: &str| st.sections.get(id).map(|s| s.enabled).unwrap_or(true);
    let light_on = enabled("light");
    let color_on = enabled("color");
    let curves_on = enabled("curves");
    let levels_on = enabled("levels");
    let effects_on = enabled("effects");
    let detail_on = enabled("detail");
    let optics_on = enabled("optics");
    let lens_on = enabled("lensBlur");

    let mut params = DevelopParams {
        profile: st.profile.clone(),
        hdr_mode: st.hdr_mode,
        bw_mode: st.bw_mode || is_section_enabled(st, "blackAndWhite"),
        light_enabled: light_on,
        brilliance: val("brilliance"),
        exposure: val("exposure"),
        highlights: val("highlights"),
        shadows: val("shadows"),
        whites: val("whites"),
        blacks: val("blacks"),
        brightness: val("brightness"),
        contrast: val("contrast"),
        curves_enabled: curves_on,
        rgb_curve: map_pts(&st.curves.rgb),
        r_curve: map_pts(&st.curves.red),
        g_curve: map_pts(&st.curves.green),
        b_curve: map_pts(&st.curves.blue),
        parametric_highlights: val("parametricHighlights"),
        parametric_lights: val("parametricLights"),
        parametric_darks: val("parametricDarks"),
        parametric_shadows: val("parametricShadows"),
        levels_enabled: levels_on,
        levels_black: val("levelsBlack"),
        levels_gamma: st.values.get("levelsGamma").copied().unwrap_or(50.0) as f32,
        levels_white: st.values.get("levelsWhite").copied().unwrap_or(100.0) as f32,
        color_enabled: color_on,
        wb_enabled: color_on || enabled("whiteBalance"),
        warmth: val("warmth"),
        tint: val("tint"),
        vibrance: val("vibrance"),
        saturation: val("saturation"),
        cast: val("cast"),
        mixer_enabled: enabled("colorMixer"),
        mixer: st.mixer,
        point_color_hue: st.point_color_hue as f32,
        point_color_hue_shift: st.point_color_hue_shift as f32,
        point_color_sat_scale: st.point_color_sat_scale as f32,
        point_color_lum_scale: st.point_color_lum_scale as f32,
        point_color_range: st.point_color_range as f32,
        grading_enabled: enabled("colorGrading"),
        grade_shadows: st.grade_shadows,
        grade_midtones: st.grade_midtones,
        grade_highlights: st.grade_highlights,
        grade_blending: st.grade_blending as f32,
        grade_balance: st.grade_balance as f32,
        effects_enabled: effects_on,
        texture: val("texture"),
        clarity: val("clarity"),
        dehaze: val("dehaze"),
        vignette_amount: val("vignetteAmount"),
        vignette_midpoint: st.values.get("vignetteMidpoint").copied().unwrap_or(50.0) as f32,
        vignette_roundness: val("vignetteRoundness"),
        vignette_feather: st.values.get("vignetteFeather").copied().unwrap_or(50.0) as f32,
        grain_amount: val("grainAmount"),
        grain_size: st.values.get("grainSize").copied().unwrap_or(25.0) as f32,
        grain_roughness: st.values.get("grainRoughness").copied().unwrap_or(50.0) as f32,
        detail_enabled: detail_on,
        sharpen_amount: val("sharpenIntensity"),
        sharpen_radius: st.values.get("sharpenRadius").copied().unwrap_or(1.0) as f32,
        sharpen_detail: st.values.get("sharpenDetail").copied().unwrap_or(25.0) as f32,
        sharpen_masking: val("sharpenMasking"),
        noise_luminance: val("noiseAmount"),
        noise_detail: st.values.get("noiseDetail").copied().unwrap_or(50.0) as f32,
        noise_contrast: val("noiseContrast"),
        noise_color: val("noiseColor"),
        optics_enabled: optics_on,
        remove_ca: st.remove_ca,
        defringe: val("defringe"),
        distortion: val("distortion"),
        lens_blur_enabled: lens_on,
        lens_blur_amount: val("lensBlurAmount"),
        lens_bokeh: st.lens_bokeh.clone(),
        lens_focal_range: st.values.get("lensFocalRange").copied().unwrap_or(50.0) as f32,
        filter_name: st.filter.clone(),
        filter_strength: st.filter_strength as f32,
        fade: val("fade"),
        halation: val("halation"),
        glow: val("glow"),
        frame_border: val("frameBorder"),
        crop_x: st.crop.rect.x as f32,
        crop_y: st.crop.rect.y as f32,
        crop_w: st.crop.rect.w as f32,
        crop_h: st.crop.rect.h as f32,
        perspective_v: st.crop.vertical as f32,
        perspective_h: st.crop.horizontal as f32,
        masks: st.masks.clone(),
        red_eye_spots: if enabled("redEye") {
            st.red_eye_spots
                .iter()
                .map(|m| DspSpotPoint { x: m.x, y: m.y, r: m.r })
                .collect()
        } else {
            Vec::new()
        },
        retouch_spots: st
            .retouch_spots
            .iter()
            .map(|m| DspSpotPoint { x: m.x, y: m.y, r: m.r })
            .collect(),
    };

    // Light quick-strip presets (if user clicked light quick-thumbs 1..4)
    match st.thumbs.light {
        1 => params.exposure += 18.0,
        2 => params.exposure -= 18.0,
        3 => {
            params.contrast += 24.0;
            params.exposure += 8.0;
        }
        4 => {
            params.contrast += 20.0;
            params.shadows -= 14.0;
        }
        _ => {}
    }

    params
}

const CLIPBOARD_KEY: &str = "fotosk_edit_settings_clipboard_v1";

pub fn save_clipboard_settings(st: &EditorState) {
    let mut clone = st.clone();
    // Never overwrite target photo's custom crop/spots unless user wants tone/color/effects look
    clone.crop = CropState::default();
    clone.red_eye_spots.clear();
    clone.retouch_spots.clear();
    clone.snapshots.clear();
    if let Ok(json) = serde_json::to_string(&clone) {
        if let Some(win) = web_sys::window() {
            if let Ok(Some(ls)) = win.local_storage() {
                let _ = ls.set_item(CLIPBOARD_KEY, &json);
            }
        }
    }
}

pub fn load_clipboard_settings() -> Option<EditorState> {
    let win = web_sys::window()?;
    let ls = win.local_storage().ok()??;
    let raw = ls.get_item(CLIPBOARD_KEY).ok()??;
    serde_json::from_str::<EditorState>(&raw).ok()
}

const CUSTOM_LOOKS_KEY: &str = "fotosk.editor.customLooks.v1";
const LAST_EDITS_KEY: &str = "fotosk.editor.lastEdits.v1";
const FAV_LOOKS_KEY: &str = "fotosk.editor.favLooks.v1";

fn read_storage(key: &str) -> Option<String> {
    let win = web_sys::window()?;
    let ls = win.local_storage().ok()??;
    ls.get_item(key).ok()?
}

fn write_storage(key: &str, val: &str) {
    let Some(win) = web_sys::window() else { return; };
    let Ok(Some(ls)) = win.local_storage() else { return; };
    let _ = ls.set_item(key, val);
}

pub fn apply_discover_look(s: &mut EditorState, def: DiscoverLookDef) {
    s.filter = def.name.to_string();
    if s.filter_strength < 5.0 {
        s.filter_strength = 100.0;
    }
    s.values.insert("glow".to_string(), def.glow);
    s.values.insert("fade".to_string(), def.fade);
    s.values.insert("frameBorder".to_string(), def.frame_border);
}

pub fn apply_named_look(s: &mut EditorState, name: &str) {
    if name == "Original" {
        s.filter = "Original".to_string();
        s.values.insert("glow".to_string(), 0.0);
        s.values.insert("fade".to_string(), 0.0);
        s.values.insert("frameBorder".to_string(), 0.0);
        return;
    }
    if let Some(def) = DISCOVER_LOOKS.iter().find(|d| d.name == name) {
        apply_discover_look(s, *def);
    } else {
        s.filter = name.to_string();
    }
}

pub fn find_discover_look(name: &str) -> Option<&'static DiscoverLookDef> {
    DISCOVER_LOOKS.iter().find(|d| d.name == name)
}

pub fn load_custom_looks() -> Vec<SavedLook> {
    read_storage(CUSTOM_LOOKS_KEY)
        .and_then(|s| serde_json::from_str::<Vec<SavedLook>>(&s).ok())
        .unwrap_or_default()
}

pub fn save_custom_looks(looks: &[SavedLook]) {
    if let Ok(raw) = serde_json::to_string(looks) {
        write_storage(CUSTOM_LOOKS_KEY, &raw);
    }
}

pub fn look_recipe_json(st: &EditorState) -> String {
    let mut recipe = st.clone();
    recipe.crop = CropState::default();
    recipe.snapshots.clear();
    recipe.red_eye_spots.clear();
    recipe.retouch_spots.clear();
    serde_json::to_string(&recipe).unwrap_or_default()
}

pub fn save_last_edits(st: &EditorState) {
    let raw = look_recipe_json(st);
    if !raw.is_empty() {
        write_storage(LAST_EDITS_KEY, &raw);
    }
}

pub fn load_last_edits() -> Option<String> {
    read_storage(LAST_EDITS_KEY)
}

pub fn load_favorite_looks() -> Vec<String> {
    read_storage(FAV_LOOKS_KEY)
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

pub fn toggle_favorite_look(name: &str) -> Vec<String> {
    let mut favs = load_favorite_looks();
    if let Some(pos) = favs.iter().position(|x| x == name) {
        favs.remove(pos);
    } else {
        favs.push(name.to_string());
    }
    if let Ok(raw) = serde_json::to_string(&favs) {
        write_storage(FAV_LOOKS_KEY, &raw);
    }
    favs
}

pub fn create_radial_mask(idx: usize) -> DspMaskLayer {
    DspMaskLayer {
        id: format!("mask-{idx}"),
        name: format!("Radial {idx}"),
        kind: DspMaskKind::Radial,
        enabled: true,
        invert: false,
        x1: 0.5,
        y1: 0.5,
        x2: 0.78,
        y2: 0.78,
        feather: 55.0,
        exposure: 20.0,
        ..Default::default()
    }
}

pub fn create_linear_mask(idx: usize) -> DspMaskLayer {
    DspMaskLayer {
        id: format!("mask-{idx}"),
        name: format!("Linear {idx}"),
        kind: DspMaskKind::Linear,
        enabled: true,
        invert: false,
        x1: 0.5,
        y1: 0.15,
        x2: 0.5,
        y2: 0.65,
        feather: 50.0,
        exposure: -25.0,
        ..Default::default()
    }
}

pub fn aspect_ratio_value(aspect: &str, orig_ar: f64) -> Option<f64> {
    match aspect {
        "Original" => Some(orig_ar),
        "Square" => Some(1.0),
        "16:9" => Some(16.0 / 9.0),
        "4:5" => Some(4.0 / 5.0),
        "5:7" => Some(5.0 / 7.0),
        "4:3" => Some(4.0 / 3.0),
        "3:5" => Some(3.0 / 5.0),
        "3:2" => Some(3.0 / 2.0),
        _ => None,
    }
}

pub fn fit_aspect_crop(orig_w: f64, orig_h: f64, target_ar: f64) -> CropRect {
    if orig_w <= 0.0 || orig_h <= 0.0 || target_ar <= 0.0 {
        return CropRect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
    }
    let cur_ar = orig_w / orig_h;
    if (cur_ar - target_ar).abs() < 0.005 {
        return CropRect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
    }
    if target_ar > cur_ar {
        let h = (cur_ar / target_ar).clamp(0.1, 1.0);
        CropRect { x: 0.0, y: (1.0 - h) * 0.5, w: 1.0, h }
    } else {
        let w = (target_ar / cur_ar).clamp(0.1, 1.0);
        CropRect { x: (1.0 - w) * 0.5, y: 0.0, w, h: 1.0 }
    }
}

#[allow(dead_code)]
pub fn html_canvas_cast(el: &web_sys::Element) -> Option<&web_sys::HtmlCanvasElement> {
    el.dyn_ref::<web_sys::HtmlCanvasElement>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_state_is_unedited_and_converts_cleanly() {
        let st = default_editor_state();
        assert!(!any_edited(&st));
        let dp = to_develop_params(&st);
        assert_eq!(dp.exposure, 0.0);
        assert_eq!(dp.dehaze, 0.0);
        assert!(!dp.hdr_mode);
        assert_eq!(dp.profile, "Adobe Color");
    }

    #[test]
    fn lightroom_fields_mark_edited_and_roundtrip_legacy_json() {
        let legacy = r#"{"mode":"adjust","sections":{},"values":{"exposure":25},"thumbs":{"light":0,"color":0,"bw":0},"wbMode":"neutral-gray","selSwatch":0,"filter":"Original","filterStrength":100,"curves":{"rgb":[{"x":0,"y":0},{"x":1,"y":1}],"red":[{"x":0,"y":0},{"x":1,"y":1}],"green":[{"x":0,"y":0},{"x":1,"y":1}],"blue":[{"x":0,"y":0},{"x":1,"y":1}],"active":"rgb"},"crop":{"rotation":0,"straighten":0,"vertical":0,"horizontal":0,"aspect":"Freeform","flipH":false,"flipV":false,"rect":{"x":0,"y":0,"w":1,"h":1},"active":false},"zoom":1.0}"#;
        let parsed = parse_saved_state(Some(legacy));
        assert!(any_edited(&parsed));
        let mut s2 = parsed;
        s2.values.insert("clarity".to_string(), 42.0);
        s2.values.insert("dehaze".to_string(), 30.0);
        s2.mixer[5].sat = -40.0;
        let dp = to_develop_params(&s2);
        assert_eq!(dp.clarity, 42.0);
        assert_eq!(dp.dehaze, 30.0);
        assert_eq!(dp.mixer[5].sat, -40.0);
    }

    #[test]
    fn aspect_crop_fits_cleanly_within_unit_square() {
        let r = fit_aspect_crop(1600.0, 1200.0, 1.0);
        assert!((r.w - 0.75).abs() < 1e-3);
        assert!((r.h - 1.0).abs() < 1e-3);
    }

    #[test]
    fn snapseed_discover_look_populates_glow_fade_and_gallery_frame() {
        let mut st = default_editor_state();
        apply_named_look(&mut st, "Golden Glow");
        assert!(any_edited(&st));
        let dp = to_develop_params(&st);
        assert_eq!(dp.filter_name, "Golden Glow");
        assert!(dp.glow > 30.0);
        assert!(dp.frame_border > 30.0);
        apply_named_look(&mut st, "Original");
        assert_eq!(to_develop_params(&st).glow, 0.0);
        assert!(!any_edited(&st));
    }
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpotPoint {
    pub x: f32,
    pub y: f32,
    pub r: f32,
}

/// One of Lightroom's 8 standard HSL Color Mixer channels:
/// 0=Red, 1=Orange, 2=Yellow, 3=Green, 4=Aqua, 5=Blue, 6=Purple, 7=Magenta.
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerChannel {
    pub hue: f32,
    pub sat: f32,
    pub lum: f32,
}

/// One Color Grading wheel (Shadows / Midtones / Highlights).
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ColorGradeZone {
    pub hue: f32, // 0..360 deg
    pub sat: f32, // 0..100
    pub lum: f32, // -100..100
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MaskKind {
    Radial,
    Linear,
}

impl Default for MaskKind {
    fn default() -> Self {
        Self::Radial
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MaskLayer {
    pub id: String,
    pub name: String,
    pub kind: MaskKind,
    pub enabled: bool,
    pub invert: bool,
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub feather: f32,
    pub exposure: f32,
    pub contrast: f32,
    pub highlights: f32,
    pub shadows: f32,
    pub warmth: f32,
    pub tint: f32,
    pub saturation: f32,
    pub clarity: f32,
    pub dehaze: f32,
}

impl Default for MaskLayer {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "Radial Mask".to_string(),
            kind: MaskKind::Radial,
            enabled: true,
            invert: false,
            x1: 0.5,
            y1: 0.5,
            x2: 0.78,
            y2: 0.78,
            feather: 55.0,
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            warmth: 0.0,
            tint: 0.0,
            saturation: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DevelopParams {
    // Profiles & Quick Modes
    pub profile: String,
    pub hdr_mode: bool,
    pub bw_mode: bool,

    // Light (-100..100; exposure mapped to +-5 EV)
    pub light_enabled: bool,
    pub brilliance: f32,
    pub exposure: f32,
    pub highlights: f32,
    pub shadows: f32,
    pub whites: f32,
    pub blacks: f32,
    pub brightness: f32,
    pub contrast: f32,

    // Curves & Levels
    pub curves_enabled: bool,
    pub rgb_curve: Vec<CurvePoint>,
    pub r_curve: Vec<CurvePoint>,
    pub g_curve: Vec<CurvePoint>,
    pub b_curve: Vec<CurvePoint>,
    pub parametric_highlights: f32,
    pub parametric_lights: f32,
    pub parametric_darks: f32,
    pub parametric_shadows: f32,
    pub levels_enabled: bool,
    pub levels_black: f32,
    pub levels_gamma: f32,
    pub levels_white: f32,

    // Color & White Balance
    pub color_enabled: bool,
    pub wb_enabled: bool,
    pub warmth: f32,
    pub tint: f32,
    pub vibrance: f32,
    pub saturation: f32,
    pub cast: f32,

    // Color Mixer (8 bands: R, O, Y, G, A, B, P, M) & Point Color
    pub mixer_enabled: bool,
    pub mixer: [MixerChannel; 8],
    pub point_color_hue: f32,
    pub point_color_hue_shift: f32,
    pub point_color_sat_scale: f32,
    pub point_color_lum_scale: f32,
    pub point_color_range: f32,

    // 3-Way Color Grading
    pub grading_enabled: bool,
    pub grade_shadows: ColorGradeZone,
    pub grade_midtones: ColorGradeZone,
    pub grade_highlights: ColorGradeZone,
    pub grade_blending: f32,
    pub grade_balance: f32,

    // Effects
    pub effects_enabled: bool,
    pub texture: f32,
    pub clarity: f32,
    pub dehaze: f32,
    pub vignette_amount: f32,
    pub vignette_midpoint: f32,
    pub vignette_roundness: f32,
    pub vignette_feather: f32,
    pub grain_amount: f32,
    pub grain_size: f32,
    pub grain_roughness: f32,

    // Detail (Sharpen & Noise Reduction)
    pub detail_enabled: bool,
    pub sharpen_amount: f32,
    pub sharpen_radius: f32,
    pub sharpen_detail: f32,
    pub sharpen_masking: f32,
    pub noise_luminance: f32,
    pub noise_detail: f32,
    pub noise_contrast: f32,
    pub noise_color: f32,

    // Optics
    pub optics_enabled: bool,
    pub remove_ca: bool,
    pub defringe: f32,
    pub distortion: f32,

    // Lens Blur
    pub lens_blur_enabled: bool,
    pub lens_blur_amount: f32,
    pub lens_bokeh: String,
    pub lens_focal_range: f32,

    // Look / Filter preset (Lightroom & Snapseed optical recipes)
    pub filter_name: String,
    pub filter_strength: f32,
    pub fade: f32,
    pub halation: f32,
    pub glow: f32,
    pub frame_border: f32,

    // Geometry Perspective & Crop
    pub crop_x: f32,
    pub crop_y: f32,
    pub crop_w: f32,
    pub crop_h: f32,
    pub perspective_v: f32,
    pub perspective_h: f32,

    // Local Masks & Spots
    pub masks: Vec<MaskLayer>,
    pub red_eye_spots: Vec<SpotPoint>,
    pub retouch_spots: Vec<SpotPoint>,
}

impl Default for DevelopParams {
    fn default() -> Self {
        let diag = || {
            vec![
                CurvePoint { x: 0.0, y: 0.0 },
                CurvePoint { x: 1.0, y: 1.0 },
            ]
        };
        Self {
            profile: "Adobe Color".to_string(),
            hdr_mode: false,
            bw_mode: false,
            light_enabled: true,
            brilliance: 0.0,
            exposure: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            brightness: 0.0,
            contrast: 0.0,
            curves_enabled: true,
            rgb_curve: diag(),
            r_curve: diag(),
            g_curve: diag(),
            b_curve: diag(),
            parametric_highlights: 0.0,
            parametric_lights: 0.0,
            parametric_darks: 0.0,
            parametric_shadows: 0.0,
            levels_enabled: true,
            levels_black: 0.0,
            levels_gamma: 50.0,
            levels_white: 100.0,
            color_enabled: true,
            wb_enabled: true,
            warmth: 0.0,
            tint: 0.0,
            vibrance: 0.0,
            saturation: 0.0,
            cast: 0.0,
            mixer_enabled: true,
            mixer: [MixerChannel::default(); 8],
            point_color_hue: 0.0,
            point_color_hue_shift: 0.0,
            point_color_sat_scale: 0.0,
            point_color_lum_scale: 0.0,
            point_color_range: 50.0,
            grading_enabled: true,
            grade_shadows: ColorGradeZone::default(),
            grade_midtones: ColorGradeZone::default(),
            grade_highlights: ColorGradeZone::default(),
            grade_blending: 50.0,
            grade_balance: 0.0,
            effects_enabled: true,
            texture: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
            vignette_amount: 0.0,
            vignette_midpoint: 50.0,
            vignette_roundness: 0.0,
            vignette_feather: 50.0,
            grain_amount: 0.0,
            grain_size: 25.0,
            grain_roughness: 50.0,
            detail_enabled: true,
            sharpen_amount: 0.0,
            sharpen_radius: 1.0,
            sharpen_detail: 25.0,
            sharpen_masking: 0.0,
            noise_luminance: 0.0,
            noise_detail: 50.0,
            noise_contrast: 0.0,
            noise_color: 0.0,
            optics_enabled: true,
            remove_ca: false,
            defringe: 0.0,
            distortion: 0.0,
            lens_blur_enabled: true,
            lens_blur_amount: 0.0,
            lens_bokeh: "Circle".to_string(),
            lens_focal_range: 50.0,
            filter_name: "Original".to_string(),
            filter_strength: 100.0,
            fade: 0.0,
            halation: 0.0,
            glow: 0.0,
            frame_border: 0.0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 1.0,
            crop_h: 1.0,
            perspective_v: 0.0,
            perspective_h: 0.0,
            masks: Vec::new(),
            red_eye_spots: Vec::new(),
            retouch_spots: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoToneResult {
    pub exposure: i32,
    pub contrast: i32,
    pub highlights: i32,
    pub shadows: i32,
    pub whites: i32,
    pub blacks: i32,
    pub vibrance: i32,
}

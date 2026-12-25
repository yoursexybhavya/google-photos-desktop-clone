use fotosk_dsp::{self, DevelopParams};
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub use fotosk_dsp::{CurvePoint, SpotPoint};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPostOps {
    pub curves_enabled: bool,
    pub levels_enabled: bool,
    pub rgb_curve: Vec<CurvePoint>,
    pub r_curve: Vec<CurvePoint>,
    pub g_curve: Vec<CurvePoint>,
    pub b_curve: Vec<CurvePoint>,
    pub levels_black: f32,
    pub levels_gamma: f32,
    pub levels_white: f32,
    pub crop_x: f32,
    pub crop_y: f32,
    pub crop_w: f32,
    pub crop_h: f32,
    pub red_eye_spots: Vec<SpotPoint>,
    pub retouch_spots: Vec<SpotPoint>,
    pub vignette_amount: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoAdjustResult {
    pub exposure: i32,
    pub contrast: i32,
    pub highlights: i32,
    pub shadows: i32,
}

pub fn curve_lut(points: &[CurvePoint]) -> [u8; 256] {
    fotosk_dsp::curve_lut(points)
}

pub fn compute_rgb_histogram_64(rgba: &[u8]) -> [u32; 192] {
    fotosk_dsp::compute_rgb_histogram_64(rgba)
}

pub fn auto_straighten_rgba(rgba: &[u8], w: u32, h: u32) -> f32 {
    fotosk_dsp::auto_straighten_rgba(rgba, w, h)
}

pub fn auto_adjust_rgba(rgba: &[u8]) -> AutoAdjustResult {
    let t = fotosk_dsp::auto_tone_rgba(rgba);
    AutoAdjustResult {
        exposure: t.exposure,
        contrast: t.contrast,
        highlights: t.highlights,
        shadows: t.shadows,
    }
}

/// Applies Curves, Levels, Red-Eye, Spot Retouch, and Vignette using shared pure-Rust `fotosk_dsp`.
pub fn apply_pixel_post_ops(px: &mut [u8], width: u32, height: u32, ops: &EditorPostOps) {
    let mut dp = DevelopParams {
        curves_enabled: ops.curves_enabled,
        levels_enabled: ops.levels_enabled,
        rgb_curve: ops.rgb_curve.clone(),
        r_curve: ops.r_curve.clone(),
        g_curve: ops.g_curve.clone(),
        b_curve: ops.b_curve.clone(),
        levels_black: ops.levels_black,
        levels_gamma: ops.levels_gamma,
        levels_white: ops.levels_white,
        crop_x: ops.crop_x,
        crop_y: ops.crop_y,
        crop_w: ops.crop_w,
        crop_h: ops.crop_h,
        red_eye_spots: ops.red_eye_spots.clone(),
        retouch_spots: ops.retouch_spots.clone(),
        vignette_amount: -ops.vignette_amount.abs(),
        ..Default::default()
    };
    if ops.vignette_amount < 0.0 {
        dp.vignette_amount = ops.vignette_amount;
    }
    fotosk_dsp::apply_develop_rgba(px, width, height, &dp);
}

/// Renders an edited JPEG directly in Rust at up to 2400px edge using complete DevelopParams.
pub fn render_edited_jpeg_with_develop(
    src_path: &str,
    dst_path: &str,
    params: &DevelopParams,
    rotate90: u32,
    flip_h: bool,
    flip_v: bool,
) -> Result<(), String> {
    let img = ImageReader::open(Path::new(src_path))
        .map_err(|e| format!("open failed: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("guess failed: {e}"))?
        .decode()
        .map_err(|e| format!("decode failed: {e}"))?;

    let w0 = img.width();
    let h0 = img.height();
    let sx = (params.crop_x * (w0 as f32)).round().clamp(0.0, (w0 as f32 - 1.0).max(0.0)) as u32;
    let sy = (params.crop_y * (h0 as f32)).round().clamp(0.0, (h0 as f32 - 1.0).max(0.0)) as u32;
    let sw = (params.crop_w * (w0 as f32)).round().max(1.0).min((w0 - sx) as f32) as u32;
    let sh = (params.crop_h * (h0 as f32)).round().max(1.0).min((h0 - sy) as f32) as u32;

    let mut cropped = img.crop_imm(sx, sy, sw, sh);
    cropped = match rotate90 % 4 {
        1 => cropped.rotate90(),
        2 => cropped.rotate180(),
        3 => cropped.rotate270(),
        _ => cropped,
    };
    if flip_h {
        cropped = cropped.fliph();
    }
    if flip_v {
        cropped = cropped.flipv();
    }
    let scaled = cropped.resize(2400, 2400, FilterType::Triangle);
    let mut rgba: RgbaImage = scaled.to_rgba8();
    let (rw, rh) = (rgba.width(), rgba.height());
    fotosk_dsp::apply_develop_rgba(rgba.as_mut(), rw, rh, params);

    let out_rgb = DynamicImage::ImageRgba8(rgba).to_rgb8();
    if let Some(p) = Path::new(dst_path).parent() {
        fs::create_dir_all(p).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let mut f = fs::File::create(dst_path).map_err(|e| format!("create failed: {e}"))?;
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut f, 92);
    enc.encode_image(&out_rgb).map_err(|e| format!("encode failed: {e}"))?;
    let _ = Rgba([0, 0, 0, 0]);
    Ok(())
}

/// Renders an edited JPEG directly in Rust at up to 2400px edge.
pub fn render_edited_jpeg_native(
    src_path: &str,
    dst_path: &str,
    ops: &EditorPostOps,
    rotate90: u32,
    flip_h: bool,
    flip_v: bool,
) -> Result<(), String> {
    let dp = DevelopParams {
        curves_enabled: ops.curves_enabled,
        levels_enabled: ops.levels_enabled,
        rgb_curve: ops.rgb_curve.clone(),
        r_curve: ops.r_curve.clone(),
        g_curve: ops.g_curve.clone(),
        b_curve: ops.b_curve.clone(),
        levels_black: ops.levels_black,
        levels_gamma: ops.levels_gamma,
        levels_white: ops.levels_white,
        crop_x: ops.crop_x,
        crop_y: ops.crop_y,
        crop_w: ops.crop_w,
        crop_h: ops.crop_h,
        red_eye_spots: ops.red_eye_spots.clone(),
        retouch_spots: ops.retouch_spots.clone(),
        vignette_amount: if ops.vignette_amount > 0.0 {
            -ops.vignette_amount
        } else {
            ops.vignette_amount
        },
        ..Default::default()
    };
    render_edited_jpeg_with_develop(src_path, dst_path, &dp, rotate90, flip_h, flip_v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curve_histogram_auto_adjust_and_post_ops() {
        let linear = curve_lut(&[]);
        assert_eq!(linear[0], 0);
        assert_eq!(linear[128], 128);
        assert_eq!(linear[255], 255);

        let boosted = curve_lut(&[
            CurvePoint { x: 0.0, y: 0.0 },
            CurvePoint { x: 0.5, y: 0.75 },
            CurvePoint { x: 1.0, y: 1.0 },
        ]);
        assert!(boosted[128] > 180);

        let dark_rgba = vec![20, 20, 20, 255, 20, 20, 20, 255, 250, 10, 10, 255];
        let hist = compute_rgb_histogram_64(&dark_rgba);
        assert_eq!(hist.len(), 192);
        assert_eq!(hist[(20 * 64) >> 8], 2);
        assert_eq!(hist[(250 * 64) >> 8], 1);

        let dark_block = vec![25u8, 25, 25, 255].repeat(64);
        let adj = auto_adjust_rgba(&dark_block);
        assert!(adj.exposure > 0);
        assert!(adj.shadows >= 14);

        assert_eq!(auto_straighten_rgba(&dark_block, 8, 8), 0.0);

        let mut frame = vec![220u8, 40, 40, 255].repeat(64 * 64);
        let ops = EditorPostOps {
            curves_enabled: false,
            levels_enabled: false,
            rgb_curve: vec![],
            r_curve: vec![],
            g_curve: vec![],
            b_curve: vec![],
            levels_black: 0.0,
            levels_gamma: 50.0,
            levels_white: 100.0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 1.0,
            crop_h: 1.0,
            red_eye_spots: vec![SpotPoint { x: 0.5, y: 0.5, r: 0.1 }],
            retouch_spots: vec![],
            vignette_amount: 50.0,
        };
        apply_pixel_post_ops(&mut frame, 64, 64, &ops);
        let center_idx = (32 * 64 + 32) * 4;
        assert!(frame[center_idx] < 100, "red-eye center should desaturate red channel: {}", frame[center_idx]);
        assert!(frame[0] < frame[center_idx + 1] || frame[0] < 220, "corner vignette should darken corner");
    }
}

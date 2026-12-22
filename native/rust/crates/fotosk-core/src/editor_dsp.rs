use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Rgba, RgbaImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotPoint {
    pub x: f32,
    pub y: f32,
    pub r: f32,
}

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

/// Catmull-Rom spline sampling matching Dark Studio tone curves -> 256-entry LUT.
pub fn curve_lut(points: &[CurvePoint]) -> [u8; 256] {
    let mut lut = [0u8; 256];
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| a.x.total_cmp(&b.x));
    if pts.is_empty() {
        for (i, slot) in lut.iter_mut().enumerate() {
            *slot = i as u8;
        }
        return lut;
    }
    for (i, slot) in lut.iter_mut().enumerate() {
        let t = (i as f32) / 255.0;
        let y = if t <= pts[0].x {
            pts[0].y
        } else if t >= pts[pts.len() - 1].x {
            pts[pts.len() - 1].y
        } else {
            let mut j = 0usize;
            while j < pts.len().saturating_sub(2) && pts[j + 1].x < t {
                j += 1;
            }
            let p0 = &pts[j.saturating_sub(1)];
            let p1 = &pts[j];
            let p2 = &pts[(j + 1).min(pts.len() - 1)];
            let p3 = &pts[(j + 2).min(pts.len() - 1)];
            let span = (p2.x - p1.x).max(1e-6);
            let u = (t - p1.x) / span;
            0.5 * (2.0 * p1.y
                + (-p0.y + p2.y) * u
                + (2.0 * p0.y - 5.0 * p1.y + 4.0 * p2.y - p3.y) * u * u
                + (-p0.y + 3.0 * p1.y - 3.0 * p2.y + p3.y) * u * u * u)
        };
        *slot = (y * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    lut
}

/// Computes 64-bin R/G/B histogram `[192 x u32]` (64 R, 64 G, 64 B) over RGBA pixels.
pub fn compute_rgb_histogram_64(rgba: &[u8]) -> [u32; 192] {
    let mut bins = [0u32; 192];
    for px in rgba.chunks_exact(4) {
        let rb = ((px[0] as usize) * 64) >> 8;
        let gb = ((px[1] as usize) * 64) >> 8;
        let bb = ((px[2] as usize) * 64) >> 8;
        bins[rb.min(63)] += 1;
        bins[64 + gb.min(63)] += 1;
        bins[128 + bb.min(63)] += 1;
    }
    bins
}

/// Gradient orientation detector weighted toward near-horizontal horizon lines.
pub fn auto_straighten_rgba(rgba: &[u8], w: u32, h: u32) -> f32 {
    let wi = w as usize;
    let hi = h as usize;
    if wi < 4 || hi < 4 || rgba.len() < wi * hi * 4 {
        return 0.0;
    }
    let mut lum = vec![0.0f32; wi * hi];
    for (p, px) in rgba.chunks_exact(4).take(wi * hi).enumerate() {
        lum[p] = 0.299 * (px[0] as f32) + 0.587 * (px[1] as f32) + 0.114 * (px[2] as f32);
    }
    let mut sum_sin = 0.0f32;
    let mut sum_cos = 0.0f32;
    for y in 1..(hi - 1) {
        for x in 1..(wi - 1) {
            let idx = y * wi + x;
            let gx = lum[idx + 1] - lum[idx - 1];
            let gy = lum[idx + wi] - lum[idx - wi];
            let mag = gx.hypot(gy);
            if mag < 18.0 {
                continue;
            }
            let theta = gy.atan2(gx);
            let line_angle = theta - std::f32::consts::FRAC_PI_2;
            let weight = mag * (-(line_angle / 0.44).powi(2)).exp();
            sum_sin += weight * line_angle.sin();
            sum_cos += weight * line_angle.cos();
        }
    }
    if sum_sin == 0.0 && sum_cos == 0.0 {
        return 0.0;
    }
    let angle = sum_sin.atan2(sum_cos).to_degrees();
    let fix = (-angle).clamp(-15.0, 15.0);
    (fix * 10.0).round() / 10.0
}

pub fn auto_adjust_rgba(rgba: &[u8]) -> AutoAdjustResult {
    let n = rgba.len() / 4;
    if n == 0 {
        return AutoAdjustResult {
            exposure: 0,
            contrast: 0,
            highlights: 0,
            shadows: 0,
        };
    }
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    for px in rgba.chunks_exact(4) {
        let l = (0.299 * (px[0] as f64) + 0.587 * (px[1] as f64) + 0.114 * (px[2] as f64)) / 255.0;
        sum += l;
        sum_sq += l * l;
    }
    let nf = n as f64;
    let mean = sum / nf;
    let std = (sum_sq / nf - mean * mean).max(0.0).sqrt();
    let exposure = ((0.46 - mean) * 150.0).round().clamp(-35.0, 35.0) as i32;
    let contrast = ((0.27 - std) * 160.0).round().clamp(-25.0, 40.0) as i32;
    AutoAdjustResult {
        exposure,
        contrast,
        highlights: if mean > 0.6 { -12 } else { 0 },
        shadows: if mean < 0.35 { 14 } else { 0 },
    }
}

/// Applies Curves, Levels, Red-Eye, Spot Retouch, and Vignette in parallel over an RGBA buffer.
pub fn apply_pixel_post_ops(px: &mut [u8], width: u32, height: u32, ops: &EditorPostOps) {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 || px.len() < w * h * 4 {
        return;
    }

    if ops.curves_enabled || ops.levels_enabled {
        let master = curve_lut(&ops.rgb_curve);
        let lr = curve_lut(&ops.r_curve);
        let lg = curve_lut(&ops.g_curve);
        let lb = curve_lut(&ops.b_curve);
        let b_pt = ops.levels_black / 100.0;
        let w_pt = (ops.levels_white / 100.0).max(b_pt + 0.05);
        let gamma = (50.0 / ops.levels_gamma.max(10.0)).clamp(0.25, 3.5);

        let mut c_r = [0u8; 256];
        let mut c_g = [0u8; 256];
        let mut c_b = [0u8; 256];
        for i in 0..256 {
            let mut vr = i;
            let mut vg = i;
            let mut vb = i;
            if ops.levels_enabled {
                let norm = (((i as f32) / 255.0 - b_pt) / (w_pt - b_pt)).clamp(0.0, 1.0);
                let lv = (norm.powf(gamma) * 255.0).round() as usize;
                vr = lv;
                vg = lv;
                vb = lv;
            }
            if ops.curves_enabled {
                vr = master[lr[vr] as usize] as usize;
                vg = master[lg[vg] as usize] as usize;
                vb = master[lb[vb] as usize] as usize;
            }
            c_r[i] = vr as u8;
            c_g[i] = vg as u8;
            c_b[i] = vb as u8;
        }
        px.par_chunks_exact_mut(4).for_each(|p| {
            p[0] = c_r[p[0] as usize];
            p[1] = c_g[p[1] as usize];
            p[2] = c_b[p[2] as usize];
        });
    }

    let cw = ops.crop_w.max(0.01);
    let ch = ops.crop_h.max(0.01);
    let min_dim = (w.min(h)) as f32;

    for spot in &ops.red_eye_spots {
        let cx = (((spot.x - ops.crop_x) / cw) * (w as f32)).round() as isize;
        let cy = (((spot.y - ops.crop_y) / ch) * (h as f32)).round() as isize;
        let rad = (spot.r * min_dim).round().max(4.0) as isize;
        for dy in -rad..=rad {
            for dx in -rad..=rad {
                let dist = ((dx * dx + dy * dy) as f32).sqrt();
                if dist > rad as f32 {
                    continue;
                }
                let tx = cx + dx;
                let ty = cy + dy;
                if tx < 0 || tx >= w as isize || ty < 0 || ty >= h as isize {
                    continue;
                }
                let idx = ((ty as usize) * w + (tx as usize)) * 4;
                let r = px[idx] as f32;
                let g = px[idx + 1] as f32;
                let b = px[idx + 2] as f32;
                if r > g * 1.15 && r > b * 1.15 {
                    let falloff = 1.0 - dist / (rad as f32);
                    let dark = (g + b) * 0.45;
                    px[idx] = (r * (1.0 - falloff) + dark * falloff).round().clamp(0.0, 255.0) as u8;
                }
            }
        }
    }

    if !ops.retouch_spots.is_empty() {
        let snapshot = px.to_vec();
        for spot in &ops.retouch_spots {
            let cx = (((spot.x - ops.crop_x) / cw) * (w as f32)).round() as isize;
            let cy = (((spot.y - ops.crop_y) / ch) * (h as f32)).round() as isize;
            let rad = (spot.r * min_dim).round().max(4.0) as isize;
            let sample_off = ((rad as f32) * 1.35).round().max(6.0) as isize;
            for dy in -rad..=rad {
                for dx in -rad..=rad {
                    let dist = ((dx * dx + dy * dy) as f32).sqrt();
                    if dist > rad as f32 {
                        continue;
                    }
                    let tx = cx + dx;
                    let ty = cy + dy;
                    if tx < 0 || tx >= w as isize || ty < 0 || ty >= h as isize {
                        continue;
                    }
                    let sx = (tx + sample_off).clamp(0, (w as isize) - 1) as usize;
                    let ti = ((ty as usize) * w + (tx as usize)) * 4;
                    let si = ((ty as usize) * w + sx) * 4;
                    let weight = 1.0 - dist / (rad as f32);
                    let alpha = weight * weight * 0.88;
                    for c in 0..3 {
                        let a = snapshot[ti + c] as f32;
                        let b = snapshot[si + c] as f32;
                        px[ti + c] = (a * (1.0 - alpha) + b * alpha).round().clamp(0.0, 255.0) as u8;
                    }
                }
            }
        }
    }

    if ops.vignette_amount > 0.0 {
        let max_alpha = ((ops.vignette_amount / 100.0) * 0.82).min(0.88);
        let half_w = (w as f32) * 0.5;
        let half_h = (h as f32) * 0.5;
        let r_outer = (w as f32).hypot(h as f32) * 0.55;
        let r_inner = r_outer * 0.34;
        let span = (r_outer - r_inner).max(1.0);
        px.par_chunks_exact_mut(w * 4)
            .enumerate()
            .for_each(|(y, row)| {
                let dy = (y as f32) - half_h;
                for x in 0..w {
                    let dx = (x as f32) - half_w;
                    let d = dx.hypot(dy);
                    if d > r_inner {
                        let t = ((d - r_inner) / span).clamp(0.0, 1.0);
                        let mul = 1.0 - t * max_alpha;
                        let base = x * 4;
                        row[base] = ((row[base] as f32) * mul).round() as u8;
                        row[base + 1] = ((row[base + 1] as f32) * mul).round() as u8;
                        row[base + 2] = ((row[base + 2] as f32) * mul).round() as u8;
                    }
                }
            });
    }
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
    let img = ImageReader::open(Path::new(src_path))
        .map_err(|e| format!("open failed: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("guess failed: {e}"))?
        .decode()
        .map_err(|e| format!("decode failed: {e}"))?;

    let w0 = img.width();
    let h0 = img.height();
    let sx = (ops.crop_x * (w0 as f32)).round().clamp(0.0, w0 as f32 - 1.0) as u32;
    let sy = (ops.crop_y * (h0 as f32)).round().clamp(0.0, h0 as f32 - 1.0) as u32;
    let sw = (ops.crop_w * (w0 as f32)).round().max(1.0).min((w0 - sx) as f32) as u32;
    let sh = (ops.crop_h * (h0 as f32)).round().max(1.0).min((h0 - sy) as f32) as u32;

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
    apply_pixel_post_ops(rgba.as_mut(), rw, rh, ops);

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
        assert_eq!(adj.shadows, 14);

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

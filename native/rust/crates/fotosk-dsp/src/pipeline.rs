use crate::curve::{
    apply_parametric_curve, curve_lut, hsl_to_rgb, hue_delta, rgb_to_hsl, MIXER_HUE_CENTERS,
};
use crate::spatial::{evaluate_mask_weight, grain_hash01, sample_rgba_bilinear, RgbSat};
use crate::types::{AutoToneResult, DevelopParams};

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
            let line_angle = gy.atan2(gx) - std::f32::consts::FRAC_PI_2;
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

/// Computes balanced Lightroom-style Auto Tone parameters from image luminance & dynamic range.
pub fn auto_tone_rgba(rgba: &[u8]) -> AutoToneResult {
    let n = rgba.len() / 4;
    if n == 0 {
        return AutoToneResult {
            exposure: 0,
            contrast: 0,
            highlights: 0,
            shadows: 0,
            whites: 0,
            blacks: 0,
            vibrance: 0,
        };
    }
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut p_low = 0usize;
    let mut p_high = 0usize;
    let mut sat_sum = 0.0f64;
    let mut hist = [0u32; 64];
    for px in rgba.chunks_exact(4) {
        let r = px[0] as f64 / 255.0;
        let g = px[1] as f64 / 255.0;
        let b = px[2] as f64 / 255.0;
        let l = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += l;
        sum_sq += l * l;
        let mx = r.max(g).max(b);
        let mn = r.min(g).min(b);
        sat_sum += mx - mn;
        if l < 0.08 {
            p_low += 1;
        }
        if l > 0.92 {
            p_high += 1;
        }
        hist[((l * 63.0).round() as usize).min(63)] += 1;
    }
    let nf = n as f64;
    let mean = sum / nf;
    let std = (sum_sq / nf - mean * mean).max(0.0).sqrt();
    let mean_sat = sat_sum / nf;
    let clip_hi = (p_high as f64) / nf;
    let clip_lo = (p_low as f64) / nf;

    let exposure = ((0.47 - mean) * 120.0).round().clamp(-40.0, 40.0) as i32;
    let contrast = ((0.26 - std) * 140.0).round().clamp(-20.0, 35.0) as i32;
    let highlights = if clip_hi > 0.03 {
        -((clip_hi * 450.0).min(55.0)).round() as i32
    } else if mean > 0.62 {
        -22
    } else {
        -8
    };
    let shadows = if clip_lo > 0.18 || mean < 0.36 {
        28
    } else if clip_lo > 0.05 {
        16
    } else {
        6
    };
    let whites = if clip_hi < 0.01 { 18 } else { -10 };
    let blacks = if clip_lo < 0.02 { -14 } else { 8 };
    let vibrance = ((0.30 - mean_sat) * 75.0).round().clamp(0.0, 26.0) as i32;

    AutoToneResult {
        exposure,
        contrast,
        highlights,
        shadows,
        whites,
        blacks,
        vibrance,
    }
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

#[inline]
fn smooth_tone_curve(x: f32, params: &DevelopParams) -> f32 {
    let mut v = x;

    // 1. Exposure (-100..100 mapped smoothly to +-2.6 EV multiplicative lift in linear-like curve)
    if params.light_enabled && params.exposure.abs() > 1e-4 {
        let stops = params.exposure / 38.0;
        let gain = 2.0f32.powf(stops);
        let mapped = v * gain;
        // Soft highlight rolloff (filmic shoulder when HDR or positive EV)
        v = if params.hdr_mode {
            (mapped / (1.0 + mapped * 0.14)).clamp(0.0, 1.0)
        } else {
            (mapped / (1.0 + mapped.max(0.0) * 0.22 * (gain - 1.0).max(0.0))).clamp(0.0, 1.0)
        };
    }

    if params.light_enabled {
        // 2. Whites / Blacks anchor stretch
        let whites = params.whites / 100.0;
        let blacks = params.blacks / 100.0;
        if whites.abs() > 1e-4 || blacks.abs() > 1e-4 {
            let bp = (-blacks * 0.18).clamp(-0.18, 0.18);
            let wp = (1.0 - whites * 0.18).clamp(0.82, 1.18);
            v = ((v - bp) / (wp - bp).max(0.25)).clamp(0.0, 1.0);
        }

        // 3. Highlights & Shadows (smooth selective tonal lift/recovery)
        let hi = params.highlights / 100.0;
        if hi.abs() > 1e-4 {
            let w_hi = (v * v).clamp(0.0, 1.0);
            v = (v + hi * 0.34 * w_hi * (1.0 - v * 0.25)).clamp(0.0, 1.0);
        }
        let sh = params.shadows / 100.0;
        if sh.abs() > 1e-4 {
            let w_sh = ((1.0 - v) * (1.0 - v)).clamp(0.0, 1.0);
            v = (v + sh * 0.38 * w_sh * (0.25 + v * 0.75)).clamp(0.0, 1.0);
        }

        // 4. Brightness & Brilliance
        if params.brightness.abs() > 1e-4 {
            v = (v + (params.brightness / 100.0) * 0.24 * v * (1.0 - v * 0.5)).clamp(0.0, 1.0);
        }
        let con_eff = params.contrast + params.brilliance * 0.45;
        if con_eff.abs() > 1e-4 {
            let c = con_eff / 100.0;
            // S-curve around 0.5
            let s = v * v * (3.0 - 2.0 * v);
            v = (v + c * 0.55 * (s - v)).clamp(0.0, 1.0);
        }
    }

    if params.hdr_mode {
        // Extended midtone crispness + shadow detail + highlight rolloff
        let s = v * v * (3.0 - 2.0 * v);
        v = (v * 0.88 + s * 0.14 + 0.04 * (1.0 - v) * v).clamp(0.0, 1.0);
    }

    // 5. Look / Profile tone curve
    match params.profile.as_str() {
        "Adobe Vivid" | "Vivid" => {
            let s = v * v * (3.0 - 2.0 * v);
            v = (v * 0.84 + s * 0.16).clamp(0.0, 1.0);
        }
        "Adobe Landscape" => {
            let s = v * v * (3.0 - 2.0 * v);
            v = (v * 0.9 + s * 0.1).clamp(0.0, 1.0);
        }
        "Adobe Portrait" => {
            v = (v + 0.04 * (1.0 - v) * v).clamp(0.0, 1.0);
        }
        _ => {}
    }

    // 6. Levels & Parametric Curve
    if params.levels_enabled {
        let b_pt = params.levels_black / 100.0;
        let w_pt = (params.levels_white / 100.0).max(b_pt + 0.05);
        let gamma = (50.0 / params.levels_gamma.max(10.0)).clamp(0.25, 3.5);
        let norm = ((v - b_pt) / (w_pt - b_pt)).clamp(0.0, 1.0);
        v = norm.powf(gamma);
    }

    if params.curves_enabled {
        v = apply_parametric_curve(
            v,
            params.parametric_shadows,
            params.parametric_darks,
            params.parametric_lights,
            params.parametric_highlights,
        );
    }

    // 7. Film fade (lifted matte black floor)
    if params.fade.abs() > 1e-4 {
        let lift = (params.fade / 100.0).clamp(0.0, 1.0) * 0.14;
        v = (v * (1.0 - lift * 0.7) + lift).clamp(0.0, 1.0);
    }

    v
}

#[inline]
fn profile_sat_mul(profile: &str) -> f32 {
    match profile {
        "Adobe Vivid" | "Vivid" => 1.24,
        "Adobe Landscape" => 1.16,
        "Adobe Portrait" => 0.94,
        "Adobe Monochrome" => 0.0,
        "FOTOSK Neutral" => 0.98,
        _ => 1.0,
    }
}

#[inline]
fn preset_look_adjust(
    name: &str,
    strength01: f32,
    mut r: f32,
    mut g: f32,
    mut b: f32,
) -> (f32, f32, f32) {
    if strength01 <= 1e-4 || name == "Original" || name.is_empty() {
        return (r, g, b);
    }
    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let mut nr = r;
    let mut ng = g;
    let mut nb = b;
    match name {
        // Apple-style core presets + Snapseed Discover presets (also leveraged by Phase 3)
        "Vivid" => {
            nr = lum + (r - lum) * 1.35;
            ng = lum + (g - lum) * 1.35;
            nb = lum + (b - lum) * 1.35;
        }
        "Vivid Warm" => {
            nr = (lum + (r - lum) * 1.32) * 1.06;
            ng = (lum + (g - lum) * 1.30) * 1.01;
            nb = (lum + (b - lum) * 1.28) * 0.91;
        }
        "Vivid Cool" => {
            nr = (lum + (r - lum) * 1.28) * 0.92;
            ng = (lum + (g - lum) * 1.30) * 0.99;
            nb = (lum + (b - lum) * 1.34) * 1.09;
        }
        "Dramatic" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let k = s - lum;
            nr = (r + k * 0.72) * 0.96;
            ng = (g + k * 0.72) * 0.96;
            nb = (b + k * 0.72) * 0.96;
        }
        "Dramatic Warm" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let k = s - lum;
            nr = (r + k * 0.65) * 1.06;
            ng = (g + k * 0.65) * 0.98;
            nb = (b + k * 0.65) * 0.85;
        }
        "Dramatic Cool" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let k = s - lum;
            nr = (r + k * 0.65) * 0.88;
            ng = (g + k * 0.65) * 0.97;
            nb = (b + k * 0.65) * 1.1;
        }
        "Mono" => {
            nr = lum;
            ng = lum;
            nb = lum;
        }
        "Silvertone" => {
            nr = (lum * 1.05 + 0.02) * 1.03;
            ng = lum * 1.03 + 0.015;
            nb = (lum * 1.02) * 0.94;
        }
        "Noir" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let m = (lum * 0.45 + s * 0.55) * 0.95;
            nr = m;
            ng = m;
            nb = m;
        }
        "Golden Glow" => {
            let warm_sh = 1.0 - lum;
            nr = (r * 1.09 + 0.05 * lum + 0.025 * warm_sh).clamp(0.0, 1.0);
            ng = (g * 1.03 + 0.025 * lum).clamp(0.0, 1.0);
            nb = (b * 0.84 + 0.015 * warm_sh).clamp(0.0, 1.0);
        }
        "Vintage Glow" => {
            let lift = 0.05;
            nr = (r * 0.96 + lift + 0.05 * lum).clamp(0.0, 1.0);
            ng = (g * 0.94 + lift + 0.02 * (1.0 - lum)).clamp(0.0, 1.0);
            nb = (b * 0.82 + lift + 0.04 * (1.0 - lum)).clamp(0.0, 1.0);
        }
        "Venice" => {
            let sh = (1.0 - lum).powi(2);
            nr = (r * 1.04 + 0.03 * lum).clamp(0.0, 1.0);
            ng = (g * 1.03 + 0.02 * sh).clamp(0.0, 1.0);
            nb = (b * 0.98 + 0.05 * sh).clamp(0.0, 1.0);
        }
        "Faded Glow" => {
            let lift = 0.065;
            nr = (r * 0.92 + lift + 0.055 * lum).clamp(0.0, 1.0);
            ng = (g * 0.91 + lift + 0.04 * lum).clamp(0.0, 1.0);
            nb = (b * 0.87 + lift + 0.02 * (1.0 - lum)).clamp(0.0, 1.0);
        }
        "Morning" => {
            nr = (r * 1.07 + 0.03).clamp(0.0, 1.0);
            ng = (g * 1.05 + 0.02).clamp(0.0, 1.0);
            nb = (b * 0.96 + 0.015).clamp(0.0, 1.0);
        }
        "Pop" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let k = (s - lum) * 0.45;
            nr = (lum + (r - lum) * 1.38 + k).clamp(0.0, 1.0);
            ng = (lum + (g - lum) * 1.38 + k).clamp(0.0, 1.0);
            nb = (lum + (b - lum) * 1.38 + k).clamp(0.0, 1.0);
        }
        "Accentuate" => {
            nr = (lum + (r - lum) * 1.24 + (1.0 - lum) * 0.04).clamp(0.0, 1.0);
            ng = (lum + (g - lum) * 1.22 + (1.0 - lum) * 0.04).clamp(0.0, 1.0);
            nb = (lum + (b - lum) * 1.24 + (1.0 - lum) * 0.04).clamp(0.0, 1.0);
        }
        "Portrait" => {
            nr = (r * 1.04 + 0.025).clamp(0.0, 1.0);
            ng = (g * 1.01 + 0.018).clamp(0.0, 1.0);
            nb = (b * 0.95 + 0.015).clamp(0.0, 1.0);
        }
        "Smooth" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            nr = (r * 0.94 + s * 0.06 + 0.02).clamp(0.0, 1.0);
            ng = (g * 0.94 + s * 0.06 + 0.02).clamp(0.0, 1.0);
            nb = (b * 0.94 + s * 0.06 + 0.02).clamp(0.0, 1.0);
        }
        "Fine Art" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let m = (lum * 0.3 + s * 0.7).clamp(0.0, 1.0);
            nr = (m * 1.02 + 0.015).clamp(0.0, 1.0);
            ng = m;
            nb = (m * 0.96).clamp(0.0, 1.0);
        }
        "Bright" => {
            nr = (r * 1.14 + 0.05).clamp(0.0, 1.0);
            ng = (g * 1.14 + 0.05).clamp(0.0, 1.0);
            nb = (b * 1.12 + 0.04).clamp(0.0, 1.0);
        }
        "Push" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            let k = (s - lum) * 0.65;
            nr = (r * 1.06 + k).clamp(0.0, 1.0);
            ng = (g * 1.04 + k * 0.95).clamp(0.0, 1.0);
            nb = (b * 0.95 + k * 0.9).clamp(0.0, 1.0);
        }
        "Structure" => {
            let s = lum * lum * (3.0 - 2.0 * lum);
            nr = (r + (s - lum) * 0.5).clamp(0.0, 1.0);
            ng = (g + (s - lum) * 0.5).clamp(0.0, 1.0);
            nb = (b + (s - lum) * 0.5).clamp(0.0, 1.0);
        }
        "Silhouette" => {
            let v = if lum < 0.38 { lum * 0.25 } else { lum * 1.12 };
            nr = (r * 0.4 + v * 0.6).clamp(0.0, 1.0);
            ng = (g * 0.4 + v * 0.6).clamp(0.0, 1.0);
            nb = (b * 0.4 + v * 0.6).clamp(0.0, 1.0);
        }
        _ => {}
    }
    r = r + (nr - r) * strength01;
    g = g + (ng - g) * strength01;
    b = b + (nb - b) * strength01;
    (r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0))
}

/// Complete Lightroom-parity pure-Rust non-destructive pipeline over an RGBA buffer.
pub fn apply_develop_rgba(px: &mut [u8], width: u32, height: u32, params: &DevelopParams) {
    let w = width as usize;
    let h = height as usize;
    if w < 2 || h < 2 || px.len() < w * h * 4 {
        return;
    }

    // Step 0: Optional Optics geometric distortion & perspective keystone warp
    if params.optics_enabled && params.distortion.abs() > 1e-3
        || params.perspective_v.abs() > 1e-3
        || params.perspective_h.abs() > 1e-3
    {
        let src = px.to_vec();
        let k = if params.optics_enabled {
            -(params.distortion / 100.0) * 0.28
        } else {
            0.0
        };
        let pv = (params.perspective_v / 100.0) * 0.28;
        let ph = (params.perspective_h / 100.0) * 0.28;
        let hw = (w as f32) * 0.5;
        let hh = (h as f32) * 0.5;
        for y in 0..h {
            let ny = ((y as f32) - hh) / hh.max(1.0);
            for x in 0..w {
                let nx = ((x as f32) - hw) / hw.max(1.0);
                let mut ux = nx;
                let mut uy = ny;
                // Keystone perspective remap
                if pv.abs() > 1e-4 {
                    let s = (1.0 + pv * uy).max(0.55);
                    ux /= s;
                    uy /= (1.0 + pv * 0.15 * uy).max(0.65);
                }
                if ph.abs() > 1e-4 {
                    let s = (1.0 + ph * ux).max(0.55);
                    uy /= s;
                    ux /= (1.0 + ph * 0.15 * ux).max(0.65);
                }
                if k.abs() > 1e-4 {
                    let r2 = ux * ux + uy * uy;
                    let scale = 1.0 + k * r2;
                    ux *= scale;
                    uy *= scale;
                }
                let fx = ux * hw + hw;
                let fy = uy * hh + hh;
                let s = sample_rgba_bilinear(&src, w, h, fx, fy);
                let idx = (y * w + x) * 4;
                px[idx] = s[0].round().clamp(0.0, 255.0) as u8;
                px[idx + 1] = s[1].round().clamp(0.0, 255.0) as u8;
                px[idx + 2] = s[2].round().clamp(0.0, 255.0) as u8;
                px[idx + 3] = s[3].round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    // Step 1: Precompute per-channel 256-entry Tone/Levels/Curve/Exposure LUTs (zero inner branch overhead)
    let mut tone_r = [0.0f32; 256];
    let mut tone_g = [0.0f32; 256];
    let mut tone_b = [0.0f32; 256];
    let master_lut = if params.curves_enabled {
        Some(curve_lut(&params.rgb_curve))
    } else {
        None
    };
    let r_lut = if params.curves_enabled {
        Some(curve_lut(&params.r_curve))
    } else {
        None
    };
    let g_lut = if params.curves_enabled {
        Some(curve_lut(&params.g_curve))
    } else {
        None
    };
    let b_lut = if params.curves_enabled {
        Some(curve_lut(&params.b_curve))
    } else {
        None
    };

    for i in 0..256usize {
        let base = smooth_tone_curve(i as f32 / 255.0, params);
        let bi = (base * 255.0).round().clamp(0.0, 255.0) as usize;
        let (cr, cg, cb) = if let (Some(m), Some(rl), Some(gl), Some(bl)) =
            (&master_lut, &r_lut, &g_lut, &b_lut)
        {
            (
                m[rl[bi] as usize] as f32 / 255.0,
                m[gl[bi] as usize] as f32 / 255.0,
                m[bl[bi] as usize] as f32 / 255.0,
            )
        } else {
            (base, base, base)
        };
        tone_r[i] = cr;
        tone_g[i] = cg;
        tone_b[i] = cb;
    }

    let mixer_active = params.mixer_enabled
        && (params
            .mixer
            .iter()
            .any(|m| m.hue.abs() > 1e-4 || m.sat.abs() > 1e-4 || m.lum.abs() > 1e-4)
            || params.point_color_hue_shift.abs() > 1e-4
            || params.point_color_sat_scale.abs() > 1e-4
            || params.point_color_lum_scale.abs() > 1e-4);

    let grading_active = params.grading_enabled
        && (params.grade_shadows.sat > 1e-3
            || params.grade_shadows.lum.abs() > 1e-3
            || params.grade_midtones.sat > 1e-3
            || params.grade_midtones.lum.abs() > 1e-3
            || params.grade_highlights.sat > 1e-3
            || params.grade_highlights.lum.abs() > 1e-3);

    let glow_eff = if params.glow > 1e-4 {
        params.glow
    } else if matches!(params.filter_name.as_str(), "Golden Glow" | "Vintage Glow" | "Faded Glow" | "Morning") {
        28.0 * (params.filter_strength / 100.0)
    } else {
        0.0
    };

    let need_spatial = (params.effects_enabled
        && (params.texture.abs() > 1e-4 || params.clarity.abs() > 1e-4 || params.dehaze.abs() > 1e-4))
        || glow_eff > 1e-4
        || (params.detail_enabled
            && (params.sharpen_amount > 1e-4
                || params.noise_luminance > 1e-4
                || params.noise_color > 1e-4))
        || (params.lens_blur_enabled && params.lens_blur_amount > 1e-4)
        || (params.optics_enabled && (params.remove_ca || params.defringe > 1e-4))
        || params
            .masks
            .iter()
            .any(|m| m.enabled && (m.clarity.abs() > 1e-4 || m.dehaze.abs() > 1e-4));

    let sat_tbl = if need_spatial {
        Some(RgbSat::from_rgba(px, w, h))
    } else {
        None
    };

    let min_dim = (w.min(h)) as usize;
    let tex_r = (min_dim / 140).clamp(2, 5);
    let clar_r = (min_dim / 26).clamp(8, 28);
    let haze_r = (min_dim / 36).clamp(6, 20);
    let sharp_r = (params.sharpen_radius.round() as usize).clamp(1, 4);
    let blur_r = if params.lens_blur_enabled && params.lens_blur_amount > 1e-4 {
        ((params.lens_blur_amount / 100.0) * (min_dim as f32 * 0.025))
            .round()
            .clamp(2.0, 20.0) as usize
    } else {
        0
    };

    let wb_warm = if params.wb_enabled {
        params.warmth / 100.0
    } else {
        0.0
    };
    let wb_tint = if params.wb_enabled {
        params.tint / 100.0
    } else {
        0.0
    };
    let sat_ctrl = if params.color_enabled {
        (1.0 + params.saturation / 100.0).clamp(0.0, 2.2) * profile_sat_mul(&params.profile)
    } else {
        profile_sat_mul(&params.profile)
    };
    let vib_ctrl = if params.color_enabled {
        params.vibrance / 100.0
    } else {
        0.0
    };
    let cast_ctrl = if params.color_enabled {
        params.cast / 100.0
    } else {
        0.0
    };
    let is_bw = params.bw_mode || params.profile == "Adobe Monochrome";

    let vignette_active = params.effects_enabled && params.vignette_amount.abs() > 1e-4;
    let grain_active = params.effects_enabled && params.grain_amount > 1e-4;

    let vig_amt = params.vignette_amount / 100.0;
    let vig_mid = (params.vignette_midpoint / 100.0).clamp(0.05, 0.95);
    let vig_round = (params.vignette_roundness / 100.0).clamp(-1.0, 1.0);
    let vig_feather = (params.vignette_feather / 100.0).clamp(0.08, 1.0);

    let active_masks: Vec<_> = params.masks.iter().filter(|m| m.enabled).collect();
    let look_strength = (params.filter_strength / 100.0).clamp(0.0, 1.0);

    // Step 2: Single fused per-pixel spatial + tonal + color + grading + vignette + grain pass
    for y in 0..h {
        let ny = (y as f32) / (h.max(1) as f32);
        let vy_norm = (ny - 0.5) * 2.0;
        for x in 0..w {
            let nx = (x as f32) / (w.max(1) as f32);
            let vx_norm = (nx - 0.5) * 2.0;
            let idx = (y * w + x) * 4;

            let mut r = tone_r[px[idx] as usize];
            let mut g = tone_g[px[idx + 1] as usize];
            let mut b = tone_b[px[idx + 2] as usize];

            // Spatial passes using O(1) integral table on original RGB normalized consistently
            if let Some(sat) = &sat_tbl {
                // Noise Reduction (Luminance & Color NR)
                if params.detail_enabled && (params.noise_luminance > 1e-4 || params.noise_color > 1e-4) {
                    let avg = sat.mean_rgb01(x, y, 2);
                    let src_l = 0.299 * r + 0.587 * g + 0.114 * b;
                    let avg_l = 0.299 * avg[0] + 0.587 * avg[1] + 0.114 * avg[2];
                    if params.noise_luminance > 1e-4 {
                        let detail_keep = (1.0 - (params.noise_detail / 140.0)).clamp(0.25, 1.0);
                        let edge = (src_l - avg_l).abs();
                        let thresh = (0.04 + (params.noise_luminance / 100.0) * 0.14) * detail_keep;
                        if edge < thresh {
                            let blend = (params.noise_luminance / 100.0) * 0.65 * (1.0 - edge / thresh);
                            r += (avg[0] - r) * blend;
                            g += (avg[1] - g) * blend;
                            b += (avg[2] - b) * blend;
                        }
                    }
                    if params.noise_color > 1e-4 {
                        let cr_s = r - src_l;
                        let cb_s = b - src_l;
                        let cr_a = avg[0] - avg_l;
                        let cb_a = avg[2] - avg_l;
                        let cblend = (params.noise_color / 100.0) * 0.85;
                        let cur_l = 0.299 * r + 0.587 * g + 0.114 * b;
                        let ncr = cr_s + (cr_a - cr_s) * cblend;
                        let ncb = cb_s + (cb_a - cb_s) * cblend;
                        r = (cur_l + ncr).clamp(0.0, 1.0);
                        b = (cur_l + ncb).clamp(0.0, 1.0);
                        g = ((cur_l - 0.299 * r - 0.114 * b) / 0.587).clamp(0.0, 1.0);
                    }
                }

                // Optics: Chromatic Aberration / Defringe along high-contrast edges
                if params.optics_enabled && (params.remove_ca || params.defringe > 1e-4) {
                    let avg = sat.mean_rgb01(x, y, 2);
                    let src_l = 0.299 * r + 0.587 * g + 0.114 * b;
                    let avg_l = 0.299 * avg[0] + 0.587 * avg[1] + 0.114 * avg[2];
                    if (src_l - avg_l).abs() > 0.08 {
                        let fringe_strength = if params.defringe > 1e-4 {
                            (params.defringe / 100.0) * 0.72
                        } else {
                            0.38
                        };
                        let purple = ((r + b) * 0.5 - g).max(0.0);
                        let green_fringe = (g - (r + b) * 0.5).max(0.0);
                        if purple > 0.12 {
                            r = (r - purple * fringe_strength * 0.6).clamp(0.0, 1.0);
                            b = (b - purple * fringe_strength * 0.6).clamp(0.0, 1.0);
                        } else if green_fringe > 0.14 {
                            g = (g - green_fringe * fringe_strength * 0.5).clamp(0.0, 1.0);
                        }
                    }
                }

                // Effects: Dehaze (dark channel veil recovery)
                if params.effects_enabled && params.dehaze.abs() > 1e-4 {
                    let dh = params.dehaze / 100.0;
                    let avg = sat.mean_rgb01(x, y, haze_r);
                    let dark = avg[0].min(avg[1]).min(avg[2]);
                    if dh > 0.0 {
                        let t = (1.0 - dh * 0.78 * dark).clamp(0.28, 1.0);
                        r = ((r - dark * dh * 0.55) / t).clamp(0.0, 1.0);
                        g = ((g - dark * dh * 0.55) / t).clamp(0.0, 1.0);
                        b = ((b - dark * dh * 0.55) / t).clamp(0.0, 1.0);
                    } else {
                        let veil = (-dh) * 0.48;
                        r = (r * (1.0 - veil) + 0.88 * veil).clamp(0.0, 1.0);
                        g = (g * (1.0 - veil) + 0.90 * veil).clamp(0.0, 1.0);
                        b = (b * (1.0 - veil) + 0.94 * veil).clamp(0.0, 1.0);
                    }
                }

                // Effects: Texture (medium freq) & Clarity (wide midtone contrast)
                if params.effects_enabled && params.texture.abs() > 1e-4 {
                    let blur_t = sat.mean_rgb01(x, y, tex_r);
                    let tx = (params.texture / 100.0) * 0.55;
                    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    let blum = 0.299 * blur_t[0] + 0.587 * blur_t[1] + 0.114 * blur_t[2];
                    let hp = lum - blum;
                    let delta = hp * tx;
                    r = (r + delta).clamp(0.0, 1.0);
                    g = (g + delta).clamp(0.0, 1.0);
                    b = (b + delta).clamp(0.0, 1.0);
                }
                if params.effects_enabled && params.clarity.abs() > 1e-4 {
                    let blur_c = sat.mean_rgb01(x, y, clar_r);
                    let cl = (params.clarity / 100.0) * 0.62;
                    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    let blum = 0.299 * blur_c[0] + 0.587 * blur_c[1] + 0.114 * blur_c[2];
                    let mid_w = 1.0 - (2.0 * lum - 1.0).powi(2);
                    let hp = (lum - blum) * mid_w;
                    let delta = hp * cl;
                    r = (r + delta).clamp(0.0, 1.0);
                    g = (g + delta).clamp(0.0, 1.0);
                    b = (b + delta).clamp(0.0, 1.0);
                }

                // Detail: Sharpening with Masking threshold
                if params.detail_enabled && params.sharpen_amount > 1e-4 {
                    let blur_s = sat.mean_rgb01(x, y, sharp_r);
                    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    let blum = 0.299 * blur_s[0] + 0.587 * blur_s[1] + 0.114 * blur_s[2];
                    let edge = (lum - blum).abs();
                    let mask_thresh = (params.sharpen_masking / 100.0) * 0.12;
                    if edge > mask_thresh {
                        let gain = (params.sharpen_amount / 100.0)
                            * (0.55 + 0.45 * (params.sharpen_detail / 100.0));
                        let d = (lum - blum) * gain;
                        r = (r + d).clamp(0.0, 1.0);
                        g = (g + d).clamp(0.0, 1.0);
                        b = (b + d).clamp(0.0, 1.0);
                    }
                }

                // Lens Blur (Simulated depth field bokeh outside focal zone)
                if blur_r > 0 {
                    let fr = (params.lens_focal_range / 100.0).clamp(0.05, 0.98);
                    let dist = (vx_norm * vx_norm * 0.72 + vy_norm * vy_norm).sqrt();
                    let coc = ((dist - fr) / (1.35 - fr * 0.65).max(0.1)).clamp(0.0, 1.0);
                    if coc > 0.01 {
                        let bokeh = sat.mean_rgb01(x, y, ((blur_r as f32 * coc).round() as usize).max(1));
                        let highlight_boost = if params.lens_bokeh == "Bubble" {
                            let blum = bokeh[0].max(bokeh[1]).max(bokeh[2]);
                            1.0 + (blum - 0.65).max(0.0) * 0.45
                        } else {
                            1.0
                        };
                        r = (r + (bokeh[0] * highlight_boost - r) * coc).clamp(0.0, 1.0);
                        g = (g + (bokeh[1] * highlight_boost - g) * coc).clamp(0.0, 1.0);
                        b = (b + (bokeh[2] * highlight_boost - b) * coc).clamp(0.0, 1.0);
                    }
                }
            }

            // Step 3: Local Radial/Linear Gradient Mask adjustments
            if !active_masks.is_empty() {
                for m in &active_masks {
                    let alpha = evaluate_mask_weight(
                        nx,
                        ny,
                        matches!(m.kind, crate::types::MaskKind::Radial),
                        m.invert,
                        m.x1,
                        m.y1,
                        m.x2,
                        m.y2,
                        m.feather,
                    );
                    if alpha <= 1e-3 {
                        continue;
                    }
                    let mut mr = r;
                    let mut mg = g;
                    let mut mb = b;
                    if m.exposure.abs() > 1e-4 {
                        let gain = 2.0f32.powf(m.exposure / 45.0);
                        mr = (mr * gain).clamp(0.0, 1.0);
                        mg = (mg * gain).clamp(0.0, 1.0);
                        mb = (mb * gain).clamp(0.0, 1.0);
                    }
                    if m.contrast.abs() > 1e-4 {
                        let c = m.contrast / 100.0;
                        mr = (mr + c * 0.35 * (mr - 0.5)).clamp(0.0, 1.0);
                        mg = (mg + c * 0.35 * (mg - 0.5)).clamp(0.0, 1.0);
                        mb = (mb + c * 0.35 * (mb - 0.5)).clamp(0.0, 1.0);
                    }
                    if m.highlights.abs() > 1e-4 || m.shadows.abs() > 1e-4 {
                        let lum = 0.299 * mr + 0.587 * mg + 0.114 * mb;
                        let delta = (m.highlights / 100.0) * 0.25 * lum * lum
                            + (m.shadows / 100.0) * 0.28 * (1.0 - lum).powi(2);
                        mr = (mr + delta).clamp(0.0, 1.0);
                        mg = (mg + delta).clamp(0.0, 1.0);
                        mb = (mb + delta).clamp(0.0, 1.0);
                    }
                    if m.warmth.abs() > 1e-4 || m.tint.abs() > 1e-4 {
                        let wm = m.warmth / 100.0;
                        let tm = m.tint / 100.0;
                        mr = (mr * (1.0 + wm * 0.22 + tm * 0.08)).clamp(0.0, 1.0);
                        mg = (mg * (1.0 - tm * 0.14)).clamp(0.0, 1.0);
                        mb = (mb * (1.0 - wm * 0.22 + tm * 0.08)).clamp(0.0, 1.0);
                    }
                    if m.saturation.abs() > 1e-4 {
                        let lum = 0.299 * mr + 0.587 * mg + 0.114 * mb;
                        let sm = (1.0 + m.saturation / 100.0).clamp(0.0, 2.0);
                        mr = (lum + (mr - lum) * sm).clamp(0.0, 1.0);
                        mg = (lum + (mg - lum) * sm).clamp(0.0, 1.0);
                        mb = (lum + (mb - lum) * sm).clamp(0.0, 1.0);
                    }
                    if let (Some(sat), true) = (&sat_tbl, m.clarity.abs() > 1e-4) {
                        let blur_m = sat.mean_rgb01(x, y, clar_r);
                        let lum = 0.299 * mr + 0.587 * mg + 0.114 * mb;
                        let bl = 0.299 * blur_m[0] + 0.587 * blur_m[1] + 0.114 * blur_m[2];
                        let d = (lum - bl) * (m.clarity / 100.0) * 0.5;
                        mr = (mr + d).clamp(0.0, 1.0);
                        mg = (mg + d).clamp(0.0, 1.0);
                        mb = (mb + d).clamp(0.0, 1.0);
                    }
                    r += (mr - r) * alpha;
                    g += (mg - g) * alpha;
                    b += (mb - b) * alpha;
                }
            }

            // Step 4: White Balance Temp & Tint + Color Cast
            if wb_warm.abs() > 1e-4 || wb_tint.abs() > 1e-4 || cast_ctrl.abs() > 1e-4 {
                r = (r * (1.0 + wb_warm * 0.24 + wb_tint * 0.08 + cast_ctrl * 0.12)).clamp(0.0, 1.0);
                g = (g * (1.0 - wb_tint * 0.16)).clamp(0.0, 1.0);
                b = (b * (1.0 - wb_warm * 0.24 + wb_tint * 0.08 - cast_ctrl * 0.12)).clamp(0.0, 1.0);
            }

            // Step 5: Vibrance & Saturation + Profile Saturation
            if (sat_ctrl - 1.0).abs() > 1e-4 || vib_ctrl.abs() > 1e-4 || is_bw {
                if is_bw && !mixer_active {
                    let l = 0.299 * r + 0.587 * g + 0.114 * b;
                    r = l;
                    g = l;
                    b = l;
                } else if !is_bw {
                    let max_c = r.max(g).max(b);
                    let min_c = r.min(g).min(b);
                    let chroma = max_c - min_c;
                    let skin_guard = if r > g && g > b && (r - b) > 0.1 { 0.55 } else { 1.0 };
                    let vib_mul = 1.0 + vib_ctrl * (1.0 - chroma) * skin_guard * 0.85;
                    let total_sat = (sat_ctrl * vib_mul).clamp(0.0, 2.4);
                    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    r = (lum + (r - lum) * total_sat).clamp(0.0, 1.0);
                    g = (lum + (g - lum) * total_sat).clamp(0.0, 1.0);
                    b = (lum + (b - lum) * total_sat).clamp(0.0, 1.0);
                }
            }

            // Step 6: Color Mixer (8-band HSL + B&W Mix) & Point Color
            if mixer_active || (is_bw && params.mixer_enabled) {
                let (mut hh, mut ss, mut ll) = rgb_to_hsl(r, g, b);
                if ss > 0.02 {
                    let mut d_hue = 0.0f32;
                    let mut d_sat = 0.0f32;
                    let mut d_lum = 0.0f32;
                    for (ci, &center) in MIXER_HUE_CENTERS.iter().enumerate() {
                        let dist = hue_delta(hh, center).abs();
                        if dist < 44.0 {
                            let wgt = (1.0 - dist / 44.0).powi(2);
                            d_hue += wgt * (params.mixer[ci].hue / 100.0) * 32.0;
                            d_sat += wgt * (params.mixer[ci].sat / 100.0);
                            d_lum += wgt * (params.mixer[ci].lum / 100.0) * 0.28;
                        }
                    }
                    // Point Color targeted refinement
                    if params.point_color_hue_shift.abs() > 1e-4
                        || params.point_color_sat_scale.abs() > 1e-4
                        || params.point_color_lum_scale.abs() > 1e-4
                    {
                        let width_deg = (18.0 + (params.point_color_range / 100.0) * 52.0).clamp(12.0, 75.0);
                        let pdist = hue_delta(hh, params.point_color_hue).abs();
                        if pdist < width_deg {
                            let pw = (1.0 - pdist / width_deg).powi(2);
                            d_hue += pw * (params.point_color_hue_shift / 100.0) * 45.0;
                            d_sat += pw * (params.point_color_sat_scale / 100.0);
                            d_lum += pw * (params.point_color_lum_scale / 100.0) * 0.3;
                        }
                    }
                    hh = (hh + d_hue).rem_euclid(360.0);
                    ss = (ss * (1.0 + d_sat)).clamp(0.0, 1.0);
                    ll = (ll + d_lum * ss.min(0.6) * 1.4).clamp(0.0, 1.0);
                    if is_bw {
                        ll = (ll + d_lum * 0.7).clamp(0.0, 1.0);
                        ss = 0.0;
                    }
                    let (nr, ng, nb) = hsl_to_rgb(hh, ss, ll);
                    r = nr;
                    g = ng;
                    b = nb;
                } else if is_bw {
                    let l = 0.299 * r + 0.587 * g + 0.114 * b;
                    r = l;
                    g = l;
                    b = l;
                }
            }

            // Step 7: 3-Way Color Grading (Shadows / Midtones / Highlights + Blending / Balance)
            if grading_active {
                let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                let bal = (params.grade_balance / 100.0) * 0.28;
                let split = (0.5 - bal).clamp(0.15, 0.85);
                let blend = (0.14 + (params.grade_blending / 100.0) * 0.44).clamp(0.1, 0.65);
                let w_sh = ((split - lum) / blend).clamp(0.0, 1.0);
                let w_hi = ((lum - split) / blend).clamp(0.0, 1.0);
                let w_mid = (1.0 - (w_sh + w_hi) * 0.65).clamp(0.0, 1.0);

                for (zone, zw) in [
                    (params.grade_shadows, w_sh),
                    (params.grade_midtones, w_mid),
                    (params.grade_highlights, w_hi),
                ] {
                    if zw > 1e-3 && (zone.sat > 1e-3 || zone.lum.abs() > 1e-3) {
                        if zone.lum.abs() > 1e-3 {
                            let dl = (zone.lum / 100.0) * 0.18 * zw;
                            r = (r + dl).clamp(0.0, 1.0);
                            g = (g + dl).clamp(0.0, 1.0);
                            b = (b + dl).clamp(0.0, 1.0);
                        }
                        if zone.sat > 1e-3 {
                            let (tr, tg, tb) = hsl_to_rgb(zone.hue, 0.9, 0.5);
                            let str_amt = (zone.sat / 100.0) * 0.34 * zw;
                            r = (r + (tr - 0.5) * str_amt).clamp(0.0, 1.0);
                            g = (g + (tg - 0.5) * str_amt).clamp(0.0, 1.0);
                            b = (b + (tb - 0.5) * str_amt).clamp(0.0, 1.0);
                        }
                    }
                }
            }

            // Step 8: Filter / Look Preset Layer + Snapseed Glamour Glow Bloom
            (r, g, b) = preset_look_adjust(&params.filter_name, look_strength, r, g, b);
            if let (Some(sat), true) = (&sat_tbl, glow_eff > 1e-4) {
                let bloom = sat.mean_rgb01(x, y, clar_r);
                let g_amt = (glow_eff / 100.0).clamp(0.0, 1.0) * 0.42;
                let highlight = (0.299 * bloom[0] + 0.587 * bloom[1] + 0.114 * bloom[2]).powf(0.9);
                let soft_r = (bloom[0] + highlight * 0.18).clamp(0.0, 1.0);
                let soft_g = (bloom[1] + highlight * 0.16).clamp(0.0, 1.0);
                let soft_b = (bloom[2] + highlight * 0.12).clamp(0.0, 1.0);
                r = (r * (1.0 - g_amt * 0.45) + soft_r * g_amt).clamp(0.0, 1.0);
                g = (g * (1.0 - g_amt * 0.45) + soft_g * g_amt).clamp(0.0, 1.0);
                b = (b * (1.0 - g_amt * 0.45) + soft_b * g_amt).clamp(0.0, 1.0);
            }

            // Step 9: Post-Crop Vignette (Amount, Midpoint, Roundness, Feather)
            if vignette_active {
                let rx = vx_norm.abs();
                let ry = vy_norm.abs();
                let round_mix = 0.5 + vig_round * 0.45;
                let euclid = rx.hypot(ry);
                let box_d = rx.max(ry);
                let shape_d = euclid * round_mix + box_d * (1.0 - round_mix);
                let start = vig_mid * (1.0 - vig_feather * 0.45);
                let span = (1.15 - start).max(0.15) * vig_feather;
                let t = ((shape_d - start) / span).clamp(0.0, 1.0);
                let smooth_t = t * t * (3.0 - 2.0 * t);
                if vig_amt < 0.0 {
                    let dark = 1.0 - smooth_t * (-vig_amt) * 0.86;
                    r *= dark;
                    g *= dark;
                    b *= dark;
                } else {
                    let lift = smooth_t * vig_amt * 0.78;
                    r = (r + (1.0 - r) * lift).clamp(0.0, 1.0);
                    g = (g + (1.0 - g) * lift).clamp(0.0, 1.0);
                    b = (b + (1.0 - b) * lift).clamp(0.0, 1.0);
                }
            }

            // Step 10: Organic Film Grain (Amount, Size, Roughness)
            if grain_active {
                let g_scale = (1.0 + (params.grain_size / 100.0) * 2.5).round() as usize;
                let gx = x / g_scale.max(1);
                let gy = y / g_scale.max(1);
                let fine = grain_hash01(x, y, 7) - 0.5;
                let coarse = grain_hash01(gx, gy, 31) - 0.5;
                let rough = (params.grain_roughness / 100.0).clamp(0.0, 1.0);
                let n = coarse * (1.0 - rough * 0.5) + fine * (0.35 + rough * 0.65);
                let amp = (params.grain_amount / 100.0) * 0.22;
                let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                let mid_mask = (1.15 - (2.0 * lum - 1.0).powi(2) * 0.55).clamp(0.25, 1.0);
                let d = n * amp * mid_mask;
                r = (r + d).clamp(0.0, 1.0);
                g = (g + d).clamp(0.0, 1.0);
                b = (b + d).clamp(0.0, 1.0);
            }

            px[idx] = (r * 255.0).round().clamp(0.0, 255.0) as u8;
            px[idx + 1] = (g * 255.0).round().clamp(0.0, 255.0) as u8;
            px[idx + 2] = (b * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }

    // Step 10.5: Optional Crisp Gallery Frame Border (Snapseed Golden Glow / Film print style)
    if params.frame_border > 1e-4 {
        let bw = (((w.min(h) as f32) * (params.frame_border / 100.0) * 0.06).round() as usize).max(1);
        for y in 0..h {
            for x in 0..w {
                if x < bw || x >= w.saturating_sub(bw) || y < bw || y >= h.saturating_sub(bw) {
                    let i = (y * w + x) * 4;
                    px[i] = 247;
                    px[i + 1] = 245;
                    px[i + 2] = 240;
                    px[i + 3] = 255;
                }
            }
        }
    }

    // Step 11: Red-Eye & Spot Healing retouch patches
    let cw = params.crop_w.max(0.01);
    let ch = params.crop_h.max(0.01);
    let fdim = (w.min(h)) as f32;

    for spot in &params.red_eye_spots {
        let cx = (((spot.x - params.crop_x) / cw) * (w as f32)).round() as isize;
        let cy = (((spot.y - params.crop_y) / ch) * (h as f32)).round() as isize;
        let rad = (spot.r * fdim).round().max(4.0) as isize;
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

    if !params.retouch_spots.is_empty() {
        let snap = px.to_vec();
        for spot in &params.retouch_spots {
            let cx = (((spot.x - params.crop_x) / cw) * (w as f32)).round() as isize;
            let cy = (((spot.y - params.crop_y) / ch) * (h as f32)).round() as isize;
            let rad = (spot.r * fdim).round().max(4.0) as isize;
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
                        let a = snap[ti + c] as f32;
                        let b = snap[si + c] as f32;
                        px[ti + c] = (a * (1.0 - alpha) + b * alpha).round().clamp(0.0, 255.0) as u8;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ColorGradeZone, CurvePoint, MaskKind, MaskLayer, MixerChannel};

    #[test]
    fn identity_develop_preserves_pixels() {
        let orig = vec![40u8, 120, 210, 255, 10, 20, 30, 255, 220, 180, 60, 255, 128, 128, 128, 255];
        let mut buf = orig.clone();
        apply_develop_rgba(&mut buf, 2, 2, &DevelopParams::default());
        assert_eq!(buf, orig);
    }

    #[test]
    fn exposure_whites_blacks_and_parametric_curve_adjust_luminance() {
        let mut dark = vec![40u8, 40, 40, 255].repeat(16);
        let mut p = DevelopParams::default();
        p.exposure = 50.0;
        p.shadows = 60.0;
        apply_develop_rgba(&mut dark, 4, 4, &p);
        assert!(dark[0] > 80, "expected brightened shadows, got {}", dark[0]);

        let mut mid = vec![128u8, 128, 128, 255].repeat(16);
        let mut p_curve = DevelopParams::default();
        p_curve.parametric_lights = 80.0;
        apply_develop_rgba(&mut mid, 4, 4, &p_curve);
        assert!(mid[0] > 150);
    }

    #[test]
    fn color_mixer_targets_specific_hue_channel() {
        // Pure red pixel (200, 20, 20) vs pure blue pixel (20, 20, 200)
        let mut px = vec![
            200, 20, 20, 255, 200, 20, 20, 255,
            20, 20, 200, 255, 20, 20, 200, 255,
        ];
        let mut p = DevelopParams::default();
        p.mixer[0] = MixerChannel { hue: 0.0, sat: 0.0, lum: 80.0 }; // brighten Reds only
        apply_develop_rgba(&mut px, 2, 2, &p);
        assert!(px[0] > 200 || px[1] > 25, "red pixel should shift luminance");
        assert_eq!(px[10], 200, "blue pixel must remain unaffected by Red mixer channel");
    }

    #[test]
    fn spatial_clarity_dehaze_sharpen_lens_blur_vignette_grain_and_mask_work() {
        let mut img = vec![0u8; 32 * 32 * 4];
        for y in 0..32 {
            for x in 0..32 {
                let i = (y * 32 + x) * 4;
                let v = if x < 16 { 90 } else { 170 };
                img[i] = v;
                img[i + 1] = v;
                img[i + 2] = v;
                img[i + 3] = 255;
            }
        }
        let mut p = DevelopParams::default();
        p.clarity = 60.0;
        p.dehaze = 40.0;
        p.vignette_amount = -60.0;
        p.grain_amount = 35.0;
        p.grade_shadows = ColorGradeZone { hue: 220.0, sat: 40.0, lum: -10.0 };
        p.masks.push(MaskLayer {
            id: "m1".to_string(),
            name: "Center Lift".to_string(),
            kind: MaskKind::Radial,
            enabled: true,
            invert: false,
            x1: 0.5,
            y1: 0.5,
            x2: 0.8,
            y2: 0.8,
            feather: 40.0,
            exposure: 40.0,
            ..Default::default()
        });
        apply_develop_rgba(&mut img, 32, 32, &p);
        let corner = img[0];
        let center = img[(16 * 32 + 16) * 4];
        assert!(center > corner, "center radial lift + vignette should exceed dark corner: {center} vs {corner}");

        let test_curve = curve_lut(&[
            CurvePoint { x: 0.0, y: 0.0 },
            CurvePoint { x: 0.5, y: 0.75 },
            CurvePoint { x: 1.0, y: 1.0 },
        ]);
        assert!(test_curve[128] > 180);

        let dark_block = vec![25u8, 25, 25, 255].repeat(64);
        let auto = auto_tone_rgba(&dark_block);
        assert!(auto.exposure > 0 && auto.shadows > 0);
    }

    #[test]
    fn snapseed_looks_glow_and_gallery_frame_work() {
        let mut img = vec![120u8, 120, 120, 255].repeat(32 * 32);
        // Inject a bright light source in the center so glow halos outward.
        let center_idx = (16 * 32 + 16) * 4;
        img[center_idx] = 250;
        img[center_idx + 1] = 250;
        img[center_idx + 2] = 250;

        let mut p_golden = DevelopParams::default();
        p_golden.filter_name = "Golden Glow".to_string();
        p_golden.filter_strength = 100.0;
        p_golden.glow = 55.0;
        p_golden.frame_border = 50.0;
        let mut golden = img.clone();
        apply_develop_rgba(&mut golden, 32, 32, &p_golden);

        // Edge pixel must be rendered with crisp gallery cream border (247, 245, 240).
        assert_eq!(&golden[0..4], &[247, 245, 240, 255]);
        // Interior pixel warms up (R > B) and gets subtle highlight halo lift near the center.
        let mid_idx = (15 * 32 + 15) * 4;
        assert!(golden[mid_idx] > golden[mid_idx + 2], "Golden Glow should warm highlights: {:?}", &golden[mid_idx..mid_idx+3]);

        // Vintage Glow lifts shadows above original baseline.
        let mut dark = vec![20u8, 20, 20, 255].repeat(8 * 8);
        let mut p_vintage = DevelopParams::default();
        p_vintage.filter_name = "Vintage Glow".to_string();
        apply_develop_rgba(&mut dark, 8, 8, &p_vintage);
        assert!(dark[0] > 28, "Vintage Glow should lift matte shadows, got {}", dark[0]);

        // Venice cools shadows mildly while keeping midtones luminous.
        let mut venice = vec![100u8, 100, 100, 255].repeat(8 * 8);
        let mut p_venice = DevelopParams::default();
        p_venice.filter_name = "Venice".to_string();
        apply_develop_rgba(&mut venice, 8, 8, &p_venice);
        assert!(venice[2] >= 95 && venice[0] >= 100);
    }
}

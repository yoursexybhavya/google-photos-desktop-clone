use crate::types::CurvePoint;

/// Monotonic/Catmull-Rom spline sampling -> 256-entry LUT.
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
            let p1 = &pts[j];
            let p2 = &pts[(j + 1).min(pts.len() - 1)];
            let (p0_x, p0_y) = if j > 0 {
                (pts[j - 1].x, pts[j - 1].y)
            } else {
                (2.0 * p1.x - p2.x, 2.0 * p1.y - p2.y)
            };
            let (p3_x, p3_y) = if j + 2 < pts.len() {
                (pts[j + 2].x, pts[j + 2].y)
            } else {
                (2.0 * p2.x - p1.x, 2.0 * p2.y - p1.y)
            };
            let _ = (p0_x, p3_x);
            let span = (p2.x - p1.x).max(1e-6);
            let u = (t - p1.x) / span;
            0.5 * (2.0 * p1.y
                + (-p0_y + p2.y) * u
                + (2.0 * p0_y - 5.0 * p1.y + 4.0 * p2.y - p3_y) * u * u
                + (-p0_y + 3.0 * p1.y - 3.0 * p2.y + p3_y) * u * u * u)
        };
        *slot = (y * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    lut
}

/// Evaluates Lightroom-style Parametric Tone Curve offsets across Shadows / Darks / Lights / Highlights.
#[inline]
pub fn apply_parametric_curve(t: f32, sh: f32, dk: f32, lt: f32, hi: f32) -> f32 {
    if sh.abs() < 1e-4 && dk.abs() < 1e-4 && lt.abs() < 1e-4 && hi.abs() < 1e-4 {
        return t;
    }
    let w_sh = ((-((t - 0.14) / 0.18).powi(2)).exp()) * t * (1.0 - t) * 2.2;
    let w_dk = ((-((t - 0.34) / 0.22).powi(2)).exp()) * 0.42;
    let w_lt = ((-((t - 0.66) / 0.22).powi(2)).exp()) * 0.42;
    let w_hi = ((-((t - 0.86) / 0.18).powi(2)).exp()) * t * (1.0 - t) * 2.2;
    (t + (sh / 100.0) * w_sh + (dk / 100.0) * w_dk + (lt / 100.0) * w_lt + (hi / 100.0) * w_hi)
        .clamp(0.0, 1.0)
}

#[inline]
pub fn rgb_to_hsl(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = 0.5 * (max + min);
    let d = max - min;
    if d <= 1e-6 {
        return (0.0, 0.0, l);
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min).max(1e-6)
    } else {
        d / (max + min).max(1e-6)
    };
    let h = if (max - r).abs() <= 1e-6 {
        ((g - b) / d) + if g < b { 6.0 } else { 0.0 }
    } else if (max - g).abs() <= 1e-6 {
        ((b - r) / d) + 2.0
    } else {
        ((r - g) / d) + 4.0
    };
    ((h * 60.0).rem_euclid(360.0), s.clamp(0.0, 1.0), l.clamp(0.0, 1.0))
}

#[inline]
fn hue_to_rgb(p: f32, q: f32, mut t: f32) -> f32 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

#[inline]
pub fn hsl_to_rgb(h_deg: f32, s: f32, l: f32) -> (f32, f32, f32) {
    if s <= 1e-6 {
        return (l, l, l);
    }
    let h = h_deg.rem_euclid(360.0) / 360.0;
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    (
        hue_to_rgb(p, q, h + 1.0 / 3.0).clamp(0.0, 1.0),
        hue_to_rgb(p, q, h).clamp(0.0, 1.0),
        hue_to_rgb(p, q, h - 1.0 / 3.0).clamp(0.0, 1.0),
    )
}

/// Shortest angular distance on 360-degree wheel in degrees [-180, 180].
#[inline]
pub fn hue_delta(a: f32, b: f32) -> f32 {
    let d = (a - b + 540.0).rem_euclid(360.0) - 180.0;
    d
}

/// Lightroom 8-channel center angles:
/// Red(0), Orange(28), Yellow(58), Green(115), Aqua(175), Blue(225), Purple(275), Magenta(320).
pub const MIXER_HUE_CENTERS: [f32; 8] = [0.0, 28.0, 58.0, 115.0, 175.0, 225.0, 275.0, 320.0];

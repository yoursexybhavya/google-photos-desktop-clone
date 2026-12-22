//! Pure-Rust WebAssembly engine for FOTOSK renderer:
//! - 64-bin RGB histogram computation
//! - Auto-straighten gradient horizon detector
//! - Auto-adjust luminance balance
//! - Editor LUT + Curves + Levels + Red-Eye + Spot Retouch + Vignette pixel shader
//! - Justified masonry row/day-group layout engine
//! - Globe 3D hemisphere visibility & Search/Bug validation

use sha2::{Digest, Sha256};
use std::alloc::{alloc, dealloc, Layout};
use std::slice;

#[no_mangle]
pub extern "C" fn wasm_alloc(size: usize) -> *mut u8 {
    let layout = match Layout::from_size_align(size.max(1), 8) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_free(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 8) {
        unsafe { dealloc(ptr, layout) }
    }
}

/// Computes 64-bin RGB histogram into `out_ptr` (192 u32 entries: R[64], G[64], B[64]).
#[no_mangle]
pub extern "C" fn wasm_compute_histogram_64(rgba_ptr: *const u8, byte_len: usize, out_ptr: *mut u32) -> i32 {
    if rgba_ptr.is_null() || out_ptr.is_null() || byte_len < 4 {
        return -1;
    }
    let px = unsafe { slice::from_raw_parts(rgba_ptr, byte_len) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, 192) };
    out.fill(0);
    for p in px.chunks_exact(4) {
        out[((p[0] as usize) * 64 >> 8).min(63)] += 1;
        out[64 + ((p[1] as usize) * 64 >> 8).min(63)] += 1;
        out[128 + ((p[2] as usize) * 64 >> 8).min(63)] += 1;
    }
    192
}

/// Gradient-weighted horizontal edge horizon detector -> degrees in [-15.0, 15.0].
#[no_mangle]
pub extern "C" fn wasm_auto_straighten(rgba_ptr: *const u8, w: u32, h: u32) -> f32 {
    let wi = w as usize;
    let hi = h as usize;
    if rgba_ptr.is_null() || wi < 4 || hi < 4 {
        return 0.0;
    }
    let px = unsafe { slice::from_raw_parts(rgba_ptr, wi * hi * 4) };
    let mut lum = vec![0.0f32; wi * hi];
    for (i, p) in px.chunks_exact(4).take(wi * hi).enumerate() {
        lum[i] = 0.299 * (p[0] as f32) + 0.587 * (p[1] as f32) + 0.114 * (p[2] as f32);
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
    let fix = (-(sum_sin.atan2(sum_cos).to_degrees())).clamp(-15.0, 15.0);
    (fix * 10.0).round() / 10.0
}

/// Computes auto exposure/contrast/highlights/shadows into `out_ptr` (4 i32 slots).
#[no_mangle]
pub extern "C" fn wasm_auto_adjust(rgba_ptr: *const u8, byte_len: usize, out_ptr: *mut i32) -> i32 {
    if rgba_ptr.is_null() || out_ptr.is_null() || byte_len < 4 {
        return -1;
    }
    let px = unsafe { slice::from_raw_parts(rgba_ptr, byte_len) };
    let n = px.len() / 4;
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    for p in px.chunks_exact(4) {
        let l = (0.299 * (p[0] as f64) + 0.587 * (p[1] as f64) + 0.114 * (p[2] as f64)) / 255.0;
        sum += l;
        sum_sq += l * l;
    }
    let nf = n.max(1) as f64;
    let mean = sum / nf;
    let std = (sum_sq / nf - mean * mean).max(0.0).sqrt();
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, 4) };
    out[0] = ((0.46 - mean) * 150.0).round().clamp(-35.0, 35.0) as i32;
    out[1] = ((0.27 - std) * 160.0).round().clamp(-25.0, 40.0) as i32;
    out[2] = if mean > 0.6 { -12 } else { 0 };
    out[3] = if mean < 0.35 { 14 } else { 0 };
    4
}

/// Catmull-Rom 256-entry spline LUT from `pts_ptr` (`[x0,y0,x1,y1,...]` f32 pairs) into `out_ptr` (256 u8).
#[no_mangle]
pub extern "C" fn wasm_curve_lut(pts_ptr: *const f32, pt_count: usize, out_ptr: *mut u8) -> i32 {
    if out_ptr.is_null() {
        return -1;
    }
    let lut = unsafe { slice::from_raw_parts_mut(out_ptr, 256) };
    if pts_ptr.is_null() || pt_count == 0 {
        for (i, slot) in lut.iter_mut().enumerate() {
            *slot = i as u8;
        }
        return 256;
    }
    let raw = unsafe { slice::from_raw_parts(pts_ptr, pt_count * 2) };
    let mut pts: Vec<(f32, f32)> = raw.chunks_exact(2).map(|c| (c[0], c[1])).collect();
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));

    for (i, slot) in lut.iter_mut().enumerate() {
        let t = (i as f32) / 255.0;
        let y = if t <= pts[0].0 {
            pts[0].1
        } else if t >= pts[pts.len() - 1].0 {
            pts[pts.len() - 1].1
        } else {
            let mut j = 0usize;
            while j < pts.len().saturating_sub(2) && pts[j + 1].0 < t {
                j += 1;
            }
            let p0 = pts[j.saturating_sub(1)];
            let p1 = pts[j];
            let p2 = pts[(j + 1).min(pts.len() - 1)];
            let p3 = pts[(j + 2).min(pts.len() - 1)];
            let span = (p2.0 - p1.0).max(1e-6);
            let u = (t - p1.0) / span;
            0.5 * (2.0 * p1.1
                + (-p0.1 + p2.1) * u
                + (2.0 * p0.1 - 5.0 * p1.1 + 4.0 * p2.1 - p3.1) * u * u
                + (-p0.1 + 3.0 * p1.1 - 3.0 * p2.1 + p3.1) * u * u * u)
        };
        *slot = (y * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    256
}

/// Applies per-channel 256-entry LUTs (`lut_rgb` 3*256 u8, plus levels if enabled), Red-Eye (`red_ptr`: `[x,y,r]*n`),
/// Spot Retouch (`retouch_ptr`: `[x,y,r]*n`), and Vignette (`vig_amt` 0..100) directly in-place on WASM RGBA buffer.
#[no_mangle]
pub extern "C" fn wasm_apply_editor_pixels(
    rgba_ptr: *mut u8,
    w: u32,
    h: u32,
    luts_ptr: *const u8,
    crop_rect_ptr: *const f32,
    red_ptr: *const f32,
    red_count: usize,
    retouch_ptr: *const f32,
    retouch_count: usize,
) -> i32 {
    let wi = w as usize;
    let hi = h as usize;
    if rgba_ptr.is_null() || wi == 0 || hi == 0 {
        return -1;
    }
    let px = unsafe { slice::from_raw_parts_mut(rgba_ptr, wi * hi * 4) };
    if !luts_ptr.is_null() {
        let luts = unsafe { slice::from_raw_parts(luts_ptr, 768) };
        let lr = &luts[0..256];
        let lg = &luts[256..512];
        let lb = &luts[512..768];
        for p in px.chunks_exact_mut(4) {
            p[0] = lr[p[0] as usize];
            p[1] = lg[p[1] as usize];
            p[2] = lb[p[2] as usize];
        }
    }

    let (cx0, cy0, cw0, ch0) = if !crop_rect_ptr.is_null() {
        let r = unsafe { slice::from_raw_parts(crop_rect_ptr, 4) };
        (r[0], r[1], r[2].max(0.01), r[3].max(0.01))
    } else {
        (0.0, 0.0, 1.0, 1.0)
    };
    let min_dim = (wi.min(hi)) as f32;

    if !red_ptr.is_null() && red_count > 0 {
        let spots = unsafe { slice::from_raw_parts(red_ptr, red_count * 3) };
        for s in spots.chunks_exact(3) {
            let cx = (((s[0] - cx0) / cw0) * (wi as f32)).round() as isize;
            let cy = (((s[1] - cy0) / ch0) * (hi as f32)).round() as isize;
            let rad = (s[2] * min_dim).round().max(4.0) as isize;
            for dy in -rad..=rad {
                for dx in -rad..=rad {
                    let dist = ((dx * dx + dy * dy) as f32).sqrt();
                    if dist > rad as f32 {
                        continue;
                    }
                    let tx = cx + dx;
                    let ty = cy + dy;
                    if tx < 0 || tx >= wi as isize || ty < 0 || ty >= hi as isize {
                        continue;
                    }
                    let idx = ((ty as usize) * wi + (tx as usize)) * 4;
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
    }

    if !retouch_ptr.is_null() && retouch_count > 0 {
        let snapshot = px.to_vec();
        let spots = unsafe { slice::from_raw_parts(retouch_ptr, retouch_count * 3) };
        for s in spots.chunks_exact(3) {
            let cx = (((s[0] - cx0) / cw0) * (wi as f32)).round() as isize;
            let cy = (((s[1] - cy0) / ch0) * (hi as f32)).round() as isize;
            let rad = (s[2] * min_dim).round().max(4.0) as isize;
            let sample_off = ((rad as f32) * 1.35).round().max(6.0) as isize;
            for dy in -rad..=rad {
                for dx in -rad..=rad {
                    let dist = ((dx * dx + dy * dy) as f32).sqrt();
                    if dist > rad as f32 {
                        continue;
                    }
                    let tx = cx + dx;
                    let ty = cy + dy;
                    if tx < 0 || tx >= wi as isize || ty < 0 || ty >= hi as isize {
                        continue;
                    }
                    let sx = (tx + sample_off).clamp(0, (wi as isize) - 1) as usize;
                    let ti = ((ty as usize) * wi + (tx as usize)) * 4;
                    let si = ((ty as usize) * wi + sx) * 4;
                    let wgt = 1.0 - dist / (rad as f32);
                    let alpha = wgt * wgt * 0.88;
                    for c in 0..3 {
                        let a = snapshot[ti + c] as f32;
                        let b = snapshot[si + c] as f32;
                        px[ti + c] = (a * (1.0 - alpha) + b * alpha).round().clamp(0.0, 255.0) as u8;
                    }
                }
            }
        }
    }
    0
}

/// Packs aspect ratios `[ar_0 .. ar_{n-1}]` into `out_boxes_ptr` (`[x, y, w, h, row_idx]` i32 tuples = 5 i32 per item).
/// Returns total layout height (px).
#[no_mangle]
pub extern "C" fn wasm_pack_justified_rows(
    ars_ptr: *const f64,
    count: usize,
    viewport_width: f64,
    target_row_height: f64,
    gap: f64,
    square: i32,
    out_boxes_ptr: *mut i32,
) -> i32 {
    if ars_ptr.is_null() || out_boxes_ptr.is_null() || count == 0 || viewport_width <= 0.0 {
        return 0;
    }
    let ars = unsafe { slice::from_raw_parts(ars_ptr, count) };
    let out = unsafe { slice::from_raw_parts_mut(out_boxes_ptr, count * 5) };
    let is_sq = square != 0;

    let mut row: Vec<(usize, f64)> = Vec::new();
    let mut sum_ar = 0.0f64;
    let mut cursor_y = 0.0f64;
    let mut row_idx = 0i32;

    let mut flush = |row: &mut Vec<(usize, f64)>, sum: &mut f64, is_last: bool| {
        if row.is_empty() {
            return;
        }
        let total_gap = ((row.len() - 1) as f64) * gap;
        let usable = (viewport_width - total_gap).max(1.0);
        let exact_h = usable / (*sum).max(0.1);
        let row_h = if is_last && exact_h > target_row_height * 1.35 {
            target_row_height
        } else {
            exact_h.floor().max(72.0)
        };
        let mut cursor_x = 0.0f64;
        let last_i = row.len() - 1;
        let rh_i = row_h.round() as i32;
        let ry_i = cursor_y.round() as i32;
        for (i, &(orig_idx, ar)) in row.iter().enumerate() {
            let mut w = if is_sq {
                row_h
            } else if !is_last && i == last_i {
                (viewport_width - cursor_x).floor().max(1.0)
            } else {
                (ar * row_h).round().max(1.0)
            };
            if cursor_x + w > viewport_width {
                w = (viewport_width - cursor_x).max(1.0);
            }
            let base = orig_idx * 5;
            out[base] = cursor_x.round() as i32;
            out[base + 1] = ry_i;
            out[base + 2] = w.round() as i32;
            out[base + 3] = rh_i;
            out[base + 4] = row_idx;
            cursor_x += w + gap;
        }
        cursor_y += row_h + gap;
        row_idx += 1;
        row.clear();
        *sum = 0.0;
    };

    for (idx, &raw_ar) in ars.iter().enumerate() {
        let ar = if is_sq {
            1.0
        } else if !raw_ar.is_finite() || raw_ar <= 0.0 {
            1.0
        } else {
            raw_ar.clamp(0.45, 3.2)
        };
        row.push((idx, ar));
        sum_ar += ar;
        let projected = sum_ar * target_row_height + ((row.len() - 1) as f64) * gap;
        if projected >= viewport_width {
            flush(&mut row, &mut sum_ar, false);
        }
    }
    flush(&mut row, &mut sum_ar, true);
    (cursor_y - gap).max(0.0).round() as i32
}

/// 3D spherical dot product on unit sphere.
#[no_mangle]
pub extern "C" fn wasm_spherical_center_dot(center_lat: f64, center_lon: f64, lat: f64, lon: f64) -> f64 {
    let d2r = std::f64::consts::PI / 180.0;
    let phi0 = center_lat * d2r;
    let phi1 = lat * d2r;
    let d_lambda = (lon - center_lon) * d2r;
    phi0.sin() * phi1.sin() + phi0.cos() * phi1.cos() * d_lambda.cos()
}

/// Returns 1 if `(lat, lon)` lies on camera-facing hemisphere of the 3D globe, 0 otherwise.
#[no_mangle]
pub extern "C" fn wasm_globe_point_visible(center_lat: f64, center_lon: f64, zoom: f64, lat: f64, lon: f64) -> i32 {
    if !lat.is_finite() || !lon.is_finite() {
        return 0;
    }
    if zoom >= 6.0 {
        return 1;
    }
    let min_dot = if zoom < 3.0 { 0.14 } else { 0.08 };
    if wasm_spherical_center_dot(center_lat, center_lon, lat, lon) >= min_dot {
        1
    } else {
        0
    }
}

/// Solves SHA-256 Proof-of-Work challenge in native WebAssembly (writes candidate ASCII into `out_ptr`, returns len).
#[no_mangle]
pub extern "C" fn wasm_solve_pow(
    nonce_ptr: *const u8,
    nonce_len: usize,
    difficulty: u32,
    out_ptr: *mut u8,
    out_cap: usize,
) -> i32 {
    if nonce_ptr.is_null() || out_ptr.is_null() || out_cap < 16 {
        return -1;
    }
    let nonce = std::str::from_utf8(unsafe { slice::from_raw_parts(nonce_ptr, nonce_len) }).unwrap_or("");
    let prefix_zeros = (difficulty as usize).clamp(1, 6);
    let mut counter: u64 = 0;

    let encode_base36 = |mut v: u64, buf: &mut [u8; 16]| -> usize {
        if v == 0 {
            buf[0] = b'0';
            return 1;
        }
        const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
        let mut tmp = [0u8; 16];
        let mut i = 0usize;
        while v > 0 {
            tmp[i] = DIGITS[(v % 36) as usize];
            v /= 36;
            i += 1;
        }
        for j in 0..i {
            buf[j] = tmp[i - 1 - j];
        }
        i
    };

    let mut cand_buf = [0u8; 16];
    while counter < 2_000_000 {
        let len = encode_base36(counter, &mut cand_buf);
        let mut hasher = Sha256::new();
        hasher.update(nonce.as_bytes());
        hasher.update(b":");
        hasher.update(&cand_buf[..len]);
        let digest = hasher.finalize();

        let full_bytes = prefix_zeros / 2;
        let half = (prefix_zeros % 2) == 1;
        let mut ok = true;
        for &b in &digest[..full_bytes] {
            if b != 0 {
                ok = false;
                break;
            }
        }
        if ok && half && (digest[full_bytes] >> 4) != 0 {
            ok = false;
        }
        if ok {
            let out = unsafe { slice::from_raw_parts_mut(out_ptr, out_cap) };
            out[..len].copy_from_slice(&cand_buf[..len]);
            return len as i32;
        }
        counter += 1;
    }
    -1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_pack_outputs_xywh_and_row_index() {
        let ars = [1.5_f64, 1.5, 1.5, 1.5, 0.75, 1.0];
        let mut out = [0_i32; 6 * 5];
        let total_h = wasm_pack_justified_rows(ars.as_ptr(), ars.len(), 1000.0, 200.0, 4.0, 0, out.as_mut_ptr());
        assert!(total_h > 200);
        // Box 0 starts at x=0, y=0, row_idx=0 with width > 100 and height > 72
        assert_eq!(out[0], 0);
        assert_eq!(out[1], 0);
        assert!(out[2] > 100, "width={}", out[2]);
        assert!(out[3] >= 72, "height={}", out[3]);
        assert_eq!(out[4], 0);
        // Last item belongs to row >= 1 and fits inside 1000px
        let last_base = 5 * 5;
        assert!(out[last_base + 4] >= 1, "last row_idx={}", out[last_base + 4]);
        assert!(out[last_base] + out[last_base + 2] <= 1000);
    }

    #[test]
    fn wasm_pow_and_globe_work() {
        let nonce = b"fotosk-nonce";
        let mut out = [0u8; 32];
        let len = wasm_solve_pow(nonce.as_ptr(), nonce.len(), 2, out.as_mut_ptr(), out.len());
        assert!(len > 0);
        let cand = std::str::from_utf8(&out[..len as usize]).unwrap();
        let mut h = Sha256::new();
        h.update(b"fotosk-nonce:");
        h.update(cand.as_bytes());
        let d = h.finalize();
        assert_eq!(d[0], 0);
        assert_eq!(wasm_globe_point_visible(26.9, 75.8, 2.0, -26.9, -104.2), 0);
        assert_eq!(wasm_globe_point_visible(26.9, 75.8, 2.0, 26.91, 75.79), 1);
    }
}

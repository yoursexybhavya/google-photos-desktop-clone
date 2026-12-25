use crate::models::{TimelineBrowseLevel, TimelineGridMode, TimelineItemDescriptor};
use sha2::{Digest, Sha256};

const MONTH_ABBR: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const WEEKDAY_ABBR: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

pub fn format_day_key_and_label(ts_utc: Option<i64>, tz_offset_sec: Option<i64>) -> (String, String) {
    let Some(ts) = ts_utc else {
        return ("undated".to_string(), "Undated".to_string());
    };
    let shifted_sec = (ts + tz_offset_sec.unwrap_or(0) * 1000).div_euclid(1000);
    let days = shifted_sec.div_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    let wday = (days + 4).rem_euclid(7) as usize;
    let m_name = MONTH_ABBR[(m as usize).saturating_sub(1).min(11)];
    let w_name = WEEKDAY_ABBR[wday.min(6)];
    (
        format!("{y:04}-{m:02}-{d:02}"),
        format!("{w_name}, {m_name} {d}, {y}"),
    )
}

#[derive(Debug, Clone, PartialEq)]
pub struct PackedBox {
    pub item: TimelineItemDescriptor,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PackedRow {
    pub y: i32,
    pub height: i32,
    pub boxes: Vec<PackedBox>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DayGroup {
    pub day_key: String,
    pub label: String,
    pub rows: Vec<PackedRow>,
    pub total_height: i32,
}

pub fn get_effective_row_height(level: TimelineBrowseLevel, base_row_height: f64) -> f64 {
    if level == TimelineBrowseLevel::Days {
        (base_row_height * 1.25).round().min(340.0)
    } else {
        base_row_height
    }
}

fn clamp_ar(ar: f64, square: bool) -> f64 {
    if square {
        return 1.0;
    }
    if !ar.is_finite() || ar <= 0.0 {
        return 1.0;
    }
    ar.clamp(0.45, 3.2)
}

pub fn pack_justified_rows(
    items: &[TimelineItemDescriptor],
    viewport_width: f64,
    target_row_height: f64,
    gap: f64,
    grid_mode: TimelineGridMode,
) -> (Vec<PackedRow>, i32) {
    if items.is_empty() || viewport_width <= 0.0 {
        return (Vec::new(), 0);
    }
    let is_sq = grid_mode == TimelineGridMode::Square;

    // For bounded day groups with 3+ items, balance target row height slightly when needed
    // so the final row fills smoothly rather than leaving 1-2 lonely orphan thumbnails.
    let mut effective_target = target_row_height;
    if !is_sq && items.len() >= 3 && items.len() <= 24 {
        let total_ar: f64 = items.iter().map(|it| clamp_ar(it.ar, false)).sum();
        let total_w = total_ar * target_row_height + ((items.len().saturating_sub(1)) as f64) * gap;
        if total_w > viewport_width {
            let n_rows = (total_w / viewport_width).round().max(2.0);
            let balanced_h = ((viewport_width * n_rows - (items.len().saturating_sub(1) as f64) * gap)
                / total_ar.max(0.5))
                .clamp(target_row_height * 0.78, target_row_height * 1.24);
            effective_target = balanced_h;
        }
    }

    let mut rows = Vec::new();
    let mut row: Vec<(&TimelineItemDescriptor, f64)> = Vec::new();
    let mut sum_ar = 0.0f64;
    let mut cursor_y = 0.0f64;

    let flush = |row: &mut Vec<(&TimelineItemDescriptor, f64)>,
                 sum: &mut f64,
                 y_cur: &mut f64,
                 out: &mut Vec<PackedRow>,
                 is_last: bool| {
        if row.is_empty() {
            return;
        }
        let total_gap = ((row.len() - 1) as f64) * gap;
        let usable = (viewport_width - total_gap).max(1.0);
        let exact_h = usable / (*sum).max(0.1);
        let max_last_h = if row.len() >= 2 {
            effective_target * 1.72
        } else {
            effective_target * 1.35
        };
        let justify_last = !is_last || exact_h <= max_last_h;
        let row_h = if !justify_last {
            effective_target.clamp(72.0, 320.0)
        } else {
            exact_h.floor().max(72.0)
        };
        let mut cursor_x = 0.0f64;
        let vw_i = viewport_width.round();
        let last_i = row.len() - 1;
        let mut boxes = Vec::with_capacity(row.len());
        let rh_i = row_h.round() as i32;
        let ry_i = y_cur.round() as i32;
        for (i, &(item, ar)) in row.iter().enumerate() {
            let mut w = if is_sq {
                row_h
            } else if justify_last && i == last_i {
                (vw_i - cursor_x).max(1.0)
            } else {
                (ar * row_h).round().max(1.0)
            };
            if cursor_x + w > vw_i {
                w = (vw_i - cursor_x).max(1.0);
            }
            boxes.push(PackedBox {
                item: item.clone(),
                x: cursor_x.round() as i32,
                y: ry_i,
                width: w.round() as i32,
                height: rh_i,
            });
            cursor_x += w + gap;
        }
        out.push(PackedRow {
            y: ry_i,
            height: rh_i,
            boxes,
        });
        *y_cur += row_h + gap;
        row.clear();
        *sum = 0.0;
    };

    for item in items {
        let ar = clamp_ar(item.ar, is_sq);
        row.push((item, ar));
        sum_ar += ar;
        let projected = sum_ar * effective_target + ((row.len() - 1) as f64) * gap;
        if projected >= viewport_width {
            flush(&mut row, &mut sum_ar, &mut cursor_y, &mut rows, false);
        }
    }
    flush(&mut row, &mut sum_ar, &mut cursor_y, &mut rows, true);
    let total_h = (cursor_y - gap).max(0.0).round() as i32;
    (rows, total_h)
}

pub fn pack_day_groups(
    items: &[TimelineItemDescriptor],
    viewport_width: f64,
    target_row_height: f64,
    gap: f64,
    grid_mode: TimelineGridMode,
    headerless: bool,
) -> (Vec<DayGroup>, i32) {
    if headerless {
        let (rows, total_height) =
            pack_justified_rows(items, viewport_width, target_row_height, gap, grid_mode);
        return (
            vec![DayGroup {
                day_key: "__continuous__".to_string(),
                label: String::new(),
                rows,
                total_height,
            }],
            total_height,
        );
    }

    let mut groups_map: Vec<(String, String, Vec<TimelineItemDescriptor>)> = Vec::new();
    for it in items {
        let (dk, lbl) = format_day_key_and_label(it.ts, it.tz_offset_sec);
        if let Some(last) = groups_map.iter_mut().find(|g| g.0 == dk) {
            last.2.push(it.clone());
        } else {
            groups_map.push((dk, lbl, vec![it.clone()]));
        }
    }

    const HEADER_H: i32 = 38;
    let mut groups = Vec::with_capacity(groups_map.len());
    let mut total_height = 0i32;
    for (dk, lbl, day_items) in groups_map {
        let (rows, h) =
            pack_justified_rows(&day_items, viewport_width, target_row_height, gap, grid_mode);
        let gh = HEADER_H + h + 12;
        total_height += gh;
        groups.push(DayGroup {
            day_key: dk,
            label: lbl,
            rows,
            total_height: gh,
        });
    }
    (groups, total_height)
}

pub fn estimate_bucket_height(
    count: i64,
    viewport_width: f64,
    target_row_height: f64,
    grid_mode: TimelineGridMode,
    headerless: bool,
) -> f64 {
    if count <= 0 || viewport_width <= 0.0 {
        return 0.0;
    }
    let effective_ar = if grid_mode == TimelineGridMode::Square { 1.0 } else { 1.25 };
    let approx_per_row = (viewport_width / (target_row_height * effective_ar + 3.0)).max(1.0);
    let approx_rows = ((count as f64) / approx_per_row).ceil().max(1.0);
    let approx_days = ((count as f64) / 8.0).ceil().max(1.0).min(approx_rows);
    let header_block = if headerless { 0.0 } else { approx_days * 38.0 };
    header_block + approx_rows * (target_row_height + 3.0) + 16.0
}

pub fn spherical_center_dot(center_lat: f64, center_lon: f64, lat: f64, lon: f64) -> f64 {
    let d2r = std::f64::consts::PI / 180.0;
    let phi0 = center_lat * d2r;
    let phi1 = lat * d2r;
    let d_lambda = (lon - center_lon) * d2r;
    phi0.sin() * phi1.sin() + phi0.cos() * phi1.cos() * d_lambda.cos()
}

pub fn is_point_visible_on_globe(
    center_lat: f64,
    center_lon: f64,
    zoom: f64,
    lat: f64,
    lon: f64,
) -> bool {
    if !lat.is_finite() || !lon.is_finite() {
        return false;
    }
    if zoom >= 6.0 {
        return true;
    }
    let min_dot = if zoom < 3.0 { 0.14 } else { 0.08 };
    spherical_center_dot(center_lat, center_lon, lat, lon) >= min_dot
}

pub fn curve_lut(points: &[(f32, f32)]) -> [u8; 256] {
    let pts: Vec<fotosk_dsp::CurvePoint> = points
        .iter()
        .map(|&(x, y)| fotosk_dsp::CurvePoint { x, y })
        .collect();
    fotosk_dsp::curve_lut(&pts)
}

pub fn compute_rgb_histogram_64(rgba: &[u8]) -> ([u32; 64], [u32; 64], [u32; 64]) {
    let flat = fotosk_dsp::compute_rgb_histogram_64(rgba);
    let mut r = [0u32; 64];
    let mut g = [0u32; 64];
    let mut b = [0u32; 64];
    r.copy_from_slice(&flat[0..64]);
    g.copy_from_slice(&flat[64..128]);
    b.copy_from_slice(&flat[128..192]);
    (r, g, b)
}

pub fn auto_straighten_rgba(rgba: &[u8], w: usize, h: usize) -> f32 {
    fotosk_dsp::auto_straighten_rgba(rgba, w as u32, h as u32)
}

pub fn auto_adjust_rgba(rgba: &[u8]) -> (i32, i32, i32, i32) {
    let t = fotosk_dsp::auto_tone_rgba(rgba);
    (t.exposure, t.contrast, t.highlights, t.shadows)
}

pub fn apply_develop_rgba(px: &mut [u8], width: u32, height: u32, params: &fotosk_dsp::DevelopParams) {
    fotosk_dsp::apply_develop_rgba(px, width, height, params);
}

pub fn apply_editor_pixels(
    px: &mut [u8],
    w: usize,
    h: usize,
    luts: Option<(&[u8; 256], &[u8; 256], &[u8; 256])>,
    crop_rect: (f32, f32, f32, f32),
    red_eyes: &[(f32, f32, f32)],
    retouches: &[(f32, f32, f32)],
) {
    if let Some((lr, lg, lb)) = luts {
        for p in px.chunks_exact_mut(4) {
            p[0] = lr[p[0] as usize];
            p[1] = lg[p[1] as usize];
            p[2] = lb[p[2] as usize];
        }
    }
    if !red_eyes.is_empty() || !retouches.is_empty() {
        let mut dp = fotosk_dsp::DevelopParams::default();
        dp.crop_x = crop_rect.0;
        dp.crop_y = crop_rect.1;
        dp.crop_w = crop_rect.2;
        dp.crop_h = crop_rect.3;
        dp.red_eye_spots = red_eyes
            .iter()
            .map(|&(x, y, r)| fotosk_dsp::SpotPoint { x, y, r })
            .collect();
        dp.retouch_spots = retouches
            .iter()
            .map(|&(x, y, r)| fotosk_dsp::SpotPoint { x, y, r })
            .collect();
        fotosk_dsp::apply_develop_rgba(px, w as u32, h as u32, &dp);
    }
}

pub fn solve_pow_base36(nonce: &str, difficulty: u32) -> Option<String> {
    let prefix_zeros = (difficulty as usize).clamp(1, 6);
    let mut cand_buf = [0u8; 16];
    let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
    for counter in 0..2_000_000u64 {
        let len = if counter == 0 {
            cand_buf[0] = b'0';
            1
        } else {
            let mut v = counter;
            let mut tmp = [0u8; 16];
            let mut i = 0usize;
            while v > 0 {
                tmp[i] = digits[(v % 36) as usize];
                v /= 36;
                i += 1;
            }
            for j in 0..i {
                cand_buf[j] = tmp[i - 1 - j];
            }
            i
        };
        let mut h = Sha256::new();
        h.update(nonce.as_bytes());
        h.update(b":");
        h.update(&cand_buf[..len]);
        let d = h.finalize();
        let full = prefix_zeros / 2;
        let half = (prefix_zeros % 2) == 1;
        if d[..full].iter().all(|&b| b == 0) && (!half || (d[full] >> 4) == 0) {
            return std::str::from_utf8(&cand_buf[..len]).ok().map(|s| s.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_item(id: &str, ar: f64) -> TimelineItemDescriptor {
        TimelineItemDescriptor {
            id: id.to_string(),
            ts: Some(1_700_000_000_000),
            tz_offset_sec: Some(19800),
            ar,
            media_type: "photo".to_string(),
            stack_id: None,
            stack_count: 1,
            live_companion_id: None,
            is_fav: false,
            is_offline: false,
            duration_ms: None,
            thumb_url: String::new(),
        }
    }

    #[test]
    fn justified_rows_pack_within_width() {
        let items = vec![mk_item("a", 1.5), mk_item("b", 0.75), mk_item("c", 1.33)];
        let (rows, total_h) = pack_justified_rows(&items, 600.0, 180.0, 4.0, TimelineGridMode::Ar);
        assert!(!rows.is_empty());
        assert!(total_h > 0);
        for row in &rows {
            for b in &row.boxes {
                assert!(b.x + b.width <= 601);
                assert!(b.height >= 72);
            }
        }
    }

    #[test]
    fn curve_lut_identity_and_globe_visibility() {
        let lut = curve_lut(&[(0.0, 0.0), (1.0, 1.0)]);
        assert_eq!(lut[0], 0);
        assert_eq!(lut[128], 128);
        assert_eq!(lut[255], 255);
        assert!(is_point_visible_on_globe(26.9, 75.8, 2.3, 27.6, 75.1));
        assert!(!is_point_visible_on_globe(26.9, 75.8, 2.3, -26.9, -104.2));
    }
}

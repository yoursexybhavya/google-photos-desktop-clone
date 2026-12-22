use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackedBoxIdx {
    pub index: usize,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackedRowIdx {
    pub y: i32,
    pub height: i32,
    pub boxes: Vec<PackedBoxIdx>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutItemInput {
    pub ar: f64,
    pub ts: Option<i64>,
    pub tz_offset_sec: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackedDayGroupIdx {
    pub day_key: String,
    pub label: String,
    pub rows: Vec<PackedRowIdx>,
    pub total_height: i32,
}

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

fn clamp_ar(ar: f64, square: bool) -> f64 {
    if square {
        return 1.0;
    }
    if !ar.is_finite() || ar <= 0.0 {
        return 1.0;
    }
    ar.clamp(0.45, 3.2)
}

pub fn pack_justified_rows_indexed(
    items: &[(usize, f64)],
    viewport_width: f64,
    target_row_height: f64,
    gap: f64,
    square: bool,
) -> (Vec<PackedRowIdx>, i32) {
    if items.is_empty() || viewport_width <= 0.0 {
        return (Vec::new(), 0);
    }
    let mut rows = Vec::new();
    let mut row_items: Vec<(usize, f64)> = Vec::new();
    let mut sum_ar = 0.0f64;
    let mut cursor_y = 0.0f64;

    let flush = |row: &mut Vec<(usize, f64)>, sum: &mut f64, y_cur: &mut f64, out: &mut Vec<PackedRowIdx>, is_last: bool| {
        if row.is_empty() {
            return;
        }
        let total_gap = ((row.len() - 1) as f64) * gap;
        let usable = (viewport_width - total_gap).max(1.0);
        let exact_h = usable / (*sum).max(0.1);
        let row_h = if is_last && exact_h > target_row_height * 1.35 {
            target_row_height.round()
        } else {
            exact_h.floor().max(72.0)
        };
        let mut cursor_x = 0.0f64;
        let last_idx = row.len() - 1;
        let mut boxes = Vec::with_capacity(row.len());
        for (i, &(orig_idx, ar)) in row.iter().enumerate() {
            let mut w = if square {
                row_h
            } else if !is_last && i == last_idx {
                (viewport_width - cursor_x).floor().max(1.0)
            } else {
                (ar * row_h).round().max(1.0)
            };
            if cursor_x + w > viewport_width {
                w = (viewport_width - cursor_x).max(1.0);
            }
            boxes.push(PackedBoxIdx {
                index: orig_idx,
                x: cursor_x.round() as i32,
                y: (*y_cur).round() as i32,
                width: w.round() as i32,
                height: row_h as i32,
            });
            cursor_x += w + gap;
        }
        out.push(PackedRowIdx {
            y: (*y_cur).round() as i32,
            height: row_h as i32,
            boxes,
        });
        *y_cur += row_h + gap;
        row.clear();
        *sum = 0.0;
    };

    for &(orig_idx, raw_ar) in items {
        let ar = clamp_ar(raw_ar, square);
        row_items.push((orig_idx, ar));
        sum_ar += ar;
        let projected = sum_ar * target_row_height + ((row_items.len() - 1) as f64) * gap;
        if projected >= viewport_width {
            flush(&mut row_items, &mut sum_ar, &mut cursor_y, &mut rows, false);
        }
    }
    flush(&mut row_items, &mut sum_ar, &mut cursor_y, &mut rows, true);
    let total_h = (cursor_y - gap).max(0.0).round() as i32;
    (rows, total_h)
}

pub fn pack_day_groups_indexed(
    items: &[LayoutItemInput],
    viewport_width: f64,
    target_row_height: f64,
    gap: f64,
    square: bool,
    headerless: bool,
) -> (Vec<PackedDayGroupIdx>, i32) {
    if headerless {
        let pairs: Vec<(usize, f64)> = items.iter().enumerate().map(|(i, it)| (i, it.ar)).collect();
        let (rows, total_h) = pack_justified_rows_indexed(&pairs, viewport_width, target_row_height, gap, square);
        return (
            vec![PackedDayGroupIdx {
                day_key: "__continuous__".to_string(),
                label: String::new(),
                rows,
                total_height: total_h,
            }],
            total_h,
        );
    }

    let mut groups_map: Vec<(String, String, Vec<(usize, f64)>)> = Vec::new();
    for (idx, it) in items.iter().enumerate() {
        let (dk, lbl) = format_day_key_and_label(it.ts, it.tz_offset_sec);
        if let Some(last) = groups_map.iter_mut().find(|g| g.0 == dk) {
            last.2.push((idx, it.ar));
        } else {
            groups_map.push((dk, lbl, vec![(idx, it.ar)]));
        }
    }

    const HEADER_H: i32 = 38;
    let mut groups = Vec::with_capacity(groups_map.len());
    let mut total_height = 0i32;
    for (dk, lbl, pairs) in groups_map {
        let (rows, h) = pack_justified_rows_indexed(&pairs, viewport_width, target_row_height, gap, square);
        let gh = HEADER_H + h + 12;
        total_height += gh;
        groups.push(PackedDayGroupIdx {
            day_key: dk,
            label: lbl,
            rows,
            total_height: gh,
        });
    }
    (groups, total_height)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_justified_rows_without_horizontal_overflow() {
        let pairs: Vec<(usize, f64)> = (0..10).map(|i| (i, if i % 2 == 0 { 1.5 } else { 0.75 })).collect();
        let (rows, total_h) = pack_justified_rows_indexed(&pairs, 1000.0, 200.0, 4.0, false);
        assert!(rows.len() >= 2);
        assert!(total_h > 200);
        for row in &rows {
            for b in &row.boxes {
                assert!(b.x + b.width <= 1000, "overflow box: {} + {} > 1000", b.x, b.width);
                assert!(b.width > 0 && b.height > 0);
            }
        }

        let (sq_rows, _) = pack_justified_rows_indexed(&pairs[..3], 900.0, 200.0, 4.0, true);
        assert_eq!(sq_rows[0].boxes[0].width, sq_rows[0].boxes[0].height);

        let day_items = vec![
            LayoutItemInput { ar: 1.5, ts: Some(1_723_720_000_000), tz_offset_sec: Some(0) },
            LayoutItemInput { ar: 1.0, ts: Some(1_723_820_000_000), tz_offset_sec: Some(0) },
        ];
        let (groups, gh) = pack_day_groups_indexed(&day_items, 800.0, 180.0, 4.0, false, false);
        assert_eq!(groups.len(), 2);
        assert!(gh > 300);
        let (cont, _) = pack_day_groups_indexed(&day_items, 800.0, 180.0, 4.0, false, true);
        assert_eq!(cont[0].day_key, "__continuous__");
    }
}

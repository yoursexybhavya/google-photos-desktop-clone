use crate::geo::{compute_s2_levels, S2Levels};
use crate::hash::compute_partial_xxh3;
use crate::walk::{classify_media_type, sniff_mime};
use rayon::prelude::*;
use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FastMediaMetadata {
    pub path: String,
    pub partial_hash_xxh3: String,
    pub sniffed_mime: String,
    pub media_type: String,
    pub width: i64,
    pub height: i64,
    pub exif_orientation: i64,
    pub duration_ms: Option<i64>,
    pub capture_ts_utc: Option<i64>,
    pub tz_offset_sec: Option<i64>,
    pub date_source: String,
    pub date_confidence: f64,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    pub gps_alt_m: Option<f64>,
    pub geo_source: Option<String>,
    pub s2: Option<S2Levels>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub exif_json: Option<String>,
    pub content_identifier: Option<String>,
    pub is_screenshot: bool,
    pub needs_helper_fallback: bool,
}

fn read_u16(buf: &[u8], off: usize, le: bool) -> Option<u16> {
    let s = buf.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([s[0], s[1]])
    } else {
        u16::from_be_bytes([s[0], s[1]])
    })
}

fn read_u32(buf: &[u8], off: usize, le: bool) -> Option<u32> {
    let s = buf.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([s[0], s[1], s[2], s[3]])
    } else {
        u32::from_be_bytes([s[0], s[1], s[2], s[3]])
    })
}

fn read_rational(buf: &[u8], off: usize, le: bool, signed: bool) -> Option<f64> {
    let num = read_u32(buf, off, le)?;
    let den = read_u32(buf, off + 4, le)?;
    if den == 0 {
        return None;
    }
    if signed {
        Some((num as i32 as f64) / (den as i32 as f64))
    } else {
        Some((num as f64) / (den as f64))
    }
}

fn exif_ascii(tiff: &[u8], typ: u16, count: usize, val_off_bytes: &[u8], le: bool) -> Option<String> {
    if typ != 2 || count == 0 {
        return None;
    }
    let raw = if count <= 4 {
        &val_off_bytes[..count]
    } else {
        let ptr = if le {
            u32::from_le_bytes(val_off_bytes.try_into().ok()?) as usize
        } else {
            u32::from_be_bytes(val_off_bytes.try_into().ok()?) as usize
        };
        tiff.get(ptr..ptr + count)?
    };
    let trimmed = raw.split(|&b| b == 0).next().unwrap_or(raw);
    let s = String::from_utf8_lossy(trimmed).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Parses EXIF "YYYY:MM:DD HH:MM:SS" + optional "+HH:MM" / "-HH:MM" / "Z" offset into UTC ms + offset_sec.
pub fn parse_exif_timestamp(raw: &str, offset_raw: Option<&str>) -> Option<(i64, Option<i64>)> {
    let clean = raw.trim();
    if clean.len() < 19 {
        return None;
    }
    let bytes = clean.as_bytes();
    let p = |a: usize, b: usize| -> Option<i64> { std::str::from_utf8(bytes.get(a..b)?).ok()?.parse().ok() };
    let year = p(0, 4)?;
    let month = p(5, 7)?;
    let day = p(8, 10)?;
    let hour = p(11, 13)?;
    let min = p(14, 16)?;
    let sec = p(17, 19)?;
    if !(1900..=2100).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let local_sec = days * 86400 + hour * 3600 + min * 60 + sec;

    let tz_off = offset_raw.and_then(|o| {
        let t = o.trim();
        if t.eq_ignore_ascii_case("z") {
            return Some(0);
        }
        let sign = if t.starts_with('-') {
            -1i64
        } else if t.starts_with('+') {
            1i64
        } else {
            return None;
        };
        let rest = &t[1..];
        let parts: Vec<&str> = rest.split(':').collect();
        if parts.len() == 2 {
            let hh: i64 = parts[0].parse().ok()?;
            let mm: i64 = parts[1].parse().ok()?;
            return Some(sign * (hh * 3600 + mm * 60));
        }
        None
    });

    let utc_sec = local_sec - tz_off.unwrap_or(0);
    Some((utc_sec * 1000, tz_off))
}

/// Parses EXIF/filename dates (YYYYMMDD_HHMMSS, IMG-YYYYMMDD-WAxxxx, YYYY-MM-DD, etc.) into UTC ms.
pub fn parse_filename_timestamp(name: &str) -> Option<i64> {
    let bytes = name.as_bytes();
    let digit_at = |idx: usize| idx < bytes.len() && bytes[idx].is_ascii_digit();

    // Pass 1: Look for YYYY[-_.]MM[-_.]DD (with optional [T _-]HH[:-_.]MM[:-_.]SS)
    for i in 0..bytes.len() {
        if i + 10 <= bytes.len()
            && bytes[i..i + 4].iter().all(|b| b.is_ascii_digit())
            && matches!(bytes[i + 4], b'-' | b'_' | b'.')
            && bytes[i + 5..i + 7].iter().all(|b| b.is_ascii_digit())
            && bytes[i + 7] == bytes[i + 4]
            && bytes[i + 8..i + 10].iter().all(|b| b.is_ascii_digit())
            && !(i > 0 && digit_at(i - 1))
            && !digit_at(i + 10)
        {
            let y: i64 = std::str::from_utf8(&bytes[i..i + 4]).ok()?.parse().ok()?;
            let m: i64 = std::str::from_utf8(&bytes[i + 5..i + 7]).ok()?.parse().ok()?;
            let d: i64 = std::str::from_utf8(&bytes[i + 8..i + 10]).ok()?.parse().ok()?;
            if (1995..=2035).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d) {
                let mut hh = 12i64;
                let mut mm = 0i64;
                let mut ss = 0i64;
                if i + 19 <= bytes.len()
                    && matches!(bytes[i + 10], b'_' | b'-' | b' ' | b'T')
                    && bytes[i + 11..i + 13].iter().all(|b| b.is_ascii_digit())
                    && matches!(bytes[i + 13], b'-' | b'.' | b':')
                    && bytes[i + 14..i + 16].iter().all(|b| b.is_ascii_digit())
                    && bytes[i + 16] == bytes[i + 13]
                    && bytes[i + 17..i + 19].iter().all(|b| b.is_ascii_digit())
                {
                    hh = std::str::from_utf8(&bytes[i + 11..i + 13]).ok()?.parse().ok()?;
                    mm = std::str::from_utf8(&bytes[i + 14..i + 16]).ok()?.parse().ok()?;
                    ss = std::str::from_utf8(&bytes[i + 17..i + 19]).ok()?.parse().ok()?;
                }
                let secs = days_from_civil(y, m, d) * 86400 + hh.min(23) * 3600 + mm.min(59) * 60 + ss.min(59);
                return Some(secs * 1000);
            }
        }
    }

    // Pass 2: Compact YYYYMMDD (e.g. IMG_20240815_193045.jpg, IMG-20190921-WA0080.jpg, PXL_20250104_...)
    for i in 0..bytes.len() {
        if i + 8 <= bytes.len()
            && bytes[i..i + 8].iter().all(|b| b.is_ascii_digit())
            && !(i > 0 && digit_at(i - 1))
            && !digit_at(i + 8)
        {
            let y: i64 = std::str::from_utf8(&bytes[i..i + 4]).ok()?.parse().ok()?;
            let m: i64 = std::str::from_utf8(&bytes[i + 4..i + 6]).ok()?.parse().ok()?;
            let d: i64 = std::str::from_utf8(&bytes[i + 6..i + 8]).ok()?.parse().ok()?;
            if (1995..=2035).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d) {
                let mut hh = 12i64;
                let mut mm = 0i64;
                let mut ss = 0i64;
                if i + 15 <= bytes.len()
                    && (bytes[i + 8] == b'_' || bytes[i + 8] == b'-')
                    && bytes[i + 9..i + 15].iter().all(|b| b.is_ascii_digit())
                    && !digit_at(i + 15)
                {
                    hh = std::str::from_utf8(&bytes[i + 9..i + 11]).ok()?.parse().ok()?;
                    mm = std::str::from_utf8(&bytes[i + 11..i + 13]).ok()?.parse().ok()?;
                    ss = std::str::from_utf8(&bytes[i + 13..i + 15]).ok()?.parse().ok()?;
                }
                let secs = days_from_civil(y, m, d) * 86400 + hh.min(23) * 3600 + mm.min(59) * 60 + ss.min(59);
                return Some(secs * 1000);
            }
        }
    }
    None
}

fn parse_tiff_exif(tiff: &[u8], out: &mut FastMediaMetadata) {
    if tiff.len() < 8 {
        return;
    }
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    if read_u16(tiff, 2, le) != Some(42) {
        return;
    }
    let Some(ifd0_off) = read_u32(tiff, 4, le).map(|v| v as usize) else {
        return;
    };

    let mut exif_ifd_off: Option<usize> = None;
    let mut gps_ifd_off: Option<usize> = None;
    let mut dto: Option<String> = None;
    let mut oto: Option<String> = None;
    let mut modify_dt: Option<String> = None;
    let mut fnum: Option<f64> = None;
    let mut exp: Option<f64> = None;
    let mut iso: Option<u32> = None;
    let mut focal: Option<f64> = None;
    let mut lens: Option<String> = None;

    let walk_ifd = |off: usize, cb: &mut dyn FnMut(u16, u16, usize, &[u8])| {
        let Some(cnt) = read_u16(tiff, off, le) else {
            return;
        };
        for i in 0..(cnt as usize).min(256) {
            let base = off + 2 + i * 12;
            let Some(entry) = tiff.get(base..base + 12) else {
                break;
            };
            let tag = read_u16(entry, 0, le).unwrap_or(0);
            let typ = read_u16(entry, 2, le).unwrap_or(0);
            let count = read_u32(entry, 4, le).unwrap_or(0) as usize;
            cb(tag, typ, count, &entry[8..12]);
        }
    };

    walk_ifd(ifd0_off, &mut |tag, typ, count, val| match tag {
        0x010F => out.camera_make = exif_ascii(tiff, typ, count, val, le),
        0x0110 => out.camera_model = exif_ascii(tiff, typ, count, val, le),
        0x0112 => {
            if let Some(o) = read_u16(val, 0, le) {
                if (1..=8).contains(&o) {
                    out.exif_orientation = o as i64;
                }
            }
        }
        0x0132 => modify_dt = exif_ascii(tiff, typ, count, val, le),
        0x8769 => exif_ifd_off = read_u32(val, 0, le).map(|v| v as usize),
        0x8825 => gps_ifd_off = read_u32(val, 0, le).map(|v| v as usize),
        _ => {}
    });

    if let Some(eo) = exif_ifd_off {
        walk_ifd(eo, &mut |tag, typ, count, val| match tag {
            0x9003 => dto = exif_ascii(tiff, typ, count, val, le),
            0x9011 => oto = exif_ascii(tiff, typ, count, val, le),
            0x829A => {
                if let Some(ptr) = read_u32(val, 0, le) {
                    exp = read_rational(tiff, ptr as usize, le, false);
                }
            }
            0x829D => {
                if let Some(ptr) = read_u32(val, 0, le) {
                    fnum = read_rational(tiff, ptr as usize, le, false);
                }
            }
            0x8827 => iso = read_u16(val, 0, le).map(|v| v as u32),
            0x920A => {
                if let Some(ptr) = read_u32(val, 0, le) {
                    focal = read_rational(tiff, ptr as usize, le, false);
                }
            }
            0xA434 => lens = exif_ascii(tiff, typ, count, val, le),
            _ => {}
        });
    }

    if let Some(go) = gps_ifd_off {
        let mut lat_ref: Option<String> = None;
        let mut lon_ref: Option<String> = None;
        let mut lat_dms: Option<f64> = None;
        let mut lon_dms: Option<f64> = None;
        let mut alt_ref: u8 = 0;
        let mut alt_val: Option<f64> = None;

        let read_dms = |ptr: usize| -> Option<f64> {
            let d = read_rational(tiff, ptr, le, false)?;
            let m = read_rational(tiff, ptr + 8, le, false)?;
            let s = read_rational(tiff, ptr + 16, le, false)?;
            Some(d + m / 60.0 + s / 3600.0)
        };

        walk_ifd(go, &mut |tag, typ, count, val| match tag {
            1 => lat_ref = exif_ascii(tiff, typ, count, val, le),
            2 => {
                if count >= 3 {
                    if let Some(ptr) = read_u32(val, 0, le) {
                        lat_dms = read_dms(ptr as usize);
                    }
                }
            }
            3 => lon_ref = exif_ascii(tiff, typ, count, val, le),
            4 => {
                if count >= 3 {
                    if let Some(ptr) = read_u32(val, 0, le) {
                        lon_dms = read_dms(ptr as usize);
                    }
                }
            }
            5 => alt_ref = val[0],
            6 => {
                if let Some(ptr) = read_u32(val, 0, le) {
                    alt_val = read_rational(tiff, ptr as usize, le, false);
                }
            }
            _ => {}
        });

        if let (Some(mut la), Some(mut lo)) = (lat_dms, lon_dms) {
            if lat_ref.as_deref().unwrap_or("N").eq_ignore_ascii_case("S") {
                la = -la.abs();
            }
            if lon_ref.as_deref().unwrap_or("E").eq_ignore_ascii_case("W") {
                lo = -lo.abs();
            }
            if la.abs() <= 90.0 && lo.abs() <= 180.0 && !(la == 0.0 && lo == 0.0) {
                out.gps_lat = Some(la);
                out.gps_lon = Some(lo);
                out.geo_source = Some("exif".to_string());
                out.s2 = Some(compute_s2_levels(la, lo));
                if let Some(a) = alt_val {
                    out.gps_alt_m = Some(if alt_ref == 1 { -a.abs() } else { a.abs() });
                }
            }
        }
    }

    if let Some((ts, tz)) = dto
        .as_deref()
        .and_then(|s| parse_exif_timestamp(s, oto.as_deref()))
        .or_else(|| modify_dt.as_deref().and_then(|s| parse_exif_timestamp(s, None)))
    {
        out.capture_ts_utc = Some(ts);
        out.tz_offset_sec = tz;
        out.date_source = "exif".to_string();
        out.date_confidence = 1.0;
    }

    let mut details = serde_json::Map::new();
    if let Some(l) = lens {
        details.insert("lensModel".into(), serde_json::json!(l));
    }
    if let Some(i) = iso {
        details.insert("iso".into(), serde_json::json!(i));
    }
    if let Some(f) = fnum {
        details.insert("fNumber".into(), serde_json::json!(f));
    }
    if let Some(e) = exp {
        details.insert("exposureTime".into(), serde_json::json!(e));
    }
    if let Some(fl) = focal {
        details.insert("focalLength".into(), serde_json::json!(fl));
    }
    if !details.is_empty() {
        out.exif_json = Some(serde_json::Value::Object(details).to_string());
    }
}

fn parse_jpeg_header(file: &mut File, out: &mut FastMediaMetadata) {
    let mut buf = vec![0u8; 256 * 1024];
    let n = file.read(&mut buf).unwrap_or(0);
    let data = &buf[..n];
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return;
    }
    let mut i = 2usize;
    while i + 4 <= data.len() {
        if data[i] != 0xFF {
            break;
        }
        let marker = data[i + 1];
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0xFF || marker == 0x00 {
            i += 1;
            continue;
        }
        let seg_len = u16::from_be_bytes([data[i + 2], data[i + 3]]) as usize;
        if seg_len < 2 || i + 2 + seg_len > data.len() {
            break;
        }
        let payload = &data[i + 4..i + 2 + seg_len];
        if marker == 0xE1 && payload.starts_with(b"Exif\0\0") {
            parse_tiff_exif(&payload[6..], out);
        } else if matches!(
            marker,
            0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB
        ) && payload.len() >= 5
        {
            out.height = u16::from_be_bytes([payload[1], payload[2]]) as i64;
            out.width = u16::from_be_bytes([payload[3], payload[4]]) as i64;
        }
        i += 2 + seg_len;
    }
    if (5..=8).contains(&out.exif_orientation) && out.width > 0 && out.height > 0 {
        std::mem::swap(&mut out.width, &mut out.height);
    }
}

fn parse_png_header(file: &mut File, out: &mut FastMediaMetadata) {
    let mut hdr = [0u8; 24];
    if file.read_exact(&mut hdr).is_ok() && &hdr[0..8] == b"\x89PNG\r\n\x1a\n" {
        out.width = u32::from_be_bytes([hdr[16], hdr[17], hdr[18], hdr[19]]) as i64;
        out.height = u32::from_be_bytes([hdr[20], hdr[21], hdr[22], hdr[23]]) as i64;
    }
}

fn parse_gif_header(file: &mut File, out: &mut FastMediaMetadata) {
    let mut hdr = [0u8; 10];
    if file.read_exact(&mut hdr).is_ok() && &hdr[0..3] == b"GIF" {
        out.width = u16::from_le_bytes([hdr[6], hdr[7]]) as i64;
        out.height = u16::from_le_bytes([hdr[8], hdr[9]]) as i64;
    }
}

pub fn parse_iso6709_coords(val: &str) -> Option<(f64, f64, Option<f64>)> {
    let s = val.trim().trim_end_matches('/');
    let mut nums = Vec::new();
    let mut start = None;
    for (idx, ch) in s.char_indices() {
        if ch == '+' || ch == '-' {
            if let Some(st) = start {
                nums.push(&s[st..idx]);
            }
            start = Some(idx);
        }
    }
    if let Some(st) = start {
        nums.push(&s[st..]);
    }
    if nums.len() < 2 {
        return None;
    }
    let lat: f64 = nums[0].parse().ok()?;
    let lon: f64 = nums[1].parse().ok()?;
    if lat.abs() > 90.0 || lon.abs() > 180.0 || (lat == 0.0 && lon == 0.0) {
        return None;
    }
    let alt = nums.get(2).and_then(|x| x.parse::<f64>().ok());
    Some((lat, lon, alt))
}

fn scan_iso_bmff_boxes(data: &[u8], depth: usize, out: &mut FastMediaMetadata) {
    if depth > 6 {
        return;
    }
    let mut off = 0usize;
    while off + 8 <= data.len() {
        let sz = u32::from_be_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]) as usize;
        if sz < 8 || off + sz > data.len() {
            break;
        }
        let kind = &data[off + 4..off + 8];
        let body = &data[off + 8..off + sz];
        match kind {
            b"moov" | b"trak" | b"udta" => scan_iso_bmff_boxes(body, depth + 1, out),
            b"meta" => {
                if body.len() > 4 {
                    scan_iso_bmff_boxes(&body[4..], depth + 1, out);
                }
            }
            b"mvhd" if body.len() >= 20 => {
                let ver = body[0];
                if ver == 0 && body.len() >= 20 {
                    let timescale = u32::from_be_bytes([body[12], body[13], body[14], body[15]]) as f64;
                    let dur = u32::from_be_bytes([body[16], body[17], body[18], body[19]]) as f64;
                    if timescale > 0.0 && dur > 0.0 {
                        out.duration_ms = Some(((dur / timescale) * 1000.0).round() as i64);
                    }
                } else if ver == 1 && body.len() >= 32 {
                    let timescale = u32::from_be_bytes([body[20], body[21], body[22], body[23]]) as f64;
                    let dur = u64::from_be_bytes(body[24..32].try_into().unwrap_or([0; 8])) as f64;
                    if timescale > 0.0 && dur > 0.0 {
                        out.duration_ms = Some(((dur / timescale) * 1000.0).round() as i64);
                    }
                }
            }
            b"tkhd" if body.len() >= 84 => {
                let ver = body[0];
                let w_off = if ver == 1 { 88 } else { 76 };
                if body.len() >= w_off + 8 {
                    let w = (u32::from_be_bytes(body[w_off..w_off + 4].try_into().unwrap_or([0; 4])) >> 16) as i64;
                    let h = (u32::from_be_bytes(body[w_off + 4..w_off + 8].try_into().unwrap_or([0; 4])) >> 16) as i64;
                    if w > 0 && h > 0 && (out.width == 0 || w * h > out.width * out.height) {
                        out.width = w;
                        out.height = h;
                    }
                }
            }
            b"\xA9xyz" if body.len() > 4 => {
                let txt = String::from_utf8_lossy(&body[4..]);
                if let Some((la, lo, alt)) = parse_iso6709_coords(&txt) {
                    out.gps_lat = Some(la);
                    out.gps_lon = Some(lo);
                    out.gps_alt_m = alt;
                    out.geo_source = Some("quicktime".to_string());
                    out.s2 = Some(compute_s2_levels(la, lo));
                }
            }
            _ => {}
        }
        off += sz;
    }
}

fn parse_mp4_mov(file: &mut File, out: &mut FastMediaMetadata) {
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return;
    };
    let mut off = 0u64;
    let mut hdr = [0u8; 16];
    while off + 8 <= len {
        if file.seek(SeekFrom::Start(off)).is_err() || file.read_exact(&mut hdr[..8]).is_err() {
            break;
        }
        let sz32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let kind = [hdr[4], hdr[5], hdr[6], hdr[7]];
        let (box_sz, hdr_len) = if sz32 == 1 {
            if file.read_exact(&mut hdr[8..16]).is_err() {
                break;
            }
            (u64::from_be_bytes(hdr[8..16].try_into().unwrap_or([0; 8])), 16u64)
        } else if sz32 == 0 {
            (len - off, 8u64)
        } else {
            (sz32, 8u64)
        };
        if box_sz < hdr_len || off + box_sz > len {
            break;
        }
        if &kind == b"moov" && box_sz <= 16 * 1024 * 1024 {
            let body_len = (box_sz - hdr_len) as usize;
            let mut body = vec![0u8; body_len];
            if file.read_exact(&mut body).is_ok() {
                scan_iso_bmff_boxes(&body, 0, out);
            }
            break;
        }
        off += box_sz;
    }
}

/// Fast pure-Rust media metadata extraction (EXIF, dimensions, timestamps, GPS, ISO-BMFF).
/// Flags `needs_helper_fallback = true` only when macOS ImageIO/AVAsset is needed (HEIC, RAW, exotic codecs).
pub fn extract_fast_metadata(path: &str) -> FastMediaMetadata {
    let p = Path::new(path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| format!(".{}", s.to_ascii_lowercase()))
        .unwrap_or_default();
    let mime = sniff_mime(path, &ext).to_string();
    let media_type = if mime.starts_with("video/") {
        "video".to_string()
    } else if mime == "image/gif" {
        "gif".to_string()
    } else {
        classify_media_type(&ext).unwrap_or("photo").to_string()
    };
    let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let lower_name = fname.to_ascii_lowercase();

    let mut out = FastMediaMetadata {
        path: path.to_string(),
        partial_hash_xxh3: compute_partial_xxh3(path).unwrap_or_default(),
        sniffed_mime: mime.clone(),
        media_type: media_type.clone(),
        exif_orientation: 1,
        date_source: "fs_mtime".to_string(),
        date_confidence: 0.6,
        is_screenshot: lower_name.contains("screenshot") || lower_name.contains("screen shot"),
        ..Default::default()
    };

    if let Some(ts) = parse_filename_timestamp(fname) {
        out.capture_ts_utc = Some(ts);
        out.date_source = "filename".to_string();
        out.date_confidence = 0.8;
    }

    if let Ok(mut file) = File::open(p) {
        if mime == "image/jpeg" || matches!(ext.as_str(), ".jpg" | ".jpeg") {
            parse_jpeg_header(&mut file, &mut out);
        } else if mime == "image/png" || ext == ".png" {
            parse_png_header(&mut file, &mut out);
        } else if mime == "image/gif" || ext == ".gif" {
            parse_gif_header(&mut file, &mut out);
        } else if matches!(ext.as_str(), ".mp4" | ".mov" | ".m4v" | ".3gp") {
            parse_mp4_mov(&mut file, &mut out);
        }
    }

    if out.capture_ts_utc.is_none() {
        if let Ok(meta) = std::fs::metadata(p) {
            let to_ms = |st: std::io::Result<std::time::SystemTime>| -> Option<i64> {
                st.ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .filter(|&ms| ms > 0)
            };
            let m_ms = to_ms(meta.modified());
            let b_ms = to_ms(meta.created());
            out.capture_ts_utc = match (m_ms, b_ms) {
                (Some(m), Some(b)) => Some(m.min(b)),
                (Some(m), None) | (None, Some(m)) => Some(m),
                _ => None,
            };
            if out.capture_ts_utc.is_some() {
                out.date_source = "fs_mtime".to_string();
                out.date_confidence = 0.6;
            }
        }
    }

    out.needs_helper_fallback = out.width == 0
        || out.height == 0
        || (media_type == "video" && out.duration_ms.is_none())
        || matches!(ext.as_str(), ".heic" | ".heif" | ".dng" | ".cr2" | ".nef" | ".arw");

    out
}

pub fn extract_fast_metadata_batch(paths: &[String]) -> Vec<FastMediaMetadata> {
    paths.par_iter().map(|p| extract_fast_metadata(p)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exif_and_filename_dates_and_iso6709() {
        let (ts, tz) = parse_exif_timestamp("2024:08:15 19:30:45", Some("+05:30")).unwrap();
        assert_eq!(tz, Some(19800));
        assert!(ts > 1_700_000_000_000);

        let f_ts = parse_filename_timestamp("IMG_20240815_193045.jpg").unwrap();
        assert!(f_ts > 1_700_000_000_000);
        let wa_ts = parse_filename_timestamp("IMG-20190921-WA0080.jpg").unwrap();
        assert!(wa_ts > 1_568_000_000_000 && wa_ts < 1_570_000_000_000);
        let ss_ts = parse_filename_timestamp("Screenshot 2026-08-15 at 10.30.15.png").unwrap();
        assert!(ss_ts > 1_786_000_000_000);

        let (la, lo, alt) = parse_iso6709_coords("+26.9124+075.7873+431.0/").unwrap();
        assert!((la - 26.9124).abs() < 1e-4);
        assert!((lo - 75.7873).abs() < 1e-4);
        assert_eq!(alt, Some(431.0));
    }
}

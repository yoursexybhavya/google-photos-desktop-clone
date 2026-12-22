use image::imageops::FilterType;
use image::{ImageBuffer, ImageReader, Rgb, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSheetTile {
    pub index: u32,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSheetResult {
    pub out_path: String,
    pub width: u32,
    pub height: u32,
    pub tile_count: u32,
}

/// Crisp 5x7 bitmap glyphs for digits 0-9 so contact sheet badges require zero font files.
const DIGITS_5X7: [[u8; 7]; 10] = [
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110], // 0
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110], // 1
    [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111], // 2
    [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110], // 3
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010], // 4
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110], // 5
    [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110], // 6
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000], // 7
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110], // 8
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110], // 9
];

fn draw_badge_number(canvas: &mut RgbImage, rx: u32, ry: u32, num: u32) {
    let text = num.to_string();
    let scale = 2u32;
    let char_w = 5 * scale + 2;
    let badge_w = (text.len() as u32) * char_w + 10;
    let badge_h = 7 * scale + 8;

    for y in ry..(ry + badge_h).min(canvas.height()) {
        for x in rx..(rx + badge_w).min(canvas.width()) {
            let p = canvas.get_pixel_mut(x, y);
            p[0] = (p[0] / 4) as u8;
            p[1] = (p[1] / 4) as u8;
            p[2] = (p[2] / 4) as u8;
        }
    }

    for (ci, ch) in text.bytes().enumerate() {
        if !ch.is_ascii_digit() {
            continue;
        }
        let glyph = &DIGITS_5X7[(ch - b'0') as usize];
        let gx = rx + 6 + (ci as u32) * char_w;
        let gy = ry + 4;
        for (row_idx, &bits) in glyph.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits & (1 << (4 - col_idx))) != 0 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let px = gx + (col_idx as u32) * scale + sx;
                            let py = gy + (row_idx as u32) * scale + sy;
                            if px < canvas.width() && py < canvas.height() {
                                canvas.put_pixel(px, py, Rgb([244, 244, 242]));
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Composes a numbered 6x5 (1380x1150) JPEG contact sheet using parallel Rayon image decoding.
pub fn compose_contact_sheet(tiles: &[ContactSheetTile], out_path: &str) -> Result<ContactSheetResult, String> {
    let cols = 6u32;
    let rows = 5u32;
    let cell_size = 230u32;
    let pad = 6u32;
    let inner = cell_size - pad * 2;
    let width = cols * cell_size;
    let height = rows * cell_size;

    let slice = &tiles[..tiles.len().min((cols * rows) as usize)];
    let decoded: Vec<(usize, u32, Option<RgbImage>)> = slice
        .par_iter()
        .enumerate()
        .map(|(slot, t)| {
            let img = ImageReader::open(Path::new(&t.path))
                .ok()
                .and_then(|r| r.with_guessed_format().ok())
                .and_then(|r| r.decode().ok())
                .map(|d| d.resize(inner, inner, FilterType::Triangle).to_rgb8());
            (slot, t.index, img)
        })
        .collect();

    let mut canvas: RgbImage = ImageBuffer::from_pixel(width, height, Rgb([23, 25, 31]));
    let mut rendered = 0u32;
    for (slot, tile_idx, maybe_img) in decoded {
        let col = (slot as u32) % cols;
        let row = (slot as u32) / cols;
        let cx = col * cell_size;
        let cy = row * cell_size;

        if let Some(sub) = maybe_img {
            let ox = cx + pad + (inner.saturating_sub(sub.width())) / 2;
            let oy = cy + pad + (inner.saturating_sub(sub.height())) / 2;
            image::imageops::replace(&mut canvas, &sub, ox as i64, oy as i64);
            rendered += 1;
        } else {
            for y in (cy + pad)..(cy + cell_size - pad) {
                for x in (cx + pad)..(cx + cell_size - pad) {
                    canvas.put_pixel(x, y, Rgb([48, 52, 60]));
                }
            }
        }
        draw_badge_number(&mut canvas, cx + 8, cy + 8, tile_idx);
    }

    let out = Path::new(out_path);
    if let Some(p) = out.parent() {
        fs::create_dir_all(p).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let tmp = out.with_extension(format!("{}.tmp.jpg", std::process::id()));
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("create tmp failed: {e}"))?;
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut f, 85);
        enc.encode_image(&canvas).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("jpeg encode failed: {e}")
        })?;
    }
    let _ = fs::remove_file(out);
    fs::rename(&tmp, out).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename failed: {e}")
    })?;

    Ok(ContactSheetResult {
        out_path: out_path.to_string(),
        width,
        height,
        tile_count: rendered,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composes_contact_sheet_with_number_badges() {
        let dir = std::env::temp_dir().join(format!("fotosk_sheet_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let t1 = dir.join("t1.png");
        let t2 = dir.join("t2.png");
        ImageBuffer::from_pixel(64, 64, Rgb([210u8, 60, 40])).save(&t1).unwrap();
        ImageBuffer::from_pixel(64, 48, Rgb([40u8, 140, 220])).save(&t2).unwrap();

        let out = dir.join("sheet.jpg");
        let res = compose_contact_sheet(
            &[
                ContactSheetTile { index: 1, path: t1.to_string_lossy().to_string() },
                ContactSheetTile { index: 2, path: t2.to_string_lossy().to_string() },
            ],
            &out.to_string_lossy(),
        )
        .expect("compose_contact_sheet");
        assert_eq!(res.width, 1380);
        assert_eq!(res.height, 1150);
        assert_eq!(res.tile_count, 2);
        let bytes = fs::read(&out).unwrap();
        assert!(bytes.starts_with(&[0xFF, 0xD8]), "expected JPEG SOI header");

        let _ = fs::remove_dir_all(&dir);
    }
}

use crate::phash::compute_dct_phash64_gray32;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader};
use rayon::prelude::*;
use serde::Serialize;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FastThumbResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub bytes_written: u64,
    pub phash64: i64,
}

/// Checks whether fast pure-Rust decode supports this extension without needing macOS ImageIO/AVAsset.
pub fn supports_fast_rust_thumb(path: &str, mime: Option<&str>) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp") {
        return true;
    }
    matches!(
        mime.unwrap_or(""),
        "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/bmp"
    )
}

pub fn apply_exif_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Decodes standard raster images in pure Rust, normalizes EXIF orientation, resizes cleanly,
/// encodes an atomic JPEG thumbnail, and computes 64-bit DCT pHash in a single pass.
pub fn generate_fast_thumbnail(
    src_path: &str,
    dst_path: &str,
    max_edge_px: u32,
    quality: u8,
    orientation: u32,
) -> Result<FastThumbResult, String> {
    let src = Path::new(src_path);
    let dst = Path::new(dst_path);
    if !src.exists() {
        return Err("Source file missing".to_string());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }

    let reader = ImageReader::open(src)
        .map_err(|e| format!("open failed: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("format guess failed: {e}"))?;
    let mut img = reader.decode().map_err(|e| format!("decode failed: {e}"))?;

    img = apply_exif_orientation(img, orientation);
    let edge = max_edge_px.max(32);
    let thumb = img.resize(edge, edge, FilterType::Triangle);

    let w = thumb.width();
    let h = thumb.height();
    let gray32 = thumb.resize_exact(32, 32, FilterType::Triangle).to_luma8();
    let phash64 = compute_dct_phash64_gray32(gray32.as_raw());

    let rgb = thumb.to_rgb8();
    let tmp_path = dst.with_extension(format!("{}.tmp.jpg", std::process::id()));
    {
        let file = File::create(&tmp_path).map_err(|e| format!("create tmp failed: {e}"))?;
        let mut writer = BufWriter::new(file);
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, quality.clamp(10, 100));
        enc.encode_image(&rgb).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("jpeg encode failed: {e}")
        })?;
    }
    let _ = fs::remove_file(dst);
    fs::rename(&tmp_path, dst).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("rename tmp failed: {e}")
    })?;

    let bytes_written = fs::metadata(dst).map(|m| m.len()).unwrap_or(0);
    Ok(FastThumbResult {
        output_path: dst_path.to_string(),
        width: w,
        height: h,
        bytes_written,
        phash64,
    })
}

pub fn generate_fast_thumbnails_batch(
    jobs: &[(String, String, u32, u8, u32)],
) -> Vec<Result<FastThumbResult, String>> {
    jobs.par_iter()
        .map(|(src, dst, edge, q, orient)| generate_fast_thumbnail(src, dst, *edge, *q, *orient))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};

    #[test]
    fn generates_rotated_jpeg_thumb_and_nonzero_phash() {
        let dir = std::env::temp_dir().join(format!("fotosk_thumb_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.png");
        let dst = dir.join("thumb.jpg");

        let mut img = ImageBuffer::<Rgb<u8>, Vec<u8>>::new(120, 60);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = Rgb([((x * 2) % 255) as u8, ((y * 4) % 255) as u8, 128]);
        }
        img.save(&src).unwrap();

        assert!(supports_fast_rust_thumb(&src.to_string_lossy(), Some("image/png")));
        assert!(!supports_fast_rust_thumb("clip.heic", Some("image/heic")));

        // Orientation 6 = 90deg clockwise rotation (120x60 -> height > width)
        let res = generate_fast_thumbnail(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            80,
            82,
            6,
        )
        .expect("generate_fast_thumbnail");
        assert!(dst.exists());
        assert!(res.bytes_written > 100);
        assert!(res.height > res.width, "expected portrait after orientation=6: {}x{}", res.width, res.height);
        assert_ne!(res.phash64, 0);

        let _ = fs::remove_dir_all(&dir);
    }
}

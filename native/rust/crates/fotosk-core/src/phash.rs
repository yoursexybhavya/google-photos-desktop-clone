use image::imageops::FilterType;
use image::ImageReader;
use std::path::Path;
use std::sync::OnceLock;

static DCT_COS_TABLE: OnceLock<[[f64; 32]; 8]> = OnceLock::new();

fn cos_table() -> &'static [[f64; 32]; 8] {
    DCT_COS_TABLE.get_or_init(|| {
        let mut table = [[0.0f64; 32]; 8];
        let n = 32.0f64;
        for u in 0..8 {
            let cu = if u == 0 {
                (1.0 / n).sqrt()
            } else {
                (2.0 / n).sqrt()
            };
            for x in 0..32 {
                table[u][x] = cu * ((std::f64::consts::PI * (2.0 * (x as f64) + 1.0) * (u as f64)) / (2.0 * n)).cos();
            }
        }
        table
    })
}

/// Computes a 64-bit 8x8 low-frequency DCT perceptual hash from a 32x32 grayscale sample.
pub fn compute_dct_phash64_gray32(pixels: &[u8]) -> i64 {
    if pixels.len() < 32 * 32 {
        return 0;
    }
    let tbl = cos_table();
    let mut intermediate = [0.0f64; 32 * 8];
    for y in 0..32 {
        let row = &pixels[y * 32..(y + 1) * 32];
        for u in 0..8 {
            let mut sum = 0.0f64;
            let basis = &tbl[u];
            for x in 0..32 {
                sum += (row[x] as f64) * basis[x];
            }
            intermediate[y * 8 + u] = sum;
        }
    }

    let mut dct = [0.0f64; 64];
    for v in 0..8 {
        let basis_v = &tbl[v];
        for u in 0..8 {
            let mut sum = 0.0f64;
            for y in 0..32 {
                sum += intermediate[y * 8 + u] * basis_v[y];
            }
            dct[v * 8 + u] = sum;
        }
    }

    let mut ac = [0.0f64; 63];
    ac.copy_from_slice(&dct[1..64]);
    ac.sort_by(|a, b| a.total_cmp(b));
    let median = (ac[30] + ac[31]) * 0.5;

    let mut bits: u64 = 0;
    for (i, &val) in dct.iter().enumerate().skip(1) {
        if val > median {
            bits |= 1u64 << (i as u64);
        }
    }
    bits as i64
}

/// Computes perceptual hash from an already-decoded RGBA buffer of arbitrary dimensions.
pub fn compute_dct_phash64_rgba(rgba: &[u8], width: u32, height: u32) -> i64 {
    if width == 0 || height == 0 || rgba.len() < (width as usize) * (height as usize) * 4 {
        return 0;
    }
    let Some(img) = image::RgbaImage::from_raw(width, height, rgba.to_vec()) else {
        return 0;
    };
    let gray = image::DynamicImage::ImageRgba8(img)
        .resize_exact(32, 32, FilterType::Triangle)
        .to_luma8();
    compute_dct_phash64_gray32(gray.as_raw())
}

/// Computes perceptual hash directly from an image path on disk.
pub fn compute_image_phash64(path: &str) -> Option<i64> {
    let reader = ImageReader::open(Path::new(path)).ok()?.with_guessed_format().ok()?;
    let img = reader.decode().ok()?;
    let gray = img.resize_exact(32, 32, FilterType::Triangle).to_luma8();
    Some(compute_dct_phash64_gray32(gray.as_raw()))
}

fn load_gray_256(path: &str) -> Option<Vec<u8>> {
    let reader = ImageReader::open(Path::new(path)).ok()?.with_guessed_format().ok()?;
    let img = reader.decode().ok()?;
    Some(
        img.resize_exact(256, 256, FilterType::Triangle)
            .to_luma8()
            .into_raw(),
    )
}

/// 256x256 grayscale difference guard: returns true if >0.4% pixels differ by >40 luma levels.
/// Prevents distinct screenshots or textured PNGs from false near-duplicate grouping.
pub fn pixels_differ_files(path_a: &str, path_b: &str) -> bool {
    let Some(a) = load_gray_256(path_a) else {
        return true;
    };
    let Some(b) = load_gray_256(path_b) else {
        return true;
    };
    let total = 256usize * 256usize;
    let mut diff_cnt = 0usize;
    for i in 0..total {
        if (a[i] as i32 - b[i] as i32).abs() > 40 {
            diff_cnt += 1;
        }
    }
    (diff_cnt as f64) / (total as f64) > 0.004
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_luma_gives_matching_phash() {
        let mut a = vec![0u8; 32 * 32];
        for y in 0..32 {
            for x in 0..32 {
                a[y * 32 + x] = ((x * 7 + y * 5) % 256) as u8;
            }
        }
        let h1 = compute_dct_phash64_gray32(&a);
        let h2 = compute_dct_phash64_gray32(&a);
        assert_eq!(h1, h2);
        assert_ne!(h1, 0);
    }

    #[test]
    fn pixels_differ_guard_catches_distinct_images() {
        use std::fs;
        let dir = std::env::temp_dir().join(format!("fotosk_phash_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let a = dir.join("black.png");
        let b = dir.join("white.png");
        image::ImageBuffer::from_pixel(32, 32, image::Rgb([0u8, 0, 0])).save(&a).unwrap();
        image::ImageBuffer::from_pixel(32, 32, image::Rgb([255u8, 255, 255])).save(&b).unwrap();

        assert!(!pixels_differ_files(&a.to_string_lossy(), &a.to_string_lossy()));
        assert!(pixels_differ_files(&a.to_string_lossy(), &b.to_string_lossy()));
        let _ = fs::remove_dir_all(&dir);
    }
}

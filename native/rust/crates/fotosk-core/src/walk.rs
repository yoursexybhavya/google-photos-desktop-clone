use jwalk::WalkDir;
use serde::Serialize;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkedMediaEntry {
    pub full_path: String,
    pub rel_path: String,
    pub filename: String,
    pub ext: String,
    pub media_type: String,
    pub size_bytes: u64,
    pub mtime_ns: i64,
    pub birthtime_ns: i64,
}

const SKIP_DIRS: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    ".trashes",
    ".trash",
    ".trash-1000",
    ".spotlight-v100",
    ".fseventsd",
    ".temporaryitems",
    "_exact duplicates archive",
    ".__exact duplicates archive",
    "found.000",
    "node_modules",
    ".git",
    "__macosx",
    ".fotosk-cache",
    ".fotosk_cache",
    ".thumbnails",
    "@eadir",
    "com.apple.e5rt.e5bundlecache",
    "$sysreset",
    "recovery",
    "msocache",
    "config.msi",
];

const SKIP_FILES: &[&str] = &[
    ".ds_store",
    "thumbs.db",
    "desktop.ini",
    "_iphone_manifest.json",
    "_recovery_manifest.json",
];

fn is_skipped_dir_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SKIP_DIRS.iter().any(|s| *s == lower)
}

/// Returns true if a stored relative path belongs to an internal cache, system/trash
/// directory, AppleDouble sidecar (`._*`), or excluded archive folder.
pub fn is_excluded_rel_path(rel_path: &str) -> bool {
    let parts: Vec<&str> = rel_path
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .collect();
    for (idx, part) in parts.iter().enumerate() {
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("._") || (lower.starts_with('.') && *part != "." && *part != "..") {
            return true;
        }
        if idx + 1 < parts.len() {
            if is_skipped_dir_name(part) {
                return true;
            }
        } else if SKIP_FILES.iter().any(|s| *s == lower) || is_skipped_dir_name(part) {
            return true;
        }
    }
    false
}

pub fn classify_media_type(ext_lower: &str) -> Option<&'static str> {
    match ext_lower {
        ".jpg" | ".jpeg" | ".png" | ".heic" | ".heif" | ".webp" | ".bmp" | ".tif" | ".tiff" => Some("photo"),
        ".gif" => Some("gif"),
        ".dng" | ".cr2" | ".cr3" | ".nef" | ".arw" | ".raf" | ".orf" | ".rw2" => Some("raw"),
        ".mp4" | ".mov" | ".m4v" | ".avi" | ".mkv" | ".webm" | ".3gp" => Some("video"),
        _ => None,
    }
}

pub fn sniff_mime(path: &str, ext_lower: &str) -> &'static str {
    if let Ok(mut f) = File::open(path) {
        let mut b = [0u8; 32];
        if let Ok(n) = f.read(&mut b) {
            let h = &b[..n];
            if h.len() >= 3 && h[0] == 0xFF && h[1] == 0xD8 && h[2] == 0xFF {
                return "image/jpeg";
            }
            if h.len() >= 8 && h[0] == 0x89 && h[1] == 0x50 && h[2] == 0x4E && h[3] == 0x47 {
                return "image/png";
            }
            if h.len() >= 4 && h[0] == 0x47 && h[1] == 0x49 && h[2] == 0x46 && h[3] == 0x38 {
                return "image/gif";
            }
            if h.len() >= 2 && h[0] == 0x42 && h[1] == 0x4D {
                return "image/bmp";
            }
            if h.len() >= 12 && &h[0..4] == b"RIFF" && &h[8..12] == b"WEBP" {
                return "image/webp";
            }
            if h.len() >= 12 && &h[4..8] == b"ftyp" {
                let brand = &h[8..12];
                if matches!(brand, b"heic" | b"heix" | b"mif1" | b"msf1" | b"hevc") {
                    return "image/heic";
                }
            }
        }
    }
    match ext_lower {
        ".jpg" | ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".heic" | ".heif" => "image/heic",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".tif" | ".tiff" => "image/tiff",
        ".dng" => "image/x-adobe-dng",
        ".cr2" | ".cr3" | ".nef" | ".arw" | ".raf" | ".orf" | ".rw2" => "image/x-raw",
        ".mov" => "video/quicktime",
        ".mp4" | ".m4v" => "video/mp4",
        ".mkv" => "video/x-matroska",
        ".webm" => "video/webm",
        ".avi" => "video/x-msvideo",
        ".3gp" => "video/3gpp",
        _ => "application/octet-stream",
    }
}

fn system_time_to_ns(st: std::io::Result<std::time::SystemTime>) -> i64 {
    match st {
        Ok(t) => match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_nanos().min(i64::MAX as u128) as i64,
            Err(_) => 0,
        },
        Err(_) => 0,
    }
}

/// Parallel directory walker powered by `jwalk` (rayon work-stealing across cores).
pub fn walk_watch_root(root_path: &str, volume_mount_path: &str) -> Vec<WalkedMediaEntry> {
    let root = Path::new(root_path);
    let mount = Path::new(volume_mount_path);
    if !root.exists() {
        return Vec::new();
    }

    let mut entries = Vec::with_capacity(4096);
    let walker = WalkDir::new(root)
        .skip_hidden(false)
        .process_read_dir(|_depth, _path, _read_dir_state, children| {
            children.retain(|dir_entry_res| {
                let Ok(entry) = dir_entry_res else {
                    return false;
                };
                let name = entry.file_name.to_string_lossy();
                if name.starts_with("._") || name.starts_with('.') {
                    if name != "." && name != ".." {
                        return false;
                    }
                }
                if entry.file_type.is_dir() && is_skipped_dir_name(&name) {
                    return false;
                }
                true
            });
        });

    for item in walker.into_iter().flatten() {
        if !item.file_type.is_file() {
            continue;
        }
        let path = item.path();
        let Some(fname_os) = path.file_name() else { continue };
        let fname = fname_os.to_string_lossy();
        let fname_lower = fname.to_ascii_lowercase();
        if fname.starts_with("._") || fname.starts_with('.') || SKIP_FILES.iter().any(|s| *s == fname_lower) {
            continue;
        }
        let ext_lower = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        let Some(media_type) = classify_media_type(&ext_lower) else {
            continue;
        };
        let Ok(meta) = item.metadata() else {
            continue;
        };
        let size_bytes = meta.len();
        let rel_path = path
            .strip_prefix(mount)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");

        entries.push(WalkedMediaEntry {
            full_path: path.to_string_lossy().into_owned(),
            rel_path,
            filename: fname.into_owned(),
            ext: ext_lower,
            media_type: media_type.to_owned(),
            size_bytes,
            mtime_ns: system_time_to_ns(meta.modified()),
            birthtime_ns: system_time_to_ns(meta.created()),
        });
    }

    entries
}

#[cfg(test)]
mod tests {
    use super::is_excluded_rel_path;

    #[test]
    fn excludes_archive_trash_cache_and_appledouble_paths() {
        assert!(is_excluded_rel_path("_Exact Duplicates Archive/Photos/100_0987.jpg"));
        assert!(is_excluded_rel_path("Google Photos/$RECYCLE.BIN\\IMG_1.JPG"));
        assert!(is_excluded_rel_path(".Trashes/501/IMG_1.JPG"));
        assert!(is_excluded_rel_path("2024/._IMG_1.JPG"));
        assert!(is_excluded_rel_path("Photos/.fotosk-cache/thumb.jpg"));
        assert!(!is_excluded_rel_path("Google Photos Organized/2026/Dec - 2026/IMG_5183.PNG"));
        assert!(!is_excluded_rel_path("Weddings/Trinkle Bhua/PHOTO/04/DSC_4740.JPG"));
    }
}

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MB: u64 = 1024 * 1024;
const GB: u64 = 1024 * MB;

pub const MAX_E5RT_CACHE_BYTES: u64 = 256 * MB;
pub const MAX_HEAVY_MEDIA_CACHE_BYTES: u64 = 2 * GB;
pub const MAX_MAPTILE_CACHE_BYTES: u64 = 250 * MB;

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachePruneReport {
    pub bytes_freed: u64,
    pub e5rt_bytes_before: u64,
    pub app_cache_bytes_before: u64,
}

fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    let mut sum = 0u64;
    if let Ok(rd) = fs::read_dir(path) {
        for ent in rd.flatten() {
            sum += dir_size_bytes(&ent.path());
        }
    }
    sum
}

fn entry_mtime_ms(path: &Path) -> u128 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        })
}

/// Evicts oldest files/subdirectories inside `root` when total bytes exceed `max_bytes`,
/// stopping once total size drops below `target_bytes`.
pub fn prune_lru_entries(root: &Path, max_bytes: u64, target_bytes: u64, prune_subdirs: bool) -> u64 {
    if !root.exists() {
        return 0;
    }
    let mut entries: Vec<(PathBuf, u64, u128)> = Vec::new();
    let mut total = 0u64;

    if prune_subdirs {
        if let Ok(rd) = fs::read_dir(root) {
            for ent in rd.flatten() {
                let p = ent.path();
                if let Ok(sub_rd) = fs::read_dir(&p) {
                    for sub in sub_rd.flatten() {
                        let sp = sub.path();
                        let sz = dir_size_bytes(&sp);
                        total += sz;
                        entries.push((sp.clone(), sz, entry_mtime_ms(&sp)));
                    }
                } else {
                    let sz = dir_size_bytes(&p);
                    total += sz;
                    entries.push((p.clone(), sz, entry_mtime_ms(&p)));
                }
            }
        }
    } else {
        fn collect_files(dir: &Path, out: &mut Vec<(PathBuf, u64, u128)>, sum: &mut u64) {
            let Ok(rd) = fs::read_dir(dir) else { return };
            for ent in rd.flatten() {
                let p = ent.path();
                if p.is_dir() {
                    collect_files(&p, out, sum);
                } else if p.is_file() {
                    let sz = p.metadata().map(|m| m.len()).unwrap_or(0);
                    *sum += sz;
                    out.push((p.clone(), sz, entry_mtime_ms(&p)));
                }
            }
        }
        collect_files(root, &mut entries, &mut total);
    }

    if total <= max_bytes {
        return 0;
    }

    // Oldest first
    entries.sort_by_key(|e| e.2);
    let mut freed = 0u64;
    for (p, sz, _) in entries {
        if total.saturating_sub(freed) <= target_bytes {
            break;
        }
        let ok = if p.is_dir() {
            fs::remove_dir_all(&p).is_ok()
        } else {
            fs::remove_file(&p).is_ok()
        };
        if ok {
            freed += sz;
        }
    }
    freed
}

pub fn enforce_cache_budgets(app_support_dir: &Path) -> CachePruneReport {
    let mut report = CachePruneReport::default();

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let e5rt = PathBuf::from(&home).join("Library/Caches/gphotos-macos-helper/com.apple.e5rt.e5bundlecache");
            if e5rt.exists() {
                report.e5rt_bytes_before = dir_size_bytes(&e5rt);
                report.bytes_freed += prune_lru_entries(&e5rt, MAX_E5RT_CACHE_BYTES, MAX_E5RT_CACHE_BYTES / 2, true);
            }
            // Clear leftover legacy Electron Chromium HTTP/GPU caches
            for sub in ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache"] {
                let stale = PathBuf::from(&home).join("Library/Application Support/FOTOSK").join(sub);
                if stale.exists() {
                    let sz = dir_size_bytes(&stale);
                    if fs::remove_dir_all(&stale).is_ok() {
                        report.bytes_freed += sz;
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            for sub in ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache"] {
                let stale = PathBuf::from(&local).join("FOTOSK").join(sub);
                if stale.exists() {
                    let sz = dir_size_bytes(&stale);
                    if fs::remove_dir_all(&stale).is_ok() {
                        report.bytes_freed += sz;
                    }
                }
            }
        }
    }

    let cache_root = app_support_dir.join("cache");
    if cache_root.exists() {
        report.app_cache_bytes_before = dir_size_bytes(&cache_root);
        let tiles = cache_root.join("maptiles-v5");
        report.bytes_freed += prune_lru_entries(&tiles, MAX_MAPTILE_CACHE_BYTES, MAX_MAPTILE_CACHE_BYTES * 3 / 4, false);

        for sub in ["preview", "fullview", "transcode"] {
            let d = cache_root.join(sub);
            report.bytes_freed += prune_lru_entries(&d, MAX_HEAVY_MEDIA_CACHE_BYTES / 2, MAX_HEAVY_MEDIA_CACHE_BYTES / 4, false);
        }
    }

    report
}

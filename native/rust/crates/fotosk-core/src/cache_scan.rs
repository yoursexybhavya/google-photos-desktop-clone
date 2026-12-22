use rayon::prelude::*;
use std::path::Path;

/// Parallel multi-core scan of cached thumbnail directories (`cache/grid/<xx>/<id>.jpg`).
/// Returns the stem (`<id>`) for every `.jpg` file already written to local SSD.
pub fn scan_cached_thumb_ids(root_dir: &str) -> Vec<String> {
    let root = Path::new(root_dir);
    if !root.exists() {
        return Vec::new();
    }
    let mut ids = Vec::new();
    for entry in jwalk::WalkDir::new(root)
        .follow_links(false)
        .skip_hidden(true)
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if let Some(stem) = name.strip_suffix(".jpg") {
            if !stem.is_empty() {
                ids.push(stem.to_string());
            }
        }
    }
    ids
}

/// Checks in parallel via Rayon which candidate file paths exist on local SSD.
pub fn filter_existing_files_batch(paths: &[String]) -> Vec<bool> {
    paths.par_iter().map(|p| Path::new(p).is_file()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn scans_sharded_thumbs_and_filters_existing() {
        let dir = std::env::temp_dir().join(format!("fotosk_cache_test_{}", std::process::id()));
        let sub = dir.join("ab");
        let _ = fs::create_dir_all(&sub);
        let f1 = sub.join("abc123.jpg");
        let missing = sub.join("missing.jpg");
        fs::write(&f1, b"jpg").unwrap();

        let ids = scan_cached_thumb_ids(dir.to_str().unwrap());
        assert_eq!(ids, vec!["abc123".to_string()]);

        let flags = filter_existing_files_batch(&[
            f1.to_string_lossy().to_string(),
            missing.to_string_lossy().to_string(),
        ]);
        assert_eq!(flags, vec![true, false]);
        let _ = fs::remove_dir_all(&dir);
    }
}

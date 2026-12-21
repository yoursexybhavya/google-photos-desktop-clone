use rayon::prelude::*;
use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use xxhash_rust::xxh3::Xxh3;

const PARTIAL_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialHashEntry {
    pub path: String,
    pub partial_hash_xxh3: String,
}

/// Computes XXH3-128 hex string matching Cxxhash (`%016llx%016llx`).
pub fn xxh3_128_hex_str(input: &[u8]) -> String {
    let mut h = Xxh3::new();
    h.update(input);
    format!("{:032x}", h.digest128())
}

/// Matches Swift `MetadataExtractor.computePartialHashXxh3` byte-for-byte:
/// - Files <= 192KB: hashes entire file contents + u64 LE size
/// - Larger files: hashes head 64KB + middle 64KB + tail 64KB + u64 LE size
pub fn compute_partial_xxh3(path: &str) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let file_size = meta.len();

    let mut hasher = Xxh3::new();

    if file_size <= (PARTIAL_CHUNK_BYTES * 3) as u64 {
        let mut buf = Vec::with_capacity(file_size as usize);
        file.read_to_end(&mut buf).ok()?;
        hasher.update(&buf);
    } else {
        let mut chunk = vec![0u8; PARTIAL_CHUNK_BYTES];

        let n = file.read(&mut chunk).ok()?;
        if n > 0 {
            hasher.update(&chunk[..n]);
        }

        let mid_offset = (file_size / 2).saturating_sub((PARTIAL_CHUNK_BYTES / 2) as u64);
        if file.seek(SeekFrom::Start(mid_offset)).is_ok() {
            if let Ok(n_mid) = file.read(&mut chunk) {
                if n_mid > 0 {
                    hasher.update(&chunk[..n_mid]);
                }
            }
        }

        let tail_offset = file_size.saturating_sub(PARTIAL_CHUNK_BYTES as u64);
        if file.seek(SeekFrom::Start(tail_offset)).is_ok() {
            if let Ok(n_tail) = file.read(&mut chunk) {
                if n_tail > 0 {
                    hasher.update(&chunk[..n_tail]);
                }
            }
        }
    }

    hasher.update(&file_size.to_le_bytes());
    Some(format!("{:032x}", hasher.digest128()))
}

/// Computes partial XXH3-128 hashes across all CPU cores in parallel.
pub fn compute_partial_xxh3_batch(paths: &[String]) -> Vec<PartialHashEntry> {
    paths
        .par_iter()
        .map(|p| PartialHashEntry {
            path: p.clone(),
            partial_hash_xxh3: compute_partial_xxh3(p).unwrap_or_default(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selfcheck_matches_swift_cxxhash() {
        assert_eq!(xxh3_128_hex_str(b"gphotos"), "05c0c141674ecf5e381268d1fb9099a7");
    }
}

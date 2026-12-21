use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyVerifyResult {
    pub bytes: u64,
    pub sha256: String,
}

/// Streams source -> temp destination while computing SHA-256 in one pass (zero double-read),
/// then re-verifies final size & atomically renames into `dst_path`.
pub fn copy_and_verify_sha256(src_path: &str, dst_path: &str) -> Result<CopyVerifyResult, String> {
    let dst = Path::new(dst_path);
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }

    let tmp_path = format!("{dst_path}.{}.part", std::process::id());
    let src_file = File::open(src_path).map_err(|e| format!("open source failed: {e}"))?;
    let expected_len = src_file
        .metadata()
        .map_err(|e| format!("stat source failed: {e}"))?
        .len();

    let mut reader = BufReader::with_capacity(512 * 1024, src_file);
    let dst_file = File::create(&tmp_path).map_err(|e| format!("create temp failed: {e}"))?;
    let mut writer = BufWriter::with_capacity(512 * 1024, dst_file);
    let mut hasher = Sha256::new();

    let mut buf = vec![0u8; 512 * 1024];
    let mut written: u64 = 0;

    loop {
        let n = reader.read(&mut buf).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("read error: {e}")
        })?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n]).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("write error: {e}")
        })?;
        hasher.update(&buf[..n]);
        written += n as u64;
    }

    writer.flush().map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("flush error: {e}")
    })?;
    drop(writer);

    if written != expected_len {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("size mismatch: expected {expected_len}, wrote {written}"));
    }

    fs::rename(&tmp_path, dst).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("rename failed: {e}")
    })?;

    let digest = hasher.finalize();
    Ok(CopyVerifyResult {
        bytes: written,
        sha256: digest.iter().map(|b| format!("{b:02x}")).collect(),
    })
}

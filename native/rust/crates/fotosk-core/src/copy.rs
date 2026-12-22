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
    pub cloned_apfs: bool,
}

#[cfg(target_os = "macos")]
extern "C" {
    fn clonefile(src: *const std::os::raw::c_char, dst: *const std::os::raw::c_char, flags: u32) -> i32;
}

#[cfg(target_os = "macos")]
fn try_apfs_clone(src_path: &str, tmp_path: &str) -> bool {
    let Ok(c_src) = std::ffi::CString::new(src_path) else {
        return false;
    };
    let Ok(c_dst) = std::ffi::CString::new(tmp_path) else {
        return false;
    };
    unsafe { clonefile(c_src.as_ptr(), c_dst.as_ptr(), 0) == 0 }
}

#[cfg(not(target_os = "macos"))]
fn try_apfs_clone(_src_path: &str, _tmp_path: &str) -> bool {
    false
}

/// Uses zero-byte APFS copy-on-write clone when on the same APFS volume (macOS),
/// falling back to a single-pass verified buffered SHA-256 stream across drives.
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

    if try_apfs_clone(src_path, &tmp_path) {
        if let Err(e) = fs::rename(&tmp_path, dst) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("rename cloned file failed: {e}"));
        }
        return Ok(CopyVerifyResult {
            bytes: expected_len,
            sha256: String::new(),
            cloned_apfs: true,
        });
    }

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
        cloned_apfs: false,
    })
}

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn resolve_tool_binary(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") && !name.to_ascii_lowercase().ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    if let Ok(curr) = std::env::current_exe() {
        if let Some(dir) = curr.parent() {
            for cand in [dir.join(&exe_name), dir.join("bin").join(&exe_name)] {
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    if let Ok(res_dir) = std::env::var("GPHOTOS_RESOURCES_DIR") {
        let cand = Path::new(&res_dir).join("bin").join(&exe_name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    if let Ok(path_env) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for part in path_env.split(sep).filter(|s| !s.is_empty()) {
            let cand = Path::new(part).join(&exe_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn enrich_video_with_ffprobe(meta_val: &mut Value, path: &str) {
    let Some(bin) = resolve_tool_binary("ffprobe") else { return };
    let mut cmd = Command::new(bin);
    cmd.args(["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let Ok(out) = cmd.output() else { return };
    if !out.status.success() {
        return;
    }
    let Ok(probe) = serde_json::from_slice::<Value>(&out.stdout) else { return };
    let Some(obj) = meta_val.as_object_mut() else { return };

    if let Some(streams) = probe.get("streams").and_then(|v| v.as_array()) {
        if let Some(vstream) = streams.iter().find(|s| s.get("codec_type").and_then(|x| x.as_str()) == Some("video")) {
            if obj.get("width").and_then(|v| v.as_i64()).unwrap_or(0) == 0 {
                if let Some(w) = vstream.get("width").and_then(|v| v.as_i64()) {
                    obj.insert("width".to_string(), json!(w));
                }
            }
            if obj.get("height").and_then(|v| v.as_i64()).unwrap_or(0) == 0 {
                if let Some(h) = vstream.get("height").and_then(|v| v.as_i64()) {
                    obj.insert("height".to_string(), json!(h));
                }
            }
        }
    }
    if let Some(fmt) = probe.get("format") {
        if obj.get("durationMs").is_none() || obj.get("durationMs") == Some(&Value::Null) {
            if let Some(dur) = fmt.get("duration").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()) {
                if dur > 0.0 {
                    obj.insert("durationMs".to_string(), json!((dur * 1000.0).round() as i64));
                }
            }
        }
        if let Some(ct) = fmt.get("tags").and_then(|t| t.get("creation_time")).and_then(|v| v.as_str()) {
            obj.insert("rawDates".to_string(), json!({ "quicktimeCreationDate": ct }));
        }
    }
}

fn meta_to_json(m: &fotosk_core::FastMediaMetadata) -> Value {
    let mut v = serde_json::to_value(m).unwrap_or_else(|_| json!({}));
    if m.media_type == "video" && (m.width == 0 || m.duration_ms.is_none()) {
        enrich_video_with_ffprobe(&mut v, &m.path);
    }
    v
}

pub fn extract_metadata(params: &Value) -> Result<Value, String> {
    if let Some(arr) = params.get("paths").and_then(|v| v.as_array()) {
        let paths: Vec<String> = arr.iter().filter_map(|x| x.as_str().map(String::from)).collect();
        let batch = fotosk_core::extract_fast_metadata_batch(&paths);
        return Ok(Value::Array(batch.iter().map(meta_to_json).collect()));
    }
    let path = params
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing path or paths".to_string())?;
    if !Path::new(path).exists() {
        return Err(format!("File not found: {path}"));
    }
    let fm = fotosk_core::extract_fast_metadata(path);
    Ok(meta_to_json(&fm))
}

pub fn generate_thumb(params: &Value) -> Result<Value, String> {
    let src = params.get("sourcePath").and_then(|v| v.as_str()).ok_or("Missing sourcePath")?;
    let out = params.get("outputPath").and_then(|v| v.as_str()).ok_or("Missing outputPath")?;
    let max_edge = params.get("maxEdgePx").and_then(|v| v.as_u64()).unwrap_or(512) as u32;
    let raw_q = params.get("quality").and_then(|v| v.as_f64()).unwrap_or(0.85);
    let q_u8 = if raw_q <= 1.0 { (raw_q * 100.0).round() } else { raw_q }.clamp(10.0, 100.0) as u8;
    let media_type = params.get("mediaType").and_then(|v| v.as_str()).unwrap_or("photo");
    let explicit_orient = params.get("orientation").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let orient = if explicit_orient >= 1 {
        explicit_orient
    } else {
        fotosk_core::extract_fast_metadata(src).exif_orientation.max(1) as u32
    };

    if media_type == "video" {
        let bin = resolve_tool_binary("ffmpeg")
            .ok_or_else(|| "ffmpeg.exe not found for video poster frame".to_string())?;
        if let Some(parent) = Path::new(out).parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let vf = format!("scale={max_edge}:-2");
        let mut cmd = Command::new(bin);
        cmd.args(["-y", "-ss", "0.5", "-i", src, "-frames:v", "1", "-vf", &vf, out]);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let status = cmd.status().map_err(|e| format!("ffmpeg spawn failed: {e}"))?;
        if !status.success() || !Path::new(out).exists() {
            return Err("ffmpeg video poster failed".to_string());
        }
        let (w, h) = image::image_dimensions(out).unwrap_or((max_edge, max_edge));
        let bytes = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
        let phash = fotosk_core::compute_image_phash64(out).unwrap_or(0);
        return Ok(json!({
            "outputPath": out,
            "width": w,
            "height": h,
            "bytesWritten": bytes,
            "phash64": phash.to_string(),
        }));
    }

    let res = fotosk_core::generate_fast_thumbnail(src, out, max_edge, q_u8, orient)?;
    Ok(json!({
        "outputPath": res.output_path,
        "width": res.width,
        "height": res.height,
        "bytesWritten": res.bytes_written,
        "phash64": res.phash64.to_string(),
    }))
}

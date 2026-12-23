mod ai;
mod devices;
mod media;
mod security;
mod volumes;

use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};

pub fn dispatch_request(req: &Value, emit: &Arc<dyn Fn(Value) + Send + Sync>) -> Value {
    let id = req.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    let res: Result<Value, (&'static str, String)> = match method {
        "ping" => Ok(json!({
            "pong": true,
            "xxh3Selfcheck": fotosk_core::xxh3_128_hex_str(b"gphotos")
        })),
        "version" => Ok(json!({
            "name": "fotosk-win-helper",
            "version": env!("CARGO_PKG_VERSION"),
            "platform": if cfg!(target_os = "windows") { "windows" } else { std::env::consts::OS },
            "runtime": "pure-rust"
        })),
        "resolve_volume" => {
            let p = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
            volumes::resolve_volume(p).map_err(|e| ("invalid_params", e))
        }
        "list_volumes" => Ok(volumes::list_volumes()),
        "watch_volumes" => Ok(volumes::start_watching(emit.clone())),
        "watch_devices" => Ok(devices::start_watching(emit.clone())),
        "hash_files" => {
            let paths: Vec<String> = params
                .get("paths")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            Ok(json!(fotosk_core::compute_partial_xxh3_batch(&paths)))
        }
        "extract_metadata" => media::extract_metadata(&params).map_err(|e| ("invalid_params", e)),
        "thumb" => media::generate_thumb(&params).map_err(|e| ("internal_error", e)),
        "detect_faces" => ai::detect_faces(&params).map_err(|e| ("internal_error", e)),
        "ocr" => ai::ocr_image(&params).map_err(|e| ("internal_error", e)),
        "classify" => ai::classify_image(&params).map_err(|e| ("internal_error", e)),
        "embed" => ai::embed_image(&params).map_err(|e| ("internal_error", e)),
        "text_embed" => ai::embed_text(&params).map_err(|e| ("internal_error", e)),
        "pixels_differ" => {
            let a = params.get("pathA").and_then(|v| v.as_str()).unwrap_or("");
            let b = params.get("pathB").and_then(|v| v.as_str()).unwrap_or("");
            Ok(json!({ "differ": fotosk_core::pixels_differ_files(a, b) }))
        }
        "compose_contact_sheet" => {
            let out = params.get("outPath").and_then(|v| v.as_str()).unwrap_or("");
            let tiles: Vec<fotosk_core::ContactSheetTile> = params
                .get("tiles")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            fotosk_core::compose_contact_sheet(&tiles, out)
                .map(|r| serde_json::to_value(r).unwrap_or_else(|_| json!({})))
                .map_err(|e| ("internal_error", e))
        }
        "list_connected_devices" => Ok(devices::list_connected_devices()),
        "scan_device_media" => {
            let did = params.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            devices::scan_device_media(did).map_err(|e| ("device_scan_error", e))
        }
        "download_device_item" => {
            let did = params.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let iid = params.get("itemId").and_then(|v| v.as_str()).unwrap_or("");
            let dst = params.get("destDir").and_then(|v| v.as_str()).unwrap_or("");
            let fname = params.get("destFilename").and_then(|v| v.as_str()).unwrap_or("photo.jpg");
            devices::download_device_item(did, iid, dst, fname).map_err(|e| ("device_download_error", e))
        }
        "biometric_status" => Ok(security::biometric_status()),
        "authenticate_biometrics" => {
            let reason = params
                .get("reason")
                .and_then(|v| v.as_str())
                .unwrap_or("Unlock Hidden & Archive in FOTOSK");
            security::authenticate_biometrics(reason).map_err(|e| ("auth_failed", e))
        }
        other => Err(("method_not_found", format!("Unknown helper method '{other}'"))),
    };

    match res {
        Ok(result) => json!({ "id": id, "result": result }),
        Err((code, message)) => json!({ "id": id, "error": { "code": code, "message": message } }),
    }
}

fn main() {
    let out_lock = Arc::new(Mutex::new(()));
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new({
        let lock = out_lock.clone();
        move |payload: Value| {
            let _g = lock.lock();
            if let Ok(line) = serde_json::to_string(&payload) {
                let mut stdout = io::stdout().lock();
                let _ = writeln!(stdout, "{line}");
                let _ = stdout.flush();
            }
        }
    });

    let stdin = io::stdin();
    let mut active_workers: Vec<std::thread::JoinHandle<()>> = Vec::new();
    for line in stdin.lock().lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
            emit(json!({
                "id": "",
                "error": { "code": "invalid_params", "message": "Malformed JSON-RPC request line" }
            }));
            continue;
        };
        active_workers.retain(|h| !h.is_finished());
        let emit_clone = emit.clone();
        active_workers.push(std::thread::spawn(move || {
            let resp = dispatch_request(&req, &emit_clone);
            emit_clone(resp);
        }));
    }
    for h in active_workers {
        let _ = h.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};
    use std::fs;

    #[test]
    fn win_guid_and_relative_root_normalize_correctly() {
        assert_eq!(
            volumes::normalize_win_guid(r"\\?\Volume{7a3b12c4-1111-2222-3333-444455556666}\"),
            "7A3B12C4-1111-2222-3333-444455556666"
        );
        assert_eq!(
            volumes::compute_relative_root(r"E:\", r"E:\DCIM\100APPLE\IMG_0001.JPG"),
            "DCIM/100APPLE/IMG_0001.JPG"
        );
    }

    #[test]
    fn scrfd_nms_and_arcface_similarity_work() {
        let norm = ai::l2_normalize(&[3.0, 4.0]);
        assert!((norm[0] - 0.6).abs() < 1e-5 && (norm[1] - 0.8).abs() < 1e-5);

        let boxes = vec![
            ai::DetectedBox { x1: 10.0, y1: 10.0, x2: 110.0, y2: 110.0, score: 0.9, kps: [[0.0; 2]; 5] },
            ai::DetectedBox { x1: 12.0, y1: 12.0, x2: 108.0, y2: 108.0, score: 0.7, kps: [[0.0; 2]; 5] },
            ai::DetectedBox { x1: 200.0, y1: 200.0, x2: 300.0, y2: 300.0, score: 0.8, kps: [[0.0; 2]; 5] },
        ];
        assert_eq!(ai::nms_boxes(&boxes, 0.4), vec![0, 2]);

        let ref_pts = [
            [38.2946f32, 51.6963],
            [73.5318, 51.5014],
            [56.0252, 71.7366],
            [41.5493, 92.3655],
            [70.7299, 92.2041],
        ];
        let inv = ai::solve_similarity_to_arcface(&ref_pts).expect("identity transform");
        assert!((inv[0] - 1.0).abs() < 1e-4 && (inv[4] - 1.0).abs() < 1e-4);
        assert!(inv[1].abs() < 1e-4 && inv[2].abs() < 1e-4);
    }

    #[test]
    fn rpc_ping_meta_thumb_and_dcim_device_roundtrip() {
        let dir = std::env::temp_dir().join(format!("fotosk_win_helper_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let dcim = dir.join("DCIM").join("100APPLE");
        fs::create_dir_all(&dcim).unwrap();
        let src_img = dcim.join("IMG_0001.jpg");
        let thumb_out = dir.join("thumb.jpg");

        let img = RgbImage::from_fn(240, 180, |x, y| Rgb([(x % 255) as u8, (y % 255) as u8, 90]));
        img.save(&src_img).unwrap();

        let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(|_| {});
        let ping = dispatch_request(&json!({"id":"1","method":"ping","params":{}}), &emit);
        assert_eq!(ping["result"]["pong"], true);
        assert_eq!(ping["result"]["xxh3Selfcheck"], "05c0c141674ecf5e381268d1fb9099a7");

        let meta = dispatch_request(&json!({"id":"2","method":"extract_metadata","params":{"path": src_img}}), &emit);
        assert_eq!(meta["result"]["width"], 240);
        assert_eq!(meta["result"]["height"], 180);

        let th = dispatch_request(&json!({
            "id":"3","method":"thumb","params":{
                "sourcePath": src_img, "outputPath": thumb_out,
                "maxEdgePx": 128, "quality": 0.85, "mediaType": "photo"
            }
        }), &emit);
        assert!(thumb_out.exists());
        assert!(th["result"]["phash64"].is_string());
        assert!(devices::is_camera_or_phone_root("DCIM"));

        let hashes = dispatch_request(&json!({"id":"4","method":"hash_files","params":{"paths":[src_img]}}), &emit);
        assert_eq!(hashes["result"][0]["path"], src_img.to_string_lossy().as_ref());
        assert!(!hashes["result"][0]["partialHashXxh3"].as_str().unwrap_or("").is_empty());

        let differ_same = dispatch_request(&json!({"id":"5","method":"pixels_differ","params":{"pathA": src_img, "pathB": src_img}}), &emit);
        assert_eq!(differ_same["result"]["differ"], false);

        let sheet_out = dir.join("sheet.jpg");
        let sheet = dispatch_request(&json!({
            "id":"6","method":"compose_contact_sheet","params":{
                "outPath": sheet_out,
                "tiles":[{"index": 1, "path": src_img}]
            }
        }), &emit);
        assert_eq!(sheet["result"]["tileCount"], 1);
        assert!(sheet_out.exists());

        let faces_missing = dispatch_request(&json!({
            "id":"7","method":"detect_faces","params":{
                "sourcePath": src_img,
                "modelPath": dir.join("missing/w600k_r50.onnx"),
                "facesCacheDir": dir.join("faces")
            }
        }), &emit);
        assert!(faces_missing["result"]["error"].as_str().is_some());

        let ocr_res = dispatch_request(&json!({"id":"8","method":"ocr","params":{"sourcePath": src_img}}), &emit);
        assert!(ocr_res["result"]["ocrText"].is_string());

        let _ = fs::remove_dir_all(&dir);
    }
}

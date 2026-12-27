use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Rgb, RgbImage};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use tract_onnx::prelude::*;
use tract_onnx::tract_hir::infer::Factoid;
use uuid::Uuid;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type RunnableModel = Arc<TypedRunnableModel>;

#[derive(Debug, Clone)]
pub struct DetectedBox {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub score: f32,
    pub kps: [[f32; 2]; 5],
}

const ARCFACE_REF_PTS: [[f64; 2]; 5] = [
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
];

const ZERO_SHOT_PROMPTS: &[(&str, &str)] = &[
    ("receipt", "a photo of a paper shopping receipt or payment invoice"),
    ("invoice", "a printed billing invoice or bank statement"),
    ("screenshot", "a smartphone or computer screenshot showing app interface text"),
    ("document", "a scanned paper document or printed page with text"),
    ("handwriting", "handwritten notes on paper or a notebook"),
    ("id_card", "an official identity card, passport, or boarding pass"),
    ("people", "a photo of a person or group of people"),
    ("portrait", "a close-up portrait photo of a face"),
    ("selfie", "a selfie photo taken at arm length"),
    ("dog", "a photo of a dog"),
    ("cat", "a photo of a cat"),
    ("pet", "an animal or household pet"),
    ("landscape", "a scenic outdoor landscape view"),
    ("mountain", "mountains or hills under the sky"),
    ("beach", "an ocean beach and coastline"),
    ("sunset", "a golden sunset or sunrise sky"),
    ("night", "a nighttime city or street scene"),
    ("food", "a plate of food, meal, or dessert"),
    ("birthday_cake", "a birthday cake with candles at a celebration"),
    ("flower", "flowers, plants, or a garden"),
    ("building", "architecture, building, temple, or street view"),
    ("vehicle", "a car, motorcycle, train, or airplane"),
    ("clothing", "people wearing festive outfits or casual clothes"),
];

const SUPPRESS_DOC_LABELS: &[&str] = &[
    "people", "portrait", "selfie", "landscape", "mountain", "beach", "sunset", "flower",
    "dog", "cat", "pet", "food", "birthday_cake", "clothing", "building", "vehicle",
];

static PLAN_CACHE: OnceLock<Mutex<HashMap<String, RunnableModel>>> = OnceLock::new();
static TEXT_MATRIX_CACHE: OnceLock<Mutex<Option<(String, Vec<Vec<f32>>)>>> = OnceLock::new();

pub fn l2_normalize(vec: &[f32]) -> Vec<f32> {
    let norm = vec.iter().map(|&x| (x as f64) * (x as f64)).sum::<f64>().sqrt();
    if norm > 1e-8 {
        vec.iter().map(|&x| ((x as f64) / norm) as f32).collect()
    } else {
        vec.to_vec()
    }
}

pub fn nms_boxes(boxes: &[DetectedBox], iou_thresh: f32) -> Vec<usize> {
    let mut order: Vec<usize> = (0..boxes.len()).collect();
    order.sort_by(|&a, &b| boxes[b].score.total_cmp(&boxes[a].score));
    let mut keep = Vec::new();
    let mut suppressed = vec![false; boxes.len()];

    for &i in &order {
        if suppressed[i] {
            continue;
        }
        keep.push(i);
        let a = &boxes[i];
        let area_a = (a.x2 - a.x1).max(0.0) * (a.y2 - a.y1).max(0.0);
        for &j in &order {
            if suppressed[j] || j == i {
                continue;
            }
            let b = &boxes[j];
            let ix1 = a.x1.max(b.x1);
            let iy1 = a.y1.max(b.y1);
            let ix2 = a.x2.min(b.x2);
            let iy2 = a.y2.min(b.y2);
            let inter = (ix2 - ix1).max(0.0) * (iy2 - iy1).max(0.0);
            let area_b = (b.x2 - b.x1).max(0.0) * (b.y2 - b.y1).max(0.0);
            let iou = inter / (area_a + area_b - inter).max(1e-6);
            if iou > iou_thresh {
                suppressed[j] = true;
            }
        }
    }
    keep
}

/// Solves 2D similarity transform mapping ArcFace 112x112 destination `(dx, dy)`
/// back to source image `(sx, sy)`: `[a, -b, tx, b, a, ty]` (row-major inverse affine).
pub fn solve_similarity_to_arcface(src_pts: &[[f32; 2]; 5]) -> Option<[f64; 6]> {
    let mut sm = [0.0f64; 2];
    let mut dm = [0.0f64; 2];
    for i in 0..5 {
        sm[0] += src_pts[i][0] as f64;
        sm[1] += src_pts[i][1] as f64;
        dm[0] += ARCFACE_REF_PTS[i][0];
        dm[1] += ARCFACE_REF_PTS[i][1];
    }
    sm[0] /= 5.0;
    sm[1] /= 5.0;
    dm[0] /= 5.0;
    dm[1] /= 5.0;

    let mut denom = 0.0f64;
    let mut a_num = 0.0f64;
    let mut b_num = 0.0f64;
    for i in 0..5 {
        let sx = src_pts[i][0] as f64 - sm[0];
        let sy = src_pts[i][1] as f64 - sm[1];
        let dx = ARCFACE_REF_PTS[i][0] - dm[0];
        let dy = ARCFACE_REF_PTS[i][1] - dm[1];
        denom += sx * sx + sy * sy;
        a_num += sx * dx + sy * dy;
        b_num += sx * dy - sy * dx;
    }
    if denom < 1e-6 {
        return None;
    }
    let a = a_num / denom;
    let b = b_num / denom;
    let tx = dm[0] - (a * sm[0] - b * sm[1]);
    let ty = dm[1] - (b * sm[0] + a * sm[1]);

    // Invert forward matrix [[a, -b, tx], [b, a, ty], [0, 0, 1]]
    let det = a * a + b * b;
    if det.abs() < 1e-9 {
        return None;
    }
    let ia = a / det;
    let ib = b / det;
    let itx = (-a * tx - b * ty) / det;
    let ity = (b * tx - a * ty) / det;
    Some([ia, ib, itx, -ib, ia, ity])
}

fn load_upright_rgb(path: &str, max_edge: u32) -> Result<RgbImage, String> {
    let orient = fotosk_core::extract_fast_metadata(path).exif_orientation.max(1) as u32;
    let reader = ImageReader::open(Path::new(path))
        .map_err(|e| format!("open failed: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("format guess failed: {e}"))?;
    let mut img: DynamicImage = reader.decode().map_err(|e| format!("decode failed: {e}"))?;
    img = fotosk_core::apply_exif_orientation(img, orient);
    if img.width().max(img.height()) > max_edge {
        img = img.resize(max_edge, max_edge, FilterType::Triangle);
    }
    Ok(img.to_rgb8())
}

fn sample_bilinear(img: &RgbImage, x: f64, y: f64) -> Rgb<u8> {
    if x < 0.0 || y < 0.0 || x >= (img.width() as f64) || y >= (img.height() as f64) {
        return Rgb([0, 0, 0]);
    }
    let x0 = x.floor() as u32;
    let y0 = y.floor() as u32;
    let x1 = (x0 + 1).min(img.width() - 1);
    let y1 = (y0 + 1).min(img.height() - 1);
    let fx = x - (x0 as f64);
    let fy = y - (y0 as f64);
    let p00 = img.get_pixel(x0, y0).0;
    let p10 = img.get_pixel(x1, y0).0;
    let p01 = img.get_pixel(x0, y1).0;
    let p11 = img.get_pixel(x1, y1).0;
    let mut out = [0u8; 3];
    for c in 0..3 {
        let v0 = (p00[c] as f64) * (1.0 - fx) + (p10[c] as f64) * fx;
        let v1 = (p01[c] as f64) * (1.0 - fx) + (p11[c] as f64) * fx;
        out[c] = (v0 * (1.0 - fy) + v1 * fy).round().clamp(0.0, 255.0) as u8;
    }
    Rgb(out)
}

fn warp_face_112(img: &RgbImage, kps: &[[f32; 2]; 5], box_det: &DetectedBox) -> RgbImage {
    if let Some(m) = solve_similarity_to_arcface(kps) {
        let mut chip = RgbImage::new(112, 112);
        for dy in 0..112u32 {
            for dx in 0..112u32 {
                let fx = dx as f64;
                let fy = dy as f64;
                let sx = m[0] * fx + m[1] * fy + m[2];
                let sy = m[3] * fx + m[4] * fy + m[5];
                chip.put_pixel(dx, dy, sample_bilinear(img, sx, sy));
            }
        }
        chip
    } else {
        let x = box_det.x1.max(0.0).round() as u32;
        let y = box_det.y1.max(0.0).round() as u32;
        let w = ((box_det.x2 - box_det.x1).max(1.0).round() as u32).min(img.width().saturating_sub(x));
        let h = ((box_det.y2 - box_det.y1).max(1.0).round() as u32).min(img.height().saturating_sub(y));
        DynamicImage::ImageRgb8(image::imageops::crop_imm(img, x, y, w.max(1), h.max(1)).to_image())
            .resize_exact(112, 112, FilterType::Triangle)
            .to_rgb8()
    }
}

fn get_onnx_plan(model_path: &str, input_shape: &[usize], int_input: bool) -> Result<RunnableModel, String> {
    let cache = PLAN_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = format!("{model_path}:{input_shape:?}:{int_input}");
    if let Ok(guard) = cache.lock() {
        if let Some(p) = guard.get(&key) {
            return Ok(p.clone());
        }
    }

    let mut inf = tract_onnx::onnx()
        .model_for_path(model_path)
        .map_err(|e| format!("ONNX load {model_path}: {e}"))?;
    if int_input {
        let dt = inf
            .input_fact(0)
            .ok()
            .and_then(|f| f.datum_type.concretize())
            .unwrap_or(DatumType::I32);
        let fact = if dt == DatumType::I64 {
            i64::fact(input_shape)
        } else {
            i32::fact(input_shape)
        };
        inf = inf.with_input_fact(0, fact.into()).map_err(|e| e.to_string())?;
    } else {
        inf = inf
            .with_input_fact(0, f32::fact(input_shape).into())
            .map_err(|e| e.to_string())?;
    }
    let runnable = inf
        .into_optimized()
        .and_then(|m| m.into_runnable())
        .map_err(|e| format!("ONNX optimize {model_path}: {e}"))?;
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, runnable.clone());
    }
    Ok(runnable)
}

fn rgb_to_nchw_f32(img: &RgbImage, w: usize, h: usize, scale: f32, bias: f32) -> Tensor {
    let mut data = vec![0.0f32; 3 * h * w];
    let raw = img.as_raw();
    let plane = h * w;
    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) * 3;
            let p = y * w + x;
            data[p] = (raw[idx] as f32) * scale + bias;
            data[plane + p] = (raw[idx + 1] as f32) * scale + bias;
            data[2 * plane + p] = (raw[idx + 2] as f32) * scale + bias;
        }
    }
    tract_onnx::prelude::Tensor::from_shape(&[1, 3, h, w], &data).unwrap()
}

fn tval_to_f32_vec(tv: &TValue) -> Result<Vec<f32>, String> {
    Ok(tv
        .to_plain_array_view::<f32>()
        .map_err(|e| e.to_string())?
        .iter()
        .copied()
        .collect())
}

fn detect_scrfd(det_path: &Path, img: &RgbImage) -> Result<Vec<DetectedBox>, String> {
    let input_size = 640usize;
    let w = img.width().max(1);
    let h = img.height().max(1);
    let scale = (input_size as f32 / w as f32).min(input_size as f32 / h as f32);
    let nw = ((w as f32 * scale).round() as u32).max(1).min(input_size as u32);
    let nh = ((h as f32 * scale).round() as u32).max(1).min(input_size as u32);

    let resized = DynamicImage::ImageRgb8(img.clone())
        .resize_exact(nw, nh, FilterType::Triangle)
        .to_rgb8();
    let mut canvas = RgbImage::new(input_size as u32, input_size as u32);
    image::imageops::overlay(&mut canvas, &resized, 0, 0);

    let tensor = rgb_to_nchw_f32(&canvas, input_size, input_size, 1.0 / 128.0, -127.5 / 128.0);
    let plan = get_onnx_plan(&det_path.to_string_lossy(), &[1, 3, input_size, input_size], false)?;
    let outputs = plan.run(tvec!(tensor.into())).map_err(|e| format!("SCRFD run: {e}"))?;
    if outputs.len() < 9 {
        return Ok(Vec::new());
    }

    let strides = [8usize, 16, 32];
    let num_anchors = 2usize;
    let mut raw_boxes = Vec::new();
    for (idx, &stride) in strides.iter().enumerate() {
        let scores = tval_to_f32_vec(&outputs[idx])?;
        let bboxes = tval_to_f32_vec(&outputs[idx + 3])?;
        let kpss = tval_to_f32_vec(&outputs[idx + 6])?;

        let gw = input_size / stride;
        let total = scores.len();
        for pos in 0..total {
            let sc = scores[pos];
            if sc < 0.55 {
                continue;
            }
            let cell = pos / num_anchors;
            let gx = (cell % gw) as f32 * stride as f32;
            let gy = (cell / gw) as f32 * stride as f32;
            let b_off = pos * 4;
            let k_off = pos * 10;
            if b_off + 3 >= bboxes.len() || k_off + 9 >= kpss.len() {
                continue;
            }
            let st = stride as f32;
            let x1 = (gx - bboxes[b_off] * st) / scale;
            let y1 = (gy - bboxes[b_off + 1] * st) / scale;
            let x2 = (gx + bboxes[b_off + 2] * st) / scale;
            let y2 = (gy + bboxes[b_off + 3] * st) / scale;
            if (x2 - x1).min(y2 - y1) < 30.0 {
                continue;
            }
            let mut kps = [[0.0f32; 2]; 5];
            for k in 0..5 {
                kps[k][0] = (kpss[k_off + k * 2] * st + gx) / scale;
                kps[k][1] = (kpss[k_off + k * 2 + 1] * st + gy) / scale;
            }
            raw_boxes.push(DetectedBox { x1, y1, x2, y2, score: sc, kps });
        }
    }

    let kept = nms_boxes(&raw_boxes, 0.40);
    Ok(kept.into_iter().map(|i| raw_boxes[i].clone()).collect())
}

fn save_padded_avatar(img: &RgbImage, b: &DetectedBox, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let w = img.width() as f32;
    let h = img.height() as f32;
    let side = ((b.x2 - b.x1).max(b.y2 - b.y1) * 1.55).min(w.min(h)).max(8.0);
    let mut cx = (b.x1 + b.x2) * 0.5;
    let mut cy = (b.y1 + b.y2) * 0.5;
    let half = side * 0.5;
    if w >= side {
        cx = cx.clamp(half, w - half);
    }
    if h >= side {
        cy = cy.clamp(half, h - half);
    }
    let x0 = (cx - half).max(0.0).floor() as u32;
    let y0 = (cy - half).max(0.0).floor() as u32;
    let cw = (side.round() as u32).min(img.width().saturating_sub(x0)).max(1);
    let ch = (side.round() as u32).min(img.height().saturating_sub(y0)).max(1);
    let cropped = image::imageops::crop_imm(img, x0, y0, cw, ch).to_image();
    let avatar = DynamicImage::ImageRgb8(cropped).resize_exact(240, 240, FilterType::Lanczos3).to_rgb8();
    let file = File::create(dest).map_err(|e| e.to_string())?;
    let mut writer = BufWriter::new(file);
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 86);
    enc.encode_image(&avatar).map_err(|e| e.to_string())
}

fn resolve_onnx_file(raw_path: &str, file_stem: &str) -> PathBuf {
    let p = Path::new(raw_path);
    if p.extension().and_then(|e| e.to_str()) == Some("onnx") && p.exists() {
        return p.to_path_buf();
    }
    let alt = p.with_extension("onnx");
    if alt.exists() {
        return alt;
    }
    if let Some(parent) = p.parent() {
        let sib = parent.join(format!("{file_stem}.onnx"));
        if sib.exists() {
            return sib;
        }
    }
    alt
}

pub fn detect_faces(params: &Value) -> Result<Value, String> {
    let src = params.get("sourcePath").and_then(|v| v.as_str()).ok_or("Missing sourcePath")?;
    let model_raw = params.get("modelPath").and_then(|v| v.as_str()).ok_or("Missing modelPath")?;
    let faces_dir = Path::new(params.get("facesCacheDir").and_then(|v| v.as_str()).ok_or("Missing facesCacheDir")?);

    let arc_path = resolve_onnx_file(model_raw, "w600k_r50");
    let det_path = arc_path.parent().unwrap_or_else(|| Path::new(".")).join("det_10g.onnx");
    if !arc_path.is_file() || !det_path.is_file() {
        return Ok(json!({
            "faces": [],
            "pets": [],
            "error": "ONNX face models (det_10g.onnx + w600k_r50.onnx) not downloaded yet — click Download in AI & Offline Models"
        }));
    }

    let img = load_upright_rgb(src, 2048)?;
    let img_w = img.width().max(1) as f32;
    let img_h = img.height().max(1) as f32;
    let detections = detect_scrfd(&det_path, &img)?;
    let arc_plan = get_onnx_plan(&arc_path.to_string_lossy(), &[1, 3, 112, 112], false)?;

    let mut out_faces = Vec::new();
    for det in detections {
        let chip = warp_face_112(&img, &det.kps, &det);
        let tensor = rgb_to_nchw_f32(&chip, 112, 112, 1.0 / 127.5, -1.0);
        let out = arc_plan.run(tvec!(tensor.into())).map_err(|e| format!("ArcFace run: {e}"))?;
        let raw_emb = tval_to_f32_vec(&out[0])?;
        let emb = l2_normalize(&raw_emb);

        let face_id = Uuid::new_v4().to_string().to_ascii_lowercase();
        let shard = &face_id[..2];
        let dest = faces_dir.join(shard).join(format!("{face_id}.jpg"));
        let _ = save_padded_avatar(&img, &det, &dest);

        let bx = (det.x1 / img_w).clamp(0.0, 1.0);
        let by = (det.y1 / img_h).clamp(0.0, 1.0);
        let bw = ((det.x2 - det.x1) / img_w).clamp(1e-4, 1.0 - bx);
        let bh = ((det.y2 - det.y1) / img_h).clamp(1e-4, 1.0 - by);
        out_faces.push(json!({
            "faceId": face_id,
            "bboxNorm": { "x": bx, "y": by, "w": bw, "h": bh },
            "qualityScore": det.score.clamp(0.25, 0.99),
            "embedding": emb,
        }));
    }

    Ok(json!({ "faces": out_faces, "pets": [] }))
}

fn run_text_onnx(model_path: &Path, tok_path: &Path, text: &str) -> Result<Vec<f32>, String> {
    let tok = fotosk_core::ClipTokenizer::from_file(&tok_path.to_string_lossy())?;
    let ids_i32 = tok.encode(text);
    let mpath = model_path.to_string_lossy().to_string();
    let plan = get_onnx_plan(&mpath, &[1, 77], true)?;
    let wants_i64 = plan.model().input_fact(0).ok().map(|f| f.datum_type == DatumType::I64).unwrap_or(false);
    let tensor: Tensor = if wants_i64 {
        let ids_i64: Vec<i64> = ids_i32.into_iter().map(|x| x as i64).collect();
        tract_onnx::prelude::Tensor::from_shape(&[1, 77], &ids_i64).unwrap()
    } else {
        tract_onnx::prelude::Tensor::from_shape(&[1, 77], &ids_i32).unwrap()
    };
    let out = plan.run(tvec!(tensor.into())).map_err(|e| format!("CLIP text run: {e}"))?;
    let raw = tval_to_f32_vec(&out[0])?;
    Ok(l2_normalize(&raw))
}

fn run_vision_onnx(model_path: &Path, img_path: &str) -> Result<Vec<f32>, String> {
    let rgb = load_upright_rgb(img_path, 512)?;
    let resized = DynamicImage::ImageRgb8(rgb).resize_exact(256, 256, FilterType::Triangle).to_rgb8();
    let tensor = rgb_to_nchw_f32(&resized, 256, 256, 1.0 / 255.0, 0.0);
    let plan = get_onnx_plan(&model_path.to_string_lossy(), &[1, 3, 256, 256], false)?;
    let out = plan.run(tvec!(tensor.into())).map_err(|e| format!("CLIP vision run: {e}"))?;
    let raw = tval_to_f32_vec(&out[0])?;
    Ok(l2_normalize(&raw))
}

pub fn embed_image(params: &Value) -> Result<Value, String> {
    let src = params.get("sourcePath").and_then(|v| v.as_str()).ok_or("Missing sourcePath")?;
    let raw = params.get("modelPath").and_then(|v| v.as_str()).ok_or("Missing modelPath")?;
    let mp = resolve_onnx_file(raw, "mobileclip_s2_vision");
    if !mp.is_file() {
        return Err(format!("MobileCLIP vision ONNX not found at {}", mp.display()));
    }
    let emb = run_vision_onnx(&mp, src)?;
    Ok(json!({ "embedding": emb }))
}

pub fn embed_text(params: &Value) -> Result<Value, String> {
    let text = params.get("text").and_then(|v| v.as_str()).ok_or("Missing text")?;
    let raw = params.get("modelPath").and_then(|v| v.as_str()).ok_or("Missing modelPath")?;
    let tok = params.get("tokenizerPath").and_then(|v| v.as_str()).ok_or("Missing tokenizerPath")?;
    let mp = resolve_onnx_file(raw, "mobileclip_s2_text");
    if !mp.is_file() {
        return Err(format!("MobileCLIP text ONNX not found at {}", mp.display()));
    }
    let emb = run_text_onnx(&mp, Path::new(tok), text)?;
    Ok(json!({ "embedding": emb }))
}

pub fn ocr_image(params: &Value) -> Result<Value, String> {
    let src = params.get("sourcePath").and_then(|v| v.as_str()).unwrap_or("");
    if src.is_empty() || !Path::new(src).is_file() {
        return Ok(json!({ "ocrText": "" }));
    }
    if let Some(tess) = crate::media::resolve_tool_binary("tesseract") {
        let mut cmd = Command::new(tess);
        cmd.args([src, "stdout", "--psm", "3"]);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
                return Ok(json!({ "ocrText": text }));
            }
        }
    }
    Ok(json!({ "ocrText": "" }))
}

fn find_models_dir(hint: Option<&str>) -> Option<PathBuf> {
    let mut cands = Vec::new();
    if let Some(h) = hint {
        let p = Path::new(h);
        cands.push(if p.is_dir() { p.to_path_buf() } else { p.parent().unwrap_or(p).to_path_buf() });
    }
    if let Ok(res) = std::env::var("GPHOTOS_RESOURCES_DIR") {
        cands.push(Path::new(&res).join("models"));
    }
    if let Ok(curr) = std::env::current_exe() {
        if let Some(dir) = curr.parent() {
            cands.push(dir.join("models"));
            cands.push(dir.join("../models"));
        }
    }
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        cands.push(Path::new(&local_app).join("FOTOSK").join("models"));
        cands.push(Path::new(&local_app).join("GooglePhotosClone").join("models"));
    }
    cands.into_iter().find(|c| c.join("mobileclip_s2_vision.onnx").is_file())
}

pub fn classify_image(params: &Value) -> Result<Value, String> {
    let src = params.get("sourcePath").and_then(|v| v.as_str()).unwrap_or("");
    let hint = params.get("modelPath").and_then(|v| v.as_str());
    let Some(models_dir) = find_models_dir(hint) else {
        return Ok(json!({ "labels": [], "isDocument": false, "docType": Value::Null }));
    };
    let vis_path = models_dir.join("mobileclip_s2_vision.onnx");
    let txt_path = models_dir.join("mobileclip_s2_text.onnx");
    let tok_path = models_dir.join("tokenizer.json");
    if !(vis_path.is_file() && txt_path.is_file() && tok_path.is_file() && Path::new(src).is_file()) {
        return Ok(json!({ "labels": [], "isDocument": false, "docType": Value::Null }));
    }

    let key = txt_path.to_string_lossy().to_string();
    let cache = TEXT_MATRIX_CACHE.get_or_init(|| Mutex::new(None));
    let prompt_vecs: Vec<Vec<f32>> = {
        let cached = cache.lock().ok().and_then(|g| g.clone());
        match cached {
            Some((k, m)) if k == key => m,
            _ => {
                let mut m = Vec::with_capacity(ZERO_SHOT_PROMPTS.len());
                for (_, prompt) in ZERO_SHOT_PROMPTS {
                    m.push(run_text_onnx(&txt_path, &tok_path, prompt)?);
                }
                if let Ok(mut g) = cache.lock() {
                    *g = Some((key, m.clone()));
                }
                m
            }
        }
    };

    let img_emb = run_vision_onnx(&vis_path, src)?;
    let mut ranked: Vec<(&str, f32)> = ZERO_SHOT_PROMPTS
        .iter()
        .enumerate()
        .map(|(i, (lbl, _))| {
            let dot = fotosk_core::cosine_sim_slice(&img_emb, &prompt_vecs[i]);
            let conf = ((dot - 0.16) * 4.5).clamp(0.0, 1.0);
            (*lbl, conf)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));

    let score = |k: &str| ranked.iter().find(|(l, _)| *l == k).map(|(_, s)| *s).unwrap_or(0.0);
    let has_suppress = SUPPRESS_DOC_LABELS.iter().any(|k| score(k) >= 0.25);
    let receipt_s = score("receipt").max(score("invoice"));
    let screenshot_s = score("screenshot");
    let doc_s = score("document").max(score("handwriting")).max(score("id_card"));

    let mut is_document = false;
    let mut doc_type: Option<&str> = None;
    if screenshot_s >= 0.34 && screenshot_s >= doc_s {
        doc_type = Some("screenshot");
    } else if receipt_s >= 0.32 && (!has_suppress || receipt_s >= 0.45) {
        is_document = true;
        doc_type = Some("receipt");
    } else if doc_s >= 0.32 && !has_suppress {
        is_document = true;
        doc_type = Some("document");
    }

    let labels: Vec<Value> = ranked
        .into_iter()
        .filter(|(_, c)| *c >= 0.18)
        .take(12)
        .map(|(l, c)| json!({ "label": l, "confidence": c }))
        .collect();
    Ok(json!({ "labels": labels, "isDocument": is_document, "docType": doc_type }))
}

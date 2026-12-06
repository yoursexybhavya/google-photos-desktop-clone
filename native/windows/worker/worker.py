from __future__ import annotations

import json
import math
import os
import platform
import re
import struct
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
import pillow_heif
import xxhash
from PIL import ExifTags, Image, ImageDraw, ImageFont, ImageOps

pillow_heif.register_heif_opener()

PARTIAL_CHUNK_BYTES = 64 * 1024
RAW_EXTS = {".dng", ".cr2", ".nef", ".arw", ".raf", ".orf", ".rw2"}
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp"}
EXIF_TAG_NAMES = {v: k for k, v in ExifTags.TAGS.items()}
GPS_TAG_NAMES = {v: k for k, v in ExifTags.GPSTAGS.items()}

_MODEL_CACHE: dict[str, ort.InferenceSession] = {}
_TOKENIZER_CACHE: dict[str, ClipTokenizer] = {}


def write_json(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def compute_partial_hash_xxh3(file_path: str) -> str | None:
    try:
        size = os.path.getsize(file_path)
        h = xxhash.xxh3_128()
        with open(file_path, "rb") as f:
            if size <= PARTIAL_CHUNK_BYTES * 3:
                h.update(f.read())
            else:
                h.update(f.read(PARTIAL_CHUNK_BYTES))
                f.seek((size // 2) - (PARTIAL_CHUNK_BYTES // 2))
                h.update(f.read(PARTIAL_CHUNK_BYTES))
                f.seek(size - PARTIAL_CHUNK_BYTES)
                h.update(f.read(PARTIAL_CHUNK_BYTES))
        h.update(struct.pack("<Q", size))
        return h.hexdigest()
    except OSError:
        return None


def sniff_mime(file_path: str, ext: str) -> str:
    try:
        with open(file_path, "rb") as f:
            b = f.read(32)
    except OSError:
        b = b""
    if b.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if b.startswith(b"\x89PNG"):
        return "image/png"
    if b.startswith(b"GIF8"):
        return "image/gif"
    if b.startswith(b"BM"):
        return "image/bmp"
    if len(b) >= 12 and b[:4] == b"RIFF":
        if b[8:12] == b"WEBP":
            return "image/webp"
        if b[8:12] == b"AVI ":
            return "video/x-msvideo"
    if len(b) >= 4 and (b[:4] == b"II*\x00" or b[:4] == b"MM\x00*"):
        if ext in RAW_EXTS:
            return "image/x-adobe-dng" if ext == ".dng" else "image/x-raw"
        return "image/tiff"
    if len(b) >= 4 and b[:4] == b"\x1a\x45\xdf\xa3":
        return "video/webm" if ext == ".webm" else "video/x-matroska"
    if len(b) >= 12 and b[4:8] == b"ftyp":
        brand = b[8:12].decode("ascii", errors="ignore").lower()
        if brand in {"heic", "heix", "hevc", "hevx", "mif1", "msf1"}:
            return "image/heic"
        if brand == "qt  ":
            return "video/quicktime"
        if brand in {"3gp4", "3gp5", "3gp6", "3g2a"}:
            return "video/3gpp"
        return "video/mp4"
    return {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".heic": "image/heic",
        ".heif": "image/heif",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".dng": "image/x-adobe-dng",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".3gp": "video/3gpp",
    }.get(ext, "application/octet-stream")


def compute_phash64(img: Image.Image) -> int:
    # 32x32 grayscale separable DCT -> top-left 8x8 AC energy median threshold (matches ThumbGenerator.swift)
    gray = img.convert("L").resize((32, 32), Image.Resampling.BILINEAR)
    arr = np.asarray(gray, dtype=np.float64)
    n = 32
    idx = np.arange(n, dtype=np.float64)
    cos_table = np.cos((np.pi / n) * (idx[:, None] + 0.5) * np.arange(8)[None, :])
    dct_8x8 = cos_table.T @ arr @ cos_table
    vals = [dct_8x8[u, v] for u in range(8) for v in range(8)]
    ac = sorted(vals[1:])
    median = ac[len(ac) // 2]
    bits = 0
    for i, val in enumerate(vals):
        if val > median:
            bits |= 1 << (63 - i)
    if bits >= (1 << 63):
        bits -= 1 << 64
    return int(bits)


def _gps_to_deg(vals: Any, ref: Any) -> float | None:
    try:
        d, m, s = [float(x) for x in vals]
        deg = d + (m / 60.0) + (s / 3600.0)
        if str(ref).upper() in {"S", "W"}:
            deg = -deg
        return deg if math.isfinite(deg) else None
    except Exception:
        return None


def _parse_exif_dt(raw: str) -> int | None:
    from datetime import datetime, timezone

    for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            dt = datetime.strptime(raw.strip()[:19], fmt).replace(tzinfo=timezone.utc)
            return int(dt.timestamp() * 1000)
        except ValueError:
            continue
    return None


def extract_one(file_path: str) -> dict[str, Any]:
    p = Path(file_path)
    ext = p.suffix.lower()
    mime = sniff_mime(file_path, ext)
    media_type = "gif" if ext == ".gif" else ("raw" if ext in RAW_EXTS else ("video" if ext in VIDEO_EXTS or mime.startswith("video/") else "photo"))
    partial = compute_partial_hash_xxh3(file_path)
    width = 1
    height = 1
    orientation = 1
    duration_ms = None
    capture_ts = None
    date_source = "exif"
    gps_lat = None
    gps_lon = None
    geo_source = None
    make = None
    model = None
    phash64 = None

    if media_type != "video":
        try:
            with Image.open(file_path) as im:
                width, height = im.size
                exif = im.getexif()
                if exif:
                    orientation = int(exif.get(EXIF_TAG_NAMES.get("Orientation", 274), 1) or 1)
                    make_raw = exif.get(EXIF_TAG_NAMES.get("Make", 271))
                    model_raw = exif.get(EXIF_TAG_NAMES.get("Model", 272))
                    make = str(make_raw).strip() if make_raw else None
                    model = str(model_raw).strip() if model_raw else None
                    dt_raw = exif.get(EXIF_TAG_NAMES.get("DateTimeOriginal", 36867)) or exif.get(EXIF_TAG_NAMES.get("DateTime", 306))
                    if isinstance(dt_raw, str):
                        capture_ts = _parse_exif_dt(dt_raw)
                    gps_ifd = exif.get_ifd(0x8825) if hasattr(exif, "get_ifd") else None
                    if gps_ifd:
                        lat = _gps_to_deg(gps_ifd.get(2), gps_ifd.get(1))
                        lon = _gps_to_deg(gps_ifd.get(4), gps_ifd.get(3))
                        if lat is not None and lon is not None:
                            gps_lat, gps_lon, geo_source = lat, lon, "exif"
                phash64 = compute_phash64(ImageOps.exif_transpose(im))
        except Exception:
            pass
    else:
        try:
            proc = subprocess.run(
                ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", file_path],
                capture_output=True,
                text=True,
                timeout=8,
            )
            if proc.returncode == 0:
                info = json.loads(proc.stdout or "{}")
                for st in info.get("streams", []):
                    if st.get("codec_type") == "video":
                        width = int(st.get("width") or 1)
                        height = int(st.get("height") or 1)
                        break
                dur = (info.get("format") or {}).get("duration")
                if dur:
                    duration_ms = int(float(dur) * 1000)
        except Exception:
            pass

    if orientation in {5, 6, 7, 8}:
        width, height = height, width
    aspect = float(width) / float(max(1, height))
    if capture_ts is None:
        date_source = "fs_fallback"

    return {
        "path": file_path,
        "partialHashXxh3": partial,
        "phash64": phash64,
        "sniffedMime": mime,
        "mediaType": media_type,
        "width": max(1, width),
        "height": max(1, height),
        "aspectRatio": aspect,
        "exifOrientation": orientation,
        "durationMs": duration_ms,
        "captureTsUtc": capture_ts,
        "tzOffsetSec": None,
        "dateSource": date_source,
        "gpsLat": gps_lat,
        "gpsLon": gps_lon,
        "gpsAltM": None,
        "geoSource": geo_source,
        "cameraMake": make,
        "cameraModel": model,
        "exifJson": None,
        "contentIdentifier": None,
    }


def make_thumb(params: dict[str, Any]) -> dict[str, Any]:
    src = params["sourcePath"]
    out = params["outputPath"]
    max_edge = int(params.get("maxEdgePx", 512))
    quality = int(round(float(params.get("quality", 0.85)) * 100))
    media_type = params.get("mediaType", "photo")
    Path(out).parent.mkdir(parents=True, exist_ok=True)

    if media_type == "video":
        subprocess.run(
            ["ffmpeg", "-y", "-ss", "0.5", "-i", src, "-frames:v", "1", "-vf", f"scale={max_edge}:-2", out],
            capture_output=True,
            check=True,
            timeout=20,
        )
        with Image.open(out) as im:
            w, h = im.size
            return {"outputPath": out, "width": w, "height": h, "bytesWritten": os.path.getsize(out), "phash64": str(compute_phash64(im))}

    with Image.open(src) as im:
        up = ImageOps.exif_transpose(im).convert("RGB")
        up.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        up.save(out, format="JPEG", quality=quality, optimize=True)
        w, h = up.size
        return {"outputPath": out, "width": w, "height": h, "bytesWritten": os.path.getsize(out), "phash64": str(compute_phash64(up))}


def get_ort_session(model_path: str) -> ort.InferenceSession:
    if model_path not in _MODEL_CACHE:
        avail = set(ort.get_available_providers())
        preferred = [p for p in ("DmlExecutionProvider", "CUDAExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider") if p in avail]
        _MODEL_CACHE[model_path] = ort.InferenceSession(model_path, providers=preferred or ["CPUExecutionProvider"])
    return _MODEL_CACHE[model_path]


def l2_norm(vec: np.ndarray) -> list[float]:
    flat = vec.astype(np.float32).reshape(-1)
    n = float(np.linalg.norm(flat))
    if n > 1e-8:
        flat = flat / n
    return [float(x) for x in flat.tolist()]


def detect_faces_onnx(params: dict[str, Any]) -> dict[str, Any]:
    src = params["sourcePath"]
    model_path = params["modelPath"]
    faces_dir = Path(params["facesCacheDir"])
    faces_dir.mkdir(parents=True, exist_ok=True)
    if not model_path.endswith(".onnx") or not os.path.exists(model_path):
        onnx_alt = str(Path(model_path).with_suffix(".onnx"))
        if os.path.exists(onnx_alt):
            model_path = onnx_alt
        else:
            return {"faces": [], "pets": []}

    sess = get_ort_session(model_path)
    inp_name = sess.get_inputs()[0].name
    with Image.open(src) as im:
        up = ImageOps.exif_transpose(im).convert("RGB")
        crop = up.resize((112, 112), Image.Resampling.BILINEAR)
        arr = (np.asarray(crop, dtype=np.float32) / 127.5) - 1.0
        nchw = np.transpose(arr, (2, 0, 1))[None, ...]
        out = sess.run(None, {inp_name: nchw})[0]
        emb = l2_norm(out)
        face_id = str(uuid.uuid4())
        shard_dir = faces_dir / face_id[:2].lower()
        shard_dir.mkdir(parents=True, exist_ok=True)
        crop.resize((160, 160), Image.Resampling.LANCZOS).save(shard_dir / f"{face_id}.jpg", format="JPEG", quality=85)
        return {
            "faces": [
                {
                    "faceId": face_id,
                    "bboxNorm": {"x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6},
                    "qualityScore": 0.85,
                    "embedding": emb,
                }
            ],
            "pets": [],
        }


class ClipTokenizer:
    def __init__(self, tok_path: str) -> None:
        raw = json.loads(Path(tok_path).read_text(encoding="utf-8"))
        self.sot = int(raw["sotTokenId"])
        self.eot = int(raw["eotTokenId"])
        self.ctx_len = int(raw.get("contextLength", 77))
        self.byte_enc = {int(k): v for k, v in raw["byteEncoder"].items()}
        self.encoder: dict[str, int] = raw["encoder"]
        self.ranks = {(a, b): idx for idx, (a, b) in enumerate(raw["merges"])}
        self.pat = re.compile(r"'s|'t|'re|'ve|'m|'ll|'d|[A-Za-z]+|[0-9]|[^\sA-Za-z0-9]+", re.IGNORECASE)

    def _bpe(self, token: str) -> list[str]:
        if not token:
            return []
        word = list(token)
        word[-1] = word[-1] + "</w>"
        while len(word) > 1:
            pairs = [(word[i], word[i + 1]) for i in range(len(word) - 1)]
            best = min(pairs, key=lambda p: self.ranks.get(p, 10**9))
            if best not in self.ranks:
                break
            merged: list[str] = []
            i = 0
            while i < len(word):
                if i < len(word) - 1 and (word[i], word[i + 1]) == best:
                    merged.append(word[i] + word[i + 1])
                    i += 2
                else:
                    merged.append(word[i])
                    i += 1
            word = merged
        return word

    def encode(self, text: str) -> list[int]:
        clean = re.sub(r"\s+", " ", text.strip()).lower()
        tokens = [self.sot]
        for match in self.pat.findall(clean):
            mapped = "".join(self.byte_enc[b] for b in match.encode("utf-8"))
            for piece in self._bpe(mapped):
                if piece in self.encoder:
                    tokens.append(int(self.encoder[piece]))
        tokens = tokens[: self.ctx_len - 1] + [self.eot]
        tokens += [0] * max(0, self.ctx_len - len(tokens))
        return tokens[: self.ctx_len]


def embed_image_onnx(params: dict[str, Any]) -> dict[str, Any]:
    sess = get_ort_session(params["modelPath"])
    inp_name = sess.get_inputs()[0].name
    with Image.open(params["sourcePath"]) as im:
        up = ImageOps.exif_transpose(im).convert("RGB").resize((256, 256), Image.Resampling.BICUBIC)
        arr = np.asarray(up, dtype=np.float32) / 255.0
        nchw = np.transpose(arr, (2, 0, 1))[None, ...]
        out = sess.run(None, {inp_name: nchw})[0]
        return {"embedding": l2_norm(out)}


def embed_text_onnx(params: dict[str, Any]) -> dict[str, Any]:
    tok_path = params["tokenizerPath"]
    if tok_path not in _TOKENIZER_CACHE:
        _TOKENIZER_CACHE[tok_path] = ClipTokenizer(tok_path)
    tok = _TOKENIZER_CACHE[tok_path]
    sess = get_ort_session(params["modelPath"])
    inp = sess.get_inputs()[0]
    ids = np.array([tok.encode(params["text"])], dtype=np.int32)
    if "int64" in inp.type:
        ids = ids.astype(np.int64)
    out = sess.run(None, {inp.name: ids})[0]
    return {"embedding": l2_norm(out)}


def pixels_differ(path_a: str, path_b: str) -> bool:
    try:
        with Image.open(path_a) as ia, Image.open(path_b) as ib:
            a = np.asarray(ImageOps.exif_transpose(ia).convert("L").resize((256, 256), Image.Resampling.BILINEAR), dtype=np.int16)
            b = np.asarray(ImageOps.exif_transpose(ib).convert("L").resize((256, 256), Image.Resampling.BILINEAR), dtype=np.int16)
        return float(np.mean(np.abs(a - b) > 40)) > 0.004
    except Exception:
        return True


def compose_contact_sheet(tiles: list[dict[str, Any]], out_path: str) -> dict[str, Any]:
    cols, rows, cell = 6, 5, 230
    w, h = cols * cell, rows * cell
    sheet = Image.new("RGB", (w, h), (23, 25, 31))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    rendered = 0
    for slot, t in enumerate(tiles[: cols * rows]):
        col, row = slot % cols, slot // cols
        cx, cy = col * cell, row * cell
        pad = 6
        inner = cell - pad * 2
        try:
            with Image.open(t["path"]) as im:
                up = ImageOps.exif_transpose(im).convert("RGB")
                up.thumbnail((inner, inner), Image.Resampling.LANCZOS)
                dx = cx + pad + (inner - up.width) // 2
                dy = cy + pad + (inner - up.height) // 2
                sheet.paste(up, (dx, dy))
                rendered += 1
        except Exception:
            draw.rectangle([cx + pad, cy + pad, cx + cell - pad, cy + cell - pad], fill=(56, 61, 71))
        draw.rectangle([cx + 8, cy + 8, cx + 40, cy + 28], fill=(0, 0, 0))
        draw.text((cx + 13, cy + 12), str(t["index"]), fill=(255, 255, 255), font=font)
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="JPEG", quality=85)
    return {"outPath": out_path, "width": w, "height": h, "tileCount": rendered}


def dispatch(line: str) -> None:
    req = json.loads(line)
    req_id = req.get("id", "")
    method = req.get("method", "")
    params = req.get("params") or {}
    try:
        if method == "ping":
            res = {"pong": True, "xxh3Selfcheck": xxhash.xxh3_128_hexdigest(b"gphotos")}
        elif method == "version":
            res = {
                "name": "gphotos-windows-worker",
                "version": "0.9.0",
                "platform": sys.platform,
                "python": platform.python_version(),
                "providers": ort.get_available_providers(),
                "phase": 9,
            }
        elif method == "resolve_volume":
            target = os.path.abspath(params["path"])
            root = Path(target).anchor or "/"
            res = {
                "volumeId": root,
                "displayName": root,
                "fsType": "ntfs" if sys.platform == "win32" else "apfs",
                "isExternal": False,
                "isReadOnly": False,
                "lastMountPath": root,
                "totalBytes": None,
            }
        elif method == "list_volumes":
            res = []
        elif method == "watch_volumes":
            res = {"watching": True}
        elif method == "hash_files":
            res = [{"path": p, "partialHashXxh3": compute_partial_hash_xxh3(p)} for p in params["paths"]]
        elif method == "extract_metadata":
            res = [extract_one(p) for p in params["paths"]]
        elif method == "thumb":
            res = make_thumb(params)
        elif method == "detect_faces":
            res = detect_faces_onnx(params)
        elif method == "ocr":
            res = {"ocrText": ""}
        elif method == "classify":
            res = {"labels": [], "isDocument": False, "docType": None}
        elif method == "embed":
            res = embed_image_onnx(params)
        elif method == "text_embed":
            res = embed_text_onnx(params)
        elif method == "pixels_differ":
            res = {"differ": pixels_differ(params["pathA"], params["pathB"])}
        elif method == "compose_contact_sheet":
            res = compose_contact_sheet(params["tiles"], params["outPath"])
        else:
            write_json({"id": req_id, "error": {"code": "method_not_found", "message": f"Unknown method {method}"}})
            return
        write_json({"id": req_id, "result": res})
    except Exception as exc:
        write_json({"id": req_id, "error": {"code": "internal_error", "message": str(exc)}})


def main() -> None:
    for line in sys.stdin:
        if line.strip():
            dispatch(line)


if __name__ == "__main__":
    main()

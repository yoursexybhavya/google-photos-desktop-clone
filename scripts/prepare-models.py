#!/usr/bin/env -S uv run
# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "coremltools>=8.0; sys_platform == 'darwin'",
#   "onnx>=1.16,<1.18",
#   "onnxscript>=0.1,<0.3; sys_platform == 'win32'",
#   "onnx2torch>=1.5; sys_platform == 'darwin'",
#   "open_clip_torch>=2.29",
#   "torch>=2.4,<2.7",
#   "numpy>=1.26,<2.3",
# ]
# ///
"""
Offline ML Model Provisioning & CoreML/ONNX Export Script (Phases 6, 7A & Windows Parity):
- --target arcface:
    * Downloads InsightFace buffalo_l w600k_r50.onnx (ArcFace R50, 1x3x112x112 [-1,1] -> 512-d)
    * Downloads InsightFace buffalo_l det_10g.onnx (SCRFD 10G face+5-landmark detector for Windows/ONNX)
    * On CoreML/macOS builds, compiles w600k_r50.mlmodelc
- --target mobileclip-s2:
    * Exports MobileCLIP-S2 vision (1x3x256x256 [0,1] -> 512-d) & text (1x77 int32 -> 512-d) + tokenizer.json
    * Supports --format coreml | onnx | all (default: coreml on macOS, onnx on Windows/Linux)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import urllib.request
from pathlib import Path

import numpy as np
import torch

ARCFACE_URL = "https://huggingface.co/lithiumice/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx"
SCRFD_DET_URL = "https://huggingface.co/lithiumice/insightface/resolve/main/models/buffalo_l/det_10g.onnx"


def sha256_path(path: Path) -> str:
    h = hashlib.sha256()
    if path.is_dir():
        for p in sorted(path.rglob("*")):
            if p.is_file():
                h.update(str(p.relative_to(path)).encode("utf-8"))
                with p.open("rb") as f:
                    while chunk := f.read(1024 * 1024):
                        h.update(chunk)
    else:
        with path.open("rb") as f:
            while chunk := f.read(1024 * 1024):
                h.update(chunk)
    return h.hexdigest()


def download_if_missing(url: str, dst: Path) -> Path:
    if dst.exists() and dst.stat().st_size > 0:
        return dst
    dst.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "FOTOSKModelPrep/1.0"})
    tmp = dst.with_suffix(".tmp")
    with urllib.request.urlopen(req, timeout=240) as resp, tmp.open("wb") as out:
        while chunk := resp.read(1024 * 1024):
            out.write(chunk)
    tmp.replace(dst)
    return dst


def prepare_arcface(models_dir: Path, fmt: str) -> dict[str, object]:
    onnx_path = download_if_missing(ARCFACE_URL, models_dir / "w600k_r50.onnx")
    det_path = download_if_missing(SCRFD_DET_URL, models_dir / "det_10g.onnx")

    entry: dict[str, object] = {
        "onnx": {"file": "w600k_r50.onnx", "sha256": sha256_path(onnx_path)},
        "detectorOnnx": {"file": "det_10g.onnx", "sha256": sha256_path(det_path)},
    }

    if fmt in ("coreml", "all") and sys.platform == "darwin":
        import coremltools as ct
        import onnx
        from onnx2torch import convert as onnx_to_torch

        mlpkg_path = models_dir / "w600k_r50.mlpackage"
        mlmodelc_path = models_dir / "w600k_r50.mlmodelc"
        if not mlmodelc_path.exists():
            onnx_model = onnx.load(str(onnx_path))
            torch_model = onnx_to_torch(onnx_model).eval()
            example_input = torch.zeros((1, 3, 112, 112), dtype=torch.float32)
            with torch.no_grad():
                traced = torch.jit.trace(torch_model, example_input)
                out = traced(example_input).numpy()
            assert out.shape == (1, 512), f"Unexpected ArcFace output shape: {out.shape}"

            mlmodel = ct.convert(
                traced,
                inputs=[ct.TensorType(name="input_1", shape=(1, 3, 112, 112), dtype=np.float32)],
                outputs=[ct.TensorType(name="embedding", dtype=np.float32)],
                convert_to="mlprogram",
                compute_precision=ct.precision.FLOAT32,
            )
            mlmodel.save(str(mlpkg_path))
            subprocess.run(
                ["xcrun", "coremlcompiler", "compile", str(mlpkg_path), str(models_dir)],
                check=True,
            )
        assert mlmodelc_path.exists(), f"Failed to compile {mlmodelc_path}"
        entry["coreml"] = {
            "file": "w600k_r50.mlmodelc",
            "sha256": sha256_path(mlmodelc_path),
            "inputShape": [1, 3, 112, 112],
            "normalization": "rgb_minus1_plus1",
            "embeddingDim": 512,
        }

    return entry


def prepare_mobileclip_s2(models_dir: Path, fmt: str) -> dict[str, object]:
    import open_clip

    vis_pkg = models_dir / "mobileclip_s2_vision.mlpackage"
    vis_mlmodelc = models_dir / "mobileclip_s2_vision.mlmodelc"
    txt_pkg = models_dir / "mobileclip_s2_text.mlpackage"
    txt_mlmodelc = models_dir / "mobileclip_s2_text.mlmodelc"
    vis_onnx = models_dir / "mobileclip_s2_vision.onnx"
    txt_onnx = models_dir / "mobileclip_s2_text.onnx"
    tok_path = models_dir / "tokenizer.json"

    need_coreml = fmt in ("coreml", "all") and sys.platform == "darwin" and not (vis_mlmodelc.exists() and txt_mlmodelc.exists())
    need_onnx = fmt in ("onnx", "all") and not (vis_onnx.exists() and txt_onnx.exists())
    need_tok = not tok_path.exists()

    if need_coreml or need_onnx or need_tok:
        model, _, _ = open_clip.create_model_and_transforms("MobileCLIP-S2", pretrained="datacompdr")
        model.eval()

        class VisionWrapper(torch.nn.Module):
            def __init__(self, m: torch.nn.Module) -> None:
                super().__init__()
                self.m = m

            def forward(self, x: torch.Tensor) -> torch.Tensor:
                return self.m.encode_image(x, normalize=True)

        class TextWrapper(torch.nn.Module):
            def __init__(self, m: torch.nn.Module) -> None:
                super().__init__()
                self.m = m

            def forward(self, tokens: torch.Tensor) -> torch.Tensor:
                return self.m.encode_text(tokens, normalize=True)

        vis_wrapper = VisionWrapper(model).eval()
        ex_img = torch.zeros((1, 3, 256, 256), dtype=torch.float32)
        with torch.no_grad():
            vis_out = vis_wrapper(ex_img).numpy()
        assert vis_out.shape == (1, 512), f"Unexpected MobileCLIP-S2 vision output shape: {vis_out.shape}"

        txt_wrapper = TextWrapper(model).eval()
        ex_tok = torch.zeros((1, 77), dtype=torch.int32)
        ex_tok[0, 0] = 49406
        ex_tok[0, 1] = 49407
        with torch.no_grad():
            txt_out = txt_wrapper(ex_tok).numpy()
        assert txt_out.shape == (1, 512), f"Unexpected MobileCLIP-S2 text output shape: {txt_out.shape}"

        if need_onnx:
            torch.onnx.export(
                vis_wrapper,
                (ex_img,),
                str(vis_onnx),
                input_names=["image"],
                output_names=["embedding"],
                opset_version=17,
                do_constant_folding=True,
                dynamo=False,
            )
            torch.onnx.export(
                txt_wrapper,
                (ex_tok,),
                str(txt_onnx),
                input_names=["tokens"],
                output_names=["embedding"],
                opset_version=17,
                do_constant_folding=True,
                dynamo=False,
            )

        if need_coreml:
            import coremltools as ct

            if hasattr(torch.backends, "mha"):
                torch.backends.mha.set_fastpath_enabled(False)
            with torch.no_grad():
                vis_traced = torch.jit.trace(vis_wrapper, ex_img)
            vis_ct = ct.convert(
                vis_traced,
                inputs=[ct.TensorType(name="image", shape=(1, 3, 256, 256), dtype=np.float32)],
                convert_to="mlprogram",
                compute_precision=ct.precision.FLOAT32,
            )
            vis_ct.save(str(vis_pkg))
            subprocess.run(["xcrun", "coremlcompiler", "compile", str(vis_pkg), str(models_dir)], check=True)

            with torch.no_grad():
                txt_traced = torch.jit.trace(txt_wrapper, ex_tok)
            txt_ct = ct.convert(
                txt_traced,
                inputs=[ct.TensorType(name="tokens", shape=(1, 77), dtype=np.int32)],
                convert_to="mlprogram",
                compute_precision=ct.precision.FLOAT32,
            )
            txt_ct.save(str(txt_pkg))
            subprocess.run(["xcrun", "coremlcompiler", "compile", str(txt_pkg), str(models_dir)], check=True)

        if need_tok:
            tok = open_clip.get_tokenizer("MobileCLIP-S2")
            tok_payload = {
                "sotTokenId": int(tok.sot_token_id),
                "eotTokenId": int(tok.eot_token_id),
                "contextLength": 77,
                "byteEncoder": {str(k): v for k, v in tok.byte_encoder.items()},
                "encoder": {k: int(v) for k, v in tok.encoder.items()},
                "merges": [[a, b] for (a, b), _rank in sorted(tok.bpe_ranks.items(), key=lambda kv: kv[1])],
            }
            tok_path.write_text(json.dumps(tok_payload), "utf-8")

    res: dict[str, object] = {
        "tokenizer": {
            "file": "tokenizer.json",
            "sha256": sha256_path(tok_path),
            "contextLength": 77,
        }
    }
    if vis_onnx.exists():
        res["visionOnnx"] = {
            "file": "mobileclip_s2_vision.onnx",
            "sha256": sha256_path(vis_onnx),
            "inputShape": [1, 3, 256, 256],
            "normalization": "rgb_0_1",
            "embeddingDim": 512,
        }
    if txt_onnx.exists():
        res["textOnnx"] = {
            "file": "mobileclip_s2_text.onnx",
            "sha256": sha256_path(txt_onnx),
            "inputShape": [1, 77],
            "embeddingDim": 512,
        }
    if vis_mlmodelc.exists():
        res["vision"] = {
            "file": "mobileclip_s2_vision.mlmodelc",
            "sha256": sha256_path(vis_mlmodelc),
            "inputShape": [1, 3, 256, 256],
            "normalization": "rgb_0_1",
            "embeddingDim": 512,
        }
    if txt_mlmodelc.exists():
        res["text"] = {
            "file": "mobileclip_s2_text.mlmodelc",
            "sha256": sha256_path(txt_mlmodelc),
            "inputShape": [1, 77],
            "embeddingDim": 512,
        }
    return res


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", choices=["arcface", "mobileclip-s2", "all"], default="arcface")
    parser.add_argument(
        "--format",
        choices=["coreml", "onnx", "all"],
        default="coreml" if sys.platform == "darwin" else "onnx",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path.home() / "Library" / "Application Support" / "GooglePhotosClone",
    )
    args = parser.parse_args()

    models_dir = args.out_dir.expanduser().resolve() / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = models_dir / "manifest.json"
    manifest: dict[str, object] = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text("utf-8"))
        except Exception:
            manifest = {}

    if args.target in ("arcface", "all"):
        manifest["arcface"] = prepare_arcface(models_dir, args.format)
    if args.target in ("mobileclip-s2", "all"):
        manifest["mobileclip-s2"] = prepare_mobileclip_s2(models_dir, args.format)

    manifest_path.write_text(json.dumps(manifest, indent=2), "utf-8")
    print(json.dumps({"modelsReady": True, "modelsDir": str(models_dir), "format": args.format, "targets": list(manifest.keys())}))


if __name__ == "__main__":
    main()

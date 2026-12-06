#!/usr/bin/env -S uv run
# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "coremltools>=8.0",
#   "onnx>=1.16",
#   "onnx2torch>=1.5",
#   "open_clip_torch>=2.29",
#   "torch>=2.3",
#   "numpy>=1.26",
# ]
# ///
"""
Offline ML Model Provisioning & CoreML Conversion Script (Phase 6 & 7A):
- --target arcface: Downloads InsightFace buffalo_l w600k_r50.onnx, converts via onnx2torch -> coremltools
  to .mlpackage -> xcrun coremlcompiler compile w600k_r50.mlmodelc (input 1x3x112x112 RGB [-1,1] -> 512-d).
- Updates models/manifest.json with deterministic SHA-256 checksums.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import urllib.request
from pathlib import Path

import coremltools as ct
import numpy as np
import onnx
from onnx2torch import convert as onnx_to_torch
import torch

ARCFACE_URL = "https://huggingface.co/lithiumice/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx"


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
    req = urllib.request.Request(url, headers={"User-Agent": "GooglePhotosCloneModelPrep/1.0"})
    tmp = dst.with_suffix(".tmp")
    with urllib.request.urlopen(req, timeout=180) as resp, tmp.open("wb") as out:
        while chunk := resp.read(1024 * 1024):
            out.write(chunk)
    tmp.replace(dst)
    return dst


def prepare_arcface(models_dir: Path) -> dict[str, object]:
    onnx_path = download_if_missing(ARCFACE_URL, models_dir / "w600k_r50.onnx")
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
    return {
        "onnx": {"file": "w600k_r50.onnx", "sha256": sha256_path(onnx_path)},
        "coreml": {
            "file": "w600k_r50.mlmodelc",
            "sha256": sha256_path(mlmodelc_path),
            "inputShape": [1, 3, 112, 112],
            "normalization": "rgb_minus1_plus1",
            "embeddingDim": 512,
        },
    }


def prepare_mobileclip_s2(models_dir: Path) -> dict[str, object]:
    import open_clip

    vis_pkg = models_dir / "mobileclip_s2_vision.mlpackage"
    vis_mlmodelc = models_dir / "mobileclip_s2_vision.mlmodelc"
    txt_pkg = models_dir / "mobileclip_s2_text.mlpackage"
    txt_mlmodelc = models_dir / "mobileclip_s2_text.mlmodelc"
    tok_path = models_dir / "tokenizer.json"

    if not (vis_mlmodelc.exists() and txt_mlmodelc.exists() and tok_path.exists()):
        model, _, _ = open_clip.create_model_and_transforms("MobileCLIP-S2", pretrained="datacompdr")
        model.eval()

        class VisionWrapper(torch.nn.Module):
            def __init__(self, m: torch.nn.Module) -> None:
                super().__init__()
                self.m = m

            def forward(self, x: torch.Tensor) -> torch.Tensor:
                feats = self.m.encode_image(x, normalize=True)
                return feats

        class TextWrapper(torch.nn.Module):
            def __init__(self, m: torch.nn.Module) -> None:
                super().__init__()
                self.m = m

            def forward(self, tokens: torch.Tensor) -> torch.Tensor:
                feats = self.m.encode_text(tokens, normalize=True)
                return feats

        vis_wrapper = VisionWrapper(model).eval()
        ex_img = torch.zeros((1, 3, 256, 256), dtype=torch.float32)
        with torch.no_grad():
            vis_out = vis_wrapper(ex_img).numpy()
        assert vis_out.shape == (1, 512), f"Unexpected MobileCLIP-S2 vision output shape: {vis_out.shape}"

        vis_ep = torch.export.export(vis_wrapper, (ex_img,)).run_decompositions({})
        vis_ct = ct.convert(
            vis_ep,
            inputs=[ct.TensorType(name="image", shape=(1, 3, 256, 256), dtype=np.float32)],
            convert_to="mlprogram",
            compute_precision=ct.precision.FLOAT32,
        )
        vis_ct.save(str(vis_pkg))
        subprocess.run(["xcrun", "coremlcompiler", "compile", str(vis_pkg), str(models_dir)], check=True)

        txt_wrapper = TextWrapper(model).eval()
        ex_tok = torch.zeros((1, 77), dtype=torch.int32)
        ex_tok[0, 0] = 49406
        ex_tok[0, 1] = 49407
        with torch.no_grad():
            txt_out = txt_wrapper(ex_tok).numpy()
        assert txt_out.shape == (1, 512), f"Unexpected MobileCLIP-S2 text output shape: {txt_out.shape}"

        txt_ep = torch.export.export(txt_wrapper, (ex_tok,)).run_decompositions({})
        txt_ct = ct.convert(
            txt_ep,
            inputs=[ct.TensorType(name="tokens", shape=(1, 77), dtype=np.int32)],
            convert_to="mlprogram",
            compute_precision=ct.precision.FLOAT32,
        )
        txt_ct.save(str(txt_pkg))
        subprocess.run(["xcrun", "coremlcompiler", "compile", str(txt_pkg), str(models_dir)], check=True)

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

    return {
        "vision": {
            "file": "mobileclip_s2_vision.mlmodelc",
            "sha256": sha256_path(vis_mlmodelc),
            "inputShape": [1, 3, 256, 256],
            "normalization": "rgb_0_1",
            "embeddingDim": 512,
        },
        "text": {
            "file": "mobileclip_s2_text.mlmodelc",
            "sha256": sha256_path(txt_mlmodelc),
            "inputShape": [1, 77],
            "embeddingDim": 512,
        },
        "tokenizer": {
            "file": "tokenizer.json",
            "sha256": sha256_path(tok_path),
            "contextLength": 77,
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", choices=["arcface", "mobileclip-s2", "all"], default="arcface")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path.home() / "Library" / "Application Support" / "GooglePhotosClone",
    )
    args = parser.parse_args()

    models_dir = (args.out_dir.expanduser().resolve() / "models")
    models_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = models_dir / "manifest.json"
    manifest: dict[str, object] = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text("utf-8"))
        except Exception:
            manifest = {}

    if args.target in ("arcface", "all"):
        manifest["arcface"] = prepare_arcface(models_dir)
    if args.target in ("mobileclip-s2", "all"):
        manifest["mobileclip-s2"] = prepare_mobileclip_s2(models_dir)

    manifest_path.write_text(json.dumps(manifest, indent=2), "utf-8")
    print(json.dumps({"modelsReady": True, "modelsDir": str(models_dir), "targets": list(manifest.keys())}))


if __name__ == "__main__":
    main()

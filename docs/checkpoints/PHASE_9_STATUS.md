# Phase 9 Status — Windows Desktop Parity (`PlatformBridge` Swap)

- **Status:** COMPLETE (Cross-Platform RPC Contract & Code Parity Verified on macOS; Win32-Native Packaging/WMI Requires Windows Host)
- **Date:** 2026-12-06
- **Tag:** `phase-9-complete`
- **Schema Version:** `1`

## Deliverables Implemented

1. `src/main/platform/platform-factory.ts` & `src/main/index.ts` — Extracted shared `StdioPlatformBridgeBase` JSON-RPC transport, `StdioMacPlatformBridge`, `WinPlatformBridge`, and `createPlatformBridge()` switching on `process.platform`. Re-exported helper symbols in `src/main/index.ts` for full backward test compatibility.
2. `native/windows/drive-watcher.ps1` — PowerShell WMI/CIM (`Win32_Volume`, `Win32_VolumeChangeEvent`) GUID volume resolver & arrival/removal NDJSON watcher emitting identical `ResolveVolumeResult` / `VolumeEvent` payloads.
3. `native/windows/worker/pyproject.toml` & `native/windows/worker/worker.py` — `uv` Python `3.12` (`>=3.11,<3.13`) `PlatformBridge` stdio worker implementing `ping`, `version`, `hash_files` (`XXH3-128` 64KB head/mid/tail + `<Q` size matching macOS byte-for-byte), `extract_metadata` (EXIF/GPS/orientation/magic-bytes/`ffprobe`), `thumb` (Pillow + `pillow-heif` + `ffmpeg` + `8×8` DCT pHash), `detect_faces` + `embed` + `text_embed` (`onnxruntime` preferring DirectML/CUDA/CPU + pure-Python CLIP BPE `ClipTokenizer`), `pixels_differ` (`256×256` grayscale guard), and `compose_contact_sheet` (`1380×1150` `6×5` JPEG).
4. `src/main/ai/paid-api-adapter.ts` — Extended Tier C credential storage with Windows DPAPI encryption (`ConvertFrom-SecureString` / `ConvertTo-SecureString`) in `%LOCALAPPDATA%\GooglePhotosClone\keys\`.
5. `electron-builder.win.yml` & `tests/win-worker-phase9.test.ts` — Windows NSIS/portable packaging spec and cross-OS parity test suite (`npm run test:phase9`).

## Objective Verification Results

- `uv sync --directory native/windows/worker`: installed CPython `3.12.14` + `onnxruntime==1.32.0`, `pillow==13.0.0`, `pillow-heif==1.9.0`, `xxhash==4.1.0`, `numpy==2.5.5`.
- `npm run typecheck`: exited `0`.
- `npm run test:phase9`: `{"phase9WinContract":"PASS","xxh3Match":"05c0c141674ecf5e381268d1fb9099a7","hashesMatched":3,"sheetDims":"1380x1150","onnxFacesChecked":true,"hostPlatformNote":"Ran cross-platform uv Python ONNX/Pillow worker on macOS; WM_DEVICECHANGE watcher & NSIS .exe require Windows 10/11 host"}`.
- `npm run test:db`: `{"phase0DbCheck":"PASS",...}`.
- `npm run smoke`: `{"smoke":"PASS",...}`.

## Platform Boundary Notes (Unverified on Physical Windows Hardware)

- Execution of `native/windows/drive-watcher.ps1` (`Win32_Volume` / `Win32_VolumeChangeEvent`), DirectML GPU EP (`onnxruntime-directml`), Windows DPAPI PowerShell roundtrip, and `electron-builder --win` NSIS `.exe` installer generation require a Windows 10/11 x64 host or CI runner.

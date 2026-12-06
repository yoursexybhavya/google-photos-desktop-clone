# Google Photos Desktop Clone — Specification & Implementation Plan

> **Planning-Only Deliverable:** This directory contains the reverse-engineering specification and token-budgeted phased implementation plan for a personal, local-first Google Photos desktop clone. **Zero application source code** is included in this phase.

---

## Documents in This Repository

1. **[`REVERSE_ENGINEERING_SPEC.md`](./REVERSE_ENGINEERING_SPEC.md)** — Complete R1/R3/R4 technical specification covering:
   - Public reverse engineering of `https://photos.google.com/` (`boq.PhotosUi` SPA, HTTP redirects, CSP headers, WASM modules, `robots.txt`/`sitemap.xml`/`manifest.json`, `FileSystemObserver` origin trial, Maps endpoints, `lh3.googleusercontent.com` transformation directives, and the March 31, 2025 Library -> Picker API shift) with strict separation between **Directly Observed Public Evidence** and **Local Desktop Architectural Equivalent**.
   - Line-level audit of `/Users/krishnajangid/claude-photo-sorter` (`common.py`, `scan.py`, `sheets.py`, `label_claude.py`, `label_jev.py`, `dupes.py`, `apply.py`, `server.py`, `demo.py`, `dashboard/`), empirical gaps (`0/2930` `taken`/`geo`, logged-out `claude` failure, copy-based `apply.py`, `O(n²)` dedupe, skipped `.dng` RAWs), and a **Reuse vs. Replace vs. Extend Matrix**.
   - Forensic analysis of real verification collections (`~/Pictures/iPhone Photos` — 2,943 files, `.dng` RAWs, `IMG_E*` pairs, 25% rotated EXIF; `/Volumes/Photos/Google Photos Organized` — 2,503 files on read-only NTFS `fskit` mount `382F3044-6972-4A73-8B95-760E75ED3196`, Spotlight `1970-01-01` failure, 271 `.heic+.mp4` Live Photos, 16 `bad_magic` files, 190 `Undated/` items).
   - End-to-end data flows, local SSD cache layouts, canonical WAL-mode SQLite schema (`library.sqlite`, `vectors.sqlite`, `gazetteer.sqlite`), and the 4-step **External Drive Fast-Reconnect Protocol**.

2. **[`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md)** — Complete R2/R3/R4 execution roadmap covering:
   - Verified tech stack selection (**Electron + React/TypeScript + SQLite WAL + Swift `6.4.2` Native Helper** on macOS; clean `PlatformBridge` swap for Windows in Phase 9; SQLite unit tests run under `ELECTRON_RUN_AS_NODE=1`).
   - **Scope Boundaries**: **Mac-first** delivery (Phases 0–8), **Windows desktop parity** (Phase 9), and **zero mobile targets**.
   - **Gemini Pro Session & Token-Budgeting Rules**: `<= 55k` input tokens, `<= 10` source files (excluding root build dotfiles & vendored C headers), `<= 2,200` new LOC per phase, `git commit` + `PHASE_<N>_STATUS.md` checkpoints, and a 75%-budget split protocol.
   - **Phases 0–9 (splitting AI into Phases 7A & 7B)** with prerequisites, deliverables, reuse/read-only/AI constraints, token budgets, objective exit criteria, dependency DAG, and R1–R4 traceability matrix.

---

## Architecture Summary

| Layer | Technology (Mac-First, Phases 0–8) | Windows Parity Swap (Phase 9) |
|---|---|---|
| **Desktop Shell & UI** | Electron + React + TypeScript + MapLibre GL JS (offline zoom `0–6` Natural Earth `.pmtiles` + glyphs) | Shared unchanged |
| **Database & Cache** | Local SSD (`~/Library/Application Support/GooglePhotosClone/`): SQLite WAL + R-Tree + FTS5 (`rowid`-keyed) + `sqlite-vec` (`vec0`) + `256px` / `1600px` `public.jpeg` cache + on-demand video transcode cache | `%LOCALAPPDATA%\GooglePhotosClone\` (schema unchanged) |
| **Drive Auto-Detection** | Swift `URLResourceValues` (`volumeIsInternal == false`) + `DiskArbitration` (`Volume UUID` + `(rel_path, size, fs_mtime_ns)` + vendored `Cxxhash` `XXH3-128` partial-hash fast reconnect) | Win32 `WM_DEVICECHANGE` + WMI `Win32_Volume` GUID |
| **Metadata & Media** | Swift `ImageIO` (HEIC, 16-bit DNG RAW, `exif_json`) + `AVFoundation` + `ffmpeg 9.0.2` (H.264/AAC codec fallback & `.3gp`) + magic-byte sniffer | `uv`-pinned Python `3.11/3.12` (`pillow-heif`, `rawpy`, `exifread`, `ffprobe`) |
| **People & AI (No API Key)** | **Tier A**: Apple Vision (`VNDetectFaceRectanglesRequest`, `Landmarks`, `CaptureQuality`, OCR, `VNClassifyImageRequest`) + `uv`-provisioned CoreML/ONNX ArcFace (`buffalo_l`) & `MobileCLIP-S2` + BPE `tokenizer.json`.<br>**Tier B**: Contact-sheet CLI adapters (`codex exec`, `claude -p`, `ollama`) with auth probes.<br>**Tier C**: Optional API key in macOS Keychain with `--estimate` cost gate. | ONNX Runtime DirectML/CPU (`InsightFace`, `MobileCLIP-S2` + `tokenizer.json`, `RapidOCR`) + Tier B CLI adapters + Windows Credential Manager |

---

## Executing Phases 0–9 (incl. 7A & 7B) Across Gemini Pro Sessions

1. Start each session by reading only:
   - This `README.md`
   - The target `Phase N` section in `IMPLEMENTATION_PLAN.md`
   - The referenced section(s) of `REVERSE_ENGINEERING_SPEC.md`
   - `docs/checkpoints/PHASE_<N-1>_STATUS.md` (once Phase 0 completes)
2. Implement only the deliverables listed for `Phase N` (staying within `<= 10` source files and `<= 2,200` new LOC).
3. Run every command in `Phase N`'s **Objective Verification Checks & Exit Criteria** (including read-only drive verification where applicable).
4. Commit with tag `phase-<N>-complete` and write `docs/checkpoints/PHASE_<N>_STATUS.md` before ending the session (or apply the 75% budget split rule via `PHASE_<N>_PARTIAL.md` if approaching context limits).

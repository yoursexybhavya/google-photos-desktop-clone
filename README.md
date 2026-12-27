# FOTOSK — Pure-Rust Private Photo, Drive & Cloud Organizer

[![Live Showcase](https://img.shields.io/badge/Website-fotosk.vercel.app-0A84FF?style=flat-square)](https://fotosk.vercel.app)
[![macOS Release](https://img.shields.io/badge/macOS-Apple%20Silicon-30D158?style=flat-square)](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases)
[![Windows x64](https://img.shields.io/badge/Windows%2010%2F11-Pure%20Rust%20x64-0078D4?style=flat-square)](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-yoursexybhavya-FFDD00?style=flat-square&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/yoursexybhavya)

**Browse 50,000+ photos and videos across external SSDs/HDDs, iPhones, Mac/Windows folders, and connected cloud drives (Google Drive, OneDrive, Dropbox, S3/R2, Nextcloud, MEGA) in one fast pure-Rust Smoked Crystal interface — without moving, duplicating, or altering a single original file.**

- **Website & Downloads:** [https://fotosk.vercel.app](https://fotosk.vercel.app)
- **Bug Tracker & Feedback:** [https://fotosk.vercel.app/#bugs](https://fotosk.vercel.app/#bugs) (also built into the sidebar)
- **Support Development:** [https://buymeacoffee.com/yoursexybhavya](https://buymeacoffee.com/yoursexybhavya)

---

## Quick Start (2 Minutes)

### 1. Download & Open
- **macOS (Apple Silicon M1–M4):** Download `FOTOSK-mac-arm64.zip` from [fotosk.vercel.app](https://fotosk.vercel.app) or [GitHub Releases](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases), unzip, and drag **FOTOSK.app** into **Applications**. On first launch, right-click `FOTOSK.app` -> **Open** (or run `xattr -cr /Applications/FOTOSK.app`).
- **Windows 10 / 11 (x64):** Download `FOTOSK_0.5.0_x64-setup.exe` (or `.msi` / `FOTOSK-Portable-win-x64.zip`) from [fotosk.vercel.app](https://fotosk.vercel.app) or [GitHub Releases](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases). Both macOS and Windows ship pure-Rust binaries, FFmpeg, offline globe assets, and bundled face/CLIP models (`SCRFD + ArcFace + MobileCLIP-S2`). If Windows SmartScreen prompts on first launch, click **More info** -> **Run anyway**.

### 2. Add Your Photos or External Drives
- Click **Open Drives -> + Add Photos Folder** on the welcome screen.
- FOTOSK indexes photos, RAWs, Live Photos, and videos **strictly read-only** in place.
- Unplug your external SSD or HDD anytime: your timeline, thumbnails, albums, places, and people groups stay cached safely on your local SSD. Plug the drive back in and FOTOSK reconnects instantly.

### 3. Optional Offline AI Setup (No Terminal Needed)
FOTOSK bundles lightweight on-device vision models out of the box, and **you do not need Ollama pre-installed**.
- **On-Device Search & Faces work immediately out of the box** on both macOS (Apple Neural Engine / CoreML) and Windows (pure-Rust `tract-onnx` SCRFD, ArcFace, and MobileCLIP-S2): face grouping, scenes, text search, and semantic matching.
- For conversational photo Q&A in **Collections -> Ask Photos**, open **Collections -> AI & Offline Models** (or click **Set Up Offline AI** on the welcome screen). FOTOSK automatically sets up a lightweight local model or connects Keychain / Credential-protected Gemini, OpenAI, or Anthropic API keys.

---

## Let Your AI Assistant Set It Up for You (Copy-Paste Prompt)

Not sure how to install or configure everything for your Mac? Copy this prompt into **ChatGPT, Claude, Cursor, Codex, or Antigravity** and let it set up FOTOSK + Offline AI automatically for your exact machine:

````text
Help me install and configure FOTOSK (from https://github.com/yoursexybhavya/google-photos-desktop-clone) on my Mac:

1. Check my Mac hardware (Apple Silicon vs Intel, RAM in GB, free SSD space, macOS version).
2. Download or build FOTOSK into /Applications/FOTOSK.app (if building from source, run `npm run test:rust` and `npm run package:rust-mac`, then copy `release/mac-arm64/FOTOSK.app` to `/Applications/FOTOSK.app`). Clear quarantine (`xattr -cr /Applications/FOTOSK.app`) if needed so it opens cleanly.
3. Recommend the best offline AI model for my Mac's RAM (`qwen2.5:1.5b` for 8 GB, `qwen2.5:3b` for 16 GB+, or `qwen2.5vl:3b` if I want local visual inspection) and guide me—or run the setup inside FOTOSK under Collections -> AI & Offline Models—so Ollama isn't needed manually in advance.
4. Keep every external drive strictly read-only. Never move, delete, or overwrite my original photos or videos. Walk me through connecting my first photo folder or external drive and verifying Ask Photos works locally.
````

---

## What FOTOSK Includes

- **Fast Timeline (`Years | Months | Days | All Photos`):** Instant jump scrubbing across tens of thousands of items, square or natural aspect-ratio grid, Live Photo playback, paired RAW+JPEG stacking, and non-destructive Dark Studio adjustments.
- **3D Satellite Globe & Exact Coordinates (`Places`):** HD satellite globe and map view, city directory, reverse-geocoded travel locations, and EXIF coordinate inspection/editing.
- **People & Pets:** On-device face & pet clustering with offline thumbnail persistence, cluster splitting, similarity merge suggestions, and one-click batch merging.
- **Smart Search & Ask Photos:** Instant search across objects, receipts/documents, places, people, cameras, or typed prefixes (`person:`, `place:`, `type:`, `year:`), plus Ask Photos with 100% On-Device Smart Match, local Ollama AI, or Keychain-protected Gemini/OpenAI/Anthropic keys.
- **Lightroom-Parity Photo Editor + Snapseed Looks (`fotosk-dsp`):** Non-destructive pure-Rust develop engine shared identically between 60fps WASM canvas previews and full-res export (`Auto | B&W | HDR`, Color Profiles, Light/Whites/Blacks, Point & Parametric Curves, 8-ch Color Mixer & Point Color, 3-Way Color Grading, Texture/Clarity/Dehaze/Vignette/Grain, Detail Sharpen/NR, Optics, Bokeh Lens Blur, Radial/Linear Masking, Snapshots, Copy/Paste Settings, Prev/Next Filmstrip) plus **Snapseed-inspired `MY LOOKS` (`Last edits`, `+ Save as Look`, `Customise`, JSON `Share`) and `DISCOVER` (`Golden Glow`, `Vintage Glow`, `Venice`, `Faded Glow`, `Morning`, `Pop`, etc.) with optical Glow bloom & Gallery Frame border.**
- **Multi-Cloud & Online Drives Settings (`rclone`-Backed in Rust):** Connect and sync multiple cloud accounts simultaneously (`Google Drive`, `OneDrive`, `Dropbox`, `Google Photos`, `S3/R2/B2`, `Nextcloud/WebDAV`, `MEGA`, `pCloud`, `Box`) via an isolated managed `rclone` engine with read-only indexing, quota bars, Pause/Resume state, and automatic SSD preview caching.
- **Phone Import & Drive Organizer (`Drives`):** Copy photos, videos, documents, and downloads off connected iPhones/iPads or Android devices straight to organized `YYYY/MMM - YYYY` folders with SHA-256 verification and one-click undo.
- **Built-In Bug Reports & Auto-Updater:** Report issues with screenshots/videos from inside the app and receive automatic background app updates.

---

## Engine & Architecture

FOTOSK combines a **pure-Rust Tauri + Leptos WebAssembly frontend**, **multi-core Rust DSP & indexing libraries**, **macOS Swift Neural Engine / Windows ONNX helper**, and **SQLite WAL**:

| Layer | What Powers It |
|---|---|
| **Pure-Rust UI (`src-ui`)** | Leptos 0.8 + WebAssembly (`wasm32-unknown-unknown`) + Smoked Crystal / Frosted Alabaster liquid-glass floating workspace + draggable rail (`Alt+1..6`). |
| **Pure-Rust DSP (`native/rust/crates/fotosk-dsp`)** | Shared Lightroom-parity & Snapseed develop pipeline with O(1) summed-area spatial filters, curves, HSL mixer, 3-way color grading, bokeh blur, and masks — compiled into both WASM preview and native backend export. |
| **High-Speed Core (`native/rust/crates/fotosk-core`)** | Rust via `rayon`, `jwalk`, `xxhash-rust`, `sha2`: parallel directory walking, XXH3-128 hashing, 30k+ face centroid clustering, perceptual duplicate matching, 512-d vector cosine similarity, SSD cache pruning, and SHA-256 verified file copy. |
| **Cloud & Backend (`src-tauri`)** | Tauri v2 pure-Rust host, `axum` local `206 Range` media server with `rclone://` on-demand SSD caching, SQLite WAL + FTS5 + R-Tree spatial index, and managed `rclone` multi-cloud engine. |
| **Native Platform Helpers** | macOS (`native/macos` Swift): Apple Vision, CoreML `ArcFace` & `MobileCLIP-S2`, `ImageIO`, `AVFoundation`, `DiskArbitration`, `ImageCaptureCore`. Windows (`native/rust/crates/fotosk-win-helper`): Rust native `tract-onnx` SCRFD/ArcFace & MobileCLIP-S2, Win32 `BusTypeUsb` volumes, WPD/MTP device import & Windows Hello biometrics. |

---

## Build & Verify from Source

```bash
# Prerequisites: Node.js 20+, Rust toolchain (rustup), Trunk (`cargo install trunk`)
git clone https://github.com/yoursexybhavya/google-photos-desktop-clone.git
cd google-photos-desktop-clone

npm run typecheck         # Verify WASM UI types (wasm32-unknown-unknown)
npm run test:rust         # Run full Rust test suites (src-tauri, fotosk-core, fotosk-dsp, fotosk-win-helper, fotosk-ui, fotosk-wasm)
npm run package:rust-mac  # Package pure-Rust release/mac-arm64/FOTOSK.app

# Windows cross-check from macOS (`x86_64-pc-windows-gnu`)
cargo check --manifest-path native/rust/crates/fotosk-win-helper/Cargo.toml --target x86_64-pc-windows-gnu
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-gnu

# Live macOS Smoke & 52-Shot WKWebView UI Audit
npm run smoke
GPHOTOS_UI_AUDIT=1 /Applications/FOTOSK.app/Contents/MacOS/FOTOSK
```

- **Phase 5 Highlights:** Outlier-guarded weighted face centroids (`cosine_sim_normalized` + tiered match badges), automatic `IntersectionObserver` infinite scroll replacing manual `"Show more"` buttons, auto-dismissing clipboard notices, leak-free window-captured slider & tone curve dragging, and a dedicated **Edit Studio** workspace (`studio_items`, `PhotoEditor` + `ffmpeg` Video Studio Editor).

Detailed technical specs and release changelogs live in [`REVERSE_ENGINEERING_SPEC.md`](./REVERSE_ENGINEERING_SPEC.md), [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md), and [`docs/ROADMAP.md`](./docs/ROADMAP.md).

# FOTOSK — Private Apple-Style Photo & Drive Organizer for Mac

[![Live Showcase](https://img.shields.io/badge/Website-fotosk.vercel.app-0A84FF?style=flat-square)](https://fotosk.vercel.app)
[![macOS Release](https://img.shields.io/badge/macOS-Apple%20Silicon-30D158?style=flat-square)](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases)
[![Windows Coming Soon](https://img.shields.io/badge/Windows-Coming%20Soon-FFD60A?style=flat-square)](#)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-yoursexybhavya-FFDD00?style=flat-square&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/yoursexybhavya)

**Browse 50,000+ photos and videos across external hard drives, Mac folders, and iPhones in one smooth Apple-style app — without moving, duplicating, or altering a single original file.**

- **Website & Downloads:** [https://fotosk.vercel.app](https://fotosk.vercel.app)
- **Bug Tracker & Feedback:** [https://fotosk.vercel.app/#bugs](https://fotosk.vercel.app/#bugs) (also built into the sidebar)
- **Support Development:** [https://buymeacoffee.com/yoursexybhavya](https://buymeacoffee.com/yoursexybhavya)

---

## Quick Start (2 Minutes)

### 1. Download & Open
1. Download the latest Mac release from [fotosk.vercel.app](https://fotosk.vercel.app) or [GitHub Releases](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases), then drag **FOTOSK.app** into **Applications**.
2. On first launch, macOS may ask to confirm opening a community-built app: **Right-click `FOTOSK.app` -> Open -> Open** (or run `xattr -cr /Applications/FOTOSK.app` in Terminal).

### 2. Add Your Photos or External Drives
- Click **Open Drives -> + Add Photos Folder** on the welcome screen.
- FOTOSK indexes photos, RAWs, Live Photos, and videos **strictly read-only** in place.
- Unplug your external SSD or HDD anytime: your timeline, thumbnails, albums, places, and people groups stay cached safely on your Mac SSD. Plug the drive back in and FOTOSK reconnects instantly.

### 3. Optional Offline AI Setup (No Terminal Needed)
FOTOSK does **not** bloat your download with multi-gigabyte AI models, and **you do not need Ollama pre-installed**.
- **On-Device Search & Faces work immediately out of the box** using Apple's Neural Engine (face grouping, pet detection, text inside receipts/documents, and keyword/concept search).
- For conversational photo Q&A in **Collections -> Ask Photos**, open **Collections -> AI & Offline Models** (or click **Set Up Offline AI** on the welcome screen). FOTOSK automatically inspects your Mac's RAM and installs a lightweight offline model (or plug in a Gemini, OpenAI, or Anthropic key stored safely in your macOS Keychain).

---

## Let Your AI Assistant Set It Up for You (Copy-Paste Prompt)

Not sure how to install or configure everything for your Mac? Copy this prompt into **ChatGPT, Claude, Cursor, Codex, or Antigravity** and let it set up FOTOSK + Offline AI automatically for your exact machine:

````text
Help me install and configure FOTOSK (from https://github.com/yoursexybhavya/google-photos-desktop-clone) on my Mac:

1. Check my Mac hardware (Apple Silicon vs Intel, RAM in GB, free SSD space, macOS version).
2. Download or build FOTOSK into /Applications/FOTOSK.app (if building from source, run `npm install`, `npm run build:helper`, `npm run build:rust`, `npm run build`, and `npm run package:mac`). Clear quarantine (`xattr -cr /Applications/FOTOSK.app`) if needed so it opens cleanly.
3. Recommend the best offline AI model for my Mac's RAM (`qwen2.5:1.5b` for 8 GB, `qwen2.5:3b` for 16 GB+, or `qwen2.5vl:3b` if I want local visual inspection) and guide me—or run the setup inside FOTOSK under Collections -> AI & Offline Models—so Ollama isn't needed manually in advance.
4. Keep every external drive strictly read-only. Never move, delete, or overwrite my original photos or videos. Walk me through connecting my first photo folder or external drive and verifying Ask Photos works locally.
````

---

## What FOTOSK Includes

- **Fast Timeline (`Years | Months | Days | All Photos`):** Instant jump scrubbing across tens of thousands of items, square or natural aspect-ratio grid, Live Photo playback, paired RAW+JPEG stacking, and non-destructive Dark Studio adjustments.
- **3D Satellite Globe & Exact Coordinates (`Places`):** HD satellite globe and map view, city directory, reverse-geocoded travel locations, and EXIF coordinate inspection/editing.
- **People & Pets:** On-device face & pet clustering with offline thumbnail persistence, cluster splitting, similarity merge suggestions, and one-click batch merging.
- **Smart Search & Ask Photos:** Instant search across objects, receipts/documents, places, people, cameras, or typed prefixes (`person:`, `place:`, `type:`, `year:`), plus Ask Photos with 100% On-Device Smart Match, local Ollama AI, or Keychain-protected Gemini/OpenAI/Anthropic keys.
- **Phone Import & Drive Organizer (`Drives`):** Copy photos, videos, documents, and downloads off connected iPhones/iPads or Android devices straight to organized `YYYY/MMM - YYYY` folders with SHA-256 verification and one-click undo.
- **Built-In Bug Reports & Auto-Updater:** Report issues with screenshots/videos from inside the app and receive automatic background app updates.

---

## Engine & Architecture

FOTOSK combines a **multi-core Rust native engine**, **macOS Swift Neural Engine helper**, **SQLite WAL**, and a responsive **Electron + React + TypeScript** desktop interface:

| Layer | What Powers It |
|---|---|
| **High-Speed Core (`native/rust`)** | Rust (`fotosk-core` + `fotosk-napi` via `rayon`, `jwalk`, `xxhash-rust`, `sha2`): parallel directory walking, XXH3-128 hashing, 30k+ face centroid clustering, perceptual duplicate matching, 512-d vector cosine similarity, SSD cache indexing, and SHA-256 verified file copy. |
| **Apple Silicon & Hardware (`native/macos`)** | Swift helper (`gphotos-macos-helper`): Apple Vision (Faces, Landmarks, OCR, Animals, Scene Tags), CoreML `ArcFace` & `MobileCLIP-S2`, `ImageIO` (HEIC/RAW), `AVFoundation`, `DiskArbitration` Volume UUIDs, and USB iPhone `ImageCaptureCore`. |
| **Local Storage & Media** | Local SSD SQLite WAL (`library.sqlite`, `vectors.sqlite`, `gazetteer.sqlite`) with R-Tree spatial index and full-text search, plus fast local HTTP `206 Range` media streaming. |
| **Desktop Interface (`src/renderer`)** | React 19 + TypeScript + MapLibre GL 3D Satellite Globe + Dark Studio non-destructive editor + built-in Auto-Updater & First-Run Setup. |

---

## Build & Verify from Source (macOS)

```bash
# Prerequisites: Node.js 20+, Xcode Command Line Tools, Rust toolchain (rustup)
git clone https://github.com/yoursexybhavya/google-photos-desktop-clone.git
cd google-photos-desktop-clone

npm install
npm run build:helper      # Build Swift macOS helper
npm run build:rust        # Build Rust native engine (.node addon)
npm run typecheck         # Verify TypeScript types
npm run build             # Build Electron main, preload, and Vite UI
npm run package:mac       # Package release/mac-arm64/FOTOSK.app

# Quick smoke check & E2E suites
npm run smoke
npm run test:db
npm run test:m1
npm run test:organize
npm run test:phase6
npm run test:readonly
```

Detailed technical specs and release changelogs live in [`REVERSE_ENGINEERING_SPEC.md`](./REVERSE_ENGINEERING_SPEC.md), [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md), and [`docs/ROADMAP.md`](./docs/ROADMAP.md).

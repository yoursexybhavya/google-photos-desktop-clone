# FOTOSK — Local-First Google Photos & Apple Photos Desktop Clone

[![Live Showcase](https://img.shields.io/badge/Website-fotosk.vercel.app-0A84FF?style=flat-square)](https://fotosk.vercel.app)
[![macOS Release](https://img.shields.io/badge/macOS-v0.1.1%20Apple%20Silicon-30D158?style=flat-square)](https://github.com/yoursexybhavya/google-photos-desktop-clone/releases/tag/v0.1.1)
[![Windows Coming Soon](https://img.shields.io/badge/Windows-Coming%20Soon-FFD60A?style=flat-square)](#)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-yoursexybhavya-FFDD00?style=flat-square&logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/yoursexybhavya)

**FOTOSK** is a local-first desktop photo and video manager built with **Electron 45, React 19, TypeScript, Vite, SQLite WAL (`FTS5` + `R-Tree` + `sqlite-vec`), MapLibre GL JS, and a native macOS Swift helper** (with Windows Python/ONNX worker parity in development — installer coming soon).

- **Website, Downloads & Auto-Update Server:** [https://fotosk.vercel.app](https://fotosk.vercel.app)
- **Known Bugs & Anti-Temp-Mail Issue Portal:** [https://fotosk.vercel.app/#bugs](https://fotosk.vercel.app/#bugs) (also built directly into the FOTOSK desktop sidebar)
- **Support Development:** [https://buymeacoffee.com/yoursexybhavya](https://buymeacoffee.com/yoursexybhavya)

> External hard drives and photo libraries are indexed **strictly read-only** by default using persistent Volume UUIDs; thumbnails, AI embeddings, face clusters, albums, and metadata caches live on your local SSD (`~/Library/Application Support/GooglePhotosClone/`).

---

## Core Architecture

| Layer | macOS Implementation | Windows Implementation (`Phase 9`) |
|---|---|---|
| **Desktop Shell & UI** | Electron 45 + React 19 + TypeScript + Vite (`FOTOSK.app`, auto-updater workflow) | Shared React/TypeScript UI |
| **Database & Search Index** | Local SSD SQLite WAL (`library.sqlite`, `vectors.sqlite`, `gazetteer.sqlite`), R-Tree spatial index, FTS5 full-text search, `sqlite-vec` vector search | `%LOCALAPPDATA%\GooglePhotosClone\` (identical schema) |
| **Drive & Reconnect** | Swift `DriveWatcher` (`URLResourceValues` + `DiskArbitration` UUID + `XXH3-128` partial hashes) | PowerShell `Win32_Volume` + `WM_DEVICECHANGE` |
| **Media & Transcoding** | Swift `ImageIO` (HEIC, 16-bit DNG RAW, EXIF/GPS) + `AVFoundation` + VideoToolbox / `ffmpeg` HTTP `206 Range` streaming | Python `uv` worker (`pillow-heif`, `rawpy`, `exifread`, `ffprobe`) |
| **On-Device Vision & AI** | Apple Vision (Faces, Landmarks, OCR, Scene Classification) + CoreML `ArcFace` (`w600k_r50`) & `MobileCLIP-S2` + CLI/API RAG | ONNX Runtime (`InsightFace`, `MobileCLIP-S2`, `RapidOCR`) |

---

## Feature Registry & Conversation Changelog

Tracked conversation-by-conversation as features are requested, planned, and shipped.

### Implemented Baseline (`Phases 0–9` — Tags `phase-0-complete` .. `phase-9-complete`, `v0.1.0`)
- **Library & Fast Reconnect (`Phase 0–2`):** Volume-UUID tracking, fast `(rel_path, size, mtime_ns)` + `XXH3-128` reconnect when drives unplug/replug, SSD JPEG thumbnail tiers (`grid` / `preview` / `fullview`), live photo/paired RAW+JPEG stacking, and local HTTP `Range` streaming with HEVC/MOV transcoding fallback.
- **Timeline, Lightbox & Virtual Albums (`Phase 3–4`):** Virtualized justified timeline with date scrubber, keyboard navigation, EXIF Inspector (`InfoPanel`), custom virtual albums, smart media collections, and non-destructive APFS-clone/file export.
- **Places & 3D Globe (`Phase 5` + `002cf99`):** Offline GeoNames gazetteer reverse geocoding, interactive Apple MapKit / satellite 3D globe + By Place city directory, direct coordinate viewer & location extraction/editing UI, and Estimated Location toggle.
- **People & Face Clustering (`Phase 6` + `74ecb2c` + `d76e19e`):** On-device face & pet clustering, offline persistent face thumbnails/cache when external drives are disconnected, mega-cluster splitting, visual `Merge into…` candidate similarity picker, and **multi-select batch face merging** (`Select Suggested`, `Select Visible`, `Clear`, single-transaction `people:merge-batch` preserving existing named targets).
- **Search, Explore & Deduplication (`Phase 7A–7B` + `22b7a57`):** MobileCLIP-S2 semantic search, Apple Vision OCR & scene classification (V2 document/receipt cleanup), BK-Tree perceptual deduplication, Ask Photos local RAG & Explore categories, plus Windows parity (`Phase 9`).
- **FOTOSK Branding, Dock Lifecycle & Direct Original Actions (`7fb101f`, `74ecb2c`, `12ad6cd`):** Custom FOTOSK icon & macOS Dock window-reopen behavior, auto-updater integration, and **Copy Original Image** / **Save Original File to Device** / **Reveal in Finder** buttons directly in Lightbox and InfoPanel.
- **Connected Phone Import & Drive Organizer *(2026-12-14 — Phases D1–D3 Implemented; [Spec](./docs/superpowers/specs/2026-12-14-phone-import-and-drive-organizer-design.md) / [Plan](./docs/superpowers/plans/2026-12-14-phone-import-and-drive-organizer.md))***:
  - **Import from Phone (`DrivesView` -> `Import from Phone`):** Auto-detects USB iPhones/iPads (`ImageCaptureCore` in `DeviceImporter.swift`), Android devices (`adb` probe), mounted SD cards, and phone backup folders; copies Photos, Live Photos (`.heic+.mov/.mp4`), RAWs, Videos, Screenshots, **Documents**, and **Downloads** into `Google Photos Organized/<YYYY>/<MMM - YYYY>` and `Phone Documents & Downloads/{Screenshots,Documents,Downloads}/<YYYY>` with SHA-256 deduplication and optional auto-indexing.
  - **Arrange Drive (`DrivesView` -> `Arrange Drive`):** Mandatory Dry-Run Preview, Live/Edit pair keeping, automatic Read-Only NTFS Move guard (`Copy` enforced cleanly on read-only volumes), atomic temp-file writes, and one-click JSON-manifest **Undo** backed by `organize_jobs` (Schema V3).
- **M2 — Native macOS `Photos.app` Chrome, Custom Icon, Themes & Motion *(2026-12-14 — Implemented)*:**
  - Switched window shell to macOS `hiddenInset` with native traffic light clearance (`titleBarStyle: 'hiddenInset'`), full-height frosted charcoal sidebar housing custom Polaroid flower `resources/icon.png` (`data-testid="app-brand-icon"`), neutral `#1c1c1e` Charcoal / `#ffffff` Alabaster themes with Apple System Blue (`#0a84ff` / `#007aff`), removed AI `.stagger` overshoot animations, added `.maplibregl-marker-covered` occlusion rule, and tightened critically damped motion curves (`cubic-bezier(0.22, 1, 0.36, 1)`).
- **M3 — Lightbox Actions, Alignment & Explore/Timeline Polish *(2026-12-14 — Implemented)*:**
  - Routed `ExploreView` category cards directly to exact SQL `ai:get-category-items` results with inline `LightboxModal` drill-down & count parity, added Suggested Smart Album creation toast, enabled cross-month-bucket Lightbox navigation across unloaded buckets in `TimelineView`, fixed `.zoom-controls .zoom-label` text wrapping, exposed Lightbox `Location` quick action + theme-aware `InfoPanel` tokens, uniformly aligned `UtilitiesView` cards, and wired `onMutated` callbacks across `AskPhotosView` and `PlacesMapView`.
- **M4 — 3D Globe Back-Side Occlusion & Hit-Testing *(2026-12-14 — Implemented)*:**
  - Added 3D unit-sphere horizon culling (`globe-visibility.ts` + `PlacesMapView.tsx`) before `declusterForScreen` so far-side pins never appear or merge on the opposite hemisphere, synced back-side marker culling on 60fps `move` RAF + `moveend`, enforced `opacityWhenCovered: 0` + `.is-backside-culled`/`.maplibregl-marker-covered` click/hover blocking, and deleted dead `PlacesDirectoryView.tsx`.
- **M5 & Full-App Bug Audit *(2026-12-14 — Implemented)*:**
  - **Full-App Bug Audit:** Added macOS `hiddenInset` traffic-light clearance (`padding-left: 84px`, `-webkit-app-region: drag/no-drag`, synchronous `data-platform` & `data-fullscreen`, compact narrow `<= 1100px` Lightbox header), fixed Light-theme tokens & `z-index` / `Escape` isolation in `LocationEditorModal` & `InfoPanel`, fixed `PlacesMapView` Light-theme sidebar contrast, eliminated the `DeviceImportPanel` `useEffect` IPC loop, styled Drive/Import `<select>` controls with `.input`, aligned `explore-toast` & missing `data-testid`s, preserved existing album titles on blank rename, centered `.selection-bar` within `.app-main-col`, refreshed `By Place` directory on metadata updates, and converted `SearchView` result cards to accessible `<button>` elements.
  - **Apple & Google Photos Parity (Schema V4):** Added non-destructive SQLite-only editable metadata (`custom_title`, `custom_caption`, `custom_keywords_json`, cumulative reversible `date_offset_sec` preserved across `fast-reconnect` rescans, synced into `fts_media`), `TimelineView` `Years | Months | Days | All Photos` switcher, `1:1 | AR` grid toggle, media type/favorites/documents/screenshots Filter menu with empty-state reset, `PlacesMapView` `Map | Satellite | Grid` mode switcher (Mercator offline vector + street raster tiles, `Satellite` default), keyboard shortcuts (`Space`, `ArrowLeft/Right` focus separate from selection, `F`, `Cmd/Ctrl+I`, `Cmd/Ctrl+Shift+E`, `Cmd/Ctrl+C`, `Delete/Backspace`, `Escape`), and structured search prefixes (`person:`, `place:`, `type:`, `year:`) with pre-fusion SQL filtering.
- **Public Launch, Protected Bug Portal & Buy Me a Coffee *(2026-12-15 — Shipped Live)*:**
  - **Showcase & Auto-Update Server (`website/`, `api/latest.js`):** Deployed darkroom landing showcase, macOS Apple Silicon download portal (`v0.1.1`), Windows `Coming Soon` notice, and live Vercel update manifest (`/api/latest.json`) wired into `auto-updater.ts`.
  - **Private Bug Reports & Anti-Temp-Mail (`api/bugs/`, `BugReportsView.tsx`, `website/#bugs`):** Provisioned private Vercel Blob store (`fotosk-bugs`) with direct presigned photo/video uploads, sanitized `GET /api/bugs` public tracker, disposable-domain + live DNS MX validation, SHA-256 PoW challenge, honeypot, rate limiting, and optional 6-digit Email OTP (`RESEND_API_KEY`).
  - **Buy Me a Coffee & Creator Support (`api/support.js`, `SupportView.tsx`, `website/#support`):** Added live `/api/support` config, allowlisted external browser launcher (`app:open-external`), desktop & web coffee tiers (`https://buymeacoffee.com/yoursexybhavya`), custom darkroom renders, and floating BMC widget.

---

### Queued & Upcoming Features (User Requests)

1. **UI/UX Overhaul & Feature Parity Phases *(Phase-by-phase — [`docs/ROADMAP.md`](./docs/ROADMAP.md))***
   - **Next — Privacy, Face Overlay & Memories:** Touch ID locked `Hidden` / `Recently Deleted`, interactive face bounding-box overlay & merge undo, non-destructive photo/video editor, Memories & Slideshows.

---

## Development & Verification Commands

```bash
npm install
npm run build:helper      # Build Swift native helper (native/macos)
npm run typecheck         # TypeScript check
npm run build             # Build main + preload + Vite renderer

# Verification suites
npm run test:m1           # Core fixes, People batch merge & Copy/Save tests
npm run test:organize     # Phone import & Drive organizer planner/executor/Swift tests
npm run test:phase6       # Face detection & clustering pipeline
npm run test:people-offline
npm run test:readonly     # Verifies zero mutations on source drives

# Package macOS app
npm run package:mac       # Outputs release/mac-arm64/FOTOSK.app
```

For full technical specs and paused roadmap milestones, see [`REVERSE_ENGINEERING_SPEC.md`](./REVERSE_ENGINEERING_SPEC.md), [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md), and [`docs/ROADMAP.md`](./docs/ROADMAP.md).

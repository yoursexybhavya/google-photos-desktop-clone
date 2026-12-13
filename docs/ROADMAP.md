# FOTOSK — Multi-Phase Product & Engineering Roadmap

**Baseline:** Original Phases 0–9 (`IMPLEMENTATION_PLAN.md`) are complete (`docs/checkpoints/PHASE_0_STATUS.md` through `PHASE_9_STATUS.md`).  
**Architecture:** Electron 45 + React 19 + TypeScript + Vite + SQLite WAL (`library.sqlite` with R-Tree & FTS5, `vectors.sqlite` with `sqlite-vec` MobileCLIP-S2) + native Swift helper (`native/macos/`, Apple Vision / CoreML / ImageIO / AVFoundation / DiskArbitration) + Windows Python/ONNX parity (`native/windows/`).  
**Non-Negotiable Invariants:**
1. **Zero Source Drive Mutation:** `/Users/krishnajangid/Pictures/iPhone Photos` and `/Volumes/Photos/Google Photos Organized` are strictly read-only. All indexes, caches, albums, edits, and metadata overrides live solely under `~/Library/Application Support/GooglePhotosClone/`.
2. **Offline-First & Fast:** Local SSD caches (`grid` 256px, `preview` 1600px, `fullview` 2400px, `faces`) keep browsing, search, people, places, copy, and export functional even when external drives are disconnected.
3. **Token-Conscious Delivery:** Execute in scoped sub-phases (`<= 10` modified source files per batch) with mandatory typecheck, build, and automated unit + CDP E2E verification gates between batches.

---

## Phase 1 — Critical Bug Fixes (R2–R6 + Full-App Audit) & Apple Photos Native Overhaul

*Goal: Eliminate classification/count/occlusion/layout defects and replace generic dark UI & animations with native macOS Photos (`Photos.app`) design sensibilities.*

### 1A. Backend, Classification Hygiene, Audit & IPC Foundations *(Milestone M1)*
- **R5 Vision Classification & DB Cleanup:**
  - Replace substring `lower.contains("text")` matching in `native/macos/Sources/VisionAiEngine.swift` (which matched `"textile"` on 902+ items) with exact lowercase identifier sets (`receiptKeys`, `screenshotKeys`, `documentKeys`) and scene/people/face suppression (`VNDetectFaceRectanglesRequest` + OCR `>= 30` char verification).
  - Separate `screenshot` (`docType = "screenshot"`, `isDocument = false`) from documents across `VisionAiEngine.swift`, `src/main/ipc/search-ipc.ts`, `src/main/ai/cli-adapters.ts`, and `src/main/utils/smart-collections.ts` (never marking `media_type = 'video'` as `is_document = 1` or letting polluted `is_document = 1` stay sticky).
  - Bump `SCHEMA_VERSION = 2` (`src/main/db/database.ts`, `schema.sql`) with `idx_faces_cluster`/`idx_faces_media` indices and an idempotent, transactional V2 cleanup scrubbing false-positive document flags without touching genuine receipts/documents/screenshots, albums, faces, or locations.
- **R5 Explore Exact SQL Queries, Suggested Albums & RAG Fix (`src/main/ipc/ai-org-ipc.ts`, `contact-sheets.ts`):**
  - Add `ai:get-category-items` (`getExploreCategoryItems`) sharing exact SQL predicates with `buildExploreSummary` (`is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0`) so `card.count === totalCount === items.length`.
  - Unify `Screenshots` (`is_screenshot = 1 OR doc_type = 'screenshot'`), filter abstract Vision taxonomy hypernyms (`structure`, `material`, `wood processed`, `textile`, `conveyance`, `portal`, `housewares`, `tool`, `machine`, `clothing`, `adult`, `people`, etc.) while keeping meaningful scene tags (`sunset`, `cake`, `food`, `sari`, `flower`, `beach`, `mountain`, `child`), remove the `40`-ID cap in `suggestedAlbums`, and fix `capture_ts_utc * 1000` ms->Date bug.
- **Full-App Audit Fixes (`places-ipc.ts`, `people-ipc.ts`, `timeline-ipc.ts`):**
  - Disambiguate `getCityItems` by optional `region` (`COALESCE(m.place_region, '') = ?`) + GPS non-null check + real `stack_count`.
  - Filter `is_hidden_companion = 0` + real `stack_count` in `getPersonMedia`; filter `is_trashed = 0` in `refreshClusterSummaryAndFts` and sync `person_clusters.face_count` on `timeline:set-trashed`.
- **R2 Lightbox Actions IPCs (`timeline-ipc.ts`, `albums-ipc.ts`, `folder-exporter.ts`, `preload/index.ts`, `platform-bridge.ts`):**
  - Add `media:copy-image` (`clipboard.writeImage`, supporting online originals, HEIC/RAW/rotated/video conversion, and offline cached preview fallback).
  - Add `media:download-item` (`showSaveDialog` + APFS `cp -c -p` / safe copy + cached fallback, honoring `FOTOSK_E2E_SAVE_PATH` & `FOTOSK_E2E_EXPORT_DIR` test hooks).
  - Add `media:reveal-in-finder` (`shell.showItemInFolder`).

### 1B. Native Apple Photos Chrome, Custom Icon, Themes & Motion *(Milestone M2)*
- **R3 Custom FOTOSK Icon:** Replace the generic 4-dot blue SVG in the sidebar header with bundled `resources/icon.png` (`data-testid="app-brand-icon"`).
- **R4 Apple Photos Shell & Design Tokens (`src/main/index.ts`, `styles.css`, `App.tsx`, `icons.tsx`):**
  - Unified macOS `hiddenInset` vibrancy sidebar (`backdrop-filter`), remove redundant top header bar, adopt neutral macOS charcoal (`#1c1c1e`) & alabaster (`#ffffff`/`#f5f5f7`) palettes with Apple System Blue (`#0a84ff`/`#007aff`), SF Pro typography (`-apple-system`), tabular numerals, and critically damped motion (`cubic-bezier(0.22, 1, 0.36, 1)`) respecting `prefers-reduced-motion`.
  - Remove generic `.stagger` overshoot animations; fix `.lb-btn` flex alignment and `.maplibregl-marker-covered` occlusion CSS.

### 1C. Lightbox Actions, Alignment & Explore/Timeline Polish *(Milestone M3)*
- **R2 Lightbox & Inspector (`LightboxModal.tsx`, `InfoPanel.tsx`):**
  - Expose direct Copy Image, Download/Export, and Location quick-action buttons with non-overlapping vertical/horizontal alignment and theme-aware Inspector (`InfoPanel`).
- **R5 View Routing & Consistency (`ExploreView.tsx`, `TimelineView.tsx`, `AskPhotosView.tsx`, `UtilitiesView.tsx`):**
  - Route Explore category cards to exact SQL `ai:get-category-items` results; add Smart Album creation toast; enable cross-bucket Timeline Lightbox navigation; wire `onMutated` callbacks on `AskPhotosView` and `PlacesMapView` drawers; verify Utilities alignment.

### 1D. 3D Globe Back-Side Occlusion & Hit-Testing *(Milestone M4)*
- **R6 3D Horizon Culling (`PlacesMapView.tsx`):**
  - Compute 3D spherical dot-product horizon visibility against camera center before `declusterForScreen`, sync markers via `move` RAF, enforce `opacityWhenCovered: 0` / `.maplibregl-marker-covered` (`opacity: 0; pointer-events: none`), block hover/click hit-testing on far-side pins (e.g., India hidden when rotated to South America), and remove dead `PlacesDirectoryView.tsx`.

---

## Phase 2 — Apple Photos & Google Photos Library, Inspector & Discovery Parity *(Milestone M5)*

*Goal: Match core day-to-day browsing, filtering, metadata editing, and keyboard ergonomics of macOS Photos.app and Google Photos.*

- **Library Browsing Levels & Grid Modes:**
  - Segmented `Years | Months | Days | All Photos` switcher (`TimelineView.tsx`) aggregating SQLite date buckets cleanly for 25k+ items.
  - Square (`1:1`) vs. Aspect Ratio (`ar`) grid toggle + Filter menu (`All Items`, `Favorites`, `Photos`, `Videos`, `Screenshots`, `Documents`).
- **Places Mode Switcher:**
  - Segmented `Map | Satellite | Grid` pill in `PlacesMapView.tsx` switching vector basemap, satellite imagery, and full-width place grid cleanly.
- **Non-Destructive Editable Metadata & HUD Inspector:**
  - Editable Title, Caption/Description, Keywords, and Date/Time offset persisted in SQLite (`media_items` / `ai_annotations` + FTS5 index) without touching read-only source files.
  - `Cmd+I` floating HUD / docked Inspector + `Reveal in Finder` action button.
- **Keyboard Shortcuts & Structured Search:**
  - `Space` (open/close Lightbox), `Left/Right` (navigate), `F` (Favorite), `Cmd+C` (Copy Image), `Cmd+I` (Toggle Info), `Cmd+Shift+E` (Download/Export), `Delete`/`Backspace` (Move to Trash).
  - Structured search prefixes (`person:`, `place:`, `type:video|photo|screenshot|receipt`, `year:YYYY`) parsed into SQL + FTS5 filters before semantic RRF fusion.

---

## Phase 3 — Smart Albums, Privacy & People Intelligence

*Goal: Power-user organization, privacy locking, and complete People management.*

- **Smart Albums Engine:**
  - Rule builder UI + live SQL evaluator backed by `albums.is_smart = 1` and `albums.smart_rule_json` (combining person, place, media type, camera, date range, favorite, and AI tag predicates).
- **Touch ID Locked `Hidden` & `Recently Deleted`:**
  - `is_hidden` collection + Touch ID (`LAContext` in `native/macos/`) / macOS keychain fallback gate for `Hidden` and `Recently Deleted`; 30-day auto-purge schedule + explicit `Empty Trash` confirmation.
- **People Face Overlay & Merge Undo:**
  - Interactive bounding-box overlay (`faces.bbox_norm_json`) inside Lightbox (`Click to Name` / reassign unknown faces directly from photo view), favorite person pinning to top, and Undo Merge UI using `cluster_merges.undone_at`.

---

## Phase 4 — Non-Destructive Photo & Video Editor

*Goal: Full non-destructive editing stored in SQLite, baked only upon explicit export.*

- **Edit Recipe Schema:** New `media_edits` table (`adjustments_json`, `crop_json`, `filter_id`, `updated_at`) — source originals stay untouched.
- **Adjustments & Live Preview:** Crop/Straighten/Rotate/Flip, Light (Exposure, Brilliance, Highlights, Shadows, Contrast, Brightness), Color (Saturation, Vibrance, Warmth, Tint), B&W, Auto-Enhance, and Apple-style Preset Filters rendered at 60fps via WebGL2 / CSS filters with press-and-hold `M` (`Compare Original`).
- **Edit Clipboard & Export Baking:** `Copy Edits` / `Paste Edits`, `Revert to Original`, and CoreImage/`ffmpeg` export pipeline offering `Export Modified` vs. `Export Unmodified Original`, plus Video `Export Still Frame` and Live Photo still extraction.

---

## Phase 5 — Memories, Slideshows & Cross-Platform Parity

*Goal: Automated storytelling and complete macOS/Windows parity.*

- **Local Memories Generator:** Zero-cloud "On This Day", multi-day Trips (geo + temporal clustering), and People spotlights honoring `person_clusters.hide_mode`.
- **Slideshow Player:** Fullscreen playback with subtle Ken Burns pan/zoom (disabled when `prefers-reduced-motion: reduce`), configurable pacing, and keyboard controls.
- **Windows Worker Parity:** Mirror new Vision suppression, Touch ID/credential gate abstraction, and CoreImage/ffmpeg edit-baking contracts in `native/windows/worker/`.

---

## Verification Matrix

| Gate | Command / Method | Pass Criteria |
|---|---|---|
| Native Swift Helper | `swift build -c release --package-path native/macos && npm run build:helper` | Zero errors; release + debug binaries updated |
| Typecheck & Bundle | `npm run typecheck && npm run build` | Zero TypeScript or Vite bundling errors |
| Backend & Audit Tests | `npm run test:db && npm run test:location && npm run test:phase4 && npm run test:phase5 && npm run test:phase6 && npm run test:phase7a && npm run test:phase7b` | All suites exit `0` |
| Source Integrity | `npm run test:readonly` | `sourceMutations === 0` on source folders |
| E2E Suite (CDP) | `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron tests/e2e_suite/.build/runner.cjs --tier=1,2,3,4` | 100% pass with isolated `GPHOTOS_DATA_DIR` |
| Live App Verification | `npm run package:mac` + launch `/Applications/FOTOSK.app` | Visual & CDP parity with `Photos.app` |

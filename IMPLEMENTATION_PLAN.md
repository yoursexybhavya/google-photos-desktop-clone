# Google Photos Desktop Clone — Token-Budgeted Phased Implementation Plan

**Document Scope:** Architecture selection, explicit platform scope boundaries, Gemini Pro session/token-budgeting methodology, sequential Phase 0–9 build specification, dependency DAG, and R1–R4 traceability matrix.  
**Requirements Covered:** R2 (Token-Budgeted Phased Plan, Mac-First + Later Windows, Zero Mobile), R3 (Google Photos-Style Experience & In-Place External Drive Indexing), R4 (No-API-Key Face Recognition & AI Organization + Optional API Key).  
**Constraint Notice:** This is a planning-only artifact. No application source code is written during this run.

---

## 1. Architecture & Verified Tech Stack Selection

### 1.1 Machine Environment Grounding (Verified 2026-12-06)

| Component | Verified Local State | Architectural Decision |
|---|---|---|
| **OS & Silicon** | `macOS 27.3` (`26C5056a`), `arm64` (Apple Silicon) | Mac-first delivery exploiting Apple Neural Engine (ANE), Metal, Apple Vision, `ImageIO`, `AVFoundation`, and `DiskArbitration`. |
| **Apple Toolchain** | Xcode `27.2` (`27B52`), Swift `6.4.2` (`/usr/bin/swift`) | Build a compiled **Swift Native Helper** (`gphotos-macos-helper`) for `DiskArbitration`, `ImageIO` (HEIC/16-bit DNG RAW/EXIF), `AVFoundation`, and Apple Vision (`VNDetectFaceRectanglesRequest`, `VNRecognizeTextRequest`, `VNClassifyImageRequest`). |
| **JS / Desktop Runtime** | Node `v26.7.0`, npm `11.19.0`, Bun `1.4.2` (`cargo`/`rustc` & `pnpm` **NOT installed**) | Use **Electron + React + TypeScript + Vite** with `npm` (not Tauri/Rust, avoiding missing `cargo` toolchain friction, and cleanly portable to Windows in Phase 9). |
| **Database** | `sqlite3 3.54.0` (`/usr/bin/sqlite3`) | Local WAL-mode SQLite (`better-sqlite3` compiled once for Electron ABI; unit tests run under `ELECTRON_RUN_AS_NODE=1`) with built-in **R-Tree**, **FTS5**, and `sqlite-vec` (`vec0`) stored strictly on internal SSD. |
| **Media CLI** | `ffmpeg 9.0.2` (`ffprobe` present; `exiftool` **NOT installed**) | Rely on native `ImageIO`/`AVFoundation` (Swift) and `ffmpeg`/`ffprobe` (for `.3gp` and non-web video codec remux/transcode) — never shell out to missing `exiftool`. |
| **Python / ML** | Python `3.15.0`, `uv 0.12.15` | macOS core vision runs natively in Swift + CoreML / `onnxruntime-swift` (`arm64`) without runtime Python fragility; offline model conversion (`scripts/prepare-models.py`), geo-asset building (`scripts/build-geo-assets.py`), and Phase 9 Windows ONNX sidecar pin Python `3.11`/`3.12` via `uv` because `3.15` lags C-extension ML wheels. |
| **Local AI CLIs (No API Key)** | `codex-cli 0.154.0` (authenticated), `ollama 0.33.3` (`macguard-ai`, `qwen2.5:3b`), `claude 2.1.266` (`loggedIn: false`), `gemini` CLI (not installed) | Tier B CLI adapter auto-probes installed CLIs (`codex`, `claude`, `ollama`), invokes only authenticated/running providers, and degrades gracefully to Tier A on-device Vision/MobileCLIP when none are logged in. |

### 1.2 Decoupled Cross-Platform Architecture (`PlatformBridge` Contract)

```text
+-------------------------------------------------------------------------+
| Electron Renderer (React + TypeScript + Vite + MapLibre GL)             |
|   Timeline (Justified Grid + Scrubber) | Places | People | Albums | AI  |
+------------------------------------+------------------------------------+
                                     | Typed IPC (contextBridge)
                                     v
+-------------------------------------------------------------------------+
| Electron Main Process (Electron Node ABI)                               |
|   - SQLite Manager (library.sqlite WAL, vectors.sqlite, gazetteer.sqlite)|
|   - Local Media HTTP Bridge (127.0.0.1:<port> — token-gated, Range 206, |
|     JPEG thumbnails + on-demand H.264/AAC transcode fallback)           |
|   - Job Queue & Incremental Fast-Reconnect Orchestrator                 |
|   - AI Coordinator (Tier A On-Device | Tier B CLI Sheets | Tier C API)  |
+------------------------------------+------------------------------------+
                                     | JSON-RPC / NDJSON over stdio
             +-----------------------+-----------------------+
             | macOS (Phases 0–8)                            | Windows (Phase 9)
             v                                               v
+----------------------------------------+    +----------------------------------------+
| Swift Helper (gphotos-macos-helper)    |    | Windows Helper (C#/WinRT + uv Py 3.12) |
| - URLResourceValues + DiskArbitration  |    | - WMI / WM_DEVICECHANGE Volume UUID    |
| - ImageIO (HEIC/DNG/JPEG) + AVFoundation|   | - Pillow / pillow-heif / rawpy / ffprobe|
| - Apple Vision (Faces/OCR/Classify)    |    | - ONNX Runtime (InsightFace/CLIP/OCR)  |
| - CoreML / ORT (ArcFace, MobileCLIP-S2)|    | - Windows Credential Locker            |
+----------------------------------------+    +----------------------------------------+
```

---

## 2. Explicit Scope Boundaries

1. **Mac-First Desktop Delivery (Phases 0–8)**: Primary development, native Swift helper, Apple Silicon CoreML/Vision acceleration, and macOS `.app`/`.dmg` packaging are completed and hardened first.
2. **Windows Desktop Parity in Dedicated Phase 9**: Windows 10/11 support is intentionally deferred to **Phase 9**, swapping only the `PlatformBridge` helper (Win32/WMI volume UUID watcher + Python 3.12/ONNX + WIC/Pillow/ffmpeg worker) while reusing 100% of the React UI, SQLite schema, R-Tree/S2 map, and fast-reconnect logic.
3. **Zero Mobile Targets (Explicit Non-Goal)**: iOS, iPadOS, Android, React Native, Expo, Capacitor, and cloud sync servers are **strictly excluded**.
4. **Read-Only Source & External Drive Guarantee**: Source directories and external drives (including read-only NTFS `fskit` mounts like `/Volumes/Photos`) are **never** modified, moved, renamed, or written to. All indexes, thumbnails, face crops, and vectors live locally on the internal SSD (`~/Library/Application Support/GooglePhotosClone/`).

---

## 3. Gemini Pro Session & Token-Budget Methodology

To guarantee each implementation phase can be executed cleanly within a single **Gemini Pro session** without context rot or lost work if tokens expire mid-session:

### 3.1 Per-Phase Resource Ceilings
- **Max Input Context Budget**: `<= 55,000` tokens per session (keeping active files read + spec excerpts + diffs well inside Gemini Pro's high-accuracy zone).
- **Max Output / Generation Budget**: `<= 18,000` tokens per session.
- **File & LOC Cap**: `<= 10` new/modified source files (excluding root build/scaffold dotfiles `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`, and vendored third-party C headers) and `<= 1,500–2,200` new LOC per phase.
- **Context Loading Discipline**: At the start of Phase `N`, read *only* `README.md`, the Phase `N` section of `IMPLEMENTATION_PLAN.md`, the relevant section of `REVERSE_ENGINEERING_SPEC.md`, and `PHASE_<N-1>_STATUS.md` — never load unrelated future phases or full binary logs.

### 3.2 Mandatory Checkpoint & 75%-Budget Split Rule
1. **End-of-Phase Atomic Commit**: Every phase concludes by running its objective verification suite, creating a clean `git commit` tagged `phase-<N>-complete`, and writing `docs/checkpoints/PHASE_<N>_STATUS.md` (recording exact commit SHA, test outputs, schema version, and known caveats).
2. **75% Token-Budget Split Rule**: If a session approaches ~75% of its token/context window before all exit criteria pass:
   - Stop adding new features at the nearest clean module/interface boundary.
   - Run partial unit tests for completed modules.
   - Commit WIP to branch `wip/phase-<N>` (or stage clean checkpoint) and write `docs/checkpoints/PHASE_<N>_PARTIAL.md` listing completed vs. remaining deliverables and exact next command so a fresh Gemini Pro session resumes seamlessly in `< 5k` tokens.

---

## 4. Sequential Implementation Phases (Phase 0 – Phase 9)

---

### Phase 0: Workspace, Repo, Electron+React+SQLite Foundation & Platform Abstraction Contract
- **Goal**: Initialize the git repository, Electron + React + TypeScript + Vite desktop shell, WAL-mode SQLite schema bootstrapper (`library.sqlite` + `vectors.sqlite` `vec0`), centralized FTS5 row synchronizer, and the OS-agnostic `PlatformBridge` NDJSON interface (Mac-first implementation stubbed/compiled with Swift `6.4.2`).
- **Prerequisites**: None (root phase).
- **Deliverables**:
  - Root scaffold config (excluded from the 10-source-file cap): `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore` (excluding local test caches/models), and vendored single-header C `native/macos/Sources/Cxxhash/xxhash.h` (zero-network dependency for `XXH3-128`).
  - `src/shared/platform-bridge.ts`: Typed TypeScript contracts for `VolumeEvent`, `ScanEntry`, `MediaMetadata`, `ThumbRequest`/`ThumbResult` (`thumb`), `VisionFaceResult`, `VisionOcrResult`, `VisionClassifyResult` (`classify`), `EmbedResult`, and `TextEmbedRequest`/`TextEmbedResult` (`text_embed`) — with `thumb`, `classify`, and `text_embed` stubbed as `not_implemented` until Phases 2 and 7A.
  - `src/main/db/schema.sql`, `src/main/db/database.ts`, & `src/main/db/fts-sync.ts`: Initializes BOTH `library.sqlite` (all tables from `REVERSE_ENGINEERING_SPEC.md` §5.2: `volumes`, `watch_roots`, `media_items` with `fs_mtime_ns`/`fs_birthtime_ns`/`exif_json`, `media_stacks`, `albums`, `album_items`, `person_clusters`, `faces`, `face_constraints` with `CHECK (face_id_a < face_id_b)`, `cluster_merges`, `ai_annotations`, `fts_media` keyed by `rowid = media_items.rowid`, `media_rtree`, plus migration version table) AND `vectors.sqlite` (`CREATE VIRTUAL TABLE vec_media USING vec0(media_rowid INTEGER PRIMARY KEY, embedding float[512] distance_metric=cosine)`). Exports centralized `rebuildFtsRow(mediaId)` for Phases 1, 5, 6, 7A, and 7B.
  - `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/App.tsx`: Electron window shell with left navigation rail skeleton (`Photos`, `Explore`, `Places`, `People`, `Albums`, `Utilities`, `Drives`) reusing light/dark CSS token conventions from `claude-photo-sorter/dashboard/tokens.css`.
  - `native/macos/Package.swift` (exposing `Cxxhash` C target + `HelperMain`) & `native/macos/Sources/HelperMain.swift`: Compilable Swift `6.4.2` CLI responding to `ping` and `version` over stdio JSON-RPC (and returning `not_implemented` for unimplemented phase methods).
  - `tests/db-schema.test.ts`: Schema + `fts-sync` + `vectors.sqlite` unit test suite executed under **`ELECTRON_RUN_AS_NODE=1`**.
- **Key Constraints & Reuse Notes**:
  - Replaces `claude-photo-sorter`'s flat JSON (`dashboard/data/*.json`) with SQLite `WAL` mode from day 1.
  - Native addons (`better-sqlite3`, `sqlite-vec`) are compiled once against Electron's ABI (`@electron/rebuild`); running unit tests via `ELECTRON_RUN_AS_NODE=1` avoids Node `v26.7.0` (`ABI 147`) vs Electron ABI mismatch.
  - Uses `npm` + Electron + Swift (no `cargo`/`rustc`, no `pnpm`). Zero mobile build targets.
- **Session & Token Budget**:
  - Est. Input: ~28k tokens | Est. Output: ~12k tokens | Max Source Files: 10 (excluding root config dotfiles & vendored `xxhash.h`) | Max New LOC: ~1,300.
  - Single-session feasibility: Pure scaffolding, schema DDL, and minimal shell + Swift `ping` compile cleanly in one session.
  - Checkpoint: `git commit` (`phase-0-complete`) + `docs/checkpoints/PHASE_0_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. `npm run typecheck && npm run build` exits `0`.
  2. `swift build --package-path native/macos` compiles cleanly with Swift `6.4.2` (including `Cxxhash` target).
  3. Running `ELECTRON_RUN_AS_NODE=1 npx tsx tests/db-schema.test.ts` (or compiled JS via Electron binary) creates `library.sqlite` and `vectors.sqlite` in a temp AppSupport test folder, verifies `PRAGMA journal_mode = wal`, confirms `media_rtree`, `fts_media`, `cluster_merges`, `face_constraints` (`CHECK`), and `vec_media` (`vec0`) accept insert+query, verifies `EXPLAIN QUERY PLAN DELETE FROM fts_media WHERE rowid = ?` uses `VIRTUAL TABLE INDEX 0` (no full scan), and asserts zero files are written outside the AppSupport folder.
  4. Electron headless smoke launch opens renderer, receives `pong` from `gphotos-macos-helper` via `PlatformBridge`, and exits cleanly.

---

### Phase 1: Native macOS Drive Watcher (`URLResourceValues` + `DiskArbitration`) & In-Place Incremental Indexer
- **Goal**: Implement automatic external drive detection via `URLResourceValues` + `DiskArbitration`, Volume UUID tracking, magic-byte MIME sniffing, binary EXIF/QuickTime/Takeout metadata extraction, and the 4-step fast-reconnect engine — completely read-only on source paths.
- **Prerequisites**: `Phase 0`.
- **Deliverables**:
  - `native/macos/Sources/DriveWatcher.swift`: Resolves watch-root volume metadata via `URL(fileURLWithPath: path).resourceValues(forKeys: [.volumeURLKey, .volumeUUIDStringKey, .volumeIsInternalKey, .volumeIsReadOnlyKey, .volumeNameKey])` before passing only `volumeURL` mount roots to `DiskArbitration` (`DARegisterDiskAppearedCallback`/`DisappearedCallback`) + `NSWorkspace`; classifies external drives via `volumeIsInternal == false` (never `kDADiskDescriptionMediaRemovableKey`, which is `0` on `/Volumes/Photos` USB HDD) and normalizes `relative_root_path` relative to `volumeURL.path`.
  - `native/macos/Sources/MetadataExtractor.swift`: Case-insensitive extension normalization (`.3gp`/`.3GP`), magic-byte sniffer (first 32 bytes for JPEG/PNG/HEIC/DNG/MP4/MOV/GIF/WEBP/3GP), `ImageIO` (`CGImageSourceCopyPropertiesAtIndex` reading `DateTimeOriginal`, `OffsetTimeOriginal`, `GPSInfo`, `Orientation`, `Make`/`Model`, plus full `exif_json` lens/ISO/aperture/shutter/focal/flash/color-space), `AVFoundation` (`AVURLAsset` `creationDate` + ISO-6709 location + duration), and `XXH3-128` partial hash (`64KB head + mid + tail + size`) via vendored `Cxxhash`.
  - `src/main/indexer/walk.ts`, `timestamp-chain.ts`, `takeout-sidecar.ts`, `fast-reconnect.ts`, `src/main/ipc/drives-ipc.ts`: File walker skipping `._*` AppleDouble and `.DS_Store`; 7-step timestamp fallback chain where `fs_mtime_ns`/`fs_birthtime_ns` are stored strictly for delta checks and **omitted from automatic `capture_ts_utc` assignment** (items without embedded/sidecar/filename dates map to `capture_ts_utc = NULL, date_source = 'undated'`; optional disabled-by-default UI toggle still excludes `Undated/`/`Screenshots/`/`Documents/`/`Downloads*` ancestors); optional Takeout `.json` sidecar parser; 4-step fast-reconnect using in-memory `pendingVerificationIds` set; `rebuildFtsRow(mediaId)` population.
  - `src/renderer/features/drives/DrivesView.tsx` & `tests/indexer-phase1.test.ts`: Drives management UI panel to add watch roots and view online/offline volumes + Phase 1 verification test suite.
- **Key Constraints & Reuse Notes**:
  - Directly resolves `claude-photo-sorter`'s `0/2930` `taken`/`geo` gap, `12` skipped `.dng` RAW files, `bad_magic` `.PNG`/`.HEIC` files, NTFS Spotlight `1970-01-01` failure, and NTFS Dec 2026 `st_mtime` trap on `Undated/` folders.
  - Never uses `exiftool` (not installed) and never writes to source volumes.
- **Session & Token Budget**:
  - Est. Input: ~38k tokens | Est. Output: ~15k tokens | Max Files: 9 | Max New LOC: ~1,900.
  - Single-session feasibility: Focused purely on ingestion, metadata, and drive events without UI grid or AI complexity.
  - Checkpoint: `git commit` (`phase-1-complete`) + `docs/checkpoints/PHASE_1_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. **Read-Only & Format Integrity Test on `~/Pictures/iPhone Photos` (read-only)**: Indexes all `2,942` media items (excluding `_iphone_manifest.json`, including all **12 `.dng` RAWs** and **3 `.3gp` videos**), resolves Data volume UUID (`CDF72B92-...`) and `relative_root_path` (`Users/krishnajangid/Pictures/iPhone Photos`) cleanly, achieves `>= 85%` non-null `capture_ts_utc` and `>= 70%` GPS coverage on camera photos, populates `exif_json`, and confirms EXIF orientations `6`/`8` swap `width`/`height`.
  2. **NTFS Read-Only, `bad_magic`, & `Undated/` Test on `/Volumes/Photos/Google Photos Organized` (if mounted, else deterministic read-only DMG fixture)**: Classifies `/Volumes/Photos` (`382F3044-...`) as `is_external = 1` despite `mediaRemovable == 0`, indexes `2,502` media items (excluding `_recovery_manifest.json`), decodes all **16 `bad_magic` files** via sniffed `image/jpeg` MIME, maps all non-EXIF **`Undated/` items (`190` files across `Documents/Undated`, `Downloads & Saved/Undated`, `Screenshots/Undated`, `Videos/Undated`) cleanly to `capture_ts_utc = NULL, date_source = 'undated'`** (despite Dec 2026 NTFS `st_mtime`), and passes `assertDriveUnmodified()` (zero writes/mtimes touched).
  3. **Fast-Reconnect Benchmark**: Simulating unmount (`presence_state = 'drive_offline'`) and remount of the ~2,502-item catalog completes Step 1–2 stat reconciliation in **`< 2.0 seconds`** with **0** files re-hashed or re-parsed, preserves `CHECK (presence_state IN ('online','drive_offline','missing'))`, and moving 5 test files preserves their `media_id` via `partial_hash_xxh3`.

---

### Phase 2: Multi-Tier Thumbnail/Preview Cache, Tokenized Media Server & Multi-Asset Stacking
- **Goal**: Build the local SSD multi-tier thumbnail/preview cache (`256px` `public.jpeg` grid + `1600px` JPEG preview + on-demand video transcode cache), token-gated `127.0.0.1` HTTP media server with `Range 206` streaming and H.264+AAC transcode fallback for non-web codecs, and guarded pairing for Live Photos (`.heic+.mov`/`.mp4`), `^([A-Za-z0-9_]+?)E(\d+)$` edited pairs, and RAW+JPEG/HEIC pairs.
- **Prerequisites**: `Phase 1`.
- **Deliverables**:
  - `native/macos/Sources/ThumbGenerator.swift`: Orientation-corrected (`EXIF 1..8`) thumbnail/preview renderer encoding **`public.jpeg`** via `ImageIO` (`256px` grid `q=0.78`, `1600px` preview `q=0.85`, with hardware HEIC/DNG decoding — never `org.webmproject.webp` which returns `nil` on macOS `ImageIO`) + `AVAssetImageGenerator` for video posters (`ffmpeg` fallback for `.3gp`/exotic codecs).
  - `src/main/cache/thumb-cache.ts`: Sharded SSD cache manager (`cache/grid/<shard2>/<media_id>.jpg`, `cache/preview/<shard2>/<media_id>.jpg`, `cache/transcode/<shard2>/<media_id>.mp4`), concurrency-bounded worker pool, and configurable LRU cap for `1600px` previews while pinning offline external-drive previews.
  - `src/main/media-server.ts` & `src/main/cache/video-transcoder.ts`: Token-protected local `127.0.0.1` HTTP server (requiring per-launch cryptographic 256-bit `?token=` or `X-Media-Token` header, returning `401 Unauthorized` otherwise) mirroring `lh3` semantics (`/media/:media_id?tier=grid|preview|original&token=...`), HTTP `206` byte-range streaming, on-demand `ffmpeg`/`AVFoundation` H.264+AAC remux/transcode fallback for non-web-playable video streams (`mjpeg + pcm_mulaw` like `100_3575.MOV`, `hevc + apple_apac` like `IMG_2068.MOV`, `hevc + pcm_s16le` like `IMG_2068.MP4`, `.3gp`/`.3GP` like `UFFI5382.3GP`), and graceful offline fallback to cached `preview`.
  - `src/main/indexer/pairing.ts` & `tests/media-phase2.test.ts`: Live Photo linker requiring `(volume_id, parent_dir, stem)` AND `duration_ms <= 5000` AND (`abs(photo_ts - video_ts) <= 5s` OR matching `com.apple.quicktime.content.identifier`); generalized edited-pair stacker (`^([A-Za-z0-9_]+?)E(\d+)$` -> `$1$2` with EXIF delta `<= 2s` OR no-EXIF `pHash <= 12`/aspect match); RAW+JPEG/HEIC stacker updating `live_companion_id`, `stack_id`, and `is_hidden_companion`.
- **Key Constraints & Reuse Notes**:
  - Ports and hardens `claude-photo-sorter/scripts/server.py:277-323` (`Range 206` + HEIC transcode) while eliminating `shutil.rmtree` cache wipes (`scan.py:35-38`).
- **Session & Token Budget**:
  - Est. Input: ~36k tokens | Est. Output: ~14k tokens | Max Files: 8 | Max New LOC: ~1,650.
  - Single-session feasibility: Self-contained media pipeline + token-gated HTTP server + deterministic SQLite pairing pass.
  - Checkpoint: `git commit` (`phase-2-complete`) + `docs/checkpoints/PHASE_2_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. Integration test generates `256px` `public.jpeg` thumbnails for sample rotated HEIC (`orientation=6`), 16-bit `.DNG`, `.PNG`, `.MP4`, `.3GP` (`UFFI5382.3GP`), and `bad_magic` JPEG-in-`.HEIC` files; verifies output image pixel dimensions match `media_items.width / height` orientation.
  2. HTTP server test asserts missing/wrong token returns `401 Unauthorized`, `GET /media/:id?tier=grid&token=...` returns `200 image/jpeg` (`<25 KB`), `Range: bytes=0-1023` on `.mp4` and transcoded `100_3575.MOV` / `IMG_2068.MOV` / `UFFI5382.3GP` returns `206 Partial Content` with web-playable `avc1`+`mp4a`, and with volume marked `is_online = 0`, `tier=grid` & `tier=preview` still return `200` from local SSD cache.
  3. Pairing test verifies all `18` `.heic+.mov` pairs in `~/Pictures/iPhone Photos`, `IMG_E2484`+`IMG_2484`, `AAHUE8683`+`AAHU8683`, `ABTDE6438`+`ABTD6438`, `IMG_E2434.HEIC+.MOV`, and `.dng+.jpg/.heic` pairs collapse cleanly; verifies `IMG_2068.MP4` (`1.91s`) pairs with `IMG_2068.HEIC` while `IMG_2068.MOV` (`5.69s`, 4 months later) remains a standalone video; and verifies `271` `.heic+.mp4` pairs in `/Volumes/Photos/Google Photos Organized` link without false stem collisions (`IMG_2293`).

---

### Phase 3: Google Photos-Style Timeline UI, Virtualized Scrubber & Lightbox
- **Goal**: Deliver the core Google Photos desktop browsing experience: justified aspect-ratio photo timeline grouped by date, virtualized year/month right-edge scrubber with `heightDelta` correction, `Undated` bucket, and full-screen Lightbox with Live Photo playback, EXIF Info drawer, keyboard shortcuts, and offline-drive status badges.
- **Prerequisites**: `Phase 2`.
- **Deliverables**:
  - `src/renderer/features/timeline/justified-layout.ts`: Pure row-packing layout engine using `aspect_ratio` + section bucket height estimator (`count * avgRowHeight`) with single-frame `heightDelta` correction.
  - `src/renderer/features/timeline/TimelineView.tsx` & `DateScrubber.tsx`: Virtualized scroll container (`@tanstack/react-virtual` or custom windowing), sticky date headers (`Today`, `Feb 10, 2025 — Jodhpur`), zoom density control (`Z`/`+`/`-`), multi-select (`X`), `LIVE` / `RAW` / `Drive Offline` badges.
  - `src/renderer/features/lightbox/LightboxModal.tsx` & `InfoPanel.tsx`: Full-screen viewer (`ArrowLeft`/`ArrowRight`/`Escape`, `F` favorite, `I` info drawer reading `media_items.exif_json` for camera/lens/ISO/aperture/shutter/focal length/color space, `Shift+A` archive, `#` virtual trash, `Shift+/` shortcuts help), Live Photo hover/toggle video player, RAW/Original stack switcher, and coordinates drawer.
  - `src/main/ipc/timeline-ipc.ts`: Cursor/bucket SQLite queries returning compact 40-byte-equivalent item descriptors + `year_month_counts`.
- **Key Constraints & Reuse Notes**:
  - Replaces `claude-photo-sorter/dashboard/app.js` 3-column sorting board; retains keyboard-shortcut parity with `photos.google.com` (`X`, `F`, `I`, `#`, `Shift+A`, `Z`, `ArrowLeft/Right`).
- **Session & Token Budget**:
  - Est. Input: ~40k tokens | Est. Output: ~16k tokens | Max Files: 9 | Max New LOC: ~1,900.
  - Single-session feasibility: Frontend timeline/lightbox components + read/toggle IPC; no map, face, or AI UI yet.
  - Checkpoint: `git commit` (`phase-3-complete`) + `docs/checkpoints/PHASE_3_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. Unit tests for `justified-layout.ts` verify zero horizontal overflow, exact row height conservation across mixed portrait/landscape/panorama aspect ratios, and `heightDelta` convergence without negative scroll jumps.
  2. Synthetic 50,000-item SQLite benchmark verifies `timeline:get-buckets` + `timeline:get-range` IPC round-trip takes `< 25 ms` and renders 60fps scroll in Playwright/Electron E2E.
  3. E2E test verifies Live Photo playback, `IMG_E*`/`AAHUE*` stack toggle, `I` info panel rendering (`Apple iPhone 16`, `+05:30`, `exif_json` lens/ISO/aperture, dimensions), and offline-drive badge behavior when a drive is disconnected.

---

### Phase 4: Virtual Albums, Smart Collections & Optional Non-Destructive APFS Export
- **Goal**: Implement virtual many-to-many Albums, Google Photos-style Smart & Utility Collections (`Favorites`, `Archive`, `Trash`, `Videos`, `Screenshots`, `Documents & Receipts`, `Recently Added`), and an explicit optional APFS-clone export utility.
- **Prerequisites**: `Phase 3`.
- **Deliverables**:
  - `src/main/ipc/albums-ipc.ts`: CRUD for `albums` & `album_items` (create, rename, set cover, add/remove multi-selected items, reorder custom sort, soft-trash/restore/archive).
  - `src/main/utils/smart-collections.ts`: Deterministic baseline detectors for `Screenshots` (filename/PNG device resolution/UserComment) and `Videos` (`media_type='video'`), plus extensible hooks for Phase 7A AI document/receipt classification (`is_document = 1`).
  - `src/main/export/folder-exporter.ts`: Optional user-invoked *"Export Album to Folder"* using `cp -c -p` on same-volume APFS (`fs.copyFile` fallback cross-volume) with collision-safe naming and progress events.
  - `src/renderer/features/albums/AlbumsView.tsx`, `AlbumDetailView.tsx`, `UtilitiesView.tsx`, `AddToAlbumModal.tsx`: Album grid, shared justified timeline reuse, and export dialog.
- **Key Constraints & Reuse Notes**:
  - Explicitly replaces `claude-photo-sorter/scripts/apply.py`'s mandatory copy workflow with zero-write virtual albums, while reusing `apply.py:61-64`'s `cp -c` APFS clone idea strictly as an opt-in export utility.
- **Session & Token Budget**:
  - Est. Input: ~34k tokens | Est. Output: ~13k tokens | Max Files: 9 | Max New LOC: ~1,500.
  - Single-session feasibility: Clean CRUD + reusable Timeline grid component + small exporter helper.
  - Checkpoint: `git commit` (`phase-4-complete`) + `docs/checkpoints/PHASE_4_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. SQLite test proves adding 100 items to 5 albums adds `0` bytes to source directories and deleting/trashing an item removes it from all album queries automatically.
  2. Export integration test copies a 10-item album from `~/Pictures/iPhone Photos` (APFS) to a temp APFS folder using `cp -c` without touching originals, and falls back gracefully when exporting from an external/cross-volume source.
  3. UI E2E test covers multi-select -> *Add to Album* -> *Set Cover* -> *Archive* (hidden from main timeline) -> *Trash* -> *Restore*.

---

### Phase 5: Mapping System & Places View (SQLite R-Tree + S2 Clustering + Offline Gazetteer)
- **Goal**: Build Google Photos' `/places` interactive map, density heatmap, zoom-level cluster bubbles, synchronized viewport photo strip, `Country > Region > City` Places directory, and optional low-confidence estimated-location hints for non-geotagged items.
- **Prerequisites**: `Phase 3` (uses Timeline grid/Lightbox; independent of Phase 4 Albums, though runs sequentially after Phase 4 in session order).
- **Deliverables**:
  - `scripts/build-geo-assets.py`: Offline asset builder (pinned via `uv` Python `3.11`/`3.12`) generating `gazetteer.sqlite` (Natural Earth Admin-0/1 polygons + GeoNames `cities1000`), lightweight zoom `0–6` Natural Earth vector `.pmtiles` (`assets/basemap-z0-6.pmtiles`, ~15–30 MB), and offline font glyph PBFs (`assets/glyphs/`) with SHA-256 checksums.
  - `src/main/geo/s2-geometry.ts` & `gazetteer.ts`: Pure TypeScript/Swift 64-bit S2 Cell ID encoder (`L4`, `L8`, `L12`, `L15`), `gazetteer.sqlite` loader, and `<1 ms` offline reverse-geocoder populating `place_country`, `place_region`, `place_city` and syncing `fts_media` via `rebuildFtsRow(mediaId)`.
  - `src/main/geo/estimated-location.ts`: Opt-in estimator assigning `estimated_temporal` (`±30 min` neighbor) or `estimated_folder` (folder city match, e.g., `Jodhpur`) without overwriting `geo_source = 'exif'`/`'quicktime'`.
  - `src/main/ipc/places-ipc.ts`: `media_rtree` bounding-box query + `GROUP BY s2_l<K>` cluster aggregator + heatmap points endpoint + Places hierarchy query.
  - `src/renderer/features/places/PlacesMapView.tsx`, `PlacesDirectoryView.tsx`, & `tests/places-phase5.test.ts`: MapLibre GL JS interactive map (local offline `basemap-z0-6.pmtiles` + offline glyphs by default, with optional online OSM/MapLibre style toggle for street zoom `7+`), WebGL heatmap layer, thumbnail cluster markers, synchronized bottom/side photo strip, and `Estimated Locations` filter toggle.
- **Key Constraints & Reuse Notes**:
  - Zero Google Maps API key required (replaces `maps.googleapis.com/maps/vt` & `place/js/` observed in `PhotosUi` CSP).
  - Gracefully handles the `15–26%` non-geotagged media observed in verification datasets (e.g., `IMG_0004.HEIC`, `AAHU8683.JPG`, `GEKS4864.PNG`).
- **Session & Token Budget**:
  - Est. Input: ~40k tokens | Est. Output: ~15k tokens | Max Files: 9 | Max New LOC: ~1,800.
  - Single-session feasibility: MapLibre GL + SQLite R-Tree/S2 + compact offline gazetteer/PMTiles script are modular and self-contained.
  - Checkpoint: `git commit` (`phase-5-complete`) + `docs/checkpoints/PHASE_5_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. `uv run scripts/build-geo-assets.py` produces `gazetteer.sqlite`, `basemap-z0-6.pmtiles`, and `glyphs/`; reverse-geocoding test resolves sample coordinates (`26.295592, 73.001197` and `26.210853, 73.017897`) offline to `India > Rajasthan > Jodhpur` in `< 2 ms`.
  2. R-Tree & S2 test queries a 50k-point synthetic spatial dataset in `< 15 ms` for viewport bounds and produces consistent cluster counts matching total geotagged items; MapLibre renders offline with network disabled using `basemap-z0-6.pmtiles`.
  3. Test on `IMG_0004.HEIC` (no GPS, in `2025-02-10 - Jodhpur Gathering`) confirms it is excluded from exact pins by default and appears only when *Estimated Locations* is enabled with clear `"Estimated"` badge.

---

### Phase 6: On-Device People & Face Recognition (Zero API Key)
- **Goal**: Build Google Photos' `/people` experience completely locally without any API key: Apple Vision face detection/landmarks/capture-quality & alignment, offline-provisioned 512-d ArcFace CoreML/ONNX embeddings, optional pet detection, cosine-similarity clustering, and full Merge ("Is this the same person?") / Split ("Remove results") / Hide controls.
- **Prerequisites**: `Phase 2`, `Phase 3`.
- **Deliverables**:
  - `scripts/prepare-models.py` (pinned via `uv` Python `3.11`/`3.12` + `coremltools`): Offline model provisioning & conversion script fetching InsightFace `buffalo_l` (`w600k_r50.onnx`), converting to CoreML `.mlpackage`/`.mlmodelc` (specifying `112×112` RGB `[-1, 1]` normalization -> 512-d embedding), and writing `models/manifest.json` with SHA-256 checksums.
  - `native/macos/Sources/FaceEngine.swift` (plus `Package.swift` `CoreML` / `onnxruntime-swift` SPM wiring): Uses `VNDetectFaceRectanglesRequest` + `VNDetectFaceLandmarksRequest` + `VNDetectFaceCaptureQualityRequest` (filtering `<32px` or extreme blur/pose; **zero** private `VNGenerateFaceprintRequest` SPI), crops/aligns `112×112` face chips, saves `160×160` JPEG face avatars (`public.jpeg`, `q=0.85`) to `cache/faces/<shard2>/<face_id>.jpg`, runs CoreML/ONNX ArcFace to emit 512-d L2-normalized vectors, plus optional `VNRecognizeAnimalsRequest` (`cat`/`dog`) for *"Show pets with people"*.
  - `src/main/faces/clusterer.ts`: Incremental centroid matching (`cosine >= 0.62`) + offline Chinese Whispers / agglomerative graph clustering respecting `face_constraints` (`must_not_link`, `must_link` with canonical `face_id_a < face_id_b`).
  - `src/main/ipc/people-ipc.ts`: Rename cluster, merge trigger (*"Is this the same person?"* when assigning an existing name, recording a `cluster_merges` row), split/remove faces (inserting `must_not_link` rules with `face_id_a < face_id_b`), `hide_mode` (`none`/`show_less`/`blocked`), and FTS5 `people_names` sync via `rebuildFtsRow(mediaId)`.
  - `src/renderer/features/people/PeopleGridView.tsx`, `PersonDetailView.tsx`, `MergeConfirmModal.tsx`, & `tests/people-phase6.test.ts`: Avatar grid, per-person photo timeline, face-crop review & split selection, *"Show pets with people"* toggle, and Phase 6 tests.
- **Key Constraints & Reuse Notes**:
  - Fills a major gap in `claude-photo-sorter` (which had zero face detection/clustering).
  - Strictly zero-API-key on-device execution (R4) using public macOS Vision APIs + CoreML/ONNX ArcFace.
- **Session & Token Budget**:
  - Est. Input: ~42k tokens | Est. Output: ~16k tokens | Max Files: 9 | Max New LOC: ~1,950.
  - Single-session feasibility: Offline model script + Swift Vision/ArcFace + graph clustering + People views.
  - Checkpoint: `git commit` (`phase-6-complete`) + `docs/checkpoints/PHASE_6_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. `uv run scripts/prepare-models.py --target arcface` produces verified `w600k_r50.mlmodelc` (and `.onnx`) matching `models/manifest.json` SHA-256; face detection & embedding test on a multi-person fixture set extracts deterministic `512`-d unit vectors (`||v|| ≈ 1.0`) and generates `160×160` JPEG (`image/jpeg`) face crops in `cache/faces/` without calling any external API or touching source files.
  2. Clustering test verifies same-person photos across varying lighting/angles group together (`F1 >= 0.90` on labeled fixture), naming cluster B to cluster A triggers merge confirmation and writes a `cluster_merges` audit row, and splitting a face inserts `must_not_link` constraints (`face_id_a < face_id_b`) that survive a full re-cluster run.
  3. Offline test confirms People grid and per-person timelines remain browsable while external drives are disconnected.

---

### Phase 7A: Tier A On-Device AI, Hybrid Vector/FTS5 Search & `O(n log n)` BK-Tree Dedupe
- **Goal**: Deliver the always-on, zero-network, zero-API-key Tier A AI & search engine (R4): Apple Vision OCR (`VNRecognizeTextRequest`) + scene classification (`VNClassifyImageRequest`), CoreML/ONNX `MobileCLIP-S2` vision+text embeddings + BPE `tokenizer.json`, `vectors.sqlite` (`vec_media` `vec0`) + `fts_media` hybrid search, and `O(n log n)` BK-Tree perceptual dedupe/Photo Stacks.
- **Prerequisites**: `Phase 3`, `Phase 4`, `Phase 5`, `Phase 6` (FTS5 unified search indexes Places + People + OCR + AI tags + semantic vectors).
- **Deliverables**:
  - `scripts/prepare-models.py` (extended for Tier A): Fetches/converts `apple/MobileCLIP-S2` vision (`256×256` RGB `[0, 1]`) and text (`77`-token BPE) encoders to `.mlpackage`/`.mlmodelc` (and `.onnx`), downloads BPE `tokenizer.json`, and updates `models/manifest.json` with SHA-256 checksums.
  - `native/macos/Sources/VisionAiEngine.swift`: Implements `ocr` (`VNRecognizeTextRequest`), `classify` (`VNClassifyImageRequest` + receipt/document heuristics setting `is_document`), `embed` (`MobileCLIP-S2` image 512-d L2-normalized vector), and `text_embed` (BPE tokenization via `tokenizer.json` + `MobileCLIP-S2` text encoder), replacing Phase 0 stubs.
  - `src/main/ai/vector-search.ts`: Upserts 512-d embeddings into `vectors.sqlite` (`vec_media`), runs Reciprocal Rank Fusion (RRF) combining `fts_media` BM25 + `vec_media` cosine similarity, and triggers `rebuildFtsRow(mediaId)` (`fts-sync.ts`) on OCR/label updates.
  - `src/main/ai/bk-tree-dedupe.ts`: Replaces `claude-photo-sorter/scripts/dupes.py`'s `O(n²)` loop with a `64`-bit `pHash` **BK-Tree** (`O(n log n)` for Hamming `<= 4`), preserving `dupes.py:41-47`'s `pixels_differ` (`0.4%` / `>40` luma) PNG screenshot guard and creating burst/duplicate `media_stacks`.
  - `src/main/ipc/search-ipc.ts`: IPC handlers for unified hybrid search (`OCR`, `Places`, `People`, `Things`, semantic queries) and Duplicates/Stacks review actions.
  - `src/renderer/features/search/SearchView.tsx` & `src/renderer/features/duplicates/DuplicatesView.tsx`: Search bar + facet filters + semantic/FTS results grid + Duplicate & Burst Stack review queue.
  - `tests/ai-tier-a-phase7a.test.ts`: Offline OCR, `MobileCLIP-S2` text->image search, 50k BK-Tree scalability, and `pixels_differ` PNG guard test suite (run under `ELECTRON_RUN_AS_NODE=1`).
- **Key Constraints & Reuse Notes**:
  - Directly reuses `claude-photo-sorter`'s `pixels_differ` PNG guard (`dupes.py:41-47`) while replacing the `O(n²)` comparison bottleneck.
  - Zero network calls and zero API keys required for full OCR, classification, semantic search, and dedupe.
- **Session & Token Budget**:
  - Est. Input: ~40k tokens | Est. Output: ~15k tokens | Max Files: 8 | Max New LOC: ~1,850.
  - Single-session feasibility: Cleanly scoped to Tier A native Vision/MobileCLIP + `sqlite-vec`/FTS5 + BK-Tree dedupe without Tier B/C CLI/API adapters.
  - Checkpoint: `git commit` (`phase-7a-complete`) + `docs/checkpoints/PHASE_7A_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. `uv run scripts/prepare-models.py --target mobileclip-s2` produces verified `MobileCLIP-S2` vision/text `.mlmodelc` + `tokenizer.json` matching `models/manifest.json` SHA-256.
  2. **Tier A Offline Test**: With network disabled and zero API keys configured, OCR extracts text from sample `Screenshots/`/`Documents/` items (`fts_media` matches queries), and `MobileCLIP-S2` semantic search (`text_embed` -> `vec_media`) returns relevant top-K results for natural-language queries (`"bonfire"`, `"receipt"`).
  3. **Dedupe Scalability Benchmark**: BK-Tree deduper processes `50,000` synthetic `64`-bit `pHash` records in **`< 1.5 seconds`** (vs. `1.25B` comparisons in `O(n²)`), and preserves distinct `.png` screenshots via `pixels_differ`.

---

### Phase 7B: Tier B Local CLI Contact-Sheet Adapters, Tier C Optional API Key & Explore/Ask Photos UI
- **Goal**: Add Tier B local AI subscription CLI adapters (`codex exec`, `claude -p`, `ollama`) reusing `claude-photo-sorter`'s contact-sheet batching with pre-flight auth checks and SQLite metadata hints, Tier C optional user-supplied API key (`Keychain` + mandatory `--estimate` cost gate), and the Explore / Ask Photos / AI Settings UI.
- **Prerequisites**: `Phase 7A`.
- **Deliverables**:
  - `src/main/ai/contact-sheets.ts`: Reuses `claude-photo-sorter/scripts/sheets.py`'s `6×5` (`1380×1150`) JPEG contact-sheet batching (composited via Swift `ImageIO` helper or offscreen Chromium canvas — zero extra native dependency) enriched with compact SQLite date/city/OCR metadata hints.
  - `src/main/ai/cli-adapters.ts`: Pre-flight auth health probes (`< 200 ms`: `codex login status`, `claude auth status`, `ollama list`), headless execution (`codex exec -i <sheet>`, `claude -p`, local `ollama` `/api/generate` vision call), strict JSON parser writing `{tags[], scene_caption, doc_type, suggested_album, quality_flag}` to `ai_annotations`, and `rebuildFtsRow(mediaId)` (`fts-sync.ts`) sync.
  - `src/main/ai/paid-api-adapter.ts`: Optional OpenAI / Anthropic / Gemini vision adapter with API keys stored exclusively in macOS Keychain (`Security.framework`/`keytar`) and mandatory `estimateCost()` token/dollar preview gate.
  - `src/main/ipc/ai-org-ipc.ts`: IPC orchestration for Tier B/C enrichment jobs, `--estimate` preview gate, and *Ask Photos* local RAG Q&A (combining FTS5 + `vec_media` retrieval with optional Tier B/C synthesis).
  - `src/renderer/features/explore/ExploreView.tsx`, `src/renderer/features/search/AskPhotosView.tsx`, `src/renderer/features/settings/AiSettingsView.tsx`: Smart `Things`/`Documents` Explore collections, *Ask Photos* chat/Q&A view, and AI provider status & Keychain settings with cost-confirmation modal.
  - `tests/ai-tier-bc-phase7b.test.ts`: Auth resilience test (`claude` logged-out fallback) and Tier C cost-gate enforcement test.
- **Key Constraints & Reuse Notes**:
  - Directly reuses `claude-photo-sorter`'s `6×5` contact-sheet batching (`sheets.py`) while fixing `claude_failed_*.txt` unauthenticated crash (`label_claude.py:51-58`), missing date/city metadata context, and `label_jev.py`'s hardcoded endpoint.
- **Session & Token Budget**:
  - Est. Input: ~38k tokens | Est. Output: ~14k tokens | Max Files: 8 | Max New LOC: ~1,750.
  - Single-session feasibility: Focused strictly on Tier B CLI adapters, Tier C Keychain/cost gate, and 3 UI views — zero native Swift ML changes.
  - Checkpoint: `git commit` (`phase-7b-complete`) + `docs/checkpoints/PHASE_7B_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. **Tier B Auth Resilience Test**: Unauthenticated `claude` CLI (`loggedIn: false`) is detected in `< 200 ms` without throwing unhandled errors, automatically routing to authenticated `codex exec -i` or running `ollama`, or cleanly reporting *"On-device Tier A active (no CLI logged in)"*.
  2. **Contact-Sheet Enrichment & FTS Sync Test**: Batch enrichment updates `ai_annotations` (`provider_tier = 'tier_b_*'`) and triggers `rebuildFtsRow(mediaId)`, making `scene_caption` and `tags` immediately searchable in `SearchView.tsx` without overwriting `place_text` or `people_names`.
  3. **Tier C Cost Gate Test**: Paid provider blocks execution until `estimateCost()` (`items * tokens_per_item -> $estimated_usd`) is rendered and explicitly confirmed by the user.

---

### Phase 8: macOS Packaging, 50k+ Performance Hardening & Read-Only Drive Integrity Suite
- **Goal**: Harden memory, SQLite query plans, thumbnail queue backpressure, and UI 60fps responsiveness at `50,000+` media items; package signed/runnable macOS `.app`/`.dmg` (`arm64`); and run the end-to-end read-only filesystem & external-drive audit suite.
- **Prerequisites**: `Phase 7B` (which completes `Phase 5`, `Phase 6`, `Phase 7A`, and `Phase 7B`).
- **Deliverables**:
  - `electron-builder.yml` & `scripts/bundle-macos.sh`: Bundles Electron app + compiled `gphotos-macos-helper` + quantized ArcFace & `MobileCLIP-S2` `.mlmodelc` models + `tokenizer.json` + `models/manifest.json` + `gazetteer.sqlite` + `basemap-z0-6.pmtiles` + `glyphs/` + `ffmpeg` binary cleanly inside `.app/Contents/Resources/`.
  - `tests/perf/benchmark-50k.ts`: Synthetic 50k-item generator testing cold startup, timeline scrub, R-Tree viewport pan, FTS5+`vec_media` search, and memory ceilings (`< 650 MB` steady-state scrolling RSS, `< 750 MB` peak RSS).
  - `tests/e2e/readonly-drive-audit.ts`: End-to-end verification suite hashing/snapshotting directory trees & mtimes before/after full ingest+AI+albums+people+places runs on `~/Pictures/iPhone Photos` and read-only NTFS `/Volumes/Photos/Google Photos Organized`.
  - `src/renderer/components/DiagnosticsModal.tsx`: Cache disk-usage monitor, clear/prune preview cache control, re-index/verify drive health UI.
- **Key Constraints & Reuse Notes**:
  - Completes **Mac-first** production-ready desktop delivery before starting Windows porting.
- **Session & Token Budget**:
  - Est. Input: ~35k tokens | Est. Output: ~12k tokens | Max Files: 8 | Max New LOC: ~1,300.
  - Checkpoint: `git commit` (`phase-8-complete`) + `docs/checkpoints/PHASE_8_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. `npm run package:mac` produces a runnable macOS `.app`/`.dmg` that launches from `/Applications` without needing Xcode, `uv`, or dev servers running.
  2. 50k benchmark passes: cold UI ready `< 1.5s`, timeline query `< 25 ms`, map viewport query `< 15 ms`, steady-state scrolling RSS `< 650 MB`, and peak renderer+main RSS `< 750 MB`.
  3. Read-only integrity audit confirms **0 bytes modified, created, or deleted** in `~/Pictures/iPhone Photos` and `/Volumes/Photos/Google Photos Organized` across full ingest, Face clustering, AI OCR/CLIP, Albums, and Places workflows.

---

### Phase 9: Windows Desktop Parity Phase (Platform Helper Swap & Windows Packaging)
- **Goal**: Deliver full Windows 10/11 desktop parity by implementing the Windows `PlatformBridge` helper (`Win32`/`WMI` Volume UUID detection, `Pillow`/`pillow-heif`/`rawpy`/`ffmpeg` `public.jpeg` thumbnail & metadata worker, Python `3.11`/`3.12` ONNX Runtime DirectML/CPU for InsightFace `buffalo_l` + `MobileCLIP-S2` with `tokenizer.json` + RapidOCR/Windows.Media.Ocr) while reusing 100% of the React UI, SQLite schema, and core Node orchestrator.
- **Prerequisites**: `Phase 8` (all core Electron/SQLite/UI features frozen and verified on macOS).
- **Deliverables**:
  - `native/windows/drive-watcher.ps1` or small C#/Node-Win32 `WM_DEVICECHANGE` + WMI `Win32_Volume` (`DeviceID` / Volume Serial/GUID) mount/unmount detector.
  - `native/windows/worker/` (`pyproject.toml` pinned to `requires-python = ">=3.11,<3.13"` via `uv`): Python ONNX/media worker implementing the exact `PlatformBridge` NDJSON protocol (`exifread`/`pillow-heif`/`rawpy`/`ffprobe`, `256px`/`1600px`/`160px` JPEG cache encoding, InsightFace `buffalo_l` 512-d, `MobileCLIP-S2` ONNX + BPE `tokenizer.json` via `scripts/prepare-models.py`, PaddleOCR/RapidOCR).
  - `src/main/platform/platform-factory.ts`: Runtime OS switch (`darwin` -> `gphotos-macos-helper`, `win32` -> `gphotos-win-worker`) + Windows Credential Manager integration for optional Tier C API keys.
  - `electron-builder.win.yml`: Windows NSIS `.exe` / portable packaging config.
- **Key Constraints & Reuse Notes**:
  - Strictly pins Python `3.11`/`3.12` via `uv` (avoiding the Python `3.15` wheel lag noted in the environment survey).
  - Zero mobile targets. Zero modifications to source drives (NTFS/exFAT/SMB).
- **Session & Token Budget**:
  - Est. Input: ~38k tokens | Est. Output: ~15k tokens | Max Files: 9 | Max New LOC: ~1,700.
  - Checkpoint: `git commit` (`phase-9-complete`) + `docs/checkpoints/PHASE_9_STATUS.md`.
- **Objective Verification Checks & Exit Criteria**:
  1. Cross-platform contract test verifies `gphotos-win-worker` passes the identical `PlatformBridge` JSON-RPC conformance test suite defined in Phase 0 (`metadata`, `thumb`, `face_embed`, `ocr`, `classify`, `embed`, `text_embed`, `volume_uuid`).
  2. Windows CI / test runner packages `.exe` via `electron-builder --win` and passes timeline, albums, places, face clustering, fast-reconnect (simulated USB drive letter reassignment `E:\` -> `F:\` matched by Volume GUID), and Tier A/B/C AI tests.

---

## 5. Phase Dependency DAG Summary

The dependency graph is strictly acyclic (zero circular or forward dependencies):

```text
Phase 0 (Foundation, SQLite DDL, vec0/FTS5 & PlatformBridge Contract)
  └── Phase 1 (macOS URLResourceValues/DiskArbitration & Incremental In-Place Indexer)
        └── Phase 2 (SSD JPEG Thumb/Preview Cache, Tokenized Media Server & Guarded Stacking)
              └── Phase 3 (Timeline Grid, Virtualized Scrubber & Lightbox)
                    ├── Phase 4 (Virtual Albums, Smart Collections & Optional APFS Export)
                    │     └── Phase 7A (Tier A Vision/MobileCLIP-S2, Hybrid Search & BK-Tree Dedupe)
                    ├── Phase 5 (Mapping System, S2/R-Tree Places & Offline Gazetteer/PMTiles)
                    │     └── Phase 7A
                    └── Phase 6 (On-Device People & Face Recognition via ArcFace)
                          └── Phase 7A
                                └── Phase 7B (Tier B CLI Sheets, Tier C API Key & Explore/Ask Photos UI)
                                      └── Phase 8 (macOS Packaging, 50k Hardening & Read-Only Suite)
                                            └── Phase 9 (Windows Desktop Parity & Platform Helper Swap)
```

*(Sequential execution order: `0 -> 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7A -> 7B -> 8 -> 9`, with each phase strictly depending only on lower-numbered completed phases.)*

---

## 6. Requirements Traceability Matrix (R1–R4 -> Spec -> Phases)

| Req ID | Requirement Summary | Spec Coverage (`REVERSE_ENGINEERING_SPEC.md`) | Implementing Phase(s) | Primary Verification Method |
|---|---|---|---|---|
| **R1** | Reverse-engineer `https://photos.google.com/` & `/Users/krishnajangid/claude-photo-sorter` with Reuse/Replace/Extend matrix & dataset forensics | §1 (Web/API/CSP/WASM/Maps/`lh3`), §2 (`claude-photo-sorter` line audit + Reuse Matrix), §3 (iPhone + NTFS forensics), §4 (Capability Data Flows) | Phase 0 – Phase 7B (informational baseline consumed across all phases) | Spec audit against `survey_google_photos.md` & `survey_claude_photo_sorter.md` |
| **R2** | Token-budgeted phased plan sized for Gemini Pro sessions; Mac-first; Windows in later phase; zero mobile | `IMPLEMENTATION_PLAN.md` §1–5 | Phase 0–8 (Mac-first, splitting AI into 7A & 7B), Phase 9 (Windows parity); Zero mobile | DAG acyclicity check, per-phase token/LOC caps, checkpoint protocol |
| **R3** | Google Photos-style UX (timeline, albums, places/map, people) + in-place external drive auto-detect, zero drive writes, local cache & fast reconnect | §1.2, §3.1, §4.1–4.4, §5.1–5.3 | Phase 1 (Drive/Fast-Reconnect), Phase 2 (JPEG Cache/Stacking), Phase 3 (Timeline), Phase 4 (Albums), Phase 5 (Places/Map), Phase 6 (People), Phase 8 (Read-Only Suite) | `<2s` reconnect test, `assertDriveUnmodified()` on `~/Pictures/iPhone Photos` & `/Volumes/Photos/Google Photos Organized` |
| **R4** | Face recognition & AI organization without requiring an API key (on-device models + local CLI subscriptions), plus optional API key with cost estimate | §2.2–2.3, §4.4–4.5, §5.2 | Phase 6 (On-device Vision/ArcFace People), Phase 7A (Tier A Vision/OCR/`MobileCLIP-S2` + `vec_media` + BK-Tree), Phase 7B (Tier B `codex`/`claude`/`ollama` contact sheets + Tier C optional API key + `--estimate`), Phase 9 (Windows ONNX parity) | Offline zero-key test (`claude` logged-out graceful fallback + `codex`/Tier A execution) & cost-gate UI test |

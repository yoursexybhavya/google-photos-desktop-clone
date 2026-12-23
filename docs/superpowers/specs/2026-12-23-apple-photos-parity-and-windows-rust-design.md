# FOTOSK Apple/Google Photos Parity & Pure-Rust Windows Design Spec

**Date:** 2026-12-23
**Status:** Approved by user (`yes`)
**Scope:**
1. Fix Tauri v2 `plugin:window|start_dragging` ACL violation shown in live app usage.
2. Full Apple Photos + Google Photos multi-selection (`Select` toggle button, click-anywhere selection, rubber-band marquee drag selection, `Shift+Click` range select, `Cmd/Ctrl+Click`, `Cmd/Ctrl+A`, `Shift+Cmd/Ctrl+A`, `.`, `Cmd/Ctrl+I`, `Space`, `⌘Backspace`/`Delete`, `⌘L`, `⌘R`, `?` Keyboard Shortcuts modal) across all photo grids.
3. Apple Photos + Google Photos feature parity additions: Sort & Filter toolbar, Hidden Photos (`is_archived` / Hidden vault access + `⌘L` shortcut), Rotate Left (`⌘R`), Batch Export Originals, Batch Adjust Date & Time, and Album/Selection Slideshow.
4. Full Pure-Rust Windows port (`src-tauri` cross-platform OS abstractions, `native/rust/crates/fotosk-win-helper` pure-Rust helper with Win32 volume/USB + WPD phone discovery + ONNX Runtime `ort` DirectML/CPU + WinRT OCR, Tauri Windows bundler CI, and `x86_64-pc-windows-gnu` + CrossOver verification).

---

## 1. Architecture & Selection Engine

### 1.1 Fix Tauri v2 Drag ACL
- **Root Cause:** `src-tauri/capabilities/default.json` grants `"core:window:default"`, which omits `"core:window:allow-start-dragging"`. Dragging any `data-tauri-drag-region` surface triggers `"Command plugin:window|start_dragging not allowed by ACL"`.
- **Fix:** Add `"core:window:allow-start-dragging"`, `"core:window:allow-minimize"`, `"core:window:allow-toggle-maximize"`, and `"core:window:allow-close"` to `src-tauri/capabilities/default.json`.
- Remove `data-tauri-drag-region` from scrolling containers that shouldn't initiate window drag on blank-space mouse drags (`.ap-side-scroll` already sits inside sidebar; keep drag region strictly on header/toolbar chrome).

### 1.2 Reusable Selection & Marquee State (`src-ui/src/selection.rs`)
Instead of duplicating selection state per view:
- **`SelectionController` helper:**
  - Signals: `select_mode: RwSignal<bool>`, `selected_ids: RwSignal<HashSet<String>>`, `anchor_id: RwSignal<Option<String>>`, `focused_id: RwSignal<Option<String>>`.
  - Methods:
    - `toggle_select_mode()`: flips `select_mode`; when exiting, clears `selected_ids` if desired or keeps `select_mode` toggle explicit (`Cancel`/`Done`).
    - `handle_tile_click(id, ordered_ids, shift, meta_or_ctrl, on_open)`:
      - If `shift`: selects contiguous inclusive range `[anchor .. target]` (or sets anchor if `None`) inside `ordered_ids` without opening Lightbox.
      - Else if `meta_or_ctrl` or `select_mode.get()`: toggles `id` in `selected_ids`, sets `anchor_id = Some(id)`, `focused_id = Some(id)`.
      - Else: sets `focused_id = Some(id)`, `anchor_id = Some(id)`, and calls `on_open(id)`.
    - `select_all(ordered_ids)`, `clear()`.
- **Pure-Rust Marquee Drag Selection (`use_marquee_selection`):**
  - Attached to grid scroll/container element (`on:mousedown` + `window` `mousemove` / `mouseup` listeners stored in `StoredValue::new_local` + `on_cleanup`).
  - Only starts marquee after pointer moves `> 6px` (preserving normal clicks) and ignores buttons/inputs/range-sliders/day-header controls.
  - Prevents browser default image/text drag (`ev.prevent_default()` + `draggable="false"` on tiles/images + `user-select: none` during active drag).
  - Computes marquee rectangle in container coordinates (supporting vertical scroll auto-pan near top/bottom `36px` edge) and tests intersection against `[data-media-id]` bounding rects inside the grid (or virtualized timeline item geometry!).
  - Supports `Shift+Drag` (union with baseline selection) and `Cmd/Ctrl+Drag` (symmetric toggle with baseline selection), plus renders `<div class="marquee-box">` overlay.
- **Supported Views:**
  - `TimelineView` (`Library`, `Favorites`, `Videos`, `Portrait`, `Screenshots`, `RAW`, `Documents`, `Archive`/`Hidden`, `Recently Deleted`, etc.)
  - `PersonDetailView` (`people.rs`)
  - `AlbumDetailView` & `FolderAlbumDetailView` (`albums.rs`)
  - `ExploreView` categories & search results (`explore.rs`)
  - `PlacesMapView` bottom grid (`places.rs`)

### 1.3 Header Toolbar & Apple/Google Photos UX Features
- **Top Toolbar (`app.rs`):**
  - Prominent **`Select`** / **`Done`** pill button (`data-testid="toggle-select-mode-btn"`) visible in `Photos` (and local view headers in `Albums`, `People` detail, `Explore`, `Places`) plus a **`?` Shortcuts** button in header/help popover.
  - **Sort & Type Filter (`timeline_get_buckets` / `timeline_get_bucket_items`):**
    - Dropdown/pill for **Sort:** `Newest First` (default), `Oldest First`, `Filename A-Z`, plus quick **Filter:** `All`, `Photos Only`, `Videos Only`, `Favorites`, `Edited Only`.
- **Keyboard Shortcuts Engine (`app.rs` + `KeyboardShortcutsModal`):**
  - Suppresses global shortcuts cleanly when typing in `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, or when `LightboxModal` / `PhotoEditor` owns keys.
  - Global/Grid bindings:
    - `Cmd/Ctrl + A`: Select all loaded/ordered items in active grid (`preventDefault`).
    - `Shift + Cmd/Ctrl + A` or `Escape`: Clear selection & exit Select Mode (or close active modal).
    - `Space` or `Enter`: Open focused/first-selected photo in Lightbox.
    - `.` (Period): Toggle Favorite on selected/focused items.
    - `Cmd/Ctrl + L`: Hide/Unhide selected items (moves to Archive/Hidden, matching Apple Photos).
    - `Cmd/Ctrl + R`: Quick-rotate selected/current photo 90° left/right (persist via `media_save_edit` / `edit_adjustments_json` transform `rotateDeg`!).
    - `Cmd/Ctrl + I` (or `I` in grid/lightbox): Open Inspector on focused/first-selected item.
    - `Cmd + Backspace` (Mac) / `Delete`: Move selected items to Recently Deleted.
    - `Cmd/Ctrl + =` / `Cmd/Ctrl + -`: Zoom grid thumbnail size.
    - `Cmd/Ctrl + 1..4`: Switch `Years`, `Months`, `Days`, `All Photos`.
    - `?`: Open `KeyboardShortcutsModal`.
- **Utilities / Hidden / Slideshow / Batch Actions:**
  - `UtilitiesView` & sidebar include **Hidden & Archived** (filter `"archive"`, with optional quick unlock/confirm prompt & keyboard shortcut `⌘L`).
  - **Bulk Selection Bar Actions (`SelectionActionBar` component in `components/mod.rs`):**
    - `Favorite`, `Add to Album`, `Hide` / `Archive`, `Rotate 90°`, `Export Originals…` (`rfd::FileDialog::pick_folder` + `fotosk_core::copy_and_verify_sha256`!), `Adjust Date…` (batch date/time offset command), `Slideshow` (plays selected/album items full-screen with Prev/Next/Play/Pause timer!), `Trash` / `Restore`, `Clear`.

---

## 2. Pure-Rust Windows Port (`src-tauri` + `fotosk-win-helper` + CI)

### 2.1 Cross-Platform `src-tauri` Backend
Replace macOS-only `#[cfg]` stubs so `cargo check --target x86_64-pc-windows-gnu` and MSVC builds succeed with complete OS parity:
1. **`src-tauri/src/helper.rs`:** Resolve `gphotos-macos-helper` on macOS and `fotosk-win-helper.exe` on Windows (`bin/fotosk-win-helper.exe`, sibling to exe, or `native/rust/target/release/fotosk-win-helper.exe`), with explicit pure-Rust `cfg` cleanup.
2. **`src-tauri/src/commands_drives.rs`:**
   - Replace `libc::statvfs` with cross-platform `free_bytes_for_path(p)` (`#[cfg(unix)]` `statvfs`, `#[cfg(windows)]` Win32 `GetDiskFreeSpaceExW` via `windows-sys` — pure Rust FFI!).
   - Implement `drives_open_path` on Windows via `explorer.exe <path>`.
3. **`src-tauri/src/commands_timeline.rs`:**
   - Implement `reveal_in_finder` on Windows via `explorer.exe /select,"<path>"`.
   - Ensure `media_copy_image` uses `arboard` (`Clipboard::new()?.set_image(...)`) across both macOS and Windows.
4. **`src-tauri/src/commands_ai.rs`:**
   - Cross-platform `enriched_path_env` & `which_exists` using `std::env::split_paths` / `std::env::join_paths` and Windows paths (`%LOCALAPPDATA%`, `%APPDATA%`, `.exe`/`.cmd` probing for `agy`, `codex`, `claude`, `ollama`).
   - Implement `app_open_external_url` on Windows (`cmd /c start "" <url>` / ShellExecute).
   - Enable `onnxruntime` + DirectML status reporting in `ai_probe_providers` / `app_get_status` when running on Windows.
5. **`src-tauri/src/cache_manager.rs`:**
   - Clean `%LOCALAPPDATA%/FOTOSK/{Cache,Code Cache,GPUCache,Dawn*}` on Windows (legacy Electron Chromium remnants) alongside macOS caches.

### 2.2 Pure-Rust `fotosk-win-helper` (`native/rust/crates/fotosk-win-helper`)
A single lightweight native Rust binary implementing the exact NDJSON stdin/stdout RPC contract (`HelperMain.swift` parity) on Windows without Python:
- `ping` / `version`
- `list_volumes` / `resolve_volume` / `watch_volumes`: Win32 `GetLogicalDriveStringsW`, `GetDriveTypeW` (`DRIVE_REMOVABLE`, `DRIVE_FIXED`, `DRIVE_CDROM`), `GetVolumeInformationW`, `GetDiskFreeSpaceExW` (and WMI/USB bus fallback where needed to classify external USB HDD/SSD cleanly).
- `hash_files`, `extract_metadata`, `thumb`, `pixels_differ`, `compose_contact_sheet`: Powered directly by `fotosk-core` + `ffmpeg` fallback for video frames.
- `detect_faces`, `embed`, `text_embed`, `ocr`, `classify`:
  - Uses **`ort` (ONNX Runtime with DirectML + CPU fallback)** on Windows for RetinaFace (`det_10g.onnx`), ArcFace (`w600k_r50.onnx`), and MobileCLIP-S2 (`mobileclip_s2_vision.onnx` / `mobileclip_s2_text.onnx`), reading models on-demand from `%LOCALAPPDATA%/GooglePhotosClone/models/` (with clean one-click download command `ai_install_win_models` using `reqwest` + SHA-256 verification so the installer stays compact!).
  - Uses Windows WinRT `Windows.Media.Ocr` (via `windows` crate when available on Win10/11) or graceful empty OCR fallback under Wine/older Windows without crashing.
- `list_connected_devices`, `scan_device_media`, `download_device_item`, `watch_devices`: Windows Portable Devices (`WPD` COM / `IPortableDeviceManager` via `windows` crate) + DCIM mounted storage fallback for iPhone/Android USB transfer.

### 2.3 Pure-Rust Packaging & Verification
- Update `.github/workflows/release.yml` to build pure-Rust Tauri bundles on BOTH `macos-latest` and `windows-latest` (`cargo tauri build`), removing Electron/Python from the release pipeline.
- Verify:
  1. `npm run test:rust` (all workspace unit + integration + WASM checks, including new selection/sort/filter/batch/ACL tests).
  2. Live macOS `WKWebView` bundle (`/Applications/FOTOSK.app`) audit covering `Select` toggle, click-anywhere selection, marquee drag selection, `Shift+Click`, `Cmd+A`, `?` Shortcuts modal, Slideshow, Hidden/Archive, Sort/Filter, Rotate, Export, and `start_dragging` ACL check (`finalFault == ""`).
  3. Windows cross-compile check (`cargo check --target x86_64-pc-windows-gnu` on `fotosk-core`, `src-tauri`, and `fotosk-win-helper`) + Windows `.exe` launch smoke test inside CrossOver (`FOTOSK-WinTest`).

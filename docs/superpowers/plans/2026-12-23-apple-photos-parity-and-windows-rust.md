# FOTOSK Apple/Google Photos Parity & Pure-Rust Windows Implementation Plan

> **For agentic workers:** Follow **test-driven-development** and **verification-before-completion**. Verify every phase on live binaries (`npm run test:rust`, live `WKWebView` `/Applications/FOTOSK.app`, and `x86_64-pc-windows-gnu` / CrossOver).

**Goal:** Deliver Apple/Google Photos selection UX (Select mode, marquee drag, `Shift+Click` range, complete keyboard shortcuts, Hidden/Sort/Filter/Rotate/Slideshow/Batch Export & Date Adjust), fix the Tauri window drag ACL error, and port the entire Windows desktop app + helper pipeline to pure Rust.

**Architecture:** Shared pure-Rust `src-ui` Leptos WASM frontend + `fotosk-core` parallel engine + `src-tauri` backend supporting both macOS (`gphotos-macos-helper`) and Windows (`fotosk-win-helper` via Win32/WPD/WinRT/ONNX `ort`).

**Tech Stack:** Rust, Tauri v2, Leptos 0.8 (CSR WASM), `fotosk-core`, `rusqlite`, `axum`, `windows-sys`/`windows`, `ort`, GitHub Actions (`macos-latest` + `windows-latest`).

**Spec:** `docs/superpowers/specs/2026-12-23-apple-photos-parity-and-windows-rust-design.md`

---

### Task 1: Fix Tauri v2 Window Drag ACL (`start_dragging`) & Backend Selection/Batch/Filter Commands
**Files:**
- Modify: `src-tauri/capabilities/default.json`
- Modify: `src-tauri/src/models.rs`
- Modify: `src-tauri/src/commands_timeline.rs`
- Modify: `src-tauri/src/main.rs`
- Test: `src-tauri/tests/fotosk_integration.rs`

**Steps:**
- [ ] Write integration test in `src-tauri/tests/fotosk_integration.rs` verifying `build_filter_where` (`favorites`, `archive`/`hidden`, `photos`, `videos`), sort order SQL helpers, `timeline_batch_shift_date`, `media_quick_rotate`, and `export_originals_to_dir`.
- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml` to verify failing test first.
- [ ] Update `src-tauri/capabilities/default.json` with `"core:window:allow-start-dragging"`, `"core:window:allow-minimize"`, `"core:window:allow-toggle-maximize"`, `"core:window:allow-close"`.
- [ ] Add `sort_mode` & `sub_filter` support to `timeline_get_buckets` / `timeline_get_bucket_items` / `timeline_get_level_summaries` in `commands_timeline.rs` (defaulting to current behavior when `None` so existing callers remain identical).
- [ ] Add `media_quick_rotate` (rotates `rotateDeg` by +/-90 and persists `edited_preview_path` via `fotosk_core` / `image` crate cleanly in pure Rust on `spawn_blocking`), `timeline_batch_shift_date` (shifts `capture_ts_utc` by delta seconds + rebuilds FTS), and `media_export_originals` (`rfd::FileDialog::pick_folder` + verified `fotosk_core::copy_and_verify_sha256` async command).
- [ ] Register commands in `src-tauri/src/main.rs` and run `cargo test --manifest-path src-tauri/Cargo.toml` to confirm green.

---

### Task 2: Unified Selection, Marquee Drag & Keyboard Shortcuts Engine (`src-ui`)
**Files:**
- Create: `src-ui/src/selection.rs`
- Modify: `src-ui/src/main.rs`
- Modify: `src-ui/src/models.rs`
- Modify: `src-ui/src/components/mod.rs`
- Modify: `src-ui/src/app.rs`
- Modify: `src-ui/src/views/timeline.rs`
- Modify: `src-ui/src/views/people.rs`
- Modify: `src-ui/src/views/albums.rs`
- Modify: `src-ui/src/views/explore.rs`
- Modify: `src-ui/src/views/places.rs`
- Modify: `src-ui/styles.css`
- Test: `src-ui/src/selection.rs` (`#[cfg(test)]`)

**Steps:**
- [ ] Write unit tests in `src-ui/src/selection.rs` verifying pure selection helpers: `compute_range_selection(ordered, anchor, target)` forward & backward ranges, toggle single, select all, clear, and rectangle intersection (`rects_intersect`).
- [ ] Add `Sort & Filter` + `Select / Done` toggle button + `?` Shortcuts modal + `SlideshowModal` + reusable `SelectionActionBar` (`Favorite`, `Add to Album`, `Rotate 90°`, `Hide/Archive`, `Export…`, `Adjust Date…`, `Slideshow`, `Trash/Restore`, `Clear`).
- [ ] Add pure-Rust marquee drag controller (`use_marquee_selection`) on photo grids (`TimelineView`, `PersonDetailView`, `AlbumDetailView`, `FolderAlbumDetailView`, `ExploreView`, `PlacesMapView`) with `draggable="false"`, edge auto-scroll, translucent `.marquee-box`, `Shift+Drag` extend, and `Cmd/Ctrl+Drag` toggle.
- [ ] Wire global & view keyboard shortcuts (`⌘/Ctrl+A`, `⇧⌘A`/`Esc`, `Space`/`Enter`, `.`, `⌘/Ctrl+I`, `⌘/Ctrl+L`, `⌘/Ctrl+R`, `⌘Backspace`/`Delete`, `⌘+/-`, `⌘1..4`, `?`) with active input/modal guards.
- [ ] Add Utilities card for **Hidden / Archived** items + `TimelineFilter::Archive` shortcut (`⌘L`).
- [ ] Run `cargo test --manifest-path src-ui/Cargo.toml` and `npm run typecheck`.

---

### Task 3: Live macOS Bundle Build & Comprehensive `WKWebView` Verification
**Files:**
- Modify: `src-ui/src/app.rs` (`run_wkwebview_ui_audit` assertions)

**Steps:**
- [ ] Extend `run_wkwebview_ui_audit` to exercise: Select Mode button -> click photo tile body selects without opening Lightbox -> `Shift+Click` range select selects intermediate photos -> marquee mouse drag across tiles -> `⌘A` select all -> `Esc` clears -> `?` opens Keyboard Shortcuts modal -> Sort/Filter dropdown -> header drag (`start_dragging`) produces zero ACL rejections (`finalFault == ""`) -> plus all 22 views, Lightbox, Info, Slideshow, and Photo Editor.
- [ ] Run `npm run test:rust && bash scripts/bundle-rust-macos.sh`, install `/Applications/FOTOSK.app`, run `GPHOTOS_SMOKE_TEST=1` & `GPHOTOS_UI_AUDIT=1` asserting zero faults and all audit checks passing.

---

### Task 4: Cross-Platform Pure-Rust Windows Backend (`src-tauri`) & `fotosk-win-helper`
**Files:**
- Modify: `src-tauri/Cargo.toml` (target-gated `[target.'cfg(windows)'.dependencies]`: `windows-sys`)
- Modify: `src-tauri/src/helper.rs`
- Modify: `src-tauri/src/commands_drives.rs`
- Modify: `src-tauri/src/commands_timeline.rs`
- Modify: `src-tauri/src/commands_ai.rs`
- Modify: `src-tauri/src/cache_manager.rs`
- Modify: `src-tauri/src/db.rs`
- Create: `native/rust/crates/fotosk-win-helper/Cargo.toml`
- Create: `native/rust/crates/fotosk-win-helper/src/main.rs`
- Create: `native/rust/crates/fotosk-win-helper/src/{volumes.rs,devices.rs,media.rs,ai.rs}`
- Modify: `native/rust/Cargo.toml`
- Test: `fotosk-win-helper` unit tests + Windows `#[cfg]` host tests + `cargo check --target x86_64-pc-windows-gnu`

**Steps:**
- [ ] Create pure-Rust `fotosk-win-helper` implementing all 18 NDJSON RPC methods (`ping`, `version`, `list_volumes`, `resolve_volume`, `watch_volumes`, `watch_devices`, `hash_files`, `extract_metadata`, `thumb`, `detect_faces`, `ocr`, `classify`, `embed`, `text_embed`, `pixels_differ`, `compose_contact_sheet`, `list_connected_devices`, `scan_device_media`, `download_device_item`).
- [ ] Port all `#[cfg(target_os = "macos")]` branches in `src-tauri` to clean cross-platform support (`GetDiskFreeSpaceExW` via `windows-sys`, `explorer.exe /select,`, `cmd /c start`, `;` PATH separator + `%LOCALAPPDATA%` / `%APPDATA%`, Windows model download presets for ONNX RetinaFace/ArcFace/MobileCLIP-S2 + `%LOCALAPPDATA%/FOTOSK` cache sweep).
- [ ] Install `x86_64-pc-windows-gnu` target via `rustup`, compile `src-tauri` + `fotosk-win-helper` for `x86_64-pc-windows-gnu`, and verify Windows binary build + launch smoke test under CrossOver (`FOTOSK-WinTest`).

---

### Task 5: Pure-Rust CI Workflows, Packaging Scripts & Final Verification
**Files:**
- Modify: `.github/workflows/release.yml`
- Modify: `package.json`
- Create/Update: `scripts/bundle-rust-windows.ps1`
- Modify: `.fotosk-memory.md` & `claude-mem`

**Steps:**
- [ ] Update `.github/workflows/release.yml` (`build-macos` & `build-windows` both building pure-Rust Tauri + WASM + native Rust helpers).
- [ ] Re-run full `npm run test:rust`, live macOS `/Applications/FOTOSK.app` smoke + UI audit + normal launch, and Windows `x86_64-pc-windows-gnu` check + CrossOver test.
- [ ] Update `.fotosk-memory.md` and `claude-mem`, commit only verified changes, and push to `origin/main`.

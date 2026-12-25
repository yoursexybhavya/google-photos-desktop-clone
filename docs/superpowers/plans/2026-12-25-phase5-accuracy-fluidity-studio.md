# Phase 5 Implementation Plan — Accuracy, Fluidity & Dedicated Edit Studio

**Goal:** Fix face match accuracy & green stranger badges, replace manual Show More buttons with infinite auto-scroll, auto-dismiss Lightbox copy toast, fix slider & Tone Curve dragging in WKWebView, and build the dedicated `Edit Studio` photo & video editing workspace.

**Spec:** [`docs/superpowers/specs/2026-12-25-phase5-accuracy-fluidity-studio-design.md`](../specs/2026-12-25-phase5-accuracy-fluidity-studio-design.md)

---

### Task 1: Face Match Accuracy, Normalized Cosine & Merge Tier Filtering
- `native/rust/crates/fotosk-core/src/vectors.rs`: Normalize `cosine_sim_slice` cleanly + add unit test for unnormalized vectors.
- `native/rust/crates/fotosk-core/src/cluster.rs`: Tighten `seed_guard` cleanly so chains don't bridge unrelated clusters.
- `src-tauri/src/commands_people.rs`: Weight centroids by quality & guard outliers, tighten `get_threshold`, filter default merge candidates below `0.35` (supporting optional search string).
- `src-ui/src/views/people.rs` & `smoked-crystal.css`: Raise `SUGGESTED_MATCH_THRESHOLD` to `0.50`, color-code badge tiers (`strong >= 50%` green, `possible 35–49%` amber, `low < 35%` muted gray), filter non-matching strangers unless searching.

### Task 2: Fluid Editing & UX Bug Fixes (Sliders, Curve Drag, Toast Timer, Infinite Scroll)
- `src-ui/Cargo.toml`: Add `"IntersectionObserver"` & `"IntersectionObserverEntry"` to `web-sys`.
- `src-ui/src/components/mod.rs`: Add shared `<AutoLoadSentinel>` infinite auto-load component; wire into `people.rs`, `albums.rs`, and `drives.rs`.
- `src-ui/src/views/lightbox.rs`: Add generation-guarded `2200ms` auto-dismiss timer (`flash_notice`) + clear on Edit/Navigate/Close.
- `src-ui/src/views/editor.rs` & `editor_panels.rs`: Memoize `mode_memo`, `options_open` memos, `curve_mode`, `selected_mask`, and add shared `start_window_drag` (`window` `pointermove`/`mousemove`/`pointerup`/`mouseup`) for silky 60fps dragging on `EdSlider` and `CurvesWidget`.

### Task 3: Dedicated `Edit Studio` Photo & Video Workspace
- `src-tauri/src/schema.sql`, `db.rs`, `models.rs`, `media_server.rs`, `commands_studio.rs`, `lib.rs`, `main.rs`: Add `studio_items` SQLite table, `/studio-media/:studio_id` Axum route (with HTTP Range video streaming), and commands (`studio_list_items`, `studio_pick_and_import`, `studio_add_library_items`, `studio_save_photo_edit`, `studio_save_video_edit`, `studio_export_video`, `studio_capture_video_frame`, `studio_revert_edit`, `studio_remove_items`).
- `src-ui/src/models.rs`, `views/studio.rs`, `views/editor.rs`, `views/lightbox.rs`, `views/sidebar.rs`, `components/mod.rs`, `app.rs`, `styles/smoked-crystal.css`: Build `StudioView` (Import from Device / Add from Library + Workspace Tray + Video Studio grading/trim/export + Photo Studio Editor) and `"Send to Studio"` triggers in Lightbox / Selection Bar + update UI audit script.

### Task 4: Verification, Audit, Docs, Memory & Push
- Run `npm run typecheck && npm run test:rust`, Windows `cargo check --target x86_64-pc-windows-gnu`, `package:rust-mac`, `smoke`, `GPHOTOS_UI_AUDIT=1` (0 layout/step fails + inspect Editor/MergePicker/Edit Studio screenshots), save `claude-mem`, update `docs/ROADMAP.md` & `README.md`, commit & push directly to `origin/main`, launch `/Applications/FOTOSK.app`.

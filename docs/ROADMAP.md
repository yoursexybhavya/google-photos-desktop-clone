# FOTOSK — Master Phased Plan, Feature Inventory & User Preferences

> **Current Status:** **ALL 5 PHASES COMPLETED & VERIFIED (`main`)**  
> **Active Codebase Baseline:** Commit `da97793` (`v0.5.0`) -> `1e4d965` (Phase 1) -> `6b941ce` (Phase 2) -> `4c6292e` (Phase 3) -> `7b5e9f5` (Phase 4) -> Phase 5 (Face Accuracy, Fluid Scroll, Slider/Curve Drag & Isolated Edit Studio).  
> **Previous Completed History:** Original Phases 0–9 (`IMPLEMENTATION_PLAN.md` & `docs/checkpoints/`) plus Pure-Rust & Smoked Crystal upgrades are recorded below and in persistent `claude-mem` observations (`#90`–`#203`).

---

## 1. Non-Negotiable Architecture & Workflow Rules

1. **Rust-First Speed Mandate:** Rust is the primary language across core DSP, SQLite/vector search, indexing, media server, sync, and UI (`src-ui/`, `src-tauri/`, `fotosk-core`, `fotosk-wasm`, `fotosk-win-helper`). Other tools/binaries (e.g., `rclone` for cloud protocols, Apple Vision/CoreML Swift helper on macOS) are orchestrated by Rust only where native hardware/protocol reach requires it—never compromising launch speed (`~24 ms` smoke boot) or responsiveness.
2. **Strict Source Drive Read-Only Guarantee:** External drives (`/Volumes/Movies`, `/Volumes/Photos`, etc.) and phone imports never modify, delete, or corrupt original files unless explicit user actions (verified copy/organize) are triggered. Indexes, previews, caches, edits, and overrides live strictly under `~/Library/Application Support/GooglePhotosClone/` (with strict cache LRU size caps).
3. **Simultaneous macOS + Windows Parity:** Every Rust core/UI change maintains Windows cross-compilation parity (`x86_64-pc-windows-gnu` for `src-tauri` and `fotosk-win-helper`), unless the user asks to defer Windows runtime testing.
4. **Live Verification & No Unfinished Work:** Every phase requires `npm run typecheck`, `npm run test:rust`, Windows cross-check, macOS packaging (`/Applications/FOTOSK.app`), `npm run smoke`, and `GPHOTOS_UI_AUDIT=1` WKWebView layout/screenshot inspection (`0` overlaps/clipping/broken images) before committing/pushing to `origin/main`.

---

## 2. User Likes, Finalized Design & Dislikes Ledger

### What the User Likes & Finalized
- **UI/UX Design System ("Smoked Crystal" & "Frosted Alabaster"):** Floating translucent frosted-glass islands (`12–14px` viewport inset, double-bezel `--fc-hairline` + specular `--fc-rim`, `--fc-glass-blur-strong`) over full-bleed media edges, Platinum pill primary CTAs (`#f7f7f4` dark / `#17191d` light), and movable islands (`Alt+1..6`, free drag + magnetic edge snap). *Must stay consistent — do not replace FOTOSK UI/UX with Adobe Lightroom chrome.*
- **Full-Bleed Symmetric Timeline Canvas:** Photos flow edge-to-edge (`3px` gutters symmetrically left, right, top, and bottom) directly behind the floating Top Control Capsule and bottom Smart Scan Dock with eager tile loading.
- **Algorithmic Proportional Year Scrubber:** Years spaced mathematically by `l.top / max_scroll` (dominant multi-row years win tight clusters, crisp non-colliding micro-notches between them, trailing undated anchor at bottom) paired with an attached 1:1 synchronized vertical scroll thumb (`.fc-scrub-rail` / `.fc-scrub-thumb`), `ns-resize` scrub interaction, and cursor-aligned date tooltip.
- **Apple & Google Photos Selection & Navigation:** Dedicated `Select` mode toggle pill, rubber-band marquee drag selection, `Shift+Click` range selection, and full keyboard shortcuts (`Space`, Arrows, `F`, `Cmd+C`, `Cmd+I`, `Cmd+R`, `?`).
- **One-Click Background Pipelines with Cancelable Progress:** Unified **Smart Scan Library** dock (`Drives -> Scenes -> Faces -> Dupes`) with real-time progress bar and Stop button that continues seamlessly across tab switches, plus automatic background sync when external drives or iPhones plug in.
- **Merge Picker & People Tools:** Batch multi-select merging (`Select groups to merge at once`) **with per-candidate cosine similarity match percentage (`XX% match`)** and smart suggestion filtering.
- **Creator & Community Features:** Buy Me a Coffee creator support (`https://buymeacoffee.com/yoursexybhavya`), built-in Bug Reporting with screenshot/video upload and temporary-email protection, and `rclone`-backed multi-cloud connectivity (Option B).

### What the User Explicitly Dislikes / Banned Regressions
- **Generic Flat / "AI-ish" UI or Unstyled Legacy Panels:** Legacy flat dark toolbars, solid black edge-glued drawers, bright yellow `Done` buttons inside Photo Editor, and unstyled sub-settings/modals (`Drives`, `Info Drawer`, `Diagnostics`, `Offline AI Setup`, `Vault Setup`).
- **Misaligned or Deformed Icons:** Asymmetric `"heart"` SVG path, offset `"compare"` circle glyph, and unevenly centered pill buttons.
- **Silent Feature Regressions During Rewrites:** Removing previously built helpers such as the **face similarity match `%` (`XX% match`)** in `Select groups to merge at once` (currently dropped in [src-ui/src/views/people.rs](../../src-ui/src/views/people.rs) even though [src-tauri/src/commands_people.rs](../../src-tauri/src/commands_people.rs) already computes & sorts `similarity`).
- **Artificial Black Bands, Scrollbar Gutters & Blocked Cursors:** Dead bottom/right strips cutting off the grid, native scrollbars stealing grid gutter symmetry, blocking spinning wait cursors instead of progress bars, and `loading="lazy"` blank tiles after jumps.
- **Duplicates Cache Polluters:** Never index `_Exact Duplicates Archive`, `.Trashes`, `.fotosk-cache`, or offline cache previews as duplicate media items.

---

## 3. Completed Features Inventory (`v0.1.0` → `v0.5.0`, Commit `da97793`)

- **Core Pure-Rust Engine (`native/rust` + `src-tauri` + `fotosk-wasm`):** Parallel directory walking, XXH3-128 partial + SHA-256 full hashing, APFS copy-on-write clone, pHash perceptual clustering, 512-d vector cosine similarity, FTS5 strict `AND` search + structured prefixes (`person:`, `place:`, `type:`, `year:`), 3D horizon-culled offline Satellite Globe + 172k cities gazetteer, non-destructive `editor_dsp.rs` foundation, justified WASM packing, strict SSD LRU cache pruning (`256 MB`–`2 GB`), and native single-file packaging (~606 MB bundle including CoreML/basemap/icons).
- **UI & System Experience (`src-ui`):** Smoked Crystal (dark) + Frosted Alabaster (light) themes, movable top/side/bottom floating islands with spring physics (`crystal_motion.rs`), responsive 2-column non-destructive Duplicates manager, Touch ID / Windows Hello + salted PBKDF2 passcode Hidden Vault, iPhone USB + External Drive organizer & exporter, Offline AI (`Ollama` auto-recommender + Keychain-backed Gemini/OpenAI/Anthropic), live WKWebView self-audit harness, and Windows pure-Rust helper (`fotosk-win-helper` + ONNX Runtime).

---

## 4. Active Phased Execution Plan

### Phase 1 — Icon Alignment + Smoked Crystal Liquid UI Unification + Face Match `%` Restoration ✅ COMPLETED (`1e4d965`)
*Delivered: Symmetric heart/compare/rotate icons, optical flex centering, `{pct}% match` badges + batch selection in Merge Picker, and Smoked Crystal / Frosted Alabaster glass across Editor, Lightbox, Info Drawer, Modals & Diagnostics.*
1. **Restore Missing Face Recognition Match Percentage Badge *(Newly Added Bug)*:**
   - Surface `{pct}% match` badge clearly on every candidate card inside `Select groups to merge at once` ([src-ui/src/views/people.rs](../../src-ui/src/views/people.rs), backed by existing `MergeCandidateRecord.similarity` in [src-tauri/src/commands_people.rs](../../src-tauri/src/commands_people.rs)).
   - Restore **`Select Suggested (>= 45% match)`** / `Select Visible` / `Clear` batch helpers in the Merge Picker so unnamed face clusters can be reviewed & merged effortlessly at a glance.
   - Audit adjacent People workflows (Person Detail, Merge Confirm, Face Suggestions) so similarity percentages never silently disappear again.
2. **Fix Misaligned & Deformed SVG Icons:**
   - Replace the asymmetric `"heart"` path in [src-ui/src/icons.rs](../../src-ui/src/icons.rs) with a geometrically symmetric Bezier heart centered cleanly around `x=12`.
   - Fix the top-left `"compare"` before/after icon and optical flex centering across `.ed-icon-capsule` (`•••`, `(i)`, `♥`, `↻`, `🪄`), `.ed-left-tools`, and Lightbox action pills.
3. **Unify Smoked Crystal / Frosted Alabaster Liquid UI Across All Sub-Views, Editor, Lightbox & Settings:**
   - Restyle `PhotoEditor` (`Adjust | Filters | Crop | Tools`), Lightbox toolbar & floating Info Drawer, Diagnostics modal, Offline AI Setup modal, Hidden Vault Passcode Setup, Timeline popovers, Shortcuts/Slideshow modals, and Utilities cards with matching floating crystal bezels, translucent backdrop blur, and Platinum CTAs (replacing legacy flat dark bars & yellow `Done` button).

### Phase 2 — Adobe Lightroom-Parity Non-Destructive Edit Engine (Rust DSP + Smoked Crystal UI) ✅ COMPLETED (`6b941ce`)
*Delivered: Pure-Rust `fotosk-dsp` engine shared identically across 60fps WASM canvas preview & native JPEG export (`Auto | B&W | HDR`, Color Profiles, Light/Whites/Blacks, Point & Parametric Tone Curves, WB/Color, 8-ch Color Mixer & Point Color, 3-Way Color Grading, Effects, Detail, Optics, Lens Blur, Crop/Geometry, Radial/Linear Masking, Snapshots, Copy/Paste Settings, Prev/Next Filmstrip).*
1. **Develop Header & Workflow Tools:** `Auto | B&W | HDR` modes, Color Profile selector, Copy/Paste Edit Settings across photos, Snapshots/Versions history, Interactive Before/After split & hold-to-compare, and scrollable bottom Filmstrip inside Editor.
2. **Full Parametric Rust DSP Engine (`fotosk-core/src/editor_dsp.rs` + WebGL/WASM live 60fps preview):**
   - **Light:** Exposure, Contrast, Highlights, Shadows, Whites, Blacks + **Point & Parametric Tone Curve** (RGB, Red, Green, Blue channels).
   - **Color:** Temp, Tint, Vibrance, Saturation + **8-Channel Color Mixer (HSL)**, **Point Color**, & **Color Grading** (Shadows / Midtones / Highlights / Blending / Balance color wheels).
   - **Effects:** Texture, Clarity, Dehaze, Post-Crop Vignette (Amount, Midpoint, Roundness, Feather), Film Grain (Amount, Size, Roughness).
   - **Detail:** Sharpening (Amount, Radius, Detail, Masking) & Noise Reduction (Luminance + Color NR with Detail/Contrast/Smoothness).
   - **Optics, Lens Blur & Geometry/Tools:** Chromatic Aberration / Lens Distortion / Vignette correction toggles, simulated depth Lens Blur (Amount, Bokeh Shape, Focal Range), Healing / Spot Removal / Red-Eye / Brush & Radial Masking layers, plus full Crop/Straighten/Geometry perspective transforms.

### Phase 3 — Snapseed Looks & Discover Presets Suite ✅ COMPLETED
*Delivered: `MY LOOKS` (`Original`, `Current`, `Last edits`, `+ Save as Look`, `Customise`, JSON `Share`) + `DISCOVER` curated looks (`Golden Glow`, `Vintage Glow`, `Venice`, `Faded Glow`, `Morning`, `Pop`, `Accentuate`, `Portrait`, `Smooth`, `Fine Art`, `Bright`, `Push`, `Structure`, `Silhouette`, Apple looks), optical highlight `Glow` bloom via `RgbSat`, Gallery Frame print border, and `.ed-profile-select` polish.*
1. **`MY LOOKS` System:** `Current`, `Last edits`, `+ Save as Look` custom user presets saved in SQLite, `Customise` stacked edit-layer inspector/reordering, and Look recipe Export/Share.
2. **`DISCOVER` Curated Looks:** Built-in high-craft look recipes matching your iPhone reference (`Golden Glow`, `Vintage Glow`, `Venice`, `Portrait`, `Smooth`, `Pop`, `Accentuate`, `Faded Glow`, `Morning`, `Fine Art`, `Noir`, `Silhouette`) with smooth Smoked Crystal preview transitions and live strength slider.

### Phase 4 — Multi-Cloud & Online Drives Settings (`rclone`-Backed in Rust) ✅ COMPLETED
*Delivered (`src-tauri/src/commands_cloud.rs`, `media_server.rs`, `src-ui/src/views/drives.rs`, `sidebar.rs`, `components/mod.rs`): Managed isolated `rclone` sidecar + one-click installer, 9 simultaneous providers (`Google Drive`, `Microsoft OneDrive`, `Dropbox`, `Google Photos`, `Amazon S3 / R2 / B2`, `Nextcloud / WebDAV`, `MEGA`, `pCloud`, `Box`), non-blocking `lsjson` & quota sync into SQLite `volumes`/`media_items`, on-demand `rclone://` SSD caching & streaming in `media_server.rs`, Pause/Resume/Remove controls, Smoked Crystal Cloud Drives panel, and simultaneous Windows (`x86_64-pc-windows-gnu` with `CREATE_NO_WINDOW`) parity.*

### Phase 5 — Face Accuracy, Infinite Scroll Fluidity, Slider Drag Fix & Dedicated Edit Studio ✅ COMPLETED
*Delivered across Rust core/backend (`vectors.rs`, `cluster.rs`, `commands_people.rs`, `commands_studio.rs`, `media_server.rs`, `schema.sql`, `db.rs`) and Leptos UI (`studio.rs`, `editor.rs`, `editor_panels.rs`, `people.rs`, `albums.rs`, `drives.rs`, `lightbox.rs`, `sidebar.rs`, `components/mod.rs`, `app.rs`, `smoked-crystal.css`):*
1. **Face Match Accuracy & Outlier Guard:** Added `cosine_sim_normalized`, quality/outlier-resistant `compute_weighted_centroid` (filtering low-similarity outlier faces), tightened clustering thresholds (`cluster.rs` & `commands_people.rs`), tiered `match` / `possible` merge badges (`>= 50%` emerald, `36–49%` amber), and filtered false `<= 35%` matches out of default merge suggestions.
2. **Fluid Infinite Scroll Pagination:** Replaced all 5 manual `"Show more photos"` buttons (`People`, `Person Detail`, `Album Detail`, `Folder Album`, `Duplicates`) with reusable `<AutoLoadSentinel>` powered by `IntersectionObserver` (`rootMargin: 650px`).
3. **Auto-Dismiss Clipboard & Save Notices:** Added sequenced timer auto-dismiss (`2.2s`) and route/Edit-entry clearing in `LightboxModal`.
4. **Live Drag Fix for Sliders & Tone Curve:** Fixed DOM remounting caused by un-memoized `st.get()` discriminators inside `editor.rs` / `editor_panels.rs` and added leak-free window-captured drag (`install_window_drag`) across `EdSlider` and `CurvesWidget`.
5. **Isolated `Edit Studio` Workspace (`NavSection::Studio`):** Dedicated Lightroom/Snapseed-inspired workspace backed by `studio_items` + `/studio-media/:id` streaming where users explicitly import photos/RAW/videos from Device (`rfd`) or add selected Library items. Supports full non-destructive `<PhotoEditor>` editing plus a native `ffmpeg`-backed `<VideoStudioEditor>` (live preview Exposure/Contrast/Saturation/Warmth/Fade/Vignette + Looks, Trim Start/End, Rotate/Flip, Mute Audio, Capture Frame to Studio, and H.264 MP4 export on macOS & Windows with `CREATE_NO_WINDOW`).

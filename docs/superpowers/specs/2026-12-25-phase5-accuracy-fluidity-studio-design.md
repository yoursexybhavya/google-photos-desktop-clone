# Phase 5 Design Spec — Face Accuracy, Fluid Sliders/Scroll & Dedicated Edit Studio

**Date:** 2026-12-25  
**Target Codebase:** `fotosk-core`, `src-tauri`, `src-ui`, `smoked-crystal.css`

## 1. Face Match Accuracy & Merge Picker Integrity
- **Root Cause Observed:** `cosine_sim_slice` computed raw dot products without L2 normalization; `compute_normalized_centroid` averaged manual/low-quality outlier embeddings equally; balanced clustering threshold (`0.42`) allowed lookalikes/relatives into clusters; and Merge Picker displayed every stranger (`<35%` down to `27%`) in green `{pct}% match` badges.
- **Solution:**
  1. Normalize `cosine_sim_slice(a, b)` cleanly (`dot / sqrt(||a||² * ||b||²)`).
  2. Weight cluster centroids by face `quality_score` (`0.25..1.0`) and exclude low-similarity outlier embeddings (`< 0.30` when strong core faces exist) in `sync_cluster_metadata` / `recluster_all_conn`.
  3. Tighten thresholds: `strict = 0.56`, `balanced = 0.48`, `inclusive = 0.41`, and tighten `seed_guard` in `cluster.rs`.
  4. In `people_get_merge_candidates`, filter out unrelated strangers `< 0.35` by default (showing low scores only when searching by name), raise `SUGGESTED_MATCH_THRESHOLD` to `0.50`, and separate green `>= 50%` matches from amber `35–49%` similar matches and muted gray `< 35%` search-only items.

## 2. Infinite Auto-Scroll Pagination
- **Root Cause Observed:** Manual `"Show more photos"` / `"Show More"` buttons in `people.rs`, `albums.rs`, and `drives.rs` stopped scrolling after small batches.
- **Solution:** Add ONE shared `<AutoLoadSentinel>` component backed by `IntersectionObserver` (`rootMargin: "650px 0px"`) with scroll-container fallback so grids load smoothly as you scroll down.

## 3. Auto-Dismiss Lightbox Clipboard / Save Toast
- **Root Cause Observed:** `action_notice` in `lightbox.rs` had no dismiss timeout, leaving `"Copied image to clipboard"` stuck across views and into Edit mode.
- **Solution:** Generation-guarded `2200ms` auto-dismiss timer on `flash_notice`, plus immediate clear on Edit, Prev/Next step, or Close.

## 4. Fix Un-draggable Sliders & Tone Curve Graph
- **Root Cause Observed:** Outer closures in `editor.rs` (`match st.get().mode`), `CurvesWidget`, and `MaskingSection` read `st.get()` directly — causing Leptos to unmount & remount `.ed-slider` and `.ed-histogram` DOM nodes on the very first `st.update()` pixel change, killing drag mid-gesture! Additionally, `CurvesWidget` lacked `ev.prevent_default()`, and element-only `set_pointer_capture` drops events in macOS WKWebView when cursor moves off narrow tracks.
- **Solution:**
  1. Memoize reactive boundaries (`Memo::new` on `mode`, section `options_open`, `curve_mode`, `selected_mask`) so DOM nodes stay mounted throughout any drag.
  2. Build shared `start_window_drag` attaching global `window` `pointermove`/`mousemove` and `pointerup`/`mouseup` handlers cleanly on `pointerdown` (`ev.prevent_default()`) for 60fps dragging everywhere in WKWebView.

## 5. Dedicated `Edit Studio` Sidebar Section (Photos & Videos — Lightroom & Snapseed Flow)
- **Workspace Isolation:** Dedicated `NavSection::Studio` (`Edit Studio`) in the sidebar containing **only** photos & videos explicitly added by the user via **`+ Import from Device`** (native multi-file picker for Mac/drives/USB folders) or **`+ Add from Library`** (including "Send to Studio" from Lightbox/Selection Bar). Never dumps the whole 31k Library or auto-adds edited photos.
- **Backend (`commands_studio.rs` + `studio_items` SQLite table + `/studio-media/:id` Axum route):** Stores Studio items cleanly, saves non-destructive photo/video adjustments, exports edited photos cleanly, and exports trimmed/graded MP4 videos via `ffmpeg`.
- **UI (`studio.rs` + Video Studio Mode):** Supports `All | Photos | Videos | Edited` filtering, full Lightroom + Snapseed `PhotoEditor` for photos, and real-time color grading + trim + rotate + mute + frame capture + MP4 export for videos!

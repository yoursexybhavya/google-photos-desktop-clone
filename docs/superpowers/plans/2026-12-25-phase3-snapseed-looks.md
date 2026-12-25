# Phase 3 Implementation Plan — Snapseed Looks & Discover Presets

**Goal:** Implement authentic Snapseed `MY LOOKS` and `DISCOVER` curated presets with optical glow bloom, gallery frames, custom user looks, Last Edits memory, and Smoked Crystal look cards powered by pure Rust (`fotosk-dsp` + `src-ui`).

**Spec:** [`docs/superpowers/specs/2026-12-25-phase3-snapseed-looks-design.md`](../specs/2026-12-25-phase3-snapseed-looks-design.md)

---

### Task 1: Optical Glow, Frame Border & 14 Curated Snapseed Looks in `fotosk-dsp`
- Add `glow: f32` and `frame_border: f32` to `DevelopParams` (`types.rs`).
- Add soft highlight halo bloom (`glow > 0`) via `RgbSat`, crisp gallery `frame_border` framing, and authentic look recipes (`Golden Glow`, `Vintage Glow`, `Venice`, `Faded Glow`, `Morning`, `Pop`, `Accentuate`, `Portrait`, `Smooth`, `Fine Art`, `Bright`, `Push`, `Structure`, `Silhouette`) in `pipeline.rs`.
- Add unit tests verifying `Golden Glow` warming + glow bloom, `Vintage Glow` lifted blacks, and `frame_border` edge border rendering cleanly.

### Task 2: `MY LOOKS` & `DISCOVER` UI + Look Persistence in `src-ui`
- Add `SavedLook`, `LooksCatalog`, `save_custom_looks`, `load_custom_looks`, `save_last_edit_look`, `load_last_edit_look`, `favorite_looks`, and `FILTER_PRESETS` expansion in `editor_state.rs`.
- Build `LooksPanel` in `editor_panels.rs` featuring:
  - `MY LOOKS | DISCOVER` segmented switcher
  - `Current` + `Last edits` + saved user custom look cards with inline `+ Save as Look` creator + `Customise` + `Share Look` (copies JSON to clipboard)
  - `DISCOVER` look grid cards (`Golden Glow`, `Vintage Glow`, `Venice`, etc.) with `(i)` Look Inspector & Heart Favorite toggle + `Amount` & `Gallery Frame` sliders.
- Wire `LooksPanel` into `editor.rs` & style `.ed-looks-*` in `src-ui/styles/smoked-crystal.css` (plus fix `.ed-profile-select` truncation width).

### Task 3: Full Verification, Audit & Commit Phase 3
- Run `npm run typecheck && npm run test:rust`, Windows cross-check, macOS packaging, `smoke`, `GPHOTOS_UI_AUDIT=1`, visually verify Editor screenshots, commit & push Phase 3 cleanly!

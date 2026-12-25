# Phase 1 Design Spec — Icon Alignment, Face Match `%` Restoration & Smoked Crystal Liquid UI Unification

**Date:** 2026-12-25  
**Target Codebase:** Pure-Rust Tauri + Leptos WASM (`src-ui/`, `src-ui/styles/smoked-crystal.css`)  
**Non-Negotiables:** Pure Rust (`src-ui` WASM + `fotosk-core`), Smoked Crystal (dark) & Frosted Alabaster (light) design continuity, zero regression in Windows cross-compilation (`x86_64-pc-windows-gnu`), zero source drive mutation.

## 1. Problems Solved
1. **Broken/Misaligned Toolbar & Editor Icons (`icons.rs`, `editor.rs`, `smoked-crystal.css`):**
   - `heart` SVG path in `src-ui/src/icons.rs` landed at `x=10` before the right lobe, distorting the right curve.
   - `compare` SVG drew an inner `circle` inside an already-circular `.ed-compare-btn` border, appearing misaligned.
   - `rotateCw` and inline-SVG elements inside icon pills suffered baseline vertical drift when `display: block` and `line-height: 0` weren't enforced across `.ed-icon-capsule button`, `.ed-compare-btn`, and `.lb-btn`.
2. **Missing Face Similarity Match Percentage (`people.rs`):**
   - `commands_people.rs::people_get_merge_candidates` computes cosine similarity (`MergeCandidateRecord.similarity`) across all 3,117+ clusters and sorts descending, but `src-ui/src/views/people.rs` omitted rendering `{pct}% match` badges and `Select Suggested` / `Select Visible` / `Clear` batch controls inside `.merge-picker-modal`.
3. **Unstyled Legacy Chrome in Photo Editor, Lightbox & Sub-Settings (`smoked-crystal.css`):**
   - Editor still rendered an edge-glued dark band, flat dark inspector strip, yellow `Done` button, and unstyled controls.
   - Lightbox Info Drawer, Diagnostics, Offline AI Setup, Vault Passcode Drawer, Shortcuts, Albums/Dates, and Merge Picker still inherited legacy flat styling instead of floating Smoked Crystal / Frosted Alabaster liquid glass.

## 2. Design Architecture
### A. Icon Precision & Alignment (`src-ui/src/icons.rs`)
- Replace `heart` path with a mathematically symmetric cubic Bezier heart around `x=12`:
  `M12 20.2C12 20.2 4 15.1 4 9.2A4.4 4.4 0 0 1 12 6.8a4.4 4.4 0 0 1 8 2.4c0 5.9-8 11-8 11z`.
- Replace `compare` path with a crisp split-frame before/after glyph (outer rounded rectangle `x=4..20, y=5..19`, vertical center divider `x=12`, shaded left "before" half + right stroke lines) without redundant outer circle so it sits cleanly inside `.ed-compare-btn`.
- Enforce global SVG centering (`display: block; flex-shrink: 0;`) on icons inside buttons, capsules, `.ed-compare-btn`, `.ed-icon-capsule button`, `.lb-btn`, `.mp-check`, and `.nav-icon`.

### B. Merge Picker Similarity Badge & Batch Controls (`src-ui/src/views/people.rs`)
- Add testable helper `face_match_badge(similarity: f64) -> Option<(i32, String)>` returning `(pct, "{pct}% match")` whenever `similarity > 0.0` (clamped `0..=100`).
- Inside `.merge-picker-modal`:
  - Render `.mp-controls-row` above `.mp-grid` with:
    - `Select Suggested (>= 45%)` (toggles/adds all currently visible candidates with `similarity >= 0.45`)
    - `Select Visible`
    - `Clear`
    - `{count} selected` `.mp-selected-pill` badge
  - Inside each `.mp-card`: highlight `.is-suggested` when `similarity >= 0.45` and render `<span class="mp-badge tnum">{badge_label}</span>` cleanly alongside face count.

### C. Floating Crystal Islands Across Editor, Lightbox & Sub-Settings (`src-ui/styles/smoked-crystal.css`)
- **Photo Editor (`PhotoEditor`):**
  - Full-bleed edge-to-edge stage (`background: var(--fc-void)`) behind floating glass islands inset `12–14px`.
  - `.ed-topbar`: transparent wrapper hosting floating glass capsules (`ed-left-capsule` group / compare / revert / zoom, center `.ed-seg` segmented `Adjust | Filters | Crop | Tools`, right `.ed-icon-capsule` + Platinum `.ed-done-btn` CTA matching `#f7f7f4`/`#17191d`).
  - `.ed-inspector`: floating Smoked Crystal sheet (`margin: 72px 14px 14px 0`, `border-radius: var(--fc-r-2xl)`, double bezel + `--fc-glass-blur-strong`) on dark & light themes.
- **Lightbox & Modals:**
  - Floating frosted `.lightbox-header` capsule (`margin: 12px 14px`, pill corners, frosted blur), floating `.lb-btn` pills, floating `.info-panel` crystal drawer (`margin: 12px 14px 14px 0; border-radius: var(--fc-r-2xl)`), floating `.lb-nav` circles.
  - Restyle `.merge-picker-modal`, `.setup-modal`, `.shortcuts-modal`, `.loc-editor-modal`, `.hvb-drawer`, `.setup-callout`, `.mp-card`, `.info-edit-input`, `.info-block` with coherent Smoked Crystal (Dark) and Frosted Alabaster (Light) tokens, zero legacy flat/yellow accents.

## 3. Verification Criteria
- Unit tests in `src-ui` covering `face_match_badge` formatting/clamping + `is_suggested_similarity`.
- `npm run typecheck`, `npm run test:rust`, Windows `cargo check --target x86_64-pc-windows-gnu`, `npm run package:rust-mac`, `npm run smoke`, and `GPHOTOS_UI_AUDIT=1` passing with `TOTAL_LAYOUT_FAILS = 0`, `TOTAL_STEP_FAILS = 0`, `brokenImgs = 0`, plus visual screenshot inspection of Editor, Lightbox Info Drawer, Setup/Diagnostics modal, and Light/Dark themes.

# Phase 3 Design Spec — Snapseed Looks & Discover Presets Suite

**Date:** 2026-12-25  
**Target Codebase:** `native/rust/crates/fotosk-dsp`, `src-ui/src/views/editor_state.rs`, `editor_panels.rs`, `editor.rs`, `smoked-crystal.css`  
**Reference Analyzed:** User's iPhone Snapseed screenshots (`MY LOOKS`: `Current`, `Last edits`, `+ SAVE AS LOOK`, `Share`, `Customise`; `DISCOVER`: `Golden Glow`, `Vintage Glow`, `Venice` + Frame Border + `(i)` info + Favorite heart).  
**UI Rule:** Smoked Crystal / Frosted Alabaster design language (`--fc-glass-blur-strong`, Platinum CTAs, crisp springs).

## 1. Snapseed Look Architecture (`fotosk-dsp`)
Upgrade `preset_look_adjust` + add full recipe-driven `SnapseedLookDef` + `frame_border` & `glow` optical bloom inside `native/rust/crates/fotosk-dsp`:
- **Optical Bloom (`halation` / `glow`) & Crisp Gallery White Frame (`frame_border`):**
  - `glow` softens bright highlights with radial highlight aura using the O(1) integral summed-area table (`RgbSat`) — giving `Golden Glow`, `Vintage Glow`, `Faded Glow`, and `Morning` their authentic radiant Snapseed glow!
  - `frame_border: f32` (`0..100`) renders an authentic architectural cream/white matte photo border directly onto both live `<canvas>` preview and full-res saved JPEGs.
- **Built-In Curated Looks (`DISCOVER` + Classics):**
  - Featured Discover Looks: `Golden Glow`, `Vintage Glow`, `Venice`, `Faded Glow`, `Morning`, `Pop`, `Accentuate`, `Portrait`, `Smooth`, `Fine Art`, `Bright`, `Push`, `Structure`, `Silhouette`, plus all Apple-style looks (`Vivid`, `Vivid Warm`, `Vivid Cool`, `Dramatic`, `Dramatic Warm`, `Dramatic Cool`, `Mono`, `Silvertone`, `Noir`).
  - Every look carries an author tag (`@fotosk`, `@curated`), short look description for `(i)` Look Details pill, customizable parameter overrides (`glow`, `fade`, `warmth`, `tint`, `clarity`, `contrast`, `saturation`, `vignette_amount`, `grade_shadows`, `grade_highlights`, `frame_border`), and favorite heart toggling.

## 2. `MY LOOKS` & `DISCOVER` Smoked Crystal UI
Inside `PhotoEditor` (`Filters` / `Looks` tab):
- **`MY LOOKS | DISCOVER` segmented capsule switcher** cleanly styled in Smoked Crystal glass.
- **`MY LOOKS` view:**
  - Thumbnail cards for `Current`, `Last edits` (persisted in `localStorage` on every Apply/Done), and user-saved custom looks (`custom_looks` persisted in `localStorage`).
  - **`+ Save as Look`** Platinum CTA prompting look name right inline & saving full non-destructive `EditorState` recipe.
  - **`Customise`** (jumps seamlessly into `Adjust` / Look Details to fine-tune sliders of any applied look) & **`Share`** (copies portable Look JSON preset to clipboard with toast confirmation).
- **`DISCOVER` view:**
  - Visual preview grid cards showing each look rendered onto the live photo thumbnail, Favorite Look star/heart button, `(i)` look breakdown card, **`Amount (0..100%)`** strength slider, and **`Gallery Frame (0..100%)`** border slider!
- Also fix the subtle `40_photo_editor.png` `.ed-profile-select` truncation width spotted during Phase 2 review.

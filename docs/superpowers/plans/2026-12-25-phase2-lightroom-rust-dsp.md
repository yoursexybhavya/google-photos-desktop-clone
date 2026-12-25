# Phase 2 Implementation Plan — Lightroom-Parity Rust DSP Engine

> **For agentic workers:** Build bottom-up with strict unit test gates (`fotosk-dsp` -> `fotosk-core` -> `src-ui` -> `src-tauri`), package, audit live screenshots, and commit cleanly.

**Goal:** Deliver Adobe Lightroom-parity non-destructive editing powered by a shared pure-Rust DSP engine (`fotosk-dsp`) inside FOTOSK's Smoked Crystal Editor UI.

**Architecture:** Create shared zero-platform crate `native/rust/crates/fotosk-dsp`, wire it into `fotosk-core` and `src-ui` (`wasm32`), replace CSS-only preview limitations in `PhotoEditor` with coalesced real-time Rust WASM `<canvas>` rendering, and add all Lightroom panels (`Light + Curve`, `Color + Mixer + Point Color + Grading`, `Effects`, `Detail`, `Optics`, `Lens Blur`, `Masking`, `Geometry`, `Snapshots`, `Copy/Paste`, `Auto/B&W/HDR`, `Profile`, `Filmstrip`) styled natively in Smoked Crystal.

**Spec:** [`docs/superpowers/specs/2026-12-25-phase2-lightroom-rust-dsp-design.md`](../specs/2026-12-25-phase2-lightroom-rust-dsp-design.md)

---

### Task 1: Create `native/rust/crates/fotosk-dsp` with Complete Lightroom DSP Pipeline + Unit Tests (TDD)
- Define `DevelopParams`, `MixerChannel`, `ColorGradeZone`, `MaskLayer`, `EditSnapshot`, `BokehShape`, `ColorProfile`, `PointColorParams`, `OpticsParams`, `LensBlurParams`, `DetailParams`, `EffectsParams`, `GeometryParams`.
- Implement fast, cache-friendly pure-Rust kernels: LUT precomputation (Light + Contrast + Parametric/Point Curve + Levels + BW/Profile), 8-channel HSL + Point Color + 3-way Color Grading, 2-scale box/separable spatial blur for Texture / Clarity / Dehaze / Sharpening / Noise Reduction / Lens Blur, Grain, Post-Crop Vignette (Midpoint/Roundness/Feather), Chromatic Aberration & Lens Distortion, Mask blending, and `apply_develop_rgba`.
- Implement `auto_tone_rgba` and `auto_straighten_rgba`.
- Write unit tests covering every module (`cargo test --manifest-path native/rust/crates/fotosk-dsp/Cargo.toml`).

### Task 2: Integrate `fotosk-dsp` into `fotosk-core` & Verify Cross-Compilation
- Wire `native/rust/Cargo.toml` and `native/rust/crates/fotosk-core/Cargo.toml` + `editor_dsp.rs` cleanly onto `fotosk-dsp` (keeping backward compat for `EditorPostOps`).
- Add optional native full-resolution render endpoint `media_render_edit_native` (or reuse `media_save_edit` + Rayon `render_edited_jpeg_native` cleanly).
- Verify `fotosk-core`, `src-tauri`, and Windows cross-checks compile & pass all tests.

### Task 3: Upgrade `src-ui/src/views/editor.rs` & `Lightbox` Integration for Full Lightroom Features + Smoked Crystal UI
- Wire `src-ui/Cargo.toml` to `fotosk-dsp`.
- Implement cached offscreen source decoding (`<= 960px` interactive preview buffer) + coalesced `requestAnimationFrame` WASM canvas rendering + interactive Split/Toggle Before-After Compare + full-res Done export using `apply_develop_rgba`.
- Implement Smoked Crystal inspector sections for `Auto | B&W | HDR`, `Profile`, `Light` (+ Curve Point/Parametric), `Color` (+ Temp/Tint/Vibrance/Saturation + 8-Channel Color Mixer + Point Color + 3-Way Color Grading), `Effects` (+ Texture/Clarity/Dehaze/Vignette/Grain), `Detail` (+ Sharpening/NR), `Optics`, `Lens Blur`, `Crop & Geometry` (`Vertical`/`Horizontal` keystone + aspect/straighten/flip/rotate), `Tools` (`Spot Heal`, `Red-Eye`, `Radial/Linear Masks`), `Snapshots`, `Copy/Paste Settings` (app-wide context clipboard across photos), and optional floating Editor Filmstrip.
- Extend `src-ui/styles/smoked-crystal.css` seamlessly for all new Lightroom controls (color wheel / mixer pills, curve channels, grading tabs, mask pills, snapshot chips, filmstrip capsule) in Dark & Light themes.

### Task 4: Full Verification, Live WKWebView Audit & Phase 2 Commit
- Run `npm run typecheck && npm run test:rust`, Windows cross-checks, `npm run package:rust-mac`, `npm run smoke`, `GPHOTOS_UI_AUDIT=1`, inspect `40_photo_editor.png` and `40b_editor_1080.png`, save memory, and commit & push Phase 2 cleanly!

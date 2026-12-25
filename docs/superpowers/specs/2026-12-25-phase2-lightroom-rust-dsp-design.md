# Phase 2 Design Spec — Adobe Lightroom-Parity Non-Destructive Rust Edit Engine

**Date:** 2026-12-25  
**Target Codebase:** `native/rust/crates/fotosk-dsp` (new shared no-OS crate), `fotosk-core`, `src-ui`, `src-tauri`  
**Reference Analyzed:** `/Applications/Adobe Lightroom.app/Contents/Resources/LrDevelopController.lua` + User Lightroom Desktop & Classic Screenshots  
**UI Rule:** Keep 100% FOTOSK **Smoked Crystal / Frosted Alabaster** floating-glass UI/UX (`src-ui/styles/smoked-crystal.css`); mirror Adobe Lightroom's complete non-destructive Develop feature set and parameters underneath.

## 1. Unified Pure-Rust DSP Engine (`fotosk-dsp`)
Extract all pixel DSP math into `native/rust/crates/fotosk-dsp` (depending only on `serde` so it compiles natively for `wasm32-unknown-unknown`, macOS ARM64, and `x86_64-pc-windows-gnu` with zero duplicated logic):

1. **Tone & Light Stage:**
   - Profiles (`Adobe Color`, `Adobe Landscape`, `Adobe Portrait`, `Adobe Vivid`, `Adobe Monochrome`, `FOTOSK Neutral`) & `HDR` / `B&W` toggles.
   - `Exposure` (`-5..+5` stops mapped from `-100..+100` UI), `Contrast`, `Highlights`, `Shadows`, `Whites`, `Blacks` (shoulder/toe highlight recovery and deep shadow lift curves), `Brilliance`, `Brightness`.
   - `Parametric Curve` (`highlights`, `lights`, `darks`, `shadows` smooth Hermite splines) + `Point Curve` (`rgb`, `red`, `green`, `blue` Catmull-Rom 256-entry LUT) + `Levels` (Black / Gamma / White).
   - `Auto Tone` (`auto_tone_rgba`) computing balanced `exposure`, `contrast`, `highlights`, `shadows`, `whites`, `blacks`, `vibrance`.
2. **Color Stage:**
   - White Balance `Temp` (`-100..+100`) & `Tint` (`-100..+100`), `Vibrance` (chrominance-preserving skin-safe saturation), `Saturation`, `Cast`.
   - **Color Mixer / HSL (`8` channels):** Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta with per-channel Hue / Saturation / Luminance adjustments (`±100`), plus `Point Color` narrow hue range targeting (`hue_shift`, `sat_scale`, `lum_scale`, `range`).
   - **Color Grading (`3-way`):** Shadows, Midtones, Highlights Hue/Saturation/Luminance wheels + `Blending` & `Balance`.
3. **Effects, Detail, Optics & Lens Blur Stage:**
   - `Texture` (medium-frequency bandpass local contrast), `Clarity` (broad local tonal separation), `Dehaze` (dark-channel transmission recovery).
   - `Post-Crop Vignette` (`amount` `-100..+100` dark or bright, `midpoint`, `roundness`, `feather`).
   - `Grain` (`amount`, `size`, `roughness` deterministic hash noise).
   - `Detail` (`Sharpening`: Amount, Radius, Detail, Edge Masking; `Noise Reduction`: Luminance, Detail, Contrast, Color NR).
   - `Optics` (`Remove Chromatic Aberration` / Defringe + `Distortion` barrel/pincushion warp).
   - `Lens Blur` (`Blur Amount`, `Bokeh Shape`: Circle / Pentagon / Bubble, `Focal Range` radial focus protection).
4. **Local Masking & Retouch:**
   - Radial & Linear Gradient `MaskLayer` entries supporting local `exposure`, `contrast`, `highlights`, `shadows`, `warmth`, `tint`, `saturation`, `clarity`.
   - Red-Eye desaturation & Spot Healing / Blemish removal (`retouch_spots` + feather/opacity).

## 2. Live Preview & Non-Destructive Workflow (`PhotoEditor`)
- **Live `<canvas>` Develop Preview:** Decodes source image once into an interactive buffer (`<= 960px` max edge) inside `PhotoEditor` (`src-ui/src/views/editor.rs`), runs `fotosk_dsp::apply_develop_rgba` via `requestAnimationFrame` on every slider/mask/preset change, supports `Compare Before/After` (full toggle & draggable split), interactive curves, and saves both full-quality JPEG preview + `editStateJson` cleanly.
- **Workflow Features:**
  - `Auto | B&W | HDR` header pills + Profile selector inside Smoked Crystal Inspector.
  - `Copy Edit Settings` / `Paste Edit Settings` app-level clipboard + Named `Snapshots` list persisted in `editStateJson`.
  - Expandable floating **Filmstrip** inside Editor when browsing multiple library photos so users can jump photo-to-photo while editing or paste settings across shots.
  - Full `Crop & Geometry` (`Straighten`, `Vertical`, `Horizontal` keystone warp, `Rotate`, `Flip`, `Aspect Ratios`) and `Tools` (`Spot Heal`, `Red-Eye`, `Radial Mask`, `Linear Mask`).

## 3. Verification
- Comprehensive unit tests in `fotosk-dsp` verifying Tone/Light monotonic bounds, HSL 8-channel selective shifts, Color Grading, Dehaze/Clarity, Vignette/Grain/LensBlur/Optics, Masking isolation, Auto Tone, and Snapshot roundtrip.
- Zero regression in `fotosk-core`, `src-tauri`, `src-ui` WASM, and `x86_64-pc-windows-gnu` cross-check.
- Live `FOTOSK.app` build + 46-shot `GPHOTOS_UI_AUDIT=1` verification + visual screenshot check of the upgraded Smoked Crystal Lightroom-parity Editor.

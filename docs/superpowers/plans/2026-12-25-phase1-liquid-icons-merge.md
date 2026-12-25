# Phase 1 Implementation Plan — Icon Alignment, Face Match `%` & Liquid UI Unification

> **For agentic workers:** Implementing sequentially with TDD, full Rust + Windows cross-check, macOS packaging, live WKWebView audit, and screenshot verification.

**Goal:** Fix misaligned SVG toolbar icons (`heart`, `compare`, icon button vertical centering), restore face similarity `%` badges + `Select Suggested` batch helpers inside People Merge Picker, and unify Smoked Crystal / Frosted Alabaster floating-glass Liquid UI across Photo Editor, Lightbox, Modals, and Sub-Settings.

**Architecture:** Additive pure-Rust SVG/Leptos updates (`src-ui/src/icons.rs`, `src-ui/src/views/people.rs`) paired with cohesive Smoked Crystal CSS layer rules (`src-ui/styles/smoked-crystal.css`) so floating crystal islands, Platinum CTAs, and light/dark tokens apply uniformly without altering layout contracts or read-only storage safety.

**Tech Stack:** Rust (Leptos CSR WASM, Tauri v2), CSS3 (`backdrop-filter`, custom properties), Cargo test + `GPHOTOS_UI_AUDIT=1`.

**Spec:** [`docs/superpowers/specs/2026-12-25-phase1-liquid-icons-merge-design.md`](../specs/2026-12-25-phase1-liquid-icons-merge-design.md)

## Global Constraints
- Pure Rust (`src-ui` WASM); Windows cross-check must stay green (`x86_64-pc-windows-gnu`).
- Preserve existing `[data-testid=...]` attributes so all automated UI audits keep targeting reliably.
- Never drop existing functionality or regress 46-shot layout audit (`TOTAL_LAYOUT_FAILS = 0`).

---

### Task 1: Face Match Percentage Helper & Merge Picker Batch Controls
**Files:**
- Modify: `src-ui/src/views/people.rs:1-40, 650-725`
- Test: `src-ui/src/views/people.rs` (`#[cfg(test)] mod tests`)

- [ ] **Step 1: Add pure `face_match_pct` / `face_match_label` helpers and failing unit tests in `src-ui/src/views/people.rs`**
  - Verify clamping (`0..=100`), threshold (`> 0.0` produces `Some`), and `is_suggested_similarity(sim >= 0.45)`.
- [ ] **Step 2: Run `cargo test --manifest-path src-ui/Cargo.toml` to verify test fails before implementation**
- [ ] **Step 3: Implement helpers + render `.mp-badge`, `.is-suggested`, and `.mp-controls-row` (`Select Suggested (>=45%)`, `Select Visible`, `Clear`, `.mp-selected-pill`) in `PeopleView` Merge Picker**
- [ ] **Step 4: Run `cargo test --manifest-path src-ui/Cargo.toml` to confirm green**

### Task 2: Symmetric & Aligned Toolbar / Editor SVG Icons
**Files:**
- Modify: `src-ui/src/icons.rs:60-126`

- [ ] **Step 1: Fix `"heart"`, `"compare"`, and `"rotateCw"` SVG path geometry around `24x24` center `(12, 12)` and enforce `style="display:block;flex-shrink:0"` on the rendered `<svg>`**
- [ ] **Step 2: Run `npm run typecheck` to verify clean WASM compilation**

### Task 3: Smoked Crystal & Frosted Alabaster Liquid UI Across Editor, Lightbox, Merge Picker & Sub-Settings
**Files:**
- Modify: `src-ui/styles/smoked-crystal.css`
- Check selectors in: `src-ui/src/views/editor.rs`, `src-ui/src/views/lightbox.rs`, `src-ui/src/components/mod.rs`

- [ ] **Step 1: Add comprehensive `.fc-app` Liquid UI rules in `src-ui/styles/smoked-crystal.css` covering:**
  - Icon button optical flex centering (`.ed-icon-capsule button`, `.ed-compare-btn`, `.lb-btn`, `.info-mini-btn`)
  - Photo Editor floating glass topbar capsules, Platinum `.ed-done-btn`, floating `.ed-inspector` sheet, frosted `.ed-section` headers/sliders/curves/histogram, Light Mode parity
  - Lightbox floating crystal `.lightbox-header`, floating `.info-panel` crystal drawer, frosted `.lb-nav` & `.loc-editor-modal`, `.slideshow-topbar`
  - Merge Picker (`.merge-picker-modal`, `.mp-card`, `.mp-badge`, `.mp-check`, `.mp-controls-row`), Setup Guide / Offline AI Installer, Diagnostics, Keyboard Shortcuts, Vault Passcode drawer (`.hvb-drawer`), and sub-settings form controls.
- [ ] **Step 2: Run full Phase 1 verification (`npm run typecheck && npm run test:rust` + Windows `cargo check` + `package:rust-mac` + `smoke` + `GPHOTOS_UI_AUDIT=1`), visually inspect Editor, Lightbox Info, Diagnostics/Setup, and People Merge Picker screenshots, save memory, and commit Phase 1 cleanly!**

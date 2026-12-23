# Contributing to FOTOSK

Thank you for helping improve **FOTOSK**! Whether you are fixing a bug, improving macOS/Windows parity, tuning Rust performance, or refining Apple Photos-inspired UI/UX, contributions are warmly welcomed.

## Core Design Principles

1. **Read-Only Media Guarantee**: Never mutate, overwrite, delete, or alter original photo/video files on external drives or user folders unless inside an explicit, user-triggered copy/move operation. Destructive library actions must be soft/reversible (e.g., `Recently Deleted` / `is_trashed = 1`) or explicitly confirmed.
2. **Rust-First Performance & Parity**: Core indexing, hashing, layout packing, image DSP, and desktop backend live in Rust (`native/rust/crates/fotosk-core`, `src-tauri`, `src-ui`, `native/rust/crates/fotosk-win-helper`). Keep macOS and Windows behavior synchronized whenever modifying shared commands or UI views.
3. **Zero Silent Failures**: Background scans must expose accurate progress bars, allow cancellation, and surface actionable error feedback.

## Local Development Setup

### Prerequisites
- **Rust toolchain** (`rustup`, stable, plus `wasm32-unknown-unknown` target for `src-ui` and `x86_64-pc-windows-gnu` for Windows cross-checks)
- **Trunk** (`cargo install trunk`) for building the Leptos WebAssembly frontend
- **macOS builds**: Xcode Command Line Tools (`swift build` for `gphotos-macos-helper`)
- **Windows builds**: MSVC or MinGW-w64 toolchain (`fotosk-win-helper`)

### Useful Commands

```bash
# Check WebAssembly frontend compilation
npm run typecheck

# Build WebAssembly frontend assets
npm run build

# Run full Rust test suite (src-tauri, fotosk-core, fotosk-win-helper, fotosk-wasm, src-ui)
npm run test:rust

# Build native macOS helper (Swift)
npm run build:helper

# Package release macOS .app bundle into /Applications/FOTOSK.app
npm run package:rust-mac
```

## Pull Request Process

1. Fork the repository and create a topic branch from `main`.
2. Add or update unit/integration tests for your changes (see `src-tauri/tests/fotosk_integration.rs`).
3. Ensure `npm run test:rust` passes with zero failures, and verify `cargo check --target x86_64-pc-windows-gnu` for both `src-tauri` and `fotosk-win-helper` when touching backend/helper code.
4. Keep diffs focused and update documentation when changing user-facing behavior.
5. Open a Pull Request using the repository PR template describing what changed and how it was verified.

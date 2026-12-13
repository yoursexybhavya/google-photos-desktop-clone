# FOTOSK Release Verification Implementation Plan

> **For agentic workers:** Use `superpowers:subagent-driven-development` to implement this plan after the shell, Places, and People plans pass their task reviews.

**Goal:** Build and install the verified canonical FOTOSK app without overwriting the in-progress source changes or opening the user's photo library.

**Architecture:** Make the existing macOS bundler accept a unique output directory and refuse to delete an existing `.app`. Stage only generic model/map assets from the current app bundle in a temporary data directory, build the canonical project, smoke-test using an isolated library, then replace the installed app with a restorable backup.

**Tech Stack:** Bash, Swift Package Manager, TypeScript/Vite, electron-builder/Electron, macOS `ditto`, isolated `GPHOTOS_DATA_DIR`.

**Spec:** `docs/superpowers/specs/2026-12-09-fotosk-native-photos-ux-design.md`

## Global Constraints

- Source photos and folders remain read-only. Deleting in FOTOSK continues to move items to the reversible in-app Trash only.
- Tests and visual checks use synthetic media and an isolated `GPHOTOS_DATA_DIR`; they must not reference the user's `Pictures/iPhone Photos` or external photo archive.
- Existing user changes in the canonical checkout must not be reset, overwritten, staged, committed, or pushed.
- No permanent delete, bulk file move, source write, library migration, or real-library scan is part of this work.

## Files

- `scripts/bundle-macos.sh`: support a caller-specified fresh output directory and refuse to overwrite an existing bundle.
- `tests/bundle-macos-safety.test.sh`: new shell test for output-path selection and no-overwrite behavior.
- `/Applications/FOTOSK.app`: replace only after backup and isolated smoke verification; this is an installation target, not a source file.

## Tasks

### Task 1: Make packaging output non-destructive

**Files:** Modify `scripts/bundle-macos.sh`; create `tests/bundle-macos-safety.test.sh`.

- [ ] Add `FOTOSK_OUT_DIR` with default `$ROOT_DIR/release/mac-arm64` and keep the current app path `$OUT_DIR/FOTOSK.app`.
- [ ] Before `swift build`, `npm run build`, or any deletion, check whether `$APP_DIR` exists; if it does, print the exact path and exit nonzero without removing anything.
- [ ] Remove the unconditional `rm -rf "$APP_DIR"`; keep the `default_app.asar` cleanup scoped only to the newly copied `Electron.app` tree.
- [ ] Add a shell test that creates a sentinel file in a pre-existing app path, runs the guard-only path, and verifies the command refuses to continue and leaves the sentinel untouched.
- [ ] Run `bash -n scripts/bundle-macos.sh && bash -n tests/bundle-macos-safety.test.sh`, then run the shell safety test.

### Task 2: Build and smoke-test with isolated app data

**Files:** Build artifacts only in the unique output directory and temporary test directories.

- [ ] Create unique paths under `$TMPDIR` for `GPHOTOS_DATA_DIR` and `FOTOSK_OUT_DIR`; stage only generic model, map, and gazetteer assets from the old app bundle, never a library database, cache, photo, face crop, or user export.
- [ ] Run `npm run typecheck`, `npm run build`, `npm run build:helper`, then `GPHOTOS_DATA_DIR=<isolated-dir> FOTOSK_OUT_DIR=<fresh-dir> npm run package:mac`.
- [ ] Launch the newly packaged app with `GPHOTOS_DATA_DIR` pointed to a fresh isolated directory; confirm the first-run empty state appears and no real source is scanned or opened.
- [ ] Verify the packaged renderer contains the canonical Places mode and People scan source UI, rather than the older Codex-copy bundle.

### Task 3: Replace the installed app with rollback available

**Files:** `/Applications/FOTOSK.app` and a timestamped backup under `~/Documents/FOTOSK-backups/`.

- [ ] Confirm the isolated smoke test succeeded and the exact canonical output bundle exists.
- [ ] Copy the installed bundle to a timestamped backup using `ditto`; verify the backup exists before moving the old bundle.
- [ ] Move the old `/Applications/FOTOSK.app` to a temporary rollback name, copy the new bundle into `/Applications/FOTOSK.app`, and verify `CFBundleIdentifier` remains `com.local.fotosk`.
- [ ] Launch the installed bundle with an isolated `GPHOTOS_DATA_DIR`, verify the canonical UI starts, and leave the backup intact until the user confirms normal operation.
- [ ] Check for a running FOTOSK process before replacement; do not force-quit it. If it is running, pause installation until the user closes it or explicitly approves quitting it.
- [ ] If launch or verification fails, restore the previous bundle from the rollback copy; do not open the user's existing library to debug the new build.

Expected: the installed app is sourced from the canonical repo, the previous app remains recoverable, and no user photo-library path is accessed during verification.

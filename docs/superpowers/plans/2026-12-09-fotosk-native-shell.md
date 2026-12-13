# FOTOSK Native Shell Implementation Plan

> **For agentic workers:** Use `superpowers:subagent-driven-development` to implement this plan task-by-task, with a fresh review after each task.

**Goal:** Make the installed macOS app shell feel coherent with Apple Photos while keeping the photo library fast, readable, and fully functional.

**Architecture:** Keep the existing Electron/React shell. Refine its existing sidebar, toolbar, and CSS tokens rather than replacing the app structure or adding a UI framework. Use translucent material only for functional chrome; keep the photo canvas clear and high contrast.

**Tech Stack:** Electron 45, React 19, TypeScript, Vite, CSS, existing CDP E2E harness.

**Spec:** `docs/superpowers/specs/2026-12-09-fotosk-native-photos-ux-design.md`

## Global Constraints

- Source photos and folders remain read-only. Deleting in FOTOSK continues to move items to the reversible in-app Trash only.
- Tests and visual checks use synthetic media and an isolated `GPHOTOS_DATA_DIR`; they must not reference the user's `Pictures/iPhone Photos` or external photo archive.
- Existing user changes in the canonical checkout must not be reset, overwritten, staged, committed, or pushed.
- No permanent delete, bulk file move, source write, library migration, or real-library scan is part of this work.

## Files

- `src/renderer/App.tsx`: shell hierarchy, navigation semantics, title/search controls, and theme state.
- `src/renderer/styles.css`: existing token system, shell geometry, material surfaces, focus states, reduced-motion/transparency overrides.
- `tests/e2e_suite/tier1/06-native-shell-appearance.test.ts`: new fixture-backed shell regression test; do not overwrite the existing untracked tier-1 tests.

## Tasks

### Task 1: Lock shell behavior with fixture coverage

**Files:** Create `tests/e2e_suite/tier1/06-native-shell-appearance.test.ts`.

- [ ] Use `createIsolatedEnv`, `seedSyntheticLibrary`, and `launchFotoskApp` from `tests/e2e_suite/lib` to start FOTOSK against a temporary library.
- [ ] Assert the primary sidebar, active navigation item, search field, and timeline grid are visible; verify switching sections preserves a usable back path.
- [ ] Toggle the existing theme control and assert `document.documentElement.dataset.theme` changes between `dark` and `light`.
- [ ] Add assertions for visible keyboard focus on a primary navigation button and for a quiet, unobscured timeline canvas.
- [ ] Bundle and run only synthetic E2E cases before implementation; confirm the new visual contract fails for the intended missing or incorrect behavior. Never use the runner's default `all` mode.

Run:

```bash
mkdir -p tests/e2e_suite/.build
npx esbuild tests/e2e_suite/runner.ts --bundle --platform=node --external:electron --outfile=tests/e2e_suite/.build/runner.cjs
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron tests/e2e_suite/.build/runner.cjs --tier=1 --mode=synthetic
```

Expected: the new shell assertions fail before the design changes; existing tier-1 fixture cases continue to run.

### Task 2: Refine the shell and theme tokens

**Files:** Modify `src/renderer/App.tsx` and `src/renderer/styles.css`.

- [ ] Keep all existing navigation IDs and route behavior; use semantic `<header>`, `<nav>`, `<main>`, and `<aside>` elements where they already fit the component tree.
- [ ] Keep the global search and current controls, but remove duplicate visual chrome and strengthen the hierarchy between sidebar, toolbar, and library content.
- [ ] Refine the existing `--paper`, `--surface`, `--surface-2`, `--ink`, and `--accent` tokens for coordinated light/dark themes; use the system font stack and tabular numerals already present.
- [ ] Apply restrained blur/translucency to the sidebar and toolbar only. Do not place glass cards or overlays over the photo grid.
- [ ] Add solid/opaque fallbacks under `prefers-reduced-transparency: reduce`, gentle non-spatial feedback under `prefers-reduced-motion: reduce`, and visible `:focus-visible` states.
- [ ] Avoid new dependencies and avoid broad rewrites of feature-specific CSS in this task.

### Task 3: Verify the shell against fixture states

**Files:** `tests/e2e_suite/tier1/06-native-shell-appearance.test.ts`, `src/renderer/App.tsx`, `src/renderer/styles.css`.

- [ ] Run `npm run typecheck` and `npm run build`.
- [ ] Run the tier-1 E2E command above and confirm the new shell assertions pass with the existing cases.
- [ ] Capture the fixture app at a wide window and a narrower window in both themes; verify no clipped navigation, hidden controls, or glass-induced loss of photo contrast.
- [ ] Confirm the same shell remains usable with reduced motion and reduced transparency preferences enabled.

Expected: typecheck/build exit 0, E2E tier 1 exits 0, and both screenshots show legible controls and unobscured photos.

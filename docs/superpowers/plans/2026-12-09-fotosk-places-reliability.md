# FOTOSK Places Reliability Implementation Plan

> **For agentic workers:** Use `superpowers:subagent-driven-development` to implement this plan task-by-task, with a fresh review after each task.

**Goal:** Restore a visible local map baseline and prevent satellite-provider failure from leaving Places blank.

**Architecture:** Separate pure MapLibre style construction from view state so it can be tested without a live map or provider. Make the existing PMTiles map the reliable default and retain satellite imagery as an alternate layer/mode. A failed satellite request must not erase the vector map or be reported as a successful opaque fallback.

**Tech Stack:** MapLibre GL JS, PMTiles, Electron main-process HTTP tile proxy, TypeScript, node assertions bundled for Electron.

**Spec:** `docs/superpowers/specs/2026-12-09-fotosk-native-photos-ux-design.md`

## Global Constraints

- Source photos and folders remain read-only. Deleting in FOTOSK continues to move items to the reversible in-app Trash only.
- Tests and visual checks use synthetic media and an isolated `GPHOTOS_DATA_DIR`; they must not reference the user's `Pictures/iPhone Photos` or external photo archive.
- Existing user changes in the canonical checkout must not be reset, overwritten, staged, committed, or pushed.
- No permanent delete, bulk file move, source write, library migration, or real-library scan is part of this work.

## Files

- `src/renderer/features/places/map-style.ts`: new pure style builder for the PMTiles map and satellite mode.
- `src/renderer/features/places/PlacesMapView.tsx`: switcher/default mode, MapLibre initialization, and fallback notice while preserving existing place search, markers, and lightbox behavior.
- `src/main/media-server.ts`: satellite tile provider fallback response; never mask total provider failure as an HTTP-200 transparent success tile.
- `tests/places-map-style.test.ts`: new deterministic style assertions using synthetic `MapConfig` values.
- `tests/places-tile-fallback.test.ts`: new isolated local-server test with provider fetches stubbed to fail.

## Tasks

### Task 1: Add deterministic style and tile-failure tests

**Files:** Create `tests/places-map-style.test.ts` and `tests/places-tile-fallback.test.ts`.

- [ ] Create a `MapConfig` fixture with local PMTiles available and a satellite URL, and assert the default style includes the PMTiles vector source, visible land fill, and labels.
- [ ] Assert satellite mode adds a raster source without removing the vector base layer.
- [ ] Start `LocalMediaServer` with an in-memory or temporary database, replace provider `fetch` with a deterministic rejecting stub, request a satellite tile, and assert failure is not represented by HTTP 200 plus a transparent 1×1 PNG.
- [ ] Run both new tests before implementation and confirm each fails for the current style/fallback behavior.

Run: `npx esbuild tests/places-map-style.test.ts --bundle --platform=node --outfile=dist-electron/places-map-style.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/places-map-style.test.cjs`

Run: `npx esbuild tests/places-tile-fallback.test.ts --bundle --platform=node --external:better-sqlite3 --external:sqlite-vec --external:electron --outfile=dist-electron/places-tile-fallback.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/places-tile-fallback.test.cjs`

Expected: style assertions fail because the current builder makes satellite imagery the base and dims PMTiles; provider failure test fails because the current proxy can return a transparent HTTP-200 tile.

### Task 2: Implement the local-first Places modes

**Files:** Create `src/renderer/features/places/map-style.ts`; modify `src/renderer/features/places/PlacesMapView.tsx`.

- [ ] Export `buildPlacesMapStyle(config: MapConfig, mode: 'map' | 'satellite'): StyleSpecification` from the pure helper.
- [ ] In `map` mode, use the previous local PMTiles country fill/border/label style as the default. In `satellite` mode, add the current satellite raster while retaining the PMTiles context layer.
- [ ] Render a visible, keyboard-accessible `Map | Satellite` control. Initialize in `map` mode, and keep the existing search, markers, back navigation, location metadata, and lightbox callbacks wired in both modes.
- [ ] Add an inline status message when satellite imagery fails; preserve the local PMTiles map and place markers.
- [ ] Keep the existing `MapConfig` IPC contract; do not add a provider dependency or expose secret tokens to renderer code.

### Task 3: Make provider failure explicit and verify offline behavior

**Files:** Modify `src/main/media-server.ts`; run both new tests and existing fixture E2E coverage.

- [ ] On exhausted satellite providers, return a failure status rather than an HTTP-200 transparent tile; preserve useful server-side diagnostics without logging credentials.
- [ ] Confirm a failed satellite request does not trigger a replacement style that hides local PMTiles layers.
- [ ] Run `npm run typecheck`, `npm run build`, the two focused tests, and the E2E Places case `T1-F7-01` in the existing tier-1 Places test file.
- [ ] Do not run the network-dependent `npm run test:location` unless the test is first made deterministic and provider-independent; its current success assertion expects a live HD satellite tile.

Expected: both focused tests and tier-1 Places E2E pass with remote requests blocked; the map canvas and clusters stay visible in default mode.

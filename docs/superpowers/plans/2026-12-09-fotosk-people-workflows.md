# FOTOSK People Workflows Implementation Plan

> **For agentic workers:** Use `superpowers:subagent-driven-development` to implement this plan task-by-task, with a fresh review after each task.

**Goal:** Make People merging discoverable, scope face scans to explicitly selected sources, and guard face-index reset actions.

**Architecture:** Keep the current People IPC and on-device Vision pipeline. Add a typed scan request carrying selected root IDs, validate it at the IPC boundary, and use the existing watch-root inventory for source selection. Keep display filters separate from face-detection settings.

**Tech Stack:** Electron IPC, React 19, TypeScript, SQLite, existing synthetic DB and CDP E2E harness.

**Spec:** `docs/superpowers/specs/2026-12-09-fotosk-native-photos-ux-design.md`

## Global Constraints

- Source photos and folders remain read-only. Deleting in FOTOSK continues to move items to the reversible in-app Trash only.
- Tests and visual checks use synthetic media and an isolated `GPHOTOS_DATA_DIR`; they must not reference the user's `Pictures/iPhone Photos` or external photo archive.
- Existing user changes in the canonical checkout must not be reset, overwritten, staged, committed, or pushed.
- No permanent delete, bulk file move, source write, library migration, or real-library scan is part of this work.

## Files

- `src/shared/platform-bridge.ts`: typed `FaceScanRequest` and scan API contract.
- `src/preload/index.ts`: bridge the source-scoped request without changing unrelated APIs.
- `src/main/ipc/people-ipc.ts`: validate selected root IDs, scope both scan entry points and progress queries, guard merge types/names, and retain existing M1 edits.
- `src/renderer/features/people/PeopleGridView.tsx`: source chooser, scan progress, and separate display/pet-detection state.
- `src/renderer/features/people/PersonDetailView.tsx`: clear merge action and existing confirmation flow.
- `tests/people-source-scope.test.ts`: new isolated DB test for source scoping and merge guards.
- `tests/e2e_suite/tier1/06-people-source-and-merge.test.ts`: new synthetic-library UI test.

## Tasks

### Task 1: Add a failing source-scope API test

**Files:** Create `tests/people-source-scope.test.ts`.

- [ ] Use a temporary `GPHOTOS_DATA_DIR`, temporary SQLite library, two synthetic watch roots, and fake volume rows; do not import or copy real photos.
- [ ] Verify the new `getUnscannedMediaIds(db, ['root-a'])` helper returns only eligible online photos from `root-a`, excludes `root-b`, excludes trashed/companion media, and returns none for an empty selection.
- [ ] Verify `mergePersonClusters` rejects missing IDs, self-merges, and cross-type clusters before database mutation; verify duplicate-name merging in `renamePersonCluster` only considers clusters of the same type.
- [ ] Run the test before implementation and confirm it fails on the current global-scan query and missing backend merge guards.

Run: `npx esbuild tests/people-source-scope.test.ts --bundle --platform=node --external:better-sqlite3 --external:sqlite-vec --external:electron --outfile=dist-electron/people-source-scope.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/people-source-scope.test.cjs`

### Task 2: Thread an explicit scan scope through preload and IPC

**Files:** Modify `src/shared/platform-bridge.ts`, `src/preload/index.ts`, and `src/main/ipc/people-ipc.ts`.

- [ ] Define `FaceScanRequest` as `{ rootIds: string[]; includePets?: boolean }` and update `DesktopApi.scanFaces(request)` and `DesktopApi.startFaceScan(request)`; update preload handlers and every caller found by `rg -n "scanFaces\(|startFaceScan\(" src tests`.
- [ ] Reject requests with no root IDs, duplicate IDs, or unknown root IDs before starting a scan.
- [ ] Add exported `getUnscannedMediaIds(db, rootIds)` and use it in both `people:start-scan` and `people:scan-unprocessed`; add `root_id IN (...)` while keeping online-volume, presence, trash, companion, and media-type predicates.
- [ ] Store selected root IDs in scan state and use them for `totalOnlineEligible`, `scannedOnline`, `remainingOnline`, and offline counts so displayed progress matches the requested source set.
- [ ] Keep the `includePets` option independent of the UI's `showPets` display filter.
- [ ] Preserve the in-progress edits in `people-ipc.ts`, `platform-bridge.ts`, and `preload/index.ts`; apply narrowly scoped changes around them.

### Task 3: Improve People controls and merge safety

**Files:** Modify `src/renderer/features/people/PeopleGridView.tsx`, `src/renderer/features/people/PersonDetailView.tsx`, and `src/main/ipc/people-ipc.ts`.

- [ ] Add one prominent `Scan People…` entry point that lists `listDrives().watchRoots`, labels online/offline sources, and requires at least one selected online root before enabling Start.
- [ ] Add an `Add Folder…` or `Manage Sources` path that routes through the existing Drives picker; never silently include roots the user did not select.
- [ ] Keep Pets as a grid display filter; expose pet detection as an explicit scan option instead of deriving it from `showPets`.
- [ ] Make `Merge into…` explicit in the person detail header and provide a grid-level Merge affordance that opens the existing candidate picker for that person.
- [ ] In `mergePersonClusters`, verify both cluster IDs exist, their `entity_type` values match, and source and target differ before moving any faces. Scope `renamePersonCluster` duplicate-name lookup to the source cluster's entity type.
- [ ] Require confirmation before `resetFaceScan` removes non-manual detections and clears scan timestamps; cancel must leave the synthetic database unchanged.
- [ ] Keep phone import out of this plan; show only supported watch roots until a dedicated phone adapter is designed.

### Task 4: Verify the People flow without real media

**Files:** Run `tests/people-source-scope.test.ts` and `tests/e2e_suite/tier1/06-people-source-and-merge.test.ts`.

- [ ] In E2E, seed two synthetic roots and clusters, assert scanning cannot start without selection, select one root, and verify only that root is reported in scan scope.
- [ ] Assert the merge affordance is reachable from the grid, opens the existing picker, and preserves its confirmation modal.
- [ ] Assert a canceled Rebuild Faces confirmation leaves all synthetic face rows intact.
- [ ] Run `npm run typecheck`, `npm run build`, the focused People test command above, and E2E tier 1 with `--mode=synthetic`.
- [ ] Do not run `npm run test:phase6` or `npm run test:people-offline`; the existing `tests/people-phase6.test.ts` reads sample photos from `~/Pictures/iPhone Photos` before staging them.

Expected: all new tests use synthetic fixtures, selected root IDs remain scoped end-to-end, and existing merge behavior remains reversible/confirmed.

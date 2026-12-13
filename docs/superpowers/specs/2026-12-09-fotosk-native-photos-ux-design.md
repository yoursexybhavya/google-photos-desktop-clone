# FOTOSK Native Photos UX Repair — Design

**Date:** 2026-12-09  
**Status:** Approved direction; awaiting spec review before implementation

## Goal

Repair and elevate the installed macOS FOTOSK app toward the clarity and interaction quality of Apple Photos while preserving the existing local-first Electron/React app, native Swift helper, photo database, indexing pipeline, and user data. This is a staged native-desktop redesign, not a web app or a wholesale SwiftUI rewrite.

## Existing Constraints and Findings

- The canonical project is `/Users/krishnajangid/teamwork_projects/google_photos_clone`. Its current branch contains two committed changes ahead of `origin/main`, substantial uncommitted M1 work, and an untracked roadmap/test suite. All of those changes must be preserved and reviewed in place.
- `/Applications/FOTOSK.app` was produced from a different Codex workspace copy. Changes to the canonical repo will not appear in the installed app until it is rebuilt and safely replaced.
- `docs/ROADMAP.md` defines a non-negotiable zero-source-drive-mutation rule: source folders remain read-only; indexes, caches, albums, edits, and metadata overrides live in app support storage.
- The Places map can lose its visible basemap when remote satellite tiles fail because the tile proxy may return a transparent success tile. The earlier PMTiles land/label layer is not a sufficiently visible fallback in the current globe configuration.
- People merging exists in the detail view but is difficult to discover from the grid. Merge backend validation does not currently enforce same-type clusters at the mutation boundary.
- People face scanning is global rather than scoped to chosen watch roots. The Pets display filter also currently controls pet detection during scanning. “Rebuild Faces” can reset detections without a confirmation step.
- The app's Trash is a reversible database flag; it does not move or delete source originals. There is no dedicated phone-import adapter in the current platform bridge.

## Recommended Product Direction

Keep the existing macOS `.app` and enhance it in reviewable stages:

1. **Native shell and visual system:** refine the sidebar, toolbar, typography, spacing, selection states, empty/loading/error states, and keyboard focus. Use restrained Liquid Glass only on functional chrome such as navigation, toolbars, and transient panels. Keep the photo canvas/grid visually quiet and legible. Respect system appearance, reduced motion, and reduced transparency.
2. **Places reliability:** restore the local PMTiles land/label map as the dependable base layer; keep satellite imagery as an optional layer/overlay. A failed tile provider must not turn the map into a blank successful state. Preserve existing globe interaction, cluster markers, navigation, and location metadata.
3. **People workflow clarity:** make “Merge People” discoverable from the grid and detail screens, retaining a candidate picker, clear source/target preview, and confirmation. Validate cluster existence and entity type inside the backend. Separate the Pets display filter from detection settings. Move rebuild/re-cluster actions into an advanced area and confirm destructive face-index resets.
4. **Explicit scan source selection:** replace the ambiguous global scan action with one “Scan People…” flow that lets the user choose registered folders/online drives, or add a folder. Pass selected root IDs through preload and IPC and query only media belonging to those roots. Never silently scan an unselected source.
5. **Dedicated phone-import follow-up:** treat direct phone import as a separate platform capability, not as a mounted-drive assumption. Research and design the supported macOS transport/permissions before implementation; do not claim phone scanning works until an adapter is implemented and tested.
6. **Build and handoff:** validate against synthetic fixtures in a temporary app-data directory, build from the canonical repo, smoke-test without opening the user's photo library, then replace the installed bundle with a recoverable backup. Do not commit or push without a separate request.

## Data Safety

- Source photos and folders remain read-only. Deleting in FOTOSK continues to move items to the reversible in-app Trash only.
- No permanent delete, bulk file move, source write, library migration, or real-library scan is part of this work.
- Tests and visual checks use synthetic media and an isolated `GPHOTOS_DATA_DIR`; they must not reference the user's `Pictures/iPhone Photos` or external photo archive.
- Existing user changes in the canonical checkout must not be reset, overwritten, staged, committed, or pushed.
- When replacing `/Applications/FOTOSK.app`, preserve a restorable copy of the existing app bundle until the new canonical build has been opened successfully with isolated test data.

## Verification and Acceptance

- The UI remains a desktop app; no browser-hosted product is introduced.
- The map stays visibly navigable with remote tile requests blocked, and satellite failure is surfaced without suppressing the local basemap or markers.
- Merge is reachable without first guessing that it is hidden inside a detail view; invalid or cross-type merge requests are rejected by the backend.
- The scan UI requires an explicit source selection; tests prove unselected roots are not scanned and Pets display filtering does not silently change scan behavior.
- Rebuild/reset of face detections requires a clear confirmation and has synthetic-fixture coverage.
- Targeted typecheck/build and synthetic unit/E2E checks pass before packaging. Visual QA verifies light/dark appearance, smaller and larger windows, keyboard focus, and reduced-motion/transparency behavior.
- The installed app is rebuilt from the canonical repo; the result is verified independently of the earlier Codex copy.

## Deferred

- Direct phone import, until its native transport and permission model are designed.
- Deleting source originals or moving them to macOS Trash. This conflicts with the repository's explicit read-only invariant and requires a separate, explicit product decision and safety design.
- Broad feature additions outside the visual shell, Places, People, source-scoped scanning, and verification needed for those flows.

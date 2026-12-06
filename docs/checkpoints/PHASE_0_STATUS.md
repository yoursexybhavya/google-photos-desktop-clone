# Phase 0 Status — Workspace, Electron+React+SQLite Foundation & PlatformBridge Contract

- **Status:** COMPLETE
- **Date:** 2026-12-06
- **Tag:** `phase-0-complete`
- **Schema Version:** `1` (`library.sqlite` WAL + R-Tree + FTS5, `vectors.sqlite` WAL + `sqlite-vec` `vec0`)

## Deliverables Implemented

- **Root & Scaffold Dotfiles (excluded from 10-file cap):** `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `.gitignore`
- **Vendored Single-Header C Dependency:** `native/macos/Sources/Cxxhash/include/xxhash.h` (xxHash v0.8.3) + `native/macos/Sources/Cxxhash/xxhash_impl.c`
- **10 Phase 0 Source Files:**
  1. `src/shared/platform-bridge.ts` — Typed IPC & `PlatformBridge` NDJSON contracts (`VolumeEvent`, `ScanEntry`, `MediaMetadata`, `ThumbRequest`/`ThumbResult`, `VisionFaceResult`, `VisionOcrResult`, `VisionClassifyResult`, `EmbedResult`, `TextEmbedRequest`/`TextEmbedResult`)
  2. `src/main/db/schema.sql` — Canonical WAL SQLite DDL (`schema_migrations`, `volumes`, `watch_roots`, `media_items`, `media_rtree`, `media_stacks`, `albums`, `album_items`, `person_clusters`, `faces`, `face_constraints`, `cluster_merges`, `ai_annotations`, `fts_media`)
  3. `src/main/db/database.ts` — Initializes `library.sqlite` and `vectors.sqlite` (`vec_media float[512] distance_metric=cosine`) inside `appSupportDir`
  4. `src/main/db/fts-sync.ts` — Centralized `rebuildFtsRow` & `O(log N)` `deleteFtsRow` keeping `fts_media.rowid === media_items.rowid`
  5. `src/main/index.ts` — Electron main process, `StdioMacPlatformBridge`, typed IPC handlers, headless `GPHOTOS_SMOKE_TEST=1` harness
  6. `src/preload/index.ts` — Sandboxed `contextBridge` exposing `window.gphotos`
  7. `src/renderer/App.tsx` — React 19 UI shell with left nav rail (`Photos`, `Explore`, `Places`, `People`, `Albums`, `Utilities`, `Drives`), light/dark theme toggle, and helper/DB status panel
  8. `native/macos/Package.swift` — Swift `6.0+` package linking `Cxxhash` and `gphotos-macos-helper`
  9. `native/macos/Sources/HelperMain.swift` — NDJSON helper implementing `ping` (with `XXH3_128bits` self-check), `version`, and `not_implemented` stubs for later-phase methods
  10. `tests/db-schema.test.ts` — Automated SQLite WAL, R-Tree, FTS5 `INDEX 0`, `face_constraints CHECK`, `vec0`, and temp AppSupport isolation tests

## Objective Verification Results

- `npm run typecheck && npm run build`: exited `0` (`tsc --noEmit`, CommonJS Electron build + `schema.sql`, Vite bundle `dist/assets/index-CfTeCTyL.js`)
- `swift build --package-path native/macos`: `Build complete!` (`gphotos-macos-helper` + `Cxxhash` on Swift `6.4.2` `arm64-apple-macosx27.3.0`)
- Helper NDJSON check: `ping` returned `{"pong":true,"xxh3Selfcheck":"05c0c141674ecf5e381268d1fb9099a7"}`; `version` returned Swift `6.4.2` Phase `0`; `thumb`, `classify`, `text_embed` returned `not_implemented`
- `npm run test:db` (`ELECTRON_RUN_AS_NODE=1`): `{"phase0DbCheck":"PASS","libraryJournalMode":"wal","vectorsJournalMode":"wal","eqpDetail":["SCAN fts_media VIRTUAL TABLE INDEX 0:="],"vecDistance":0}`
- `npm run smoke` (`GPHOTOS_SMOKE_TEST=1` with isolated `GPHOTOS_DATA_DIR`): `{"smoke":"PASS",...}`

## Known Caveats & Next Step

- **`npm run rebuild` requirement:** Native addon `better-sqlite3` is rebuilt against Electron 45's ABI (`NODE_MODULE_VERSION`), so DB tests run under `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron`.
- **Next Session:** Execute **Phase 1** (`URLResourceValues` + `DiskArbitration` drive watcher, magic-byte sniffer, `ImageIO`/`AVFoundation` EXIF/QuickTime metadata extractor, and 4-step `<2s` fast-reconnect indexer).

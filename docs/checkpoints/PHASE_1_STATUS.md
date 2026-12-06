# Phase 1 Status — Native macOS Drive Watcher & In-Place Incremental Indexer

- **Status:** COMPLETE
- **Date:** 2026-12-06
- **Tag:** `phase-1-complete`
- **Schema Version:** `1`

## Deliverables Implemented (9 New Phase 1 Source Files + Wiring Updates)

1. `native/macos/Sources/DriveWatcher.swift` — Resolves volume metadata via `URLResourceValues` (`volumeUUIDString`, `volumeIsInternal == false`, `volumeIsReadOnly`, `volumeURL`) and watches mounts/unmounts via `DiskArbitration` + `NSWorkspace`.
2. `native/macos/Sources/MetadataExtractor.swift` — Magic-byte MIME sniffer (`ff d8 ff`, `PNG`, `GIF`, `BMP`, `WEBP`, `RAW/TIFF`, `HEIC`, `3GP`, `MOV`, `MP4`), `Cxxhash` `XXH3-128` 192 KB partial hasher, `ImageIO` EXIF/GPS/orientation-normalized extraction (`.heic`, `.dng`, `bad_magic` via UTType hint), and `AVFoundation` + `ffprobe` fallback for `.3gp`/legacy video.
3. `src/main/indexer/walk.ts` — Read-only iterative filesystem walker skipping `._*` AppleDouble, `.DS_Store`, OS folders, and manifest JSONs.
4. `src/main/indexer/takeout-sidecar.ts` — Optional Google Takeout `.json` / `.supplemental-metadata.json` sidecar metadata parser.
5. `src/main/indexer/timestamp-chain.ts` — 7-step timestamp resolution (`exif_dto` -> `exif_digitized` -> `quicktime` -> `takeout_json` -> `exif_modify` -> strict `filename`/folder heuristic -> `undated`; `fs_mtime_ns` restricted to delta checks and opt-in exclusion).
6. `src/main/indexer/fast-reconnect.ts` — 4-step Fast-Reconnect & Incremental In-Place Indexer (`Stat Fast-Path` -> `XXH3-128 Move/Rename Reconciliation` -> `Batched Delta Metadata + R-Tree + FTS Sync`), plus `markVolumeOffline`.
7. `src/main/ipc/drives-ipc.ts` — Serialized scan queue, native folder picker, CRUD for watch roots, and automatic `DriveWatcher` mount/unmount -> DB status sync.
8. `src/renderer/features/drives/DrivesView.tsx` — Drives & Watched Folders management view showing External/Read-Only badges, Offline/Online status, Re-scan, and Remove controls.
9. `tests/indexer-phase1.test.ts` — End-to-end Phase 1 verification against `~/Pictures/iPhone Photos`, read-only NTFS `/Volumes/Photos/Google Photos Organized`, fast-reconnect latency, and 5-file move preservation.

## Objective Verification Results

- `swift build --package-path native/macos`: `Build complete! (0.18 sec)`
- `npm run typecheck && npm run build`: exited `0`
- `npm run test:db`: `{"phase0DbCheck":"PASS","libraryJournalMode":"wal","vectorsJournalMode":"wal","eqpDetail":["SCAN fts_media VIRTUAL TABLE INDEX 0:="],"vecDistance":0}`
- `npm run smoke` (`GPHOTOS_SMOKE_TEST=1`): `{"smoke":"PASS",...}`
- `npm run test:phase1` (`ELECTRON_RUN_AS_NODE=1`):
  - `~/Pictures/iPhone Photos`: `2,942` scanned (`0` source writes), `12` `.dng`, `3` `.3gp`, `86.3%` timestamps, `96.6%` camera GPS, `2,537` `exif_json` records, rotated EXIF orientations swapped cleanly.
  - `/Volumes/Photos/Google Photos Organized` (UUID `382F3044-6972-4A73-8B95-760E75ED3196`, `is_external=1`, `is_read_only=1`): `2,502` scanned (`0` source writes), `16/16` `bad_magic` JPEG-in-PNG/HEIC decoded cleanly, `188` non-metadata `Undated/` items preserved as `undated` with `0` `fs_mtime_optin` leaks (`IMG_2071.MOV` uses its real QuickTime `creationDate`; `VIDEO-2025-09-05-20-03-51.mp4` uses its explicit filename timestamp).
  - Fast-Reconnect Benchmark (`2,502` offline items reconnected): `statMatched=2502`, `movedMatched=0`, `newlyIndexed=0` in **`1,469 ms` (`< 2,000 ms`)**.
  - Move Reconciliation: Moving 5 files into a subfolder preserved all `5` `media_id`s via `partial_hash_xxh3` (`movedMatched=5`, `newlyIndexed=0`).

## Next Session

- Execute **Phase 2** (`IMPLEMENTATION_PLAN.md` §4 Phase 2): Multi-tier SSD `public.jpeg` (`256px` / `1600px`) cache, token-gated `127.0.0.1` HTTP `Range 206` media server with `ffmpeg` H.264/AAC fallback, and guarded Live Photo / `^([A-Za-z0-9_]+?)E(\d+)$` / RAW pairing.

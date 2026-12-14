# Connected Phone Import & Drive Organizer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable users to copy all media, screenshots, downloads, and documents directly from any connected mobile phone or SD card onto a target drive, and safely preview, arrange, and undo date-structured folder organization across external drives in FOTOSK.

**Architecture:** A modular backend pipeline under `src/main/organize/` (`organize-planner.ts`, `organize-executor.ts`, `device-discovery.ts`) pairs with a native macOS `ImageCaptureCore` helper extension (`native/macos/Sources/DeviceImporter.swift`) and IPC layer (`src/main/ipc/organize-ipc.ts`). Every copy or in-place move runs a mandatory dry-run preview first, enforces read-only NTFS checks via `DriveWatcher` + live write probes, writes atomically via temp staging files, persists rollback manifests in `organize_jobs`, and renders cleanly inside `DrivesView`.

**Tech Stack:** Electron 45, React 19, TypeScript, better-sqlite3 (`WAL`), Node `fs/crypto`, Swift 6 `ImageCaptureCore` (`native/macos/`), optional `adb` CLI probe, CDP E2E harness.

**Spec:** [`docs/superpowers/specs/2026-12-14-phone-import-and-drive-organizer-design.md`](../specs/2026-12-14-phone-import-and-drive-organizer-design.md)

## Global Constraints

- External source libraries (`/Users/krishnajangid/Pictures/iPhone Photos`, `/Volumes/Photos/Google Photos Organized`) remain **strictly read-only** (`npm run test:readonly` must report `sourceMutations === 0`).
- Read-only volumes (e.g., default macOS NTFS mounts) must **disable Move (In-Place)** and only permit **Copy to a Writable Drive**.
- Every write creates `<dest>.fotosk.tmp` and atomically renames after byte verification; interrupted jobs never corrupt target files.
- Exact duplicates (`same size + SHA-256`) at the destination must be skipped (`skippedDuplicate`); colliding filenames with different contents must auto-rename (`Name (1).ext`).
- Live Photo pairs (`.heic+.mov/.mp4`) and edited pairs (`IMG_1025.JPG` + `IMG_E1025.JPG`) resolve into the exact same folder.
- Only `native/macos/Package.swift` `sources` array controls Swift compilation; any new `.swift` file under `native/macos/Sources/` must be added explicitly to `Package.swift`.

---

## File Structure Lock

| File | Responsibility |
|---|---|
| `src/main/db/schema.sql`, `src/main/db/database.ts` | Bump `SCHEMA_VERSION = 3` and add `organize_jobs` table for import/arrange history & undo state. |
| `src/main/organize/organize-planner.ts` | Classification (`photo`, `video`, `screenshot`, `document`, `download`), EXIF/QuickTime/mtime date resolution, Live/Edit pair grouping, SHA-256 target index, dry-run plan generator. |
| `src/main/organize/organize-executor.ts` | Writability probe, atomic Copy/Move execution with progress callbacks & cancellation, JSON `UndoManifest` writer, and verifiable rollback (`undoOrganizeJob`). |
| `native/macos/Package.swift`, `native/macos/Sources/DeviceImporter.swift`, `native/macos/Sources/HelperMain.swift` | macOS `ImageCaptureCore` (`ICDeviceBrowser`/`ICCameraDevice`) device listing, item scanning, and file download RPCs (`list_connected_devices`, `scan_device_media`, `download_device_item`). |
| `src/shared/platform-bridge.ts`, `src/main/platform/platform-factory.ts` | Cross-platform optional/typed device bridge contracts (`ConnectedDeviceInfo`, `DeviceMediaItem`) returning safe defaults on Windows. |
| `src/main/organize/device-discovery.ts` | Unified phone/device scanner aggregating `ImageCaptureCore` USB devices, mounted SD/USB storage (`DCIM`/`Download`/`Documents`), and optional `adb` Android devices. |
| `src/main/ipc/organize-ipc.ts`, `src/main/index.ts`, `src/preload/index.ts` | IPC handlers (`organize:list-devices`, `organize:plan-device-import`, `organize:execute-device-import`, `organize:plan-drive`, `organize:execute-drive`, `organize:list-jobs`, `organize:undo-job`) + renderer bridge. |
| `src/renderer/features/drives/DrivesView.tsx`, `DeviceImportPanel.tsx`, `DriveOrganizerPanel.tsx`, `src/renderer/styles.css` | Segmented Drives UI (`Library Drives`, `Import from Phone`, `Arrange Drive`) with dry-run summary tree, progress bar, NTFS warnings, and Undo button. |
| `tests/organize-phase-d1.test.ts`, `tests/organize-phase-d2.test.ts` | Automated unit + native IPC verification suites (plus live CDP check in `tests/e2e_suite/` or scratch harness). |

---

### Task 1: Schema V3 & Organize Jobs Table (`library.sqlite`)

**Files:**
- Modify: `src/main/db/schema.sql:170-194`
- Modify: `src/main/db/database.ts:20-21,340-355`
- Test: `tests/organize-phase-d1.test.ts`

**Interfaces:**
- Produces: SQLite table `organize_jobs (job_id TEXT PRIMARY KEY, kind TEXT NOT NULL, mode TEXT NOT NULL, source_label TEXT NOT NULL, target_root TEXT NOT NULL, status TEXT NOT NULL, summary_json TEXT NOT NULL, manifest_path TEXT NOT NULL, created_at INTEGER NOT NULL, undone_at INTEGER)` initialized cleanly under `SCHEMA_VERSION = 3`.

- [ ] **Step 1: Write the failing schema test in `tests/organize-phase-d1.test.ts`**

```ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';

function testOrganizeJobsSchema(): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d1-schema-'));
  const dbs = openDatabases(tmp);
  try {
    const tables = dbs.libraryDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='organize_jobs'")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 1, 'organize_jobs table must exist');
    const ver = dbs.libraryDb.prepare('SELECT version FROM schema_migrations WHERE version = 3').get() as
      | { version: number }
      | undefined;
    assert.equal(ver?.version, 3, 'schema version 3 must be recorded');
  } finally {
    dbs.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

testOrganizeJobsSchema();
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx esbuild tests/organize-phase-d1.test.ts --bundle --platform=node --external:better-sqlite3 --external:sqlite-vec --external:electron --outfile=dist-electron/organize-d1.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/organize-d1.test.cjs`
Expected: FAIL (`organize_jobs table must exist`).

- [ ] **Step 3: Add `organize_jobs` to `schema.sql` and bump `SCHEMA_VERSION = 3` in `database.ts`**

Append to `src/main/db/schema.sql`:
```sql
CREATE TABLE IF NOT EXISTS organize_jobs (
    job_id          TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('drive_arrange', 'phone_import')),
    mode            TEXT NOT NULL CHECK (mode IN ('copy', 'move')),
    source_label    TEXT NOT NULL,
    target_root     TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('completed', 'cancelled', 'failed', 'undone')),
    summary_json    TEXT NOT NULL,
    manifest_path   TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    undone_at       INTEGER
);
```
In `src/main/db/database.ts`: update `const SCHEMA_VERSION = 3;`, record migration `3` inside `openDatabases()` via `INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?)` after running V2 migration if `version < 2`.

- [ ] **Step 4: Re-run test & `npm run test:db` to verify pass**

Run: `npm run test:db && npm run build:main && npx esbuild tests/organize-phase-d1.test.ts --bundle --platform=node --external:better-sqlite3 --external:sqlite-vec --external:electron --outfile=dist-electron/organize-d1.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/organize-d1.test.cjs`
Expected: PASS on both.

- [ ] **Step 5: Commit**

```bash
git add src/main/db/schema.sql src/main/db/database.ts tests/organize-phase-d1.test.ts
git commit -m "Phase D1: Add schema v3 organize_jobs table"
```

---

### Task 2: Dry-Run Organize Planner (`organize-planner.ts`)

**Files:**
- Create: `src/main/organize/organize-planner.ts`
- Modify: `src/shared/platform-bridge.ts` (add organize plan/preview/template types)
- Modify: `tests/organize-phase-d1.test.ts`

**Interfaces:**
- Consumes: `OrganizeTemplate = 'yyyy_mmm_yyyy' | 'yyyy_mm' | 'yyyy_mm_dd'`, `OrganizeMode = 'copy' | 'move'`, `ResolveVolumeResult`.
- Produces:
  - `buildOrganizePlan(opts: { sourceDir: string; targetRoot: string; mode: OrganizeMode; template: OrganizeTemplate; includeDownloadsAndDocs: boolean; separateScreenshots: boolean; skipDuplicates: boolean; readDateFn?: (filePath: string) => Promise<Date | null> }): Promise<OrganizePlanResult>`
  - `computeDestinationRelPath(item: ClassifiedSourceItem, resolvedDate: Date | null, template: OrganizeTemplate, separateScreenshots: boolean): string`
  - `sha256File(filePath: string): Promise<string>`

- [ ] **Step 1: Add planner unit tests to `tests/organize-phase-d1.test.ts`**

Test cases:
1. Classifies `IMG_1024.HEIC` + paired `IMG_1024.MOV` + `IMG_E1024.JPG` with date `2025-02-10` under `Google Photos Organized/2025/Feb - 2025/`, forcing companion `.MOV` (without EXIF) into the exact same folder as `.HEIC`.
2. Classifies `Screenshot 2025-03-01.png` under `Phone Documents & Downloads/Screenshots/2025/Mar - 2025/`, `invoice.pdf` under `Phone Documents & Downloads/Documents/2025/`, and `Download/notes.zip` under `Phone Documents & Downloads/Downloads/2025/`.
3. Skips exact duplicate already present at `targetRoot` with matching size + SHA-256 (`action: 'skip_duplicate'`), while auto-renaming a same-name file with different content (`IMG_1024 (1).HEIC`).

- [ ] **Step 2: Run `organize-phase-d1.test.ts` and verify failure (`Cannot find module organize-planner`)**

- [ ] **Step 3: Implement `src/main/organize/organize-planner.ts` & add shared types to `src/shared/platform-bridge.ts`**

Key implementation rules:
- Filter out `.DS_Store`, `._*`, `.Trashes`, `.Spotlight-V100`.
- `isValidRealDate(d)`: rejects null, NaN, year `< 1980`, or `1970-01-01` UNIX-epoch defaults -> returns `null` (routed to `Undated/`).
- Filename date regex fallback handles `IMG_YYYYMMDD_HHMMSS`, `YYYY-MM-DD`, `Screenshot YYYY-MM-DD`.
- Pre-index `targetRoot` existing files in `Map<number, string[]>` (keyed by `byteSize`) and compute lazy `SHA-256` streams only on same-size hits for O(1) fast scanning!
- Track planned destination paths in a `Set<string>` so batch collisions (`(1)`, `(2)`) never overwrite each other even before execution.

- [ ] **Step 4: Run `npm run typecheck` and `tests/organize-phase-d1.test.ts` -> PASS**

- [ ] **Step 5: Commit**

```bash
git add src/shared/platform-bridge.ts src/main/organize/organize-planner.ts tests/organize-phase-d1.test.ts
git commit -m "Phase D1: Implement OrganizePlanner with pairing, categories, and SHA-256 dedupe"
```

---

### Task 3: Atomic Executor, NTFS Read-Only Guard & Undo Manifest (`organize-executor.ts`)

**Files:**
- Create: `src/main/organize/organize-executor.ts`
- Modify: `tests/organize-phase-d1.test.ts`

**Interfaces:**
- Consumes: `OrganizePlanResult`, `Database`, `PlatformBridge` (`resolveVolume`), `appSupportDir`.
- Produces:
  - `checkWritableDestination(targetPath: string, bridge?: PlatformBridge): Promise<{ writable: boolean; reason: string | null; fsType: string }>`
  - `executeOrganizePlan(db: Database, appSupportDir: string, plan: OrganizePlanResult, opts: { sourceLabel: string; kind: 'drive_arrange' | 'phone_import'; onProgress?: (p: OrganizeJobProgress) => void; signal?: AbortSignal }): Promise<OrganizeJobRecord>`
  - `listOrganizeJobs(db: Database): OrganizeJobRecord[]`
  - `undoOrganizeJob(db: Database, jobId: string): Promise<{ restoredCount: number; skippedMismatch: number }>`

- [ ] **Step 1: Write executor & rollback tests in `tests/organize-phase-d1.test.ts`**

Test cases:
1. `checkWritableDestination` detects POSIX read-only (`chmod 0o555` temp dir) -> rejects `'move'` jobs cleanly (`throw new Error('Destination/source is read-only...')`).
2. Executes a `'move'` plan over 4 files (including Live Photo pair + Document), asserts source originals moved, destination SHA-256 verified, and row persisted in `organize_jobs` (`status: 'completed'`).
3. Calls `undoOrganizeJob(db, jobId)` -> asserts all 4 files moved back to exact original paths, newly created empty directories cleaned up, and `organize_jobs.status === 'undone'`.
4. Tests `AbortSignal` cancel mid-job -> partial `.fotosk.tmp` files do not remain on disk.

- [ ] **Step 2: Run test to verify failure**

- [ ] **Step 3: Implement `src/main/organize/organize-executor.ts`**

Key details:
- Copy/Move file helper copies stream to `<dstDir>/.${path.basename(dstPath)}.fotosk.tmp`, fsyncs, verifies byte count == expected, preserves `atime`/`mtime` via `fs.utimesSync`, and renames atomically (`fs.renameSync`). For cross-device `move`, runs verified temp-copy + `fs.unlinkSync(srcPath)` after atomic rename succeeds!
- Writes manifest `<appSupportDir>/organize-jobs/<jobId>.json`.
- `undoOrganizeJob`: reads manifest in reverse order, checks destination SHA-256 matches recorded hash (`skippedMismatch` if user modified file manually since arrange), moves back (for `move`) or deletes copied file (for `copy`), removes empty directories safely without touching non-empty folders.

- [ ] **Step 4: Run `npm run typecheck` and `tests/organize-phase-d1.test.ts` -> PASS**

- [ ] **Step 5: Commit**

```bash
git add src/main/organize/organize-executor.ts tests/organize-phase-d1.test.ts
git commit -m "Phase D1: Add atomic OrganizeExecutor, read-only guard, and Undo rollback"
```

---

### Task 4: Native macOS `ImageCaptureCore` Importer (`DeviceImporter.swift`)

**Files:**
- Modify: `native/macos/Package.swift` (add `"DeviceImporter.swift"` to `sources`)
- Create: `native/macos/Sources/DeviceImporter.swift`
- Modify: `native/macos/Sources/HelperMain.swift` (wire `list_connected_devices`, `scan_device_media`, `download_device_item` + RunLoop pumping for main-thread input vs `ICDeviceBrowser` delegates)
- Test: `tests/organize-phase-d2.test.ts`

**Interfaces:**
- Produces in `gphotos-macos-helper` stdio JSON-RPC:
  - `list_connected_devices` -> `{ devices: Array<{ deviceId: string; name: string; transport: string; requiresUnlock: boolean; isRestricted: boolean; itemCount: number | null }> }`
  - `scan_device_media` (`{ deviceId: string }`) -> `{ items: Array<{ itemId: string; filename: string; uti: string; mediaType: string; byteSize: number; creationDateIso: string | null }> }`
  - `download_device_item` (`{ deviceId: string; itemId: string; destDir: string; destFilename: string }`) -> `{ savedPath: string; bytesWritten: number }`

- [ ] **Step 1: Write Swift helper RPC smoke check in `tests/organize-phase-d2.test.ts`**

Tests spawning `StdioMacPlatformBridge` and calling `listConnectedDevices()` cleanly without timing out or crashing the JSON-RPC daemon (asserting `Array.isArray(devices)` and daemon still responds to `ping()` afterwards!).

- [ ] **Step 2: Implement `native/macos/Sources/DeviceImporter.swift`, add it to `Package.swift`, and wire `HelperMain.swift`**

Critical threading note: `ICDeviceBrowser` & `ICCameraDevice` deliver delegate callbacks on the main `RunLoop`. Move stdin `readLine` loop in `HelperMain.swift` onto a background `DispatchQueue` and execute `RunLoop.main.run()` on the main thread (dispatching non-device requests on a concurrent utility queue while `DeviceImporter` hops to `DispatchQueue.main` / semaphore with bounded timeouts!). Reuse `ImageCaptureCore` callback handling (`didAdd`, `didRemove`, `deviceDidBecomeReadyWithCompleteContentCatalog`, `didReceiveDownloadFile` with retry logic matching proven behavior).

- [ ] **Step 3: Build Swift helper (`npm run build:helper` & `swift build -c release --package-path native/macos`) and run `tests/organize-phase-d2.test.ts`**

Expected: Swift builds with zero errors; `listConnectedDevices()` returns in < 2s and `ping()` passes cleanly.

- [ ] **Step 4: Commit**

```bash
git add native/macos/Package.swift native/macos/Sources/DeviceImporter.swift native/macos/Sources/HelperMain.swift tests/organize-phase-d2.test.ts
git commit -m "Phase D2: Add ImageCaptureCore DeviceImporter to macOS Swift helper"
```

---

### Task 5: Multi-Device Discovery & `organize-ipc.ts` Wiring

**Files:**
- Modify: `src/shared/platform-bridge.ts` (`ConnectedDeviceRecord`, `DeviceMediaRecord`, `OrganizePlanResult`, `OrganizeJobRecord`, `DesktopApi` methods)
- Modify: `src/main/platform/platform-factory.ts` (`listConnectedDevices`, `scanDeviceMedia`, `downloadDeviceItem` with safe cross-platform fallbacks)
- Create: `src/main/organize/device-discovery.ts`
- Create: `src/main/ipc/organize-ipc.ts`
- Modify: `src/main/index.ts`, `src/preload/index.ts`
- Modify: `tests/organize-phase-d2.test.ts`

**Interfaces:**
- Produces IPC handlers: `organize:list-devices`, `organize:scan-device`, `organize:plan-device-import`, `organize:execute-device-import`, `organize:plan-drive`, `organize:execute-drive`, `organize:cancel-job`, `organize:list-jobs`, `organize:undo-job`, plus event `organize:progress`.

- [ ] **Step 1: Expand `tests/organize-phase-d2.test.ts` for mounted SD card discovery & ADB probe**

Create temp removable volume fixture containing `DCIM/100APPLE/IMG_0001.JPG`, `Download/ticket.pdf`, `Documents/receipt.pdf`, test `discoverAllSources(bridge, extraRoots)`, and verify both mounted-storage categorization AND dynamic `adb` availability reporting (`adbAvailable: boolean`, non-crashing when `adb` is missing).

- [ ] **Step 2: Implement `device-discovery.ts`, `organize-ipc.ts`, `PlatformBridge` & preload bindings**

Key details:
- `device-discovery.ts`:
  1. Queries `bridge.listConnectedDevices()` (iPhones, iPads, USB PTP cameras).
  2. Inspects mounted external volumes (`bridge.listVolumes()`) containing `DCIM`, `Pictures`, `Movies`, `Download`, or `Documents` directories.
  3. Checks `execFile('adb', ['devices', '-l'])` safely (`try/catch`, returns `adbAvailable: false` with install hint if ENOENT); if ADB devices exist, enumerates `/sdcard/{DCIM,Pictures,Movies,Download,Documents}` and supports `adb pull` into staging -> `OrganizeExecutor`.
- `organize:execute-device-import`: downloads each new `DeviceMediaRecord` into temp staging inside `<TargetRoot>/.fotosk-staging`, computes `SHA-256`, skips if duplicate already exists in target manifest, else atomically moves into categorized folder, cleans staging dir on finish/cancel, and optionally calls `registerWatchRoot` + `scanWatchRoot` if `autoIndexPhotos: true`.

- [ ] **Step 3: Run `npm run typecheck`, `npm run test:phase9`, `tests/organize-phase-d1.test.ts`, `tests/organize-phase-d2.test.ts` -> PASS**

- [ ] **Step 4: Commit**

```bash
git add src/shared/platform-bridge.ts src/main/platform/platform-factory.ts src/main/organize/device-discovery.ts src/main/ipc/organize-ipc.ts src/main/index.ts src/preload/index.ts tests/organize-phase-d2.test.ts
git commit -m "Phase D2: Add Phone/SD/ADB discovery and organize IPC pipeline"
```

---

### Task 6: Drives UI Panels (`Import from Phone` & `Arrange Drive`) + Live E2E Verification

**Files:**
- Create: `src/renderer/features/drives/DeviceImportPanel.tsx`
- Create: `src/renderer/features/drives/DriveOrganizerPanel.tsx`
- Modify: `src/renderer/features/drives/DrivesView.tsx`
- Modify: `src/renderer/styles.css`
- Modify: `package.json` (`test:organize` script)
- Modify: `README.md` (mark Phone Import & Drive Organizer implemented after verification passes)

**Interfaces:**
- Consumes `window.gphotos.{listConnectedSources, planDeviceImport, executeDeviceImport, planDriveArrange, executeDriveArrange, cancelOrganizeJob, listOrganizeJobs, undoOrganizeJob, onOrganizeProgress, pickFolder}`.

- [ ] **Step 1: Add segmented tabs to `DrivesView.tsx` (`Library Drives` | `Import from Phone` | `Arrange Drive`)**

Preserve all existing `Library Drives` tests/IDs cleanly while adding tabs `data-testid="drives-tab-library"`, `data-testid="drives-tab-phone"`, `data-testid="drives-tab-arrange"`.

- [ ] **Step 2: Build `DeviceImportPanel.tsx`**
  - Lists discovered USB iPhones (`requiresUnlock` warning badge if locked), Android ADB devices (with `adb not installed` helpful banner if disconnected/missing), and mounted SD cards / picked folders.
  - Controls: Target Drive/Folder picker, category toggles (`Photos & Videos`, `Screenshots`, `Documents`, `Downloads`), `Skip Duplicates`, `Add Photos folder to FOTOSK Library`, `Preview Copy` -> Dry-run tree card -> `Copy New Items` with progress bar & cancel button.

- [ ] **Step 3: Build `DriveOrganizerPanel.tsx`**
  - Controls: Source Drive/Folder picker, Destination root (for Copy) or In-Place toggle, **Mode** selector (`Copy to Organized Folder` vs `Move In-Place` — Move disabled with `Read-Only NTFS` badge when unwritable), Template picker (`YYYY/MMM - YYYY`, `YYYY/MM`, `YYYY/YYYY-MM-DD`), `Separate Documents & Downloads`, `Preview Arrangement` -> Diff summary card -> `Apply Arrangement`.
  - Bottom card: **Recent Jobs & Undo History** (`data-testid="organize-jobs-list"`) with one-click `Undo` button (`data-testid="undo-job-<id>"`).

- [ ] **Step 4: Build, Package & Verify End-to-End**

Run full verification gates:
```bash
npm run typecheck
npm run build
npm run build:helper
npm run test:m1
npm run test:readonly
npm run package:mac
```
Then replace `/Applications/FOTOSK.app` via `ditto`, run `GPHOTOS_SMOKE_TEST=1`, and run an isolated CDP E2E test launching `/Applications/FOTOSK.app` against a temp fixture folder (testing `Arrange Drive`: Preview -> Apply Move -> assert `YYYY/MMM - YYYY` + `Documents/` structure -> Click Undo -> assert original files restored with zero console/page errors, plus open `Import from Phone` tab and inspect screenshot via `read_file`).

- [ ] **Step 5: Update `README.md` status to Implemented & Commit**

```bash
git add src/renderer/features/drives/ package.json src/renderer/styles.css README.md
git commit -m "Phase D3: Add Phone Import and Drive Organizer UI in DrivesView"
```

---

## Plan Self-Review

1. **Spec coverage:** Categorized layout (`Google Photos Organized/YYYY/MMM - YYYY`, `Undated/`, `Phone Documents & Downloads/{Screenshots,Documents,Downloads}`), EXIF/QuickTime/mtime priority, Live/Edit pair keeping, read-only NTFS detection disabling Move, SHA-256 incremental skip + collision rename, atomic temp-file writes, `organize_jobs` + JSON Undo manifest, `ImageCaptureCore` iPhone/PTP + Android ADB + SD card/folder import, segmented `DrivesView` UI — every spec section maps 1:1 to Tasks 1–6.
2. **Placeholder scan:** No TBDs, TODOs, or hand-waved validation steps; `Package.swift` explicit `sources` list & `RunLoop.main` invariant are called out explicitly.
3. **Type & command consistency:** All IPC channel names (`organize:*`), SQLite columns (`organize_jobs`), Swift RPC names (`list_connected_devices`, `scan_device_media`, `download_device_item`), and file paths align identically across Tasks 1–6.

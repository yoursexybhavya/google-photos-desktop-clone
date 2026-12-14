# FOTOSK — Connected Phone Import & Drive Organizer Design Specification

**Date:** 2026-12-14  
**Status:** Proposed Design (Pending User Approval Before Implementation)  
**Primary UI Entry:** `Drives` (`Folders & Drives` tab in [DrivesView.tsx](../../../src/renderer/features/drives/DrivesView.tsx))  

---

## 1. Goals & Problem Statement

Users connect external hard drives (APFS, ExFAT, HFS+, and NTFS volumes) alongside mobile phones (iPhone/iPad via USB and Android phones / SD cards) and need FOTOSK to:
1. **Copy directly from connected mobile devices onto a chosen drive/folder**, importing **Photos, Live Photos, RAWs, Videos, Screenshots, Downloads, and Documents** into clean categorized directories with incremental duplicate skipping.
2. **Arrange messy drives or folders** into a consistent date-based folder hierarchy (`YYYY/MMM - YYYY`), with **mandatory Dry-Run Preview**, **Undo log**, and **automatic Read-Only (NTFS) protection** so normal Library indexing remains strictly read-only.

---

## 2. Architecture Options Considered

| Option | Approach | Pros | Cons | Decision |
|---|---|---|---|---|
| **Option A (Recommended)** | Extend native Swift helper (`ImageCaptureCore`) + Node/Electron `OrganizePlanner` & `UndoManifest` + optional `adb`/mounted-volume provider | Zero external dependencies for iPhone/iPad/SD/drives; reuses existing `DriveWatcher`, `ImageIO`, `AVFoundation`, and `PlatformBridge`; dry-run + undoable | Android MTP requires `adb` (Android Platform Tools) or USB Storage/PTP mode on macOS | **Selected** |
| **Option B** | External CLI suite (`libimobiledevice` + `gphoto2` + Python helper) | Supports libmtp/AFC scripts directly | Breaks `.app` bundle portability, Homebrew dependencies & codesigning | Rejected |
| **Option C** | Browser/Node folder picker copy only | Simplest code | Cannot see USB-connected iPhones or ADB Android devices because macOS Finder does not mount MTP/PTP devices as POSIX folders | Rejected |

---

## 3. Target Folder Structure & Pairing Rules

### 3.1 Categorized Destination Layout
Inside any selected target destination root `<TargetRoot>`:

```text
<TargetRoot>/
├── Google Photos Organized/
│   ├── 2025/
│   │   ├── Jan - 2025/
│   │   │   ├── IMG_1024.HEIC
│   │   │   ├── IMG_1024.MOV        # Live Photo video companion kept with still
│   │   │   └── IMG_E1025.JPG       # Edited sibling kept with original
│   │   └── Feb - 2025/
│   └── Undated/                    # Items lacking valid EXIF/QuickTime dates
└── Phone Documents & Downloads/
    ├── Screenshots/
    │   └── 2025/
    │       └── Feb - 2025/
    ├── Documents/                  # .pdf, .doc/.docx, .xls/.xlsx, .ppt, .txt, .csv
    │   └── 2025/
    └── Downloads/                  # General non-photo downloads from mobile device
        └── 2025/
```

### 3.2 Classification & Date Resolution Priority
1. **Media vs. Downloads/Documents:**
   - Images (`.jpg`, `.jpeg`, `.heic`, `.heif`, `.png`, `.dng`, `.raw`, `.cr2`, `.nef`, `.arw`, `.webp`) & Videos (`.mov`, `.mp4`, `.m4v`, `.3gp`, `.avi`, `.mkv`) route to **Photos & Videos** (or **Screenshots** when EXIF Software / PNG dimensions + screen filename patterns match Screenshots during Phone Import).
   - Non-media files in phone/folder sources (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.zip`, `.txt`, `.apk`, etc.) route to **Documents** (office/PDF files) or **Downloads** (source path `/Download` or general downloads).
2. **Timestamp Priority (matching verified indexing rules):**
   - `EXIF DateTimeOriginal` / `CreateDate` -> `QuickTime CreationDate` (with local timezone handling) -> filename date pattern (`IMG_YYYYMMDD_...`, `YYYY-MM-DD`) -> filesystem `mtime` (excluding `1970-01-01` / corrupted epoch timestamps, which fall into `Undated/`).
3. **Live Photo & Edit Pairing:**
   - Matching stem + directory within the source (e.g., `IMG_1024.HEIC` + `IMG_1024.MOV/.MP4`, `IMG_1025.JPG` + `IMG_E1025.JPG`) always resolve to the exact same destination folder even if one companion lacks EXIF timestamps.

---

## 4. Safety, Deduplication & NTFS Protection

### 4.1 Read-Only & NTFS Protection
- Before planning a **Move (In-Place)** job, the backend queries Swift `DriveWatcher.resolveVolume()` (`fsType`, `isReadOnly`, `mountPath`) AND performs a non-destructive write capability probe (`open/create` + immediate unlink of a temp dotfile in destination root).
- If the source volume is read-only (e.g., default macOS NTFS mount like `/Volumes/Photos`):
  - **In-Place Move is disabled** with a clear UI status pill (`Read-Only NTFS`).
  - Only **Copy to Writable Drive** is offered (e.g., copy onto an APFS/ExFAT drive or macFUSE/ntfs-3g read-write mounted volume).
- Existing FOTOSK Library indexing (`watch_roots`) stays **strictly read-only** everywhere else in the app.

### 4.2 Incremental Duplicate Skipping & Collision Handling
1. Destination folders are pre-indexed in-memory by `(size, filename)` plus on-demand `SHA-256` hash on size matches.
2. **Exact duplicate (same byte size + SHA-256 already exists at target):** Skipped (`skippedDuplicate`) so re-plugging the same phone copies **only new items**.
3. **Different content, same filename:** Automatically renamed safely (`IMG_1024 (1).HEIC`), never overwriting an existing file.
4. **Atomic writes:** Copy/download writes to `.<filename>.fotosk.tmp`, verifies written byte count, then atomically renames into place; interrupted jobs never leave half-written target files.

### 4.3 Undoable Jobs & Manifest Logging
- Every executed organize/import job persists:
  - SQLite row in `organize_jobs` (`job_id`, `kind`, `mode`, `source_label`, `target_root`, `status`, `summary_json`, `manifest_path`, `created_at`, `undone_at`)
  - JSON manifest at `~/Library/Application Support/GooglePhotosClone/organize-jobs/<jobId>.json` containing `{ op, srcPath, dstPath, sha256, bytes }[]`.
- **Undo (`organize:undo`):**
  - For **Move** jobs: verifies each `dstPath` SHA-256 matches, moves back to `srcPath`, and removes empty newly created destination folders.
  - For **Copy / Phone Import** jobs: with explicit user confirmation, removes only the exact files copied in that job (verifying SHA-256 first) without touching pre-existing drive data.

---

## 5. Connected Phone / Device Discovery

1. **iPhone / iPad / USB PTP Cameras (`native/macos/Sources/DeviceImporter.swift`):**
   - Uses macOS native `ImageCaptureCore` (`ICDeviceBrowser` + `ICCameraDevice`) inside `gphotos-macos-helper`:
     - `list_connected_devices`: reports connected devices, device name, `requiresUnlock` / `isRestricted` (prompts user cleanly if iPhone passcode lock is active), and battery/item count.
     - `scan_device_media`: enumerates `ICCameraFile` items with filename, UTI, size, creation date, and Live Photo companion grouping.
     - `download_device_item`: streams selected/new files to temp staging -> SHA-256 dedupe -> atomic move into `<TargetRoot>`.
2. **Android Phones & Mounted SD Cards (`src/main/organize/device-discovery.ts`):**
   - **Mounted USB / SD Volumes:** Reuses `DriveWatcher` to detect external removable volumes containing `DCIM/`, `Pictures/`, `Movies/`, `Download/`, or `Documents/`.
   - **Android ADB (`adb devices -l`):** Dynamically detects if `adb` is installed on PATH; when a USB-debugging phone is attached, enumerates `/sdcard/DCIM`, `/sdcard/Pictures`, `/sdcard/Movies`, `/sdcard/Download`, `/sdcard/Documents`, and `/sdcard/WhatsApp/Media` and pulls selected/new files safely.
   - **Helpful Onboarding:** If a device isn't visible yet (e.g., iPhone locked or Android in Charge-Only mode without `adb`), displays exact step-by-step instructions (`Trust This Computer` / `Enable File Transfer or PTP` / `brew install android-platform-tools`).

---

## 6. Drives UI & User Workflow

Enhance [DrivesView.tsx](../../../src/renderer/features/drives/DrivesView.tsx) with a clean segmented header (`Library Drives` | `Import from Phone` | `Arrange Drive`):

1. **Import from Phone (`DeviceImportPanel`):**
   - Auto-lists connected iPhone/iPad, Android, SD Card, or custom Folder sources.
   - Pick **Target Drive / Folder** + checkboxes for categories (`Photos & Videos`, `Screenshots`, `Documents`, `Downloads`) + toggle `Skip already imported files (checksum dedupe)`.
   - Click **Scan Device** -> displays Dry-Run counts (`New items to copy`, `Duplicates skipped`, `Total size`, `Destination tree preview`) -> **Start Copy** with real-time progress bar & cancel support.
   - Optional checkbox: **Index organized Photos folder into FOTOSK Library when done**.
2. **Arrange Drive (`DriveOrganizerPanel`):**
   - Pick **Source Folder / Drive** -> Pick **Mode**: `Copy to Organized Folder` (always safe, required for Read-Only NTFS) vs. `Move In-Place` (writable drives only, undoable).
   - Pick **Template**: `YYYY/MMM - YYYY` (default), `YYYY/MM`, or `YYYY/YYYY-MM-DD`, plus toggle for `Separate Documents & Downloads` and `Skip Exact Duplicates`.
   - Click **Preview Arrangement** -> renders full Dry-Run diff & counts -> Click **Apply Arrangement**.
   - **Recent Jobs & Undo History:** Lists past jobs with status badges and one-click **Undo** button.

---

## 7. Phased Implementation Plan & Verification

### Phase D1 — Organizer Planner, Executor, Undo & DB Schema
- **Files:** `src/main/db/schema.sql` (`SCHEMA_VERSION = 3`, `organize_jobs`), `src/main/organize/organize-planner.ts`, `src/main/organize/organize-executor.ts`, `tests/organize-phase-d1.test.ts`.
- **Verification:** Dry-run tree accuracy, Live Photo pairing, SHA-256 duplicate skip, collision renaming, read-only drive protection (`sourceMutations === 0`), full Move -> Undo rollback restoration.

### Phase D2 — Native Swift `ImageCaptureCore` & Multi-Device Discovery
- **Files:** `native/macos/Sources/DeviceImporter.swift`, `HelperMain.swift`, `src/main/organize/device-discovery.ts`, `src/main/ipc/organize-ipc.ts`, `src/shared/platform-bridge.ts`, `src/preload/index.ts`, `tests/organize-phase-d2.test.ts`.
- **Verification:** `swift build`, IPC contracts with mocked/real `ImageCaptureCore` & mounted SD-card fixture imports (Photos + Videos + Downloads + Documents).

### Phase D3 — `DrivesView` UI, End-to-End CDP Check & Packaging
- **Files:** `src/renderer/features/drives/DrivesView.tsx`, `DeviceImportPanel.tsx`, `DriveOrganizerPanel.tsx`, `src/renderer/styles.css`.
- **Verification:** `npm run typecheck`, `npm run build`, isolated `/Applications/FOTOSK.app` CDP E2E test covering preview -> copy/move -> undo on temp folders, plus `npm run test:readonly`.

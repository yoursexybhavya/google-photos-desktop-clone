# Phase 4 Design Spec — Multi-Cloud & Online Drives Settings (`rclone`-Backed in Rust)

**Date:** 2026-12-25  
**Target Codebase:** `src-tauri/src/commands_cloud.rs`, `src-tauri/src/media_server.rs`, `src-tauri/src/models.rs`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-ui/src/views/drives.rs`, `src-ui/src/views/sidebar.rs`, `src-ui/styles/smoked-crystal.css`  
**User Confirmation:** Option B confirmed — pure-Rust orchestrator over `rclone` supporting multiple simultaneous online cloud drives (Google Drive, OneDrive, Dropbox, S3/R2, WebDAV/Nextcloud, MEGA, pCloud, Box, Google Photos) with Smoked Crystal / Frosted Alabaster UI and Windows parity.

## 1. Architecture Overview
1. **Isolated Managed `rclone` Engine (`commands_cloud.rs`):**
   - Resolves `rclone` binary from `<app_support_dir>/bin/rclone[.exe]`, bundled `<resources_dir>/bin/`, or system `PATH` / Homebrew.
   - Provides one-click `cloud_install_engine` (downloads official `rclone` archive over `reqwest` HTTPS for `osx-arm64`, `osx-amd64`, or `windows-amd64`, extracts cleanly with OS native tools, `chmod 0755` on Unix, emits `cloud:install-progress`).
   - Uses isolated `<app_support_dir>/rclone.conf` (`0600` permissions on Unix) so FOTOSK cloud connections stay clean and reversible. Uses `CREATE_NO_WINDOW` (`0x08000000`) on Windows so background syncs never flash console windows.
2. **Multi-Account Cloud Providers & Authentication:**
   - Supports arbitrary user-defined remote names (`personal-gdrive`, `work-gdrive`, `backup-s3`, `family-onedrive`, etc.) simultaneously.
   - OAuth providers (`drive`, `onedrive`, `dropbox`, `box`, `pcloud`, `google photos`) launch `rclone config create <name> <backend>` using local browser OAuth callback with clean async timeout.
   - Direct credential providers (`s3`, `webdav`, `mega`) accept endpoint/URL, user/key, password/secret via UI drawer and obscure secrets automatically via `rclone config create`.
3. **Zero-Stall Indexing & `volumes` / `watch_roots` / `media_items` Compatibility:**
   - Syncing a remote runs `rclone lsjson <remote>:<subpath> --recursive --files-only --fast-list` asynchronously via `tokio::process::Command` and queries `rclone about <remote>: --json` for storage quota (`totalBytes`, `freeBytes`).
   - Registers deterministic `volume_id = "rclone:{remote_name}"` (`fs_type = "rclone"`, `is_external = 1`, `is_read_only = 1`, `last_mount_path = "rclone://{remote_name}"`) + `watch_roots` + `media_items` (`date_source = "cloud_mtime"`) + FTS5 entries so cloud photos appear seamlessly in Library, Search, Albums, Lightbox, and Editor.
4. **On-Demand `rclone://` Materialization & SSD Caching (`media_server.rs`):**
   - When `/media/:id` resolves a `volume.last_mount_path` starting with `"rclone://"`, `media_server.rs` checks `<app_support_dir>/cache/cloud/{shard}/{media_id}.{ext}` and materializes on demand via `rclone copyto` with atomic `.part` rename — feeding into FOTOSK's existing fast Rust thumbnailing, EXIF orientation, pHash, and Range streaming pipeline cleanly.

## 2. Smoked Crystal / Frosted Alabaster UI
- **Drives & Devices -> `Online Cloud Drives` tab** (`data-testid="drives-tab-cloud"`):
  - Engine status banner with one-click installer when missing.
  - Multi-cloud "+ Connect Online Drive" form with provider cards, dynamic credential/OAuth fields, subfolder selector, and account nickname input.
  - Active Cloud Accounts list displaying provider type, online/paused badge, `DriveStorageBar` quota usage, indexed media count, **Sync Now**, **Pause / Resume**, and **Remove** controls.
- **Quick Settings Navigation:** Dedicated Cloud Drives Settings button in Sidebar bottom strip jumps directly into `Drives -> Online Cloud Drives`.

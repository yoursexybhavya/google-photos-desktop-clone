# Phase 4 Implementation Plan — Multi-Cloud & Online Drives Settings (`rclone`-Backed in Rust)

> **For agentic workers:** Pure-Rust orchestrator over `rclone` with SQLite WAL indexing, on-demand SSD caching in `media_server.rs`, Smoked Crystal UI in `drives.rs`, and full Windows cross-compile compatibility.

**Goal:** Enable connecting multiple cloud drives simultaneously (Google Drive, OneDrive, Dropbox, S3/R2, WebDAV/Nextcloud, MEGA, pCloud, Box, Google Photos) inside FOTOSK settings & Drives view with zero startup overhead.

**Spec:** [`docs/superpowers/specs/2026-12-25-phase4-rclone-cloud-drives-design.md`](../specs/2026-12-25-phase4-rclone-cloud-drives-design.md)

## Global Constraints
- Never block app startup (`main.rs`) on `rclone` network calls.
- Never flash terminal windows on Windows (`creation_flags(0x08000000)` on `#[cfg(windows)]`).
- Store cloud volumes with `is_read_only = 1` and `last_mount_path = "rclone://{remote_name}"`.
- Keep all tests (`typecheck`, `test:rust`, Windows `cargo check`, `smoke`, `GPHOTOS_UI_AUDIT=1`) 100% green.

---

### Task 1: Shared Cloud Models & Pure-Rust `commands_cloud.rs` Backend
**Files:**
- Modify: `src-tauri/src/models.rs` (add `CloudProviderInfo`, `CloudRemoteRecord`, `CloudStatusSnapshot`, `CloudConnectRequest`, `CloudSyncSummary`)
- Create: `src-tauri/src/commands_cloud.rs` (`find_rclone_binary`, `parse_cloud_mount_path`, `parse_rclone_lsjson_media`, `ingest_cloud_entries_conn`, `cloud_get_status`, `cloud_install_engine`, `cloud_connect_remote`, `cloud_sync_remote`, `cloud_set_remote_online`, `cloud_remove_remote`, `materialize_cloud_source_if_needed`)
- Modify: `src-tauri/src/lib.rs` (export `pub mod commands_cloud;`)
- Modify: `src-tauri/src/main.rs` (register 6 Tauri commands in `generate_handler!`)
- Modify: `src-tauri/tests/fotosk_integration.rs` (add `cloud_remote_ingestion_indexes_media_and_toggles_presence` test)

- [ ] **Step 1:** Add `CloudProviderInfo`, `CloudRemoteRecord`, `CloudStatusSnapshot`, `CloudConnectRequest`, `CloudSyncSummary` to `src-tauri/src/models.rs` and mirror serde structs into `src-ui/src/models.rs`.
- [ ] **Step 2:** Create `src-tauri/src/commands_cloud.rs` with binary discovery, archive installer, `rclone.conf` isolated config parser, provider catalog, `lsjson` media indexer sharing `rebuild_fts_row`, quota reader (`rclone about`), remote pause/resume/remove, and `materialize_cloud_source_if_needed` helper + unit tests.
- [ ] **Step 3:** Hook `commands_cloud` into `src-tauri/src/lib.rs`, `src-tauri/src/main.rs`, and `src-tauri/src/media_server.rs` (`materialize_cloud_source_if_needed` on both `"grid"/"preview"` and `"original"` routes).
- [ ] **Step 4:** Add integration test in `src-tauri/tests/fotosk_integration.rs` and run `cargo test --manifest-path src-tauri/Cargo.toml`.

### Task 2: Smoked Crystal Online Cloud Drives UI (`src-ui`)
**Files:**
- Modify: `src-ui/src/models.rs` (add frontend cloud structs)
- Modify: `src-ui/src/icons.rs` (add `"cloud"` icon SVG path if not present)
- Modify: `src-ui/src/views/drives.rs` (add `Online Cloud Drives` tab, engine installer banner, provider selector + multi-account connect form, active remotes cards with Sync / Pause / Remove & quota bars)
- Modify: `src-ui/src/views/sidebar.rs` & `src-ui/src/app.rs` (wire sidebar Cloud Settings shortcut to jump straight to `Drives -> Online Cloud Drives` + add `28c_drives_cloud_settings` screenshot to UI audit)
- Modify: `src-ui/styles/smoked-crystal.css` (style `.cloud-*` provider pills, forms, and account cards in Dark & Light themes)

- [ ] **Step 1:** Add `"cloud"` SVG icon in `icons.rs` if absent and mirror models into `src-ui/src/models.rs`.
- [ ] **Step 2:** Build `OnlineCloudPanel` inside `src-ui/src/views/drives.rs`, wire tab switching via context signal so Sidebar & Diagnostics deep-link directly to Cloud Settings, and style in `smoked-crystal.css`.
- [ ] **Step 3:** Add `28c_drives_cloud_settings` audit capture to `src-ui/src/app.rs`.

### Task 3: Full Verification, Docs Update & Final Delivery
- [ ] **Step 1:** Run `npm run typecheck && npm run test:rust`.
- [ ] **Step 2:** Run Windows `cargo check --target x86_64-pc-windows-gnu` on `fotosk-win-helper` & `src-tauri`.
- [ ] **Step 3:** Package macOS release bundle, install `/Applications/FOTOSK.app`, run `npm run smoke`, run clean `GPHOTOS_UI_AUDIT=1` (verifying 0 fails + inspecting `28c_drives_cloud_settings.png` and `28_drives_library.png`).
- [ ] **Step 4:** Update `docs/ROADMAP.md` & `README.md`, save durable memory in `claude-mem`, commit & push Phase 4 cleanly to `origin/main`.

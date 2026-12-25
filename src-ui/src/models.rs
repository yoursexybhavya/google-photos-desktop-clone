use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NavSection {
    Photos,
    Explore,
    Places,
    People,
    Albums,
    Studio,
    Utilities,
    Drives,
    Bugs,
    Support,
    Search,
}

impl NavSection {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Photos => "photos",
            Self::Explore => "explore",
            Self::Places => "places",
            Self::People => "people",
            Self::Albums => "albums",
            Self::Studio => "studio",
            Self::Utilities => "utilities",
            Self::Drives => "drives",
            Self::Bugs => "bugs",
            Self::Support => "support",
            Self::Search => "search",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineFilter {
    Library,
    Favorites,
    Photos,
    Archive,
    Trash,
    Videos,
    Portrait,
    Raw,
    Screenshots,
    Documents,
    CapturedByMe,
    RecentlyAdded,
    RecentlyViewed,
    RecentlyEdited,
}

impl TimelineFilter {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Library => "library",
            Self::Favorites => "favorites",
            Self::Photos => "photos",
            Self::Archive => "archive",
            Self::Trash => "trash",
            Self::Videos => "videos",
            Self::Portrait => "portrait",
            Self::Raw => "raw",
            Self::Screenshots => "screenshots",
            Self::Documents => "documents",
            Self::CapturedByMe => "captured_by_me",
            Self::RecentlyAdded => "recently_added",
            Self::RecentlyViewed => "recently_viewed",
            Self::RecentlyEdited => "recently_edited",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "favorites" => Self::Favorites,
            "photos" => Self::Photos,
            "archive" => Self::Archive,
            "trash" => Self::Trash,
            "videos" => Self::Videos,
            "portrait" => Self::Portrait,
            "raw" => Self::Raw,
            "screenshots" => Self::Screenshots,
            "documents" => Self::Documents,
            "captured_by_me" => Self::CapturedByMe,
            "recently_added" => Self::RecentlyAdded,
            "recently_viewed" => Self::RecentlyViewed,
            "recently_edited" => Self::RecentlyEdited,
            _ => Self::Library,
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Library => "Library",
            Self::Favorites => "Favorites",
            Self::Photos => "Photos",
            Self::Archive => "Hidden & Archive",
            Self::Trash => "Recently Deleted",
            Self::Videos => "Videos",
            Self::Portrait => "Portrait",
            Self::Raw => "RAW",
            Self::Screenshots => "Screenshots",
            Self::Documents => "Documents",
            Self::CapturedByMe => "Captured by Me",
            Self::RecentlyAdded => "Recently Saved",
            Self::RecentlyViewed => "Recently Viewed",
            Self::RecentlyEdited => "Recently Edited",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimelineBrowseLevel {
    Years,
    Months,
    Days,
    All,
}

impl TimelineBrowseLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Years => "years",
            Self::Months => "months",
            Self::Days => "days",
            Self::All => "all",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimelineGridMode {
    Ar,
    Square,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResourcesStatus {
    pub gazetteer_ready: bool,
    pub basemap_ready: bool,
    pub arc_face_ready: bool,
    pub mobile_clip_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatusSnapshot {
    pub platform: String,
    pub app_support_dir: String,
    pub library_journal_mode: String,
    pub vectors_journal_mode: String,
    pub media_count: i64,
    pub volumes_count: i64,
    pub online_volumes_count: i64,
    pub resources: ResourcesStatus,
    pub helper_status: serde_json::Value,
    #[serde(default)]
    pub rust_core_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineBucket {
    pub bucket_key: String,
    pub label: String,
    pub count: i64,
    pub start_offset: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineLevelSummary {
    pub key: String,
    pub label: String,
    pub count: i64,
    pub start_offset: i64,
    pub first_month_key: String,
    pub cover_thumb_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineItemDescriptor {
    pub id: String,
    pub ts: Option<i64>,
    pub tz_offset_sec: Option<i64>,
    pub ar: f64,
    pub media_type: String,
    pub stack_id: Option<String>,
    pub stack_count: i64,
    pub live_companion_id: Option<String>,
    pub is_fav: bool,
    pub is_offline: bool,
    pub duration_ms: Option<i64>,
    pub thumb_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StackMemberDetail {
    pub media_id: String,
    pub filename: String,
    pub extension: String,
    pub media_type: String,
    pub is_top_pick: bool,
    pub preview_url: String,
    pub original_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExifDetails {
    pub lens_model: Option<String>,
    pub iso: Option<f64>,
    pub f_number: Option<f64>,
    pub exposure_time: Option<f64>,
    pub focal_length: Option<f64>,
    pub flash: Option<i64>,
    pub color_space: Option<String>,
    pub content_identifier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaDetail {
    pub media_id: String,
    pub filename: String,
    pub extension: String,
    pub sniffed_mime: String,
    pub media_type: String,
    pub size_bytes: i64,
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<i64>,
    pub capture_ts_utc: Option<i64>,
    pub tz_offset_sec: Option<i64>,
    pub date_source: String,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    pub gps_alt_m: Option<f64>,
    pub geo_source: Option<String>,
    pub geo_confidence: Option<f64>,
    pub place_city: Option<String>,
    pub place_region: Option<String>,
    pub place_country: Option<String>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub exif: Option<ExifDetails>,
    pub is_favorite: bool,
    pub is_archived: bool,
    pub is_trashed: bool,
    pub presence_state: String,
    pub volume_name: String,
    pub relative_path: String,
    pub preview_url: String,
    pub original_url: String,
    pub live_video_url: Option<String>,
    pub stack_members: Vec<StackMemberDetail>,
    pub title: Option<String>,
    pub caption: Option<String>,
    pub ai_caption: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub date_offset_sec: i64,
    #[serde(default)]
    pub has_edits: bool,
    pub edit_state_json: Option<String>,
    pub unedited_preview_url: Option<String>,
    pub last_edited_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedLocationCandidate {
    pub lat: f64,
    pub lon: f64,
    pub alt_m: Option<f64>,
    pub city: Option<String>,
    pub region: Option<String>,
    pub country: Option<String>,
    pub method: String,
    pub confidence: f64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractLocationResult {
    pub found: bool,
    pub candidate: Option<ExtractedLocationCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyImageResult {
    pub ok: bool,
    pub source: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItemResult {
    pub ok: bool,
    pub canceled: Option<bool>,
    pub saved_path: Option<String>,
    pub source: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealInFinderResult {
    pub ok: bool,
    pub path: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumRecord {
    pub album_id: String,
    pub title: String,
    pub description: Option<String>,
    pub cover_media_id: Option<String>,
    pub cover_thumb_url: Option<String>,
    pub sort_mode: String,
    pub item_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SmartCollectionCounts {
    pub favorites: i64,
    pub videos: i64,
    pub portrait: i64,
    pub raw: i64,
    pub screenshots: i64,
    pub documents: i64,
    pub captured_by_me: i64,
    pub recently_added: i64,
    pub recently_viewed: i64,
    pub recently_edited: i64,
    pub archive: i64,
    pub trash: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderAlbumRecord {
    pub folder_key: String,
    pub volume_id: String,
    pub volume_name: String,
    pub rel_prefix: String,
    pub title: String,
    pub subtitle: String,
    pub item_count: i64,
    pub cover_thumb_url: Option<String>,
    pub latest_ts: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumsOverview {
    pub virtual_albums: Vec<AlbumRecord>,
    pub folder_albums: Vec<FolderAlbumRecord>,
    pub smart_counts: SmartCollectionCounts,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub dest_dir: String,
    pub exported_count: i64,
    pub apfs_cloned_count: i64,
    pub copied_count: i64,
    pub skipped_offline_count: i64,
    pub exported_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MapBounds {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lon: f64,
    pub max_lon: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapConfig {
    pub has_offline_assets: bool,
    pub pmtiles_url: Option<String>,
    pub glyphs_url: Option<String>,
    pub satellite_tile_url: String,
    pub street_tile_url: String,
    pub attribution_text: String,
    pub offline_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapCityLabel {
    pub geoname_id: i64,
    pub name: String,
    pub region: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
    pub population: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocationSearchHit {
    pub name: String,
    pub subtitle: String,
    pub lat: f64,
    pub lon: f64,
    pub source: String,
    pub photo_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCluster {
    pub cell_id: String,
    pub lat: f64,
    pub lon: f64,
    pub count: i64,
    pub cover_media_id: String,
    pub cover_thumb_url: String,
    pub has_estimated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceDirectoryEntry {
    pub country: String,
    pub region: String,
    pub city: String,
    pub count: i64,
    pub lat: f64,
    pub lon: f64,
    pub cover_thumb_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlacesTimelineItem {
    pub id: String,
    pub ts: Option<i64>,
    pub tz_offset_sec: Option<i64>,
    pub ar: f64,
    pub media_type: String,
    pub stack_id: Option<String>,
    pub stack_count: i64,
    pub live_companion_id: Option<String>,
    pub is_fav: bool,
    pub is_offline: bool,
    pub duration_ms: Option<i64>,
    pub thumb_url: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub geo_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonClusterRecord {
    pub cluster_id: String,
    pub name: Option<String>,
    pub cover_face_id: Option<String>,
    pub cover_face_url: Option<String>,
    pub entity_type: String,
    pub hide_mode: String,
    pub face_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergeCandidateRecord {
    pub cluster_id: String,
    pub name: Option<String>,
    pub cover_face_id: Option<String>,
    pub cover_face_url: Option<String>,
    pub entity_type: String,
    pub hide_mode: String,
    pub face_count: i64,
    pub similarity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonFaceSample {
    pub face_id: String,
    pub media_id: String,
    pub filename: String,
    pub quality_score: f64,
    pub face_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FaceScanStatus {
    pub running: bool,
    pub total_online_eligible: i64,
    pub scanned_online: i64,
    pub remaining_online: i64,
    pub unscanned_offline: i64,
    pub faces_total: i64,
    pub clusters_total: i64,
    pub processed_in_run: i64,
    pub faces_in_run: i64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfflineCacheStats {
    pub total_eligible: i64,
    pub cached_grid: i64,
    pub faces_cached: i64,
    pub ai_annotated: i64,
    pub warming: bool,
    pub warm_processed: i64,
    pub warm_total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeRecord {
    pub volume_id: String,
    pub display_name: String,
    pub fs_type: String,
    pub is_external: bool,
    pub is_read_only: bool,
    pub last_mount_path: Option<String>,
    pub total_bytes: Option<i64>,
    pub free_bytes: Option<i64>,
    pub indexed_media_bytes: Option<i64>,
    pub is_online: bool,
    pub last_seen_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchRootRecord {
    pub root_id: String,
    pub volume_id: String,
    pub relative_root_path: String,
    pub label: String,
    pub auto_scan: bool,
    pub last_scan_at: Option<i64>,
    pub media_count: i64,
    pub offline_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DrivesSnapshot {
    pub volumes: Vec<VolumeRecord>,
    pub watch_roots: Vec<WatchRootRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub root_id: String,
    pub volume_id: String,
    pub total_scanned: i64,
    pub stat_matched: i64,
    pub moved_matched: i64,
    pub newly_indexed: i64,
    pub marked_missing: i64,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RealtimeScanStatus {
    pub scanning: bool,
    pub active_label: Option<String>,
    pub queued_count: usize,
    pub auto_scan_connected: bool,
    pub auto_index_new_drives: bool,
    pub last_scan_summary: Option<ScanSummary>,
    pub last_scanned_at: Option<i64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub id: String,
    pub ts: Option<i64>,
    pub tz_offset_sec: Option<i64>,
    pub ar: f64,
    pub media_type: String,
    pub stack_id: Option<String>,
    pub stack_count: i64,
    pub live_companion_id: Option<String>,
    pub is_fav: bool,
    pub is_offline: bool,
    pub duration_ms: Option<i64>,
    pub thumb_url: String,
    pub score: f64,
    pub match_kind: String,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateMember {
    pub media_id: String,
    pub filename: String,
    pub size_bytes: i64,
    pub thumb_url: String,
    #[serde(default)]
    pub volume_name: String,
    #[serde(default)]
    pub relative_path: String,
    #[serde(default)]
    pub is_offline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmartScanStatus {
    pub running: bool,
    pub stage: String,
    pub stage_index: usize,
    pub stage_total: usize,
    pub stage_label: String,
    pub processed: i64,
    pub total: i64,
    pub overall_pct: i64,
    pub done: bool,
    pub cancelled: bool,
    pub last_error: Option<String>,
}

impl Default for SmartScanStatus {
    fn default() -> Self {
        Self {
            running: false,
            stage: "idle".to_string(),
            stage_index: 0,
            stage_total: 4,
            stage_label: "Ready to scan".to_string(),
            processed: 0,
            total: 0,
            overall_pct: 0,
            done: false,
            cancelled: false,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HiddenLockStatus {
    pub locked: bool,
    pub has_passcode: bool,
    pub biometrics_available: bool,
    pub system_auth_available: bool,
    pub auth_label: String,
    pub auto_lock_on_leave: bool,
}

impl Default for HiddenLockStatus {
    fn default() -> Self {
        Self {
            locked: true,
            has_passcode: false,
            biometrics_available: false,
            system_auth_available: false,
            auth_label: "System Auth".to_string(),
            auto_lock_on_leave: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroupRecord {
    pub stack_id: String,
    pub stack_type: String,
    pub top_pick_media_id: String,
    pub members: Vec<DuplicateMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current_version: String,
    pub state: String,
    pub latest_version: Option<String>,
    pub release_notes: Option<String>,
    pub download_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiModelSettings {
    pub face_sensitivity: String,
    pub selected_ollama_model: Option<String>,
    pub selected_gemini_model: String,
    pub selected_openai_model: String,
    pub selected_anthropic_model: String,
    pub default_ask_provider: String,
}

impl Default for AiModelSettings {
    fn default() -> Self {
        Self {
            face_sensitivity: "balanced".to_string(),
            selected_ollama_model: None,
            selected_gemini_model: "gemini-2.5-flash".to_string(),
            selected_openai_model: "gpt-4o-mini".to_string(),
            selected_anthropic_model: "claude-3-5-haiku-latest".to_string(),
            default_ask_provider: "auto".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExploreCategoryItem {
    pub key: String,
    pub label: String,
    pub count: i64,
    pub cover_thumb_url: Option<String>,
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub tag: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedAlbum {
    pub title: String,
    pub count: i64,
    pub media_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreSummary {
    pub categories: Vec<ExploreCategoryItem>,
    pub top_tags: Vec<TagCount>,
    pub suggested_albums: Vec<SuggestedAlbum>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreCategoryItemsResult {
    pub key: String,
    pub label: String,
    pub total_count: i64,
    pub items: Vec<TimelineItemDescriptor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskPhotosResult {
    pub question: String,
    pub answer: String,
    pub mode: String,
    pub model_used: Option<String>,
    pub fallback_note: Option<String>,
    pub citations: Vec<SearchHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfflineAiModelPreset {
    pub id: String,
    pub label: String,
    pub summary: String,
    pub download_label: String,
    pub min_ram_gb: i64,
    pub recommended: bool,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfflineAiStatus {
    pub platform: String,
    pub total_ram_gb: f64,
    pub is_apple_silicon: bool,
    pub free_disk_gb: f64,
    pub cpu_label: String,
    pub engine_installed: bool,
    pub daemon_running: bool,
    pub binary_path: Option<String>,
    pub recommended_model_id: String,
    pub installed_models: Vec<String>,
    pub models: Vec<OfflineAiModelPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfflineAiInstallProgress {
    pub stage: String,
    pub percent: i64,
    pub model: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TierAProgress {
    pub running: bool,
    pub processed: i64,
    pub total: i64,
    pub embedded: i64,
    pub ocr_found: i64,
    pub done: bool,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DedupeScanStatus {
    pub running: bool,
    pub stage: String,
    pub processed: i64,
    pub total: i64,
    pub exact_groups: i64,
    pub near_groups: i64,
    pub png_rejected_pairs: i64,
    pub done: bool,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportTier {
    pub id: String,
    pub label: String,
    pub coffees: i64,
    pub approx_usd: i64,
    pub approx_inr: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportConfig {
    pub creator_name: String,
    pub bmc_slug: String,
    pub bmc_url: String,
    pub upi_id: Option<String>,
    pub upi_pay_base: Option<String>,
    pub tiers: Vec<SupportTier>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedDeviceRecord {
    pub device_id: String,
    pub name: String,
    pub kind: String,
    pub transport: String,
    #[serde(default)]
    pub requires_unlock: bool,
    #[serde(default)]
    pub is_restricted: bool,
    pub item_count: Option<i64>,
    pub mount_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeTreePreviewBucket {
    pub folder_rel_path: String,
    pub count: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OrganizePlanSummary {
    pub total_scanned: i64,
    pub actionable_count: i64,
    pub actionable_bytes: i64,
    pub skipped_duplicate_count: i64,
    pub collision_renamed_count: i64,
    pub paired_group_count: i64,
    #[serde(default)]
    pub by_category: HashMap<String, i64>,
    #[serde(default)]
    pub preview_buckets: Vec<OrganizeTreePreviewBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizePlanPreview {
    pub plan_id: String,
    pub source_dir: String,
    pub target_root: String,
    pub mode: String,
    pub template: String,
    pub source_writable: bool,
    pub target_writable: bool,
    pub read_only_reason: Option<String>,
    pub summary: OrganizePlanSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeCopiedFileEntry {
    pub filename: String,
    pub src_path: String,
    pub dst_path: String,
    pub bytes: i64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeFailedFileEntry {
    pub filename: String,
    pub src_path: String,
    pub dst_path: Option<String>,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeJobProgress {
    pub job_id: String,
    pub processed: i64,
    pub total: i64,
    pub copied_count: i64,
    pub skipped_count: i64,
    pub failed_count: i64,
    pub bytes_done: i64,
    pub bytes_total: i64,
    #[serde(default)]
    pub current_file: String,
    #[serde(default)]
    pub recent_copied: Vec<OrganizeCopiedFileEntry>,
    #[serde(default)]
    pub failures: Vec<OrganizeFailedFileEntry>,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeJobRecord {
    pub job_id: String,
    pub kind: String,
    pub mode: String,
    pub source_label: String,
    pub target_root: String,
    pub status: String,
    #[serde(default)]
    pub summary: serde_json::Value,
    #[serde(default)]
    pub manifest_path: String,
    pub created_at: i64,
    pub undone_at: Option<i64>,
    pub copied_count: Option<i64>,
    pub skipped_count: Option<i64>,
    pub failed_count: Option<i64>,
    pub copied_files: Option<Vec<OrganizeCopiedFileEntry>>,
    pub failed_files: Option<Vec<OrganizeFailedFileEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublicBugItem {
    pub bug_id: String,
    pub title: String,
    pub summary: String,
    pub category: String,
    pub severity: String,
    pub status: String,
    pub app_version: String,
    pub platform: String,
    pub attachment_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BugListResponse {
    #[serde(default)]
    pub bugs: Vec<PublicBugItem>,
    #[serde(default)]
    pub total: i64,
    #[serde(default)]
    pub otp_required: bool,
    #[serde(default = "default_max_attach")]
    pub max_attachments: i64,
    #[serde(default = "default_max_bytes")]
    pub max_total_bytes: i64,
    pub error: Option<String>,
}

fn default_max_attach() -> i64 {
    4
}
fn default_max_bytes() -> i64 {
    50 * 1024 * 1024
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugEmailValidationResult {
    pub ok: bool,
    pub canonical_email: Option<String>,
    pub domain: Option<String>,
    pub reason: Option<String>,
    pub otp_required: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BugAttachmentSelection {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub mime_type: String,
    pub size: i64,
    pub file_path: Option<String>,
    pub base64_data: Option<String>,
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugSubmitResult {
    pub ok: bool,
    pub bug_id: Option<String>,
    pub bug: Option<PublicBugItem>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MapJumpTarget {
    pub lat: f64,
    pub lon: f64,
    pub zoom: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudProviderInfo {
    pub id: String,
    pub label: String,
    pub auth_kind: String,
    pub summary: String,
    pub needs_endpoint: bool,
    pub needs_bucket: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudRemoteRecord {
    pub remote_name: String,
    pub backend_type: String,
    pub display_label: String,
    pub volume_id: String,
    pub subpath: String,
    pub is_online: bool,
    pub media_count: i64,
    pub total_bytes: Option<i64>,
    pub free_bytes: Option<i64>,
    pub last_sync_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatusSnapshot {
    #[serde(default)]
    pub engine_installed: bool,
    pub engine_version: Option<String>,
    pub binary_path: Option<String>,
    #[serde(default)]
    pub config_path: String,
    #[serde(default)]
    pub providers: Vec<CloudProviderInfo>,
    #[serde(default)]
    pub remotes: Vec<CloudRemoteRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncSummary {
    pub remote_name: String,
    pub total_scanned: i64,
    pub newly_indexed: i64,
    pub marked_missing: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudInstallProgress {
    pub stage: String,
    pub percent: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioItemRecord {
    pub studio_id: String,
    pub source_media_id: Option<String>,
    pub source_path: Option<String>,
    pub filename: String,
    pub extension: String,
    pub sniffed_mime: String,
    pub media_type: String,
    pub size_bytes: i64,
    pub width: i64,
    pub height: i64,
    pub duration_ms: Option<i64>,
    pub has_edits: bool,
    pub edit_state_json: Option<String>,
    pub last_edited_at: Option<i64>,
    pub added_at: i64,
    pub thumb_url: String,
    pub preview_url: String,
    pub unedited_preview_url: Option<String>,
    pub original_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioVideoEditParams {
    #[serde(default)]
    pub trim_start_sec: f64,
    #[serde(default)]
    pub trim_end_sec: f64,
    #[serde(default)]
    pub rotation: i32,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub mute_audio: bool,
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub warmth: f64,
    #[serde(default)]
    pub fade: f64,
    #[serde(default)]
    pub vignette: f64,
    #[serde(default)]
    pub look_name: String,
}

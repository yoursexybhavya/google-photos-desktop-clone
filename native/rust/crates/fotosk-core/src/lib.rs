pub mod cache_scan;
pub mod clip_tokenizer;
pub mod cluster;
pub mod contact_sheet;
pub mod copy;
pub mod dedupe;
pub mod editor_dsp;
pub mod geo;
pub mod hash;
pub mod layout;
pub mod metadata;
pub mod phash;
pub mod query;
pub mod rank;
pub mod thumb;
pub mod vectors;
pub mod walk;

pub use cache_scan::{filter_existing_files_batch, scan_cached_thumb_ids};
pub use clip_tokenizer::ClipTokenizer;
pub use cluster::{cluster_large_faces_centroid, FaceClusterGroup, FaceInput};
pub use contact_sheet::{compose_contact_sheet, ContactSheetResult, ContactSheetTile};
pub use copy::{copy_and_verify_sha256, CopyVerifyResult};
pub use dedupe::{find_phash_pairs, PhashItem, PhashPair};
pub use editor_dsp::{
    apply_pixel_post_ops, auto_adjust_rgba, auto_straighten_rgba, compute_rgb_histogram_64,
    curve_lut, render_edited_jpeg_native, render_edited_jpeg_with_develop, AutoAdjustResult,
    CurvePoint, EditorPostOps, SpotPoint,
};
pub use geo::{compute_s2_levels, compute_s2_levels_batch, lat_lon_to_s2_cell_id, s2_cell_id_to_center, S2Levels};
pub use hash::{compute_partial_xxh3, compute_partial_xxh3_batch, xxh3_128_hex_str, PartialHashEntry};
pub use layout::{
    format_day_key_and_label, pack_day_groups_indexed, pack_justified_rows_indexed, LayoutItemInput,
    PackedBoxIdx, PackedDayGroupIdx, PackedRowIdx,
};
pub use metadata::{
    extract_fast_metadata, extract_fast_metadata_batch, parse_exif_timestamp,
    parse_filename_timestamp, parse_iso6709_coords, FastMediaMetadata,
};
pub use phash::{
    compute_dct_phash64_gray32, compute_dct_phash64_rgba, compute_image_phash64, pixels_differ_files,
};
pub use query::{
    build_fts_match_queries, is_point_visible_on_globe, normalize_email,
    parse_structured_search_query, spherical_center_dot, validate_email_precheck, EmailCheckResult,
    ParsedSearchQuery,
};
pub use rank::{fuse_hybrid_ranks, FusedRankEntry};
pub use thumb::{
    apply_exif_orientation, generate_fast_thumbnail, generate_fast_thumbnails_batch,
    supports_fast_rust_thumb, FastThumbResult,
};
pub use vectors::{
    cosine_sim_normalized, cosine_sim_slice, search_top_k_f32_bytes,
    search_top_k_filtered_f32_bytes, VectorScore,
};
pub use walk::{classify_media_type, is_excluded_rel_path, sniff_mime, walk_watch_root, WalkedMediaEntry};

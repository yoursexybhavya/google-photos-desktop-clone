use napi::bindgen_prelude::*;
use napi_derive::napi;

#[napi(object)]
pub struct JsWalkedEntry {
    pub full_path: String,
    pub rel_path: String,
    pub filename: String,
    pub ext: String,
    pub media_type: String,
    pub size_bytes: f64,
    pub mtime_ns: f64,
    pub birthtime_ns: f64,
}

#[napi(object)]
pub struct JsPartialHashEntry {
    pub path: String,
    pub partial_hash_xxh3: String,
}

#[napi(object)]
pub struct JsVectorScore {
    pub index: u32,
    pub score: f64,
}

#[napi(object)]
pub struct JsPhashItem {
    pub id: String,
    pub hash_str: String,
}

#[napi(object)]
pub struct JsPhashPair {
    pub a_idx: u32,
    pub b_idx: u32,
    pub distance: u32,
}

#[napi(object)]
pub struct JsCopyVerifyResult {
    pub bytes: f64,
    pub sha256: String,
}

#[napi(object)]
pub struct JsS2Levels {
    pub s2_l4: String,
    pub s2_l8: String,
    pub s2_l12: String,
    pub s2_l15: String,
}

#[napi(object)]
pub struct JsFusedRankEntry {
    pub rowid: i64,
    pub rrf: f64,
    pub has_fts: bool,
    pub has_semantic: bool,
}

#[napi]
pub fn compute_s2_levels_fast(lat: f64, lon: f64) -> JsS2Levels {
    let lvl = fotosk_core::compute_s2_levels(lat, lon);
    JsS2Levels {
        s2_l4: lvl.s2_l4.to_string(),
        s2_l8: lvl.s2_l8.to_string(),
        s2_l12: lvl.s2_l12.to_string(),
        s2_l15: lvl.s2_l15.to_string(),
    }
}

#[napi]
pub fn fuse_hybrid_ranks_fast(
    fts_rowids: Vec<i64>,
    sem_rowids: Vec<i64>,
    limit: u32,
) -> Vec<JsFusedRankEntry> {
    fotosk_core::fuse_hybrid_ranks(&fts_rowids, &sem_rowids, limit as usize)
        .into_iter()
        .map(|e| JsFusedRankEntry {
            rowid: e.rowid,
            rrf: e.rrf,
            has_fts: e.has_fts,
            has_semantic: e.has_semantic,
        })
        .collect()
}

#[napi]
pub fn scan_cached_thumb_ids_fast(root_dir: String) -> Vec<String> {
    fotosk_core::scan_cached_thumb_ids(&root_dir)
}

#[napi]
pub fn filter_existing_files_fast(paths: Vec<String>) -> Vec<bool> {
    fotosk_core::filter_existing_files_batch(&paths)
}

#[napi]
pub fn xxh3_text_hex(text: String) -> String {
    fotosk_core::xxh3_128_hex_str(text.as_bytes())
}

#[napi]
pub fn walk_watch_root_fast(root_path: String, volume_mount_path: String) -> Vec<JsWalkedEntry> {
    fotosk_core::walk_watch_root(&root_path, &volume_mount_path)
        .into_iter()
        .map(|e| JsWalkedEntry {
            full_path: e.full_path,
            rel_path: e.rel_path,
            filename: e.filename,
            ext: e.ext,
            media_type: e.media_type,
            size_bytes: e.size_bytes as f64,
            mtime_ns: e.mtime_ns as f64,
            birthtime_ns: e.birthtime_ns as f64,
        })
        .collect()
}

#[napi]
pub fn hash_files_partial_fast(paths: Vec<String>) -> Vec<JsPartialHashEntry> {
    fotosk_core::compute_partial_xxh3_batch(&paths)
        .into_iter()
        .map(|h| JsPartialHashEntry {
            path: h.path,
            partial_hash_xxh3: h.partial_hash_xxh3,
        })
        .collect()
}

#[napi]
pub fn sniff_mime_fast(path: String, ext_lower: String) -> String {
    fotosk_core::sniff_mime(&path, &ext_lower).to_string()
}

#[napi]
pub fn search_top_k_vectors_fast(
    query: Float32Array,
    packed_matrix: Buffer,
    top_k: u32,
) -> Vec<JsVectorScore> {
    fotosk_core::search_top_k_f32_bytes(query.as_ref(), packed_matrix.as_ref(), top_k as usize)
        .into_iter()
        .map(|v| JsVectorScore {
            index: v.index,
            score: v.score as f64,
        })
        .collect()
}

#[napi]
pub fn find_phash_pairs_fast(items: Vec<JsPhashItem>, max_dist: u32) -> Vec<JsPhashPair> {
    let parsed: Vec<fotosk_core::PhashItem> = items
        .into_iter()
        .filter_map(|it| {
            let hash = it.hash_str.parse::<u64>().ok()?;
            Some(fotosk_core::PhashItem { id: it.id, hash })
        })
        .collect();
    fotosk_core::find_phash_pairs(&parsed, max_dist)
        .into_iter()
        .map(|p| JsPhashPair {
            a_idx: p.a_idx,
            b_idx: p.b_idx,
            distance: p.distance,
        })
        .collect()
}

#[napi]
pub fn copy_and_verify_sha256_fast(src_path: String, dst_path: String) -> Result<JsCopyVerifyResult> {
    let res = fotosk_core::copy_and_verify_sha256(&src_path, &dst_path)
        .map_err(|e| Error::from_reason(e))?;
    Ok(JsCopyVerifyResult {
        bytes: res.bytes as f64,
        sha256: res.sha256,
    })
}

#[napi(object)]
pub struct JsFaceInput {
    pub face_id: String,
    pub media_id: String,
    pub cluster_id: Option<String>,
    pub quality_score: f64,
    pub bbox_cx: Option<f64>,
    pub bbox_cy: Option<f64>,
    pub is_manual_override: bool,
    pub is_preserved: bool,
    pub is_named: bool,
    pub embedding: Float32Array,
}

#[napi(object)]
pub struct JsFacePair {
    pub a: String,
    pub b: String,
}

#[napi(object)]
pub struct JsFaceClusterGroup {
    pub face_ids: Vec<String>,
    pub named_cluster_id: Option<String>,
}

#[napi]
pub fn cluster_large_faces_fast(
    faces: Vec<JsFaceInput>,
    must_not_pairs: Vec<JsFacePair>,
    must_link_pairs: Vec<JsFacePair>,
    threshold: f64,
) -> Vec<JsFaceClusterGroup> {
    let core_faces: Vec<fotosk_core::FaceInput> = faces
        .into_iter()
        .map(|f| fotosk_core::FaceInput {
            face_id: f.face_id,
            media_id: f.media_id,
            cluster_id: f.cluster_id,
            quality_score: f.quality_score as f32,
            bbox_cx: f.bbox_cx.map(|v| v as f32),
            bbox_cy: f.bbox_cy.map(|v| v as f32),
            is_manual_override: f.is_manual_override,
            is_preserved: f.is_preserved,
            is_named: f.is_named,
            embedding: f.embedding.to_vec(),
        })
        .collect();
    let mnl: Vec<(String, String)> = must_not_pairs.into_iter().map(|p| (p.a, p.b)).collect();
    let ml: Vec<(String, String)> = must_link_pairs.into_iter().map(|p| (p.a, p.b)).collect();
    fotosk_core::cluster_large_faces_centroid(&core_faces, &mnl, &ml, threshold as f32)
        .into_iter()
        .map(|g| JsFaceClusterGroup {
            face_ids: g.face_ids,
            named_cluster_id: g.named_cluster_id,
        })
        .collect()
}

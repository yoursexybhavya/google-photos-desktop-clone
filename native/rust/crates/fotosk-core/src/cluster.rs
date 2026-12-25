use crate::vectors::cosine_sim_slice;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const CORE_CENTROID_MIN_QUALITY: f32 = 0.38;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceInput {
    pub face_id: String,
    pub media_id: String,
    pub cluster_id: Option<String>,
    pub quality_score: f32,
    pub bbox_cx: Option<f32>,
    pub bbox_cy: Option<f32>,
    pub is_manual_override: bool,
    pub is_preserved: bool,
    pub is_named: bool,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceClusterGroup {
    pub face_ids: Vec<String>,
    pub named_cluster_id: Option<String>,
}

struct Group {
    face_indices: Vec<usize>,
    face_ids_set: HashSet<usize>,
    named_cluster_id: Option<String>,
    seed_vec: Vec<f32>,
    sum_vec: Vec<f32>,
    centroid: Vec<f32>,
    core_count: usize,
    media_boxes: HashMap<String, Vec<(f32, f32)>>,
}

fn normalize_sum(sum: &[f32]) -> Vec<f32> {
    let mut norm_sq = 0.0f32;
    for &x in sum {
        norm_sq += x * x;
    }
    let norm = norm_sq.sqrt();
    if norm > 1e-8 {
        let inv = 1.0 / norm;
        sum.iter().map(|&x| x * inv).collect()
    } else {
        sum.to_vec()
    }
}

fn same_photo_conflict(
    boxes: &HashMap<String, Vec<(f32, f32)>>,
    media_id: &str,
    cand_box: Option<(f32, f32)>,
    sim: f32,
) -> bool {
    if sim >= 0.78 {
        return false;
    }
    let Some((cx, cy)) = cand_box else {
        return false;
    };
    let Some(arr) = boxes.get(media_id) else {
        return false;
    };
    for &(bx, by) in arr {
        let dx = bx - cx;
        let dy = by - cy;
        if dx * dx + dy * dy > 0.08 * 0.08 {
            return true;
        }
    }
    false
}

fn group_conflicts_face(
    g: &Group,
    f_idx: usize,
    must_not_map: &HashMap<usize, HashSet<usize>>,
) -> bool {
    let Some(blocked) = must_not_map.get(&f_idx) else {
        return false;
    };
    g.face_indices.iter().any(|m| blocked.contains(m))
}

fn groups_conflict(
    ga: &Group,
    gb: &Group,
    must_not_map: &HashMap<usize, HashSet<usize>>,
    centroid_sim: f32,
) -> bool {
    if let (Some(na), Some(nb)) = (&ga.named_cluster_id, &gb.named_cluster_id) {
        if na != nb {
            return true;
        }
    }
    if centroid_sim < 0.78 {
        for (media_id, boxes_b) in &gb.media_boxes {
            if let Some(boxes_a) = ga.media_boxes.get(media_id) {
                for &(ax, ay) in boxes_a {
                    for &(bx, by) in boxes_b {
                        let dx = ax - bx;
                        let dy = ay - by;
                        if dx * dx + dy * dy > 0.08 * 0.08 {
                            return true;
                        }
                    }
                }
            }
        }
    }
    for &fa in &ga.face_indices {
        if let Some(blocked) = must_not_map.get(&fa) {
            if gb.face_indices.iter().any(|fb| blocked.contains(fb)) {
                return true;
            }
        }
    }
    false
}

fn add_face_into_group(g: &mut Group, f_idx: usize, face: &FaceInput) {
    if !g.face_ids_set.insert(f_idx) {
        return;
    }
    g.face_indices.push(f_idx);
    if face.quality_score >= CORE_CENTROID_MIN_QUALITY || g.core_count < 4 {
        for (i, v) in face.embedding.iter().enumerate() {
            g.sum_vec[i] += *v;
        }
        g.centroid = normalize_sum(&g.sum_vec);
        g.core_count += 1;
    }
    if let (Some(cx), Some(cy)) = (face.bbox_cx, face.bbox_cy) {
        g.media_boxes
            .entry(face.media_id.clone())
            .or_default()
            .push((cx, cy));
    }
}

/// Scalable multi-threaded centroid clustering + O(K^2) merge matching TypeScript `clusterLargeFacesCentroid`.
pub fn cluster_large_faces_centroid(
    faces: &[FaceInput],
    must_not_pairs: &[(String, String)],
    must_link_pairs: &[(String, String)],
    threshold: f32,
) -> Vec<FaceClusterGroup> {
    if faces.is_empty() {
        return Vec::new();
    }

    let id_to_idx: HashMap<&str, usize> = faces
        .iter()
        .enumerate()
        .map(|(i, f)| (f.face_id.as_str(), i))
        .collect();

    let mut must_not_map: HashMap<usize, HashSet<usize>> = HashMap::new();
    for (a, b) in must_not_pairs {
        if let (Some(&ia), Some(&ib)) = (id_to_idx.get(a.as_str()), id_to_idx.get(b.as_str())) {
            must_not_map.entry(ia).or_default().insert(ib);
            must_not_map.entry(ib).or_default().insert(ia);
        }
    }

    let mut assigned = vec![false; faces.len()];
    let mut groups: Vec<Group> = Vec::with_capacity(faces.len() / 4 + 64);

    let create_group = |seed_idx: usize, named_cluster_id: Option<String>, groups: &mut Vec<Group>, assigned: &mut [bool]| -> usize {
        let f = &faces[seed_idx];
        let mut media_boxes: HashMap<String, Vec<(f32, f32)>> = HashMap::new();
        if let (Some(cx), Some(cy)) = (f.bbox_cx, f.bbox_cy) {
            media_boxes.insert(f.media_id.clone(), vec![(cx, cy)]);
        }
        let mut set = HashSet::new();
        set.insert(seed_idx);
        let centroid = normalize_sum(&f.embedding);
        groups.push(Group {
            face_indices: vec![seed_idx],
            face_ids_set: set,
            named_cluster_id,
            seed_vec: f.embedding.clone(),
            sum_vec: f.embedding.clone(),
            centroid,
            core_count: 1,
            media_boxes,
        });
        assigned[seed_idx] = true;
        groups.len() - 1
    };

    // 1. Seed preserved (named / manual / hidden) groups
    let mut preserved_buckets: HashMap<&str, Vec<usize>> = HashMap::new();
    for (idx, f) in faces.iter().enumerate() {
        if let Some(cid) = &f.cluster_id {
            if f.is_manual_override || f.is_preserved {
                preserved_buckets.entry(cid.as_str()).or_default().push(idx);
            }
        }
    }
    let mut preserved_keys: Vec<&str> = preserved_buckets.keys().copied().collect();
    preserved_keys.sort_unstable();
    for cid in preserved_keys {
        let mut bucket = preserved_buckets.remove(cid).unwrap_or_default();
        bucket.sort_by(|&a, &b| {
            faces[b]
                .quality_score
                .partial_cmp(&faces[a].quality_score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        if let Some(&first) = bucket.first() {
            let named_id = if faces[first].is_named {
                Some(cid.to_string())
            } else {
                None
            };
            let g_idx = create_group(first, named_id, &mut groups, &mut assigned);
            for &idx in bucket.iter().skip(1) {
                if !group_conflicts_face(&groups[g_idx], idx, &must_not_map) {
                    add_face_into_group(&mut groups[g_idx], idx, &faces[idx]);
                    assigned[idx] = true;
                }
            }
        }
    }

    // 2. Honor must_link pairs
    let mut face_to_group: HashMap<usize, usize> = HashMap::new();
    for (g_idx, g) in groups.iter().enumerate() {
        for &fi in &g.face_indices {
            face_to_group.insert(fi, g_idx);
        }
    }
    for (a, b) in must_link_pairs {
        let (Some(&ia), Some(&ib)) = (id_to_idx.get(a.as_str()), id_to_idx.get(b.as_str())) else {
            continue;
        };
        let ga = face_to_group.get(&ia).copied();
        let gb = face_to_group.get(&ib).copied();
        match (ga, gb) {
            (None, None) => {
                let g_idx = create_group(ia, None, &mut groups, &mut assigned);
                add_face_into_group(&mut groups[g_idx], ib, &faces[ib]);
                assigned[ib] = true;
                face_to_group.insert(ia, g_idx);
                face_to_group.insert(ib, g_idx);
            }
            (Some(g_idx), None) => {
                add_face_into_group(&mut groups[g_idx], ib, &faces[ib]);
                assigned[ib] = true;
                face_to_group.insert(ib, g_idx);
            }
            (None, Some(g_idx)) => {
                add_face_into_group(&mut groups[g_idx], ia, &faces[ia]);
                assigned[ia] = true;
                face_to_group.insert(ia, g_idx);
            }
            (Some(ga_idx), Some(gb_idx)) if ga_idx != gb_idx => {
                let moved = std::mem::take(&mut groups[gb_idx].face_indices);
                groups[gb_idx].face_ids_set.clear();
                for fi in moved {
                    add_face_into_group(&mut groups[ga_idx], fi, &faces[fi]);
                    face_to_group.insert(fi, ga_idx);
                }
            }
            _ => {}
        }
    }

    // 3. Assign remaining faces sorted by highest quality score
    let seed_guard = if threshold <= 0.52 {
        0.43
    } else {
        (threshold - 0.08).max(0.49)
    };

    let mut remaining: Vec<usize> = (0..faces.len()).filter(|&i| !assigned[i]).collect();
    remaining.sort_by(|&a, &b| {
        faces[b]
            .quality_score
            .partial_cmp(&faces[a].quality_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Compact out any groups emptied by must_link merges before Step 3 so inner loop has zero empty checks
    groups.retain(|g| !g.face_indices.is_empty());

    // Contiguous slabs for cache-friendly centroid & seed dot products across 30k+ faces
    let dim = faces[0].embedding.len();
    let mut centroid_slab: Vec<f32> = Vec::with_capacity((faces.len() / 4 + 64) * dim);
    let mut seed_slab: Vec<f32> = Vec::with_capacity((faces.len() / 4 + 64) * dim);
    for g in &groups {
        centroid_slab.extend_from_slice(&g.centroid);
        seed_slab.extend_from_slice(&g.seed_vec);
    }

    for f_idx in remaining {
        let f = &faces[f_idx];
        let cand_box = match (f.bbox_cx, f.bbox_cy) {
            (Some(cx), Some(cy)) => Some((cx, cy)),
            _ => None,
        };
        let active_k = groups.len();
        let emb = &f.embedding;

        let best = if active_k >= 1024 {
            // Coarse parallel chunks over the contiguous f32 slab minimize Rayon scheduling overhead
            let chunk_clusters = 256usize;
            let num_chunks = (active_k + chunk_clusters - 1) / chunk_clusters;
            (0..num_chunks)
                .into_par_iter()
                .filter_map(|c_idx| {
                    let start_g = c_idx * chunk_clusters;
                    let end_g = (start_g + chunk_clusters).min(active_k);
                    let mut best_local: Option<(usize, f32)> = None;
                    for gi in start_g..end_g {
                        let off = gi * dim;
                        let sim = cosine_sim_slice(emb, &centroid_slab[off..off + dim]);
                        let best_sim = best_local.map(|x| x.1).unwrap_or(threshold);
                        if sim < best_sim {
                            continue;
                        }
                        if cosine_sim_slice(emb, &seed_slab[off..off + dim]) < seed_guard {
                            continue;
                        }
                        let g = &groups[gi];
                        if same_photo_conflict(&g.media_boxes, &f.media_id, cand_box, sim)
                            || group_conflicts_face(g, f_idx, &must_not_map)
                        {
                            continue;
                        }
                        best_local = Some((gi, sim));
                    }
                    best_local
                })
                .reduce_with(|a, b| if a.1 >= b.1 { a } else { b })
        } else {
            let mut best_local: Option<(usize, f32)> = None;
            for gi in 0..active_k {
                let off = gi * dim;
                let sim = cosine_sim_slice(emb, &centroid_slab[off..off + dim]);
                let best_sim = best_local.map(|x| x.1).unwrap_or(threshold);
                if sim < best_sim {
                    continue;
                }
                if cosine_sim_slice(emb, &seed_slab[off..off + dim]) < seed_guard {
                    continue;
                }
                let g = &groups[gi];
                if !same_photo_conflict(&g.media_boxes, &f.media_id, cand_box, sim)
                    && !group_conflicts_face(g, f_idx, &must_not_map)
                {
                    best_local = Some((gi, sim));
                }
            }
            best_local
        };

        if let Some((best_gi, _)) = best {
            add_face_into_group(&mut groups[best_gi], f_idx, f);
            let off = best_gi * dim;
            centroid_slab[off..off + dim].copy_from_slice(&groups[best_gi].centroid);
            assigned[f_idx] = true;
        } else {
            let new_gi = create_group(f_idx, None, &mut groups, &mut assigned);
            centroid_slab.extend_from_slice(&groups[new_gi].centroid);
            seed_slab.extend_from_slice(&groups[new_gi].seed_vec);
        }
    }

    // 4. Merge strictly compatible centroids
    let merge_thresh = if threshold <= 0.52 {
        0.60
    } else {
        (threshold + 0.08).max(0.66)
    };
    let merge_seed_guard = if threshold <= 0.52 { 0.48 } else { 0.58 };

    groups.retain(|g| !g.face_indices.is_empty());
    groups.sort_by(|a, b| b.face_indices.len().cmp(&a.face_indices.len()));

    for i in 0..groups.len() {
        if groups[i].face_indices.is_empty() {
            continue;
        }
        for j in (i + 1)..groups.len() {
            if groups[j].face_indices.is_empty() {
                continue;
            }
            let sim = cosine_sim_slice(&groups[i].centroid, &groups[j].centroid);
            if sim >= merge_thresh
                && cosine_sim_slice(&groups[i].seed_vec, &groups[j].centroid) >= merge_seed_guard
                && cosine_sim_slice(&groups[j].seed_vec, &groups[i].centroid) >= merge_seed_guard
                && !groups_conflict(&groups[i], &groups[j], &must_not_map, sim)
            {
                let moved = std::mem::take(&mut groups[j].face_indices);
                groups[j].face_ids_set.clear();
                if groups[i].named_cluster_id.is_none() {
                    groups[i].named_cluster_id = groups[j].named_cluster_id.take();
                }
                for fi in moved {
                    add_face_into_group(&mut groups[i], fi, &faces[fi]);
                }
            }
        }
    }

    groups
        .into_iter()
        .filter(|g| !g.face_indices.is_empty())
        .map(|g| FaceClusterGroup {
            face_ids: g
                .face_indices
                .into_iter()
                .map(|i| faces[i].face_id.clone())
                .collect(),
            named_cluster_id: g.named_cluster_id,
        })
        .collect()
}

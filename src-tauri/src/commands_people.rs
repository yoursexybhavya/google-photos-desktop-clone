use crate::commands_timeline::rebuild_fts_row;
use crate::db::{open_library_db, resolve_model_path, AppState};
use crate::media_server::{face_url, media_url, thumb_cache_path};
use crate::models::{
    FaceScanStatus, MergeCandidateRecord, OfflineCacheStats, PersonClusterRecord,
    PersonFaceSample, TimelineItemDescriptor,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

fn blob_to_f32_vec(blob: &[u8]) -> Vec<f32> {
    blob.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn f32_vec_to_blob(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for &x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

fn normalize_vec_in_place(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v {
            *x /= norm;
        }
    }
}

/// Quality-weighted & outlier-guarded centroid calculation so low-quality side profiles
/// or occasional false manual merges cannot drift a cluster's identity centroid toward strangers.
pub fn compute_weighted_centroid(items: &[(f64, Vec<f32>)]) -> Option<Vec<f32>> {
    let valid: Vec<&(f64, Vec<f32>)> = items.iter().filter(|(_, v)| !v.is_empty()).collect();
    let dim = valid.first()?.1.len();
    let core: Vec<&&(f64, Vec<f32>)> = valid.iter().filter(|(q, _)| *q >= 0.38).collect();
    let core_centroid = if core.len() >= 2 {
        let mut s = vec![0.0f32; dim];
        for (q, v) in &core {
            if v.len() == dim {
                let w = (*q as f32).clamp(0.25, 1.0);
                for (acc, &x) in s.iter_mut().zip(v.iter()) {
                    *acc += x * w;
                }
            }
        }
        normalize_vec_in_place(&mut s);
        Some(s)
    } else {
        None
    };

    let mut sum = vec![0.0f32; dim];
    let mut used = 0usize;
    for (q, v) in &valid {
        if v.len() != dim {
            continue;
        }
        if let Some(ref cc) = core_centroid {
            if fotosk_core::cosine_sim_normalized(cc, v) < 0.32 {
                continue;
            }
        }
        let w = (*q as f32).clamp(0.20, 1.0);
        for (acc, &x) in sum.iter_mut().zip(v.iter()) {
            *acc += x * w;
        }
        used += 1;
    }
    if used == 0 {
        for (q, v) in &valid {
            if v.len() == dim {
                let w = (*q as f32).clamp(0.20, 1.0);
                for (acc, &x) in sum.iter_mut().zip(v.iter()) {
                    *acc += x * w;
                }
            }
        }
    }
    normalize_vec_in_place(&mut sum);
    Some(sum)
}

fn get_threshold(conn: &Connection) -> f32 {
    let mode = crate::db::load_ai_settings(conn).face_sensitivity;
    match mode.as_str() {
        "strict" => 0.56,
        "inclusive" => 0.41,
        _ => 0.48,
    }
}

pub fn sync_cluster_metadata(conn: &Connection, cluster_id: &str) {
    let faces: Vec<(String, f64, Vec<u8>)> = conn
        .prepare("SELECT face_id, quality_score, embedding_blob FROM faces WHERE cluster_id = ?1 ORDER BY quality_score DESC")
        .ok()
        .and_then(|mut s| {
            s.query_map([cluster_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();

    if faces.is_empty() {
        let _ = conn.execute("DELETE FROM person_clusters WHERE cluster_id = ?1", [cluster_id]);
        return;
    }
    let cover_face_id = faces[0].0.clone();
    let weighted_vecs: Vec<(f64, Vec<f32>)> = faces
        .iter()
        .map(|(_, q, b)| (*q, blob_to_f32_vec(b)))
        .collect();
    let centroid = compute_weighted_centroid(&weighted_vecs).unwrap_or_default();
    let now = Utc::now().timestamp_millis();
    let _ = conn.execute(
        "UPDATE person_clusters SET cover_face_id = ?1, face_count = ?2, centroid_blob = ?3, updated_at = ?4 WHERE cluster_id = ?5",
        params![cover_face_id, faces.len() as i64, f32_vec_to_blob(&centroid), now, cluster_id],
    );
}

pub fn recluster_all_conn(conn: &Connection) -> (i64, i64) {
    // Recover scan timestamps for photos that already have cached detections in `faces`.
    let _ = conn.execute(
        "UPDATE media_items SET face_scanned_at = COALESCE(indexed_at, 1)
         WHERE face_scanned_at IS NULL AND EXISTS (SELECT 1 FROM faces f WHERE f.media_id = media_items.media_id)",
        [],
    );

    let mut rows: Vec<(
        String,
        String,
        Option<String>,
        String,
        f64,
        Vec<u8>,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = conn
        .prepare(
            "SELECT f.face_id, f.media_id, f.cluster_id, f.bbox_norm_json, f.quality_score, f.embedding_blob, f.is_manual_override,
                    pc.name, pc.hide_mode, pc.entity_type
             FROM faces f
             LEFT JOIN person_clusters pc ON pc.cluster_id = f.cluster_id
             ORDER BY f.quality_score DESC",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                ))
            })
            .ok()
            .map(|it| it.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();

    let threshold = get_threshold(conn);
    let mut preserved_cluster_meta: std::collections::HashMap<String, (Option<String>, String)> =
        std::collections::HashMap::new();
    let inputs: Vec<fotosk_core::FaceInput> = rows
        .drain(..)
        .filter(|(_, _, _, _, _, blob, _, _, _, etype)| {
            etype.as_deref().unwrap_or("human") == "human" && !blob.is_empty()
        })
        .map(|(face_id, media_id, cid, bbox_json, quality_score, blob, manual, name, hide_mode, _)| {
            let bbox_val: Option<Value> = serde_json::from_str(&bbox_json).ok();
            let bbox_cx = bbox_val.as_ref().and_then(|v| {
                Some((v.get("x")?.as_f64()? + v.get("w")?.as_f64()? * 0.5) as f32)
            });
            let bbox_cy = bbox_val.as_ref().and_then(|v| {
                Some((v.get("y")?.as_f64()? + v.get("h")?.as_f64()? * 0.5) as f32)
            });
            let has_named_or_hidden = name.is_some() || matches!(hide_mode.as_deref(), Some(hm) if hm != "none");
            let keep_cid = if cid.is_some() && (manual != 0 || has_named_or_hidden) {
                if let Some(ref c) = cid {
                    preserved_cluster_meta
                        .entry(c.clone())
                        .or_insert_with(|| (name.clone(), hide_mode.clone().unwrap_or_else(|| "none".to_string())));
                }
                cid
            } else {
                None
            };
            let is_preserved = keep_cid.is_some();
            let is_named = is_preserved && has_named_or_hidden;
            fotosk_core::FaceInput {
                face_id,
                media_id,
                cluster_id: keep_cid,
                quality_score: quality_score as f32,
                bbox_cx,
                bbox_cy,
                is_manual_override: is_preserved && manual != 0,
                is_preserved,
                is_named,
                embedding: blob_to_f32_vec(&blob),
            }
        })
        .collect();

    if inputs.is_empty() {
        return (0, 0);
    }

    let groups = fotosk_core::cluster_large_faces_centroid(&inputs, &[], &[], threshold);
    let now = Utc::now().timestamp_millis();

    let face_vecs: std::collections::HashMap<&str, (f64, &Vec<f32>)> = inputs
        .iter()
        .map(|f| (f.face_id.as_str(), (f.quality_score as f64, &f.embedding)))
        .collect();

    let mut assigned = 0i64;
    let _ = conn.execute_batch("BEGIN IMMEDIATE;");
    let _ = conn.execute(
        "UPDATE faces SET cluster_id = NULL
         WHERE cluster_id IS NULL
            OR cluster_id IN (SELECT cluster_id FROM person_clusters WHERE name IS NULL AND hide_mode = 'none' AND entity_type = 'human')",
        [],
    );
    let _ = conn.execute(
        "DELETE FROM person_clusters WHERE name IS NULL AND hide_mode = 'none' AND entity_type = 'human'",
        [],
    );

    if let (Ok(mut ins_cluster), Ok(mut upd_face)) = (
        conn.prepare(
            "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
             VALUES (?1, ?2, ?3, 'human', ?4, ?5, ?6, ?7)
             ON CONFLICT(cluster_id) DO UPDATE SET
               cover_face_id = COALESCE(person_clusters.cover_face_id, excluded.cover_face_id),
               centroid_blob = excluded.centroid_blob,
               face_count = excluded.face_count,
               updated_at = excluded.updated_at",
        ),
        conn.prepare("UPDATE faces SET cluster_id = ?1 WHERE face_id = ?2"),
    ) {
        for g in &groups {
            let Some(cover_face) = g.face_ids.first() else { continue };
            let cid = g
                .named_cluster_id
                .clone()
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let (cname, chide) = preserved_cluster_meta
                .get(&cid)
                .cloned()
                .unwrap_or_else(|| (None, "none".to_string()));
            let vecs: Vec<(f64, Vec<f32>)> = g
                .face_ids
                .iter()
                .filter_map(|id| face_vecs.get(id.as_str()).map(|(q, v)| (*q, (*v).clone())))
                .collect();
            let centroid = compute_weighted_centroid(&vecs).unwrap_or_default();
            let _ = ins_cluster.execute(params![
                &cid,
                cname,
                cover_face,
                chide,
                f32_vec_to_blob(&centroid),
                g.face_ids.len() as i64,
                now
            ]);
            for fid in &g.face_ids {
                assigned += upd_face.execute(params![&cid, fid]).unwrap_or(0) as i64;
            }
        }
    }

    let cids: Vec<String> = conn
        .prepare("SELECT cluster_id FROM person_clusters WHERE entity_type = 'human'")
        .ok()
        .and_then(|mut s| s.query_map([], |r| r.get(0)).ok().map(|it| it.filter_map(Result::ok).collect()))
        .unwrap_or_default();
    let count = cids.len() as i64;
    for cid in cids {
        sync_cluster_metadata(conn, &cid);
    }
    let _ = conn.execute_batch("COMMIT;");
    (count, assigned)
}

#[tauri::command]
pub async fn people_list_clusters(
    state: State<'_, AppState>,
    show_pets: Option<bool>,
    include_hidden: Option<bool>,
) -> Result<Vec<PersonClusterRecord>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        // Auto-recover orphaned clusters or missing scan timestamps from pre-fix databases once.
        if let Ok(rconn) = crate::db::open_readonly_library_db(&app_support) {
            let unclustered: i64 = rconn
                .query_row("SELECT COUNT(*) FROM faces WHERE cluster_id IS NULL", [], |r| r.get(0))
                .unwrap_or(0);
            let cluster_cnt: i64 = rconn
                .query_row("SELECT COUNT(*) FROM person_clusters WHERE face_count > 0", [], |r| r.get(0))
                .unwrap_or(0);
            let unmarked: i64 = rconn
                .query_row(
                    "SELECT COUNT(*) FROM media_items m WHERE m.face_scanned_at IS NULL AND EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.media_id)",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            drop(rconn);
            if (unclustered > 200 && cluster_cnt < 25) || unmarked > 20 {
                if let Ok(wconn) = open_library_db(&app_support) {
                    if unclustered > 200 && cluster_cnt < 25 {
                        recluster_all_conn(&wconn);
                    } else if unmarked > 20 {
                        let _ = wconn.execute(
                            "UPDATE media_items SET face_scanned_at = COALESCE(indexed_at, 1)
                             WHERE face_scanned_at IS NULL AND EXISTS (SELECT 1 FROM faces f WHERE f.media_id = media_items.media_id)",
                            [],
                        );
                    }
                }
            }
        }

        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let entity_where = if show_pets.unwrap_or(false) {
            "entity_type IN ('human', 'pet')"
        } else {
            "entity_type = 'human'"
        };
        let hide_where = if include_hidden.unwrap_or(false) {
            "1=1"
        } else {
            "hide_mode != 'blocked'"
        };
        let sql = format!(
            "SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count
             FROM person_clusters WHERE {entity_where} AND {hide_where} AND face_count > 0
             ORDER BY (name IS NOT NULL) DESC, face_count DESC, updated_at DESC"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let cfid: Option<String> = r.get(2)?;
                Ok(PersonClusterRecord {
                    cluster_id: r.get(0)?,
                    name: r.get(1)?,
                    cover_face_url: cfid.as_ref().map(|id| face_url(port, &tok, id)),
                    cover_face_id: cfid,
                    entity_type: r.get(3)?,
                    hide_mode: r.get(4)?,
                    face_count: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Ranks merge candidates using the original pre-Rust algorithm:
/// strong visual matches (`>= 0.40`) first by descending similarity (with >0.02 tieband),
/// then named groups, then largest face groups, preserving all non-blocked candidates.
pub(crate) fn sort_merge_candidates(list: &mut [MergeCandidateRecord]) {
    list.sort_by(|a, b| {
        let a_likely = a.similarity >= 0.40;
        let b_likely = b.similarity >= 0.40;
        b_likely
            .cmp(&a_likely)
            .then_with(|| {
                if a_likely && (b.similarity - a.similarity).abs() > 0.02 {
                    b.similarity
                        .partial_cmp(&a.similarity)
                        .unwrap_or(std::cmp::Ordering::Equal)
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .then_with(|| b.name.is_some().cmp(&a.name.is_some()))
            .then_with(|| b.face_count.cmp(&a.face_count))
            .then_with(|| {
                b.similarity
                    .partial_cmp(&a.similarity)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
}

#[tauri::command]
pub async fn people_get_merge_candidates(
    state: State<'_, AppState>,
    cluster_id: String,
) -> Result<Vec<MergeCandidateRecord>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let (src_entity_type, target_blob): (String, Option<Vec<u8>>) = conn
            .query_row(
                "SELECT entity_type, centroid_blob FROM person_clusters WHERE cluster_id = ?1",
                [&cluster_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|_| ("human".to_string(), None));
        let target_vec = target_blob.map(|b| blob_to_f32_vec(&b)).unwrap_or_default();

        let mut stmt = conn
            .prepare(
                "SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count, centroid_blob
                 FROM person_clusters WHERE entity_type = ?1 AND cluster_id != ?2 AND hide_mode != 'blocked' AND face_count > 0",
            )
            .map_err(|e| e.to_string())?;
        let mut list: Vec<MergeCandidateRecord> = stmt
            .query_map(params![&src_entity_type, &cluster_id], |r| {
                let cfid: Option<String> = r.get(2)?;
                let blob: Option<Vec<u8>> = r.get(6)?;
                let sim = if src_entity_type == "human" && !target_vec.is_empty() {
                    if let Some(b) = blob {
                        let v = blob_to_f32_vec(&b);
                        (fotosk_core::cosine_sim_normalized(&target_vec, &v) as f64).clamp(0.0, 1.0)
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
                Ok(MergeCandidateRecord {
                    cluster_id: r.get(0)?,
                    name: r.get(1)?,
                    cover_face_url: cfid.as_ref().map(|id| face_url(port, &tok, id)),
                    cover_face_id: cfid,
                    entity_type: r.get(3)?,
                    hide_mode: r.get(4)?,
                    face_count: r.get(5)?,
                    similarity: sim,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        sort_merge_candidates(&mut list);
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn people_recluster(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let app_support = state.app_support_dir.clone();
    let app_bg = app.clone();
    let (clusters, faces) = tokio::task::spawn_blocking(move || {
        let Ok(conn) = open_library_db(&app_support) else {
            return (0, 0);
        };
        let res = recluster_all_conn(&conn);
        let st = build_face_scan_status(&conn, false, 0, 0, None);
        let _ = app_bg.emit("people:scan-progress", &st);
        res
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({ "clustersCount": clusters, "facesAssigned": faces }))
}

#[tauri::command]
pub async fn people_get_media(state: State<'_, AppState>, cluster_id: String) -> Result<Vec<TimelineItemDescriptor>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                                 m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
                                 CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
                 FROM faces f JOIN media_items m ON m.media_id = f.media_id
                 WHERE f.cluster_id = ?1 AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
                 ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&cluster_id], |r| {
                let id: String = r.get(0)?;
                let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
                let ed: Option<i64> = r.get(10)?;
                Ok(TimelineItemDescriptor {
                    thumb_url: media_url(port, &tok, &id, "grid", false, ed),
                    id,
                    ts: r.get(1)?,
                    tz_offset_sec: r.get(2)?,
                    ar: if ar > 0.0 { ar } else { 1.0 },
                    media_type: r.get(4)?,
                    stack_id: r.get(5)?,
                    live_companion_id: r.get(6)?,
                    is_fav: r.get::<_, i64>(7)? != 0,
                    is_offline: r.get::<_, String>(8)? != "online",
                    duration_ms: r.get(9)?,
                    stack_count: r.get::<_, i64>(11)?.max(1),
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn people_get_faces(state: State<'_, AppState>, cluster_id: String) -> Result<Vec<PersonFaceSample>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT f.face_id, f.media_id, m.filename, f.quality_score
                 FROM faces f JOIN media_items m ON m.media_id = f.media_id
                 WHERE f.cluster_id = ?1 AND m.is_trashed = 0
                 ORDER BY f.quality_score DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([&cluster_id], |r| {
                let fid: String = r.get(0)?;
                Ok(PersonFaceSample {
                    face_url: face_url(port, &tok, &fid),
                    face_id: fid,
                    media_id: r.get(1)?,
                    filename: r.get(2)?,
                    quality_score: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(Result::ok).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn people_rename(
    state: State<'_, AppState>,
    cluster_id: String,
    name: String,
    confirm_merge: Option<bool>,
) -> Result<Value, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let clean = name.trim();
    if !clean.is_empty() {
        let existing: Option<(String, Option<String>, Option<String>, String, String, i64)> = conn
            .query_row(
                "SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count
                 FROM person_clusters WHERE lower(name) = lower(?1) AND cluster_id != ?2 LIMIT 1",
                params![clean, &cluster_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((tid, tname, tcover, tetype, thide, tcount)) = existing {
            if !confirm_merge.unwrap_or(false) {
                return Ok(json!({
                    "status": "merge_required",
                    "targetCluster": {
                        "clusterId": tid,
                        "name": tname,
                        "coverFaceId": tcover,
                        "coverFaceUrl": tcover.as_ref().map(|id| face_url(port, tok, id)),
                        "entityType": tetype,
                        "hideMode": thide,
                        "faceCount": tcount
                    }
                }));
            }
            let _ = conn.execute("UPDATE faces SET cluster_id = ?1, is_manual_override = 1 WHERE cluster_id = ?2", params![&tid, &cluster_id]);
            let _ = conn.execute("DELETE FROM person_clusters WHERE cluster_id = ?1", [&cluster_id]);
            sync_cluster_metadata(&conn, &tid);
            return Ok(json!({ "status": "merged", "clusterId": tid }));
        }
    }

    let val: Option<String> = if clean.is_empty() { None } else { Some(clean.to_string()) };
    conn.execute(
        "UPDATE person_clusters SET name = ?1, updated_at = ?2 WHERE cluster_id = ?3",
        params![val, Utc::now().timestamp_millis(), &cluster_id],
    )
    .map_err(|e| e.to_string())?;

    let mids: Vec<String> = conn
        .prepare("SELECT DISTINCT media_id FROM faces WHERE cluster_id = ?1")
        .ok()
        .and_then(|mut s| s.query_map([&cluster_id], |r| r.get(0)).ok().map(|it| it.filter_map(Result::ok).collect()))
        .unwrap_or_default();
    for mid in mids {
        rebuild_fts_row(&conn, &mid);
    }

    Ok(json!({ "status": "renamed", "clusterId": cluster_id }))
}

#[tauri::command]
pub fn people_merge(state: State<'_, AppState>, source_id: String, target_id: String) -> Result<(), String> {
    if source_id == target_id {
        return Ok(());
    }
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute("UPDATE faces SET cluster_id = ?1, is_manual_override = 1 WHERE cluster_id = ?2", params![&target_id, &source_id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM person_clusters WHERE cluster_id = ?1", [&source_id])
        .map_err(|e| e.to_string())?;
    sync_cluster_metadata(&conn, &target_id);
    Ok(())
}

#[tauri::command]
pub fn people_merge_batch(
    state: State<'_, AppState>,
    source_ids: Vec<String>,
    target_id: String,
) -> Result<(), String> {
    for src in source_ids {
        if src != target_id {
            people_merge(state.clone(), src, target_id.clone())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn people_split_faces(
    state: State<'_, AppState>,
    cluster_id: String,
    face_ids: Vec<String>,
) -> Result<Option<String>, String> {
    if face_ids.is_empty() {
        return Ok(None);
    }
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let new_cid = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
         VALUES (?1, NULL, ?2, 'human', 'none', X'', ?3, ?4)",
        params![&new_cid, &face_ids[0], face_ids.len() as i64, now],
    )
    .map_err(|e| e.to_string())?;
    for fid in face_ids {
        let _ = conn.execute(
            "UPDATE faces SET cluster_id = ?1, is_manual_override = 1 WHERE face_id = ?2 AND cluster_id = ?3",
            params![&new_cid, fid, &cluster_id],
        );
    }
    sync_cluster_metadata(&conn, &new_cid);
    sync_cluster_metadata(&conn, &cluster_id);
    Ok(Some(new_cid))
}

#[tauri::command]
pub fn people_set_hide_mode(
    state: State<'_, AppState>,
    cluster_id: String,
    hide_mode: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE person_clusters SET hide_mode = ?1, updated_at = ?2 WHERE cluster_id = ?3",
        params![hide_mode, Utc::now().timestamp_millis(), &cluster_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn build_face_scan_status(conn: &Connection, running: bool, processed_in_run: i64, faces_in_run: i64, last_error: Option<String>) -> FaceScanStatus {
    let total_online: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw') AND v.is_online = 1",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let scanned_online: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw') AND v.is_online = 1 AND m.face_scanned_at IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let unscanned_offline: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw') AND v.is_online = 0 AND m.face_scanned_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let faces_total: i64 = conn.query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0)).unwrap_or(0);
    let clusters_total: i64 = conn.query_row("SELECT COUNT(*) FROM person_clusters WHERE face_count > 0", [], |r| r.get(0)).unwrap_or(0);
    FaceScanStatus {
        running,
        total_online_eligible: total_online,
        scanned_online,
        remaining_online: (total_online - scanned_online).max(0),
        unscanned_offline,
        faces_total,
        clusters_total,
        processed_in_run,
        faces_in_run,
        last_error,
    }
}

#[tauri::command]
pub async fn people_get_scan_status(state: State<'_, AppState>) -> Result<FaceScanStatus, String> {
    let app_support = state.app_support_dir.clone();
    let cur = state.face_scan_status.lock().map_err(|e| e.to_string())?.clone();
    tokio::task::spawn_blocking(move || {
        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        Ok(build_face_scan_status(&conn, cur.running, cur.processed_in_run, cur.faces_in_run, cur.last_error))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn people_stop_scan(state: State<'_, AppState>) -> Result<FaceScanStatus, String> {
    state.face_scan_cancel.store(true, Ordering::Relaxed);
    people_get_scan_status(state).await
}

#[tauri::command]
pub async fn people_reset_scan(state: State<'_, AppState>) -> Result<FaceScanStatus, String> {
    state.face_scan_cancel.store(true, Ordering::Relaxed);
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        conn.execute("UPDATE media_items SET face_scanned_at = NULL", []).map_err(|e| e.to_string())?;
        Ok(build_face_scan_status(&conn, false, 0, 0, None))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn run_face_scan_sync(
    app_clone: &AppHandle,
    app_support: &std::path::Path,
    res_dir: Option<&std::path::Path>,
    helper: &crate::helper::HelperClient,
    pets: bool,
    cancel: &std::sync::atomic::AtomicBool,
) -> Option<FaceScanStatus> {
    let Ok(conn) = open_library_db(app_support) else { return None };
    let model_path = resolve_model_path(app_support, res_dir, "w600k_r50");
    let faces_dir = app_support.join("cache/faces");
    std::fs::create_dir_all(&faces_dir).ok();

    let pending: Vec<(String, String, String, String)> = conn
        .prepare(
            "SELECT m.media_id, m.relative_path, v.last_mount_path, m.sniffed_mime
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.media_type IN ('photo', 'raw')
               AND v.is_online = 1 AND m.face_scanned_at IS NULL AND v.last_mount_path IS NOT NULL
             ORDER BY m.capture_ts_utc DESC NULLS LAST",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();

    let total_pending = pending.len() as i64;
    crate::commands_drives::notify_smart_scan_subprogress(app_clone, "faces", 3, "Detecting People & Pets", 0, total_pending);

    let mut proc_cnt = 0i64;
    let mut faces_cnt = 0i64;
    let mut last_err: Option<String> = None;
    for (mid, rel, mp, mime) in pending {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let src = if mp == "/" { PathBuf::from(format!("/{rel}")) } else { PathBuf::from(&mp).join(&rel) };
        let now = Utc::now().timestamp_millis();
        let mut should_mark_scanned = false;
        if src.exists() {
            match helper.block_on_call(
                "detect_faces",
                json!({
                    "sourcePath": src.to_string_lossy(),
                    "modelPath": model_path.to_string_lossy(),
                    "facesCacheDir": faces_dir.to_string_lossy(),
                    "includePets": pets,
                    "sniffedMime": mime
                }),
            ) {
                Ok(resp) => {
                    if let Some(err) = resp.get("error").and_then(|v| v.as_str()) {
                        last_err = Some(err.to_string());
                    } else {
                        should_mark_scanned = true;
                        if let Some(arr) = resp.get("faces").and_then(|v| v.as_array()) {
                            for f in arr {
                                let Some(fid) = f.get("faceId").and_then(|v| v.as_str()) else { continue };
                                let q = f.get("qualityScore").and_then(|v| v.as_f64()).unwrap_or(0.5);
                                let bbox = f.get("bboxNorm").cloned().unwrap_or_else(|| json!({"x":0,"y":0,"w":0,"h":0}));
                                let bbox_json = serde_json::to_string(&bbox).unwrap_or_else(|_| "{}".to_string());
                                let emb: Vec<f32> = f
                                    .get("embedding")
                                    .and_then(|v| v.as_array())
                                    .map(|a| a.iter().filter_map(|x| x.as_f64().map(|n| n as f32)).collect())
                                    .unwrap_or_default();
                                if !emb.is_empty() {
                                    let _ = conn.execute(
                                        "INSERT OR REPLACE INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, is_manual_override, created_at)
                                         VALUES (?1, ?2, NULL, ?3, ?4, ?5, 0, ?6)",
                                        params![fid, &mid, bbox_json, q, f32_vec_to_blob(&emb), now],
                                    );
                                    faces_cnt += 1;
                                }
                            }
                        }
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }
        if should_mark_scanned {
            let _ = conn.execute("UPDATE media_items SET face_scanned_at = ?1 WHERE media_id = ?2", params![now, &mid]);
        }
        proc_cnt += 1;
        if proc_cnt == 1 || proc_cnt % 5 == 0 {
            if proc_cnt % 40 == 0 {
                recluster_all_conn(&conn);
            }
            let st = build_face_scan_status(&conn, true, proc_cnt, faces_cnt, last_err.clone());
            if let Some(app_s) = app_clone.try_state::<AppState>() {
                if let Ok(mut g) = app_s.face_scan_status.lock() {
                    *g = st.clone();
                }
            }
            let _ = app_clone.emit("people:scan-progress", &st);
            crate::commands_drives::notify_smart_scan_subprogress(app_clone, "faces", 3, "Detecting People & Pets", proc_cnt, total_pending);
        }
    }
    recluster_all_conn(&conn);
    let final_st = build_face_scan_status(&conn, false, proc_cnt, faces_cnt, last_err);
    if let Some(app_s) = app_clone.try_state::<AppState>() {
        if let Ok(mut g) = app_s.face_scan_status.lock() {
            *g = final_st.clone();
        }
    }
    let _ = app_clone.emit("people:scan-progress", &final_st);
    Some(final_st)
}

#[tauri::command]
pub async fn people_start_scan(
    app: AppHandle,
    state: State<'_, AppState>,
    include_pets: Option<bool>,
) -> Result<FaceScanStatus, String> {
    state.face_scan_cancel.store(false, Ordering::Relaxed);
    let already_running = state.face_scan_status.lock().map_err(|e| e.to_string())?.running;
    if already_running {
        return people_get_scan_status(state).await;
    }

    if let Ok(mut g) = state.face_scan_status.lock() {
        g.running = true;
        g.last_error = None;
    }
    let app_support = state.app_support_dir.clone();
    let res_dir = state.resources_dir.clone();
    let helper = state.helper.clone();
    let cancel = state.face_scan_cancel.clone();
    let pets = include_pets.unwrap_or(false);
    let app_clone = app.clone();

    std::thread::spawn(move || {
        let _ = run_face_scan_sync(&app_clone, &app_support, res_dir.as_deref(), &helper, pets, &cancel);
    });

    people_get_scan_status(state).await
}

#[tauri::command]
pub async fn people_scan_unprocessed(
    app: AppHandle,
    state: State<'_, AppState>,
    include_pets: Option<bool>,
) -> Result<Value, String> {
    let st = people_start_scan(app, state, include_pets).await?;
    Ok(json!({
        "processed": st.processed_in_run,
        "facesDetected": st.faces_in_run,
        "clustersCount": st.clusters_total
    }))
}

#[tauri::command]
pub async fn drives_get_cache_stats(state: State<'_, AppState>, root_id: Option<String>) -> Result<OfflineCacheStats, String> {
    let app_support = state.app_support_dir.clone();
    let warming = state.cache_warm_running.load(Ordering::Relaxed);
    let cur = state.offline_cache_stats.lock().map_err(|e| e.to_string())?.clone();
    tokio::task::spawn_blocking(move || {
        let conn = crate::db::open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let where_root = if root_id.is_some() { " AND m.root_id = ?1" } else { "" };
        let sql = format!(
            "SELECT m.media_id, (SELECT 1 FROM ai_annotations a WHERE a.media_id = m.media_id LIMIT 1) AS has_ai
             FROM media_items m WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'{where_root}"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows: Vec<(String, bool)> = if let Some(ref rid) = root_id {
            stmt.query_map([rid], |r| Ok((r.get(0)?, r.get::<_, Option<i64>>(1)?.is_some())))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        } else {
            stmt.query_map([], |r| Ok((r.get(0)?, r.get::<_, Option<i64>>(1)?.is_some())))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        };

        let paths: Vec<String> = rows
            .iter()
            .map(|(id, _)| thumb_cache_path(&app_support, id, "grid").to_string_lossy().into_owned())
            .collect();
        let exists = fotosk_core::filter_existing_files_batch(&paths);
        let cached_grid = exists.iter().filter(|&&b| b).count() as i64;
        let ai_annotated = rows.iter().filter(|(_, a)| *a).count() as i64;
        let faces_cached: i64 = conn.query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0)).unwrap_or(0);

        Ok(OfflineCacheStats {
            total_eligible: rows.len() as i64,
            cached_grid,
            faces_cached,
            ai_annotated,
            warming,
            warm_processed: cur.warm_processed,
            warm_total: cur.warm_total,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn drives_stop_offline_cache(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.cache_warm_cancel.store(true, Ordering::Relaxed);
    state.cache_warm_running.store(false, Ordering::Relaxed);
    if let Ok(mut cur) = state.offline_cache_stats.lock() {
        cur.warming = false;
        let _ = app.emit("drives:cache-progress", cur.clone());
    }
    Ok(())
}

#[tauri::command]
pub async fn drives_warm_offline_cache(
    app: AppHandle,
    state: State<'_, AppState>,
    root_id: Option<String>,
) -> Result<OfflineCacheStats, String> {
    state.cache_warm_cancel.store(false, Ordering::Relaxed);
    if state.cache_warm_running.swap(true, Ordering::Relaxed) {
        return drives_get_cache_stats(state, root_id).await;
    }
    let app_support = state.app_support_dir.clone();
    let helper = state.helper.clone();
    let running = state.cache_warm_running.clone();
    let cancel = state.cache_warm_cancel.clone();
    let app_bg = app.clone();

    let root_id_bg = root_id.clone();
    std::thread::spawn(move || {
        if let Ok(conn) = open_library_db(&app_support) {
            let where_root = if root_id_bg.is_some() { " AND m.root_id = ?1" } else { "" };
            let sql = format!(
                "SELECT m.media_id, m.relative_path, m.media_type, m.exif_orientation, m.sniffed_mime, v.last_mount_path
                 FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
                 WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND v.is_online = 1 AND v.last_mount_path IS NOT NULL{where_root}"
            );
            let items: Vec<(String, String, String, i64, String, String)> = conn
                .prepare(&sql)
                .ok()
                .and_then(|mut s| {
                    let map_r = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?));
                    if let Some(ref rid) = root_id_bg {
                        s.query_map([rid], map_r).ok().map(|it| it.filter_map(Result::ok).collect())
                    } else {
                        s.query_map([], map_r).ok().map(|it| it.filter_map(Result::ok).collect())
                    }
                })
                .unwrap_or_default();

            let total = items.len() as i64;
            let mut proc_n = 0i64;
            for (mid, rel, mtype, orient, mime, mp) in items {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let dst = thumb_cache_path(&app_support, &mid, "grid");
                if !dst.exists() {
                    let src = if mp == "/" { PathBuf::from(format!("/{rel}")) } else { PathBuf::from(&mp).join(&rel) };
                    if src.exists() {
                        if let Some(p) = dst.parent() {
                            std::fs::create_dir_all(p).ok();
                        }
                        let src_s = src.to_string_lossy().to_string();
                        let dst_s = dst.to_string_lossy().to_string();
                        let fast_done = mtype != "video"
                            && fotosk_core::supports_fast_rust_thumb(&src_s, Some(&mime))
                            && match fotosk_core::generate_fast_thumbnail(&src_s, &dst_s, 384, 78, orient.max(1) as u32) {
                                Ok(r) => {
                                    if r.phash64 != 0 {
                                        let _ = conn.execute(
                                            "UPDATE media_items SET phash_64 = ?1 WHERE media_id = ?2 AND phash_64 IS NULL",
                                            params![r.phash64, &mid],
                                        );
                                    }
                                    true
                                }
                                Err(_) => false,
                            };
                        if !fast_done {
                            let _ = helper.block_on_call(
                                "thumb",
                                json!({
                                    "sourcePath": src_s,
                                    "outputPath": dst_s,
                                    "maxEdgePx": 384,
                                    "quality": 0.78,
                                    "mediaType": mtype,
                                    "orientation": orient,
                                    "sniffedMime": mime
                                }),
                            );
                        }
                    }
                }
                proc_n += 1;
                if proc_n == 1 || proc_n % 5 == 0 || proc_n == total {
                    let st = OfflineCacheStats {
                        total_eligible: total,
                        cached_grid: proc_n,
                        faces_cached: 0,
                        ai_annotated: 0,
                        warming: !cancel.load(Ordering::Relaxed) && proc_n < total,
                        warm_processed: proc_n,
                        warm_total: total,
                    };
                    if let Some(app_s) = app_bg.try_state::<AppState>() {
                        if let Ok(mut cur) = app_s.offline_cache_stats.lock() {
                            *cur = st.clone();
                        }
                    }
                    let _ = app_bg.emit("drives:cache-progress", &st);
                }
            }
        }
        running.store(false, Ordering::Relaxed);
            if let Some(app_s) = app_bg.try_state::<AppState>() {
                if let Ok(mut cur) = app_s.offline_cache_stats.lock() {
                    cur.warming = false;
                    let _ = app_bg.emit("drives:cache-progress", cur.clone());
                }
            }
        });

    drives_get_cache_stats(state, root_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighted_centroid_ignores_low_similarity_outlier() {
        let mut person = vec![0.0f32; 8];
        person[0] = 1.0;
        let mut outlier = vec![0.0f32; 8];
        outlier[1] = 1.0; // orthogonal wrong person (sim = 0.0)
        let cent = compute_weighted_centroid(&[
            (0.85, person.clone()),
            (0.75, person.clone()),
            (0.90, person.clone()),
            (0.25, outlier),
        ])
        .expect("centroid");
        assert!(cent[0] > 0.99, "core face similarity preserved cleanly: {cent:?}");
        assert!(cent[1].abs() < 1e-4, "wrong-person outlier excluded from centroid: {cent:?}");
    }

    #[test]
    fn sort_merge_candidates_preserves_all_and_ranks_likely_named_size() {
        let mk = |id: &str, name: Option<&str>, count: i64, sim: f64| MergeCandidateRecord {
            cluster_id: id.to_string(),
            name: name.map(str::to_string),
            cover_face_id: None,
            cover_face_url: None,
            entity_type: "human".to_string(),
            hide_mode: "none".to_string(),
            face_count: count,
            similarity: sim,
        };
        let mut list = vec![
            mk("zero_sim", None, 2, 0.0),
            mk("small_unnamed", None, 5, 0.25),
            mk("big_named", Some("GunGun"), 500, 0.12),
            mk("likely_hi", None, 8, 0.72),
            mk("likely_mid", None, 40, 0.44),
        ];
        sort_merge_candidates(&mut list);
        let ids: Vec<&str> = list.iter().map(|c| c.cluster_id.as_str()).collect();
        assert_eq!(ids, vec!["likely_hi", "likely_mid", "big_named", "small_unnamed", "zero_sim"]);
    }
}

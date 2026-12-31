use crate::db::{open_library_db, open_readonly_library_db, AppState};
use crate::media_server::{media_url, pick_cached_cover_id, thumb_cache_path};
use crate::models::{
    AlbumRecord, AlbumsOverview, CopyImageResult, DownloadItemResult, ExifDetails,
    ExtractLocationResult, ExtractedLocationCandidate, FolderAlbumRecord, MediaDetail,
    RevealInFinderResult, SetMediaLocationInput, SmartCollectionCounts, StackMemberDetail,
    TimelineBucket, TimelineItemDescriptor, TimelineLevelSummary, UpdateMediaMetadataInput,
};
use base64::Engine as _;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;
use std::path::PathBuf;
use tauri::State;

const MIN_VALID_TS_MS: i64 = -62_135_596_800_000;
const MAX_VALID_TS_MS: i64 = 253_402_214_400_000;
const MONTH_NAMES: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn format_month_label(ym: Option<&str>) -> String {
    let Some(ym) = ym else {
        return "Undated".to_string();
    };
    if ym == "undated" {
        return "Undated".to_string();
    }
    let parts: Vec<&str> = ym.split('-').collect();
    if parts.len() != 2 {
        return ym.to_string();
    }
    let m_idx: usize = parts[1].parse::<usize>().unwrap_or(1).saturating_sub(1);
    let m_name = MONTH_NAMES.get(m_idx).copied().unwrap_or(parts[1]);
    format!("{m_name} {}", parts[0])
}

fn local_offset_sec() -> i64 {
    chrono::Local::now().offset().local_minus_utc() as i64
}

pub fn build_filter_where(filter: &str) -> &'static str {
    match filter {
        "favorites" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_favorite = 1",
        "photos" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type IN ('photo', 'raw', 'gif')",
        "archive" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 1 AND m.is_hidden_companion = 0",
        "trash" => "m.presence_state != 'missing' AND m.is_trashed = 1 AND m.is_hidden_companion = 0",
        "videos" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'video'",
        "portrait" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'photo' AND (LOWER(COALESCE(m.exif_json,'')) LIKE '%portrait%' OR EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.media_id))",
        "raw" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'raw'",
        "screenshots" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.is_screenshot = 1 OR EXISTS (SELECT 1 FROM ai_annotations a WHERE a.media_id = m.media_id AND a.doc_type = 'screenshot'))",
        "documents" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_document = 1 AND m.media_type != 'video'",
        "captured_by_me" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.camera_make IS NOT NULL AND m.camera_make != ''",
        "recently_added" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0",
        "recently_viewed" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_viewed_at IS NOT NULL",
        "recently_edited" => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_edited_at IS NOT NULL",
        _ => "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0",
    }
}

pub fn build_timeline_where_sql(view_filter: &str, sub_filter: Option<&str>) -> String {
    let base = build_filter_where(view_filter);
    match sub_filter.unwrap_or("all") {
        "photos" => format!("{base} AND m.media_type IN ('photo', 'raw', 'gif')"),
        "videos" => format!("{base} AND m.media_type = 'video'"),
        "favorites" => format!("{base} AND m.is_favorite = 1"),
        "edited" => format!("{base} AND m.last_edited_at IS NOT NULL"),
        _ => base.to_string(),
    }
}

pub fn build_date_filter_sql(
    ts_col: &str,
    tz_expr: &str,
    year_filter: Option<&str>,
    month_filter: Option<&str>,
) -> String {
    let mut clauses = Vec::new();
    let ym_expr = format!("strftime('%Y-%m', ({ts_col} + {tz_expr} * 1000) / 1000.0, 'unixepoch')");
    if let Some(y) = year_filter.map(str::trim).filter(|s| s.len() == 4 && s.chars().all(|c| c.is_ascii_digit())) {
        clauses.push(format!("{ts_col} IS NOT NULL AND substr({ym_expr}, 1, 4) = '{y}'"));
    }
    if let Some(m) = month_filter.map(str::trim).filter(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_digit())) {
        if (1..=12).contains(&m.parse::<u8>().unwrap_or(0)) {
            clauses.push(format!("{ts_col} IS NOT NULL AND substr({ym_expr}, 6, 2) = '{m}'"));
        }
    }
    if clauses.is_empty() {
        String::new()
    } else {
        format!(" AND {}", clauses.join(" AND "))
    }
}

pub fn build_timeline_where_with_date_sql(
    view_filter: &str,
    sub_filter: Option<&str>,
    year_filter: Option<&str>,
    month_filter: Option<&str>,
) -> String {
    let base = build_timeline_where_sql(view_filter, sub_filter);
    let rec_col = get_recency_ts_col(view_filter);
    let ts_col = rec_col.unwrap_or("m.capture_ts_utc");
    let tz_expr = if rec_col.is_some() {
        local_offset_sec().to_string()
    } else {
        "(CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END)".to_string()
    };
    let date_sql = build_date_filter_sql(ts_col, &tz_expr, year_filter, month_filter);
    format!("{base}{date_sql}")
}

pub fn build_timeline_order_sql(sort_mode: Option<&str>, ts_col: &str) -> String {
    match sort_mode.unwrap_or("newest") {
        "oldest" => format!("{ts_col} ASC, m.media_id ASC"),
        "filename" => "LOWER(m.filename) ASC, m.media_id ASC".to_string(),
        _ => format!("{ts_col} DESC, m.media_id DESC"),
    }
}

fn get_recency_ts_col(filter: &str) -> Option<&'static str> {
    match filter {
        "recently_added" => Some("m.indexed_at"),
        "recently_viewed" => Some("m.last_viewed_at"),
        "recently_edited" => Some("m.last_edited_at"),
        _ => None,
    }
}

pub fn rebuild_fts_row(conn: &Connection, media_id: &str) {
    let row = conn
        .query_row(
            "SELECT m.rowid, m.media_id, m.filename, COALESCE(m.place_city,''), COALESCE(m.place_region,''),
                    COALESCE(m.place_country,''), COALESCE(m.camera_make,''), COALESCE(m.camera_model,''),
                    COALESCE(m.custom_title,''), COALESCE(m.custom_caption,''), COALESCE(m.custom_keywords_json,'')
             FROM media_items m WHERE m.media_id = ?1",
            [media_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                ))
            },
        )
        .ok();
    let Some((rid, mid, fname, city, region, country, make, model, title, caption, kw_json)) = row else {
        return;
    };
    let ai = conn
        .query_row(
            "SELECT COALESCE(ocr_text,''), COALESCE(labels_json,''), COALESCE(caption,'') FROM ai_annotations WHERE media_id = ?1",
            [&mid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        )
        .unwrap_or_default();

    let mut stmt_names = conn
        .prepare(
            "SELECT DISTINCT pc.name FROM faces f JOIN person_clusters pc ON pc.cluster_id = f.cluster_id
             WHERE f.media_id = ?1 AND pc.name IS NOT NULL AND pc.hide_mode != 'blocked'",
        )
        .ok();
    let names: Vec<String> = stmt_names
        .as_mut()
        .and_then(|s| s.query_map([&mid], |r| r.get::<_, String>(0)).ok())
        .map(|it| it.filter_map(Result::ok).collect())
        .unwrap_or_default();

    let labels: String = serde_json::from_str::<Vec<String>>(&ai.1)
        .map(|v| v.join(" "))
        .unwrap_or(ai.1);
    let kw: String = serde_json::from_str::<Vec<String>>(&kw_json)
        .map(|v| v.join(" "))
        .unwrap_or(kw_json);
    let location_text = format!("{city} {region} {country}").trim().to_string();
    let camera_text = format!("{make} {model}").trim().to_string();
    let caption_text = format!("{title} {caption} {kw} {}", ai.2).trim().to_string();
    let person_text = names.join(" ");

    let _ = conn.execute("DELETE FROM media_fts WHERE media_id = ?1", [&mid]);
    let _ = conn.execute(
        "INSERT INTO media_fts(rowid, media_id, filename, ocr_text, labels_text, caption_text, person_names, location_text, camera_text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![rid, mid, fname, ai.0, labels, caption_text, person_text, location_text, camera_text],
    );
}

#[tauri::command]
pub async fn timeline_get_available_years(
    state: State<'_, AppState>,
    view_filter: Option<String>,
    sub_filter: Option<String>,
) -> Result<Vec<String>, String> {
    if view_filter.as_deref() == Some("archive") && !state.is_hidden_unlocked() {
        return Ok(Vec::new());
    }
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let filter = view_filter.as_deref().unwrap_or("library");
        let where_sql = build_timeline_where_sql(filter, sub_filter.as_deref());
        let rec_col = get_recency_ts_col(filter);
        let ts_col = rec_col.unwrap_or("m.capture_ts_utc");
        let tz_expr = if rec_col.is_some() {
            local_offset_sec().to_string()
        } else {
            "(CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END)".to_string()
        };
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT DISTINCT strftime('%Y', ({ts_col} + {tz_expr} * 1000) / 1000.0, 'unixepoch') AS yr
             FROM media_items m
             WHERE {where_sql} AND {ts_col} IS NOT NULL AND {ts_col} BETWEEN ?1 AND ?2
             ORDER BY yr DESC"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| r.get::<_, Option<String>>(0))
            .map_err(|e| e.to_string())?;
        let years: Vec<String> = rows
            .flatten()
            .flatten()
            .filter(|y| y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()))
            .collect();
        Ok(years)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn timeline_get_buckets(
    state: State<'_, AppState>,
    view_filter: Option<String>,
    sub_filter: Option<String>,
    sort_mode: Option<String>,
    year_filter: Option<String>,
    month_filter: Option<String>,
) -> Result<Vec<TimelineBucket>, String> {
    if view_filter.as_deref() == Some("archive") && !state.is_hidden_unlocked() {
        return Ok(Vec::new());
    }
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let filter = view_filter.as_deref().unwrap_or("library");
        let where_sql = build_timeline_where_with_date_sql(
            filter,
            sub_filter.as_deref(),
            year_filter.as_deref(),
            month_filter.as_deref(),
        );
        let sort_str = sort_mode.as_deref().unwrap_or("newest");
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut buckets = Vec::new();
        let mut offset = 0i64;

        if sort_str == "filename" {
            let cnt: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM media_items m WHERE {where_sql}"), [], |r| r.get(0))
                .unwrap_or(0);
            if cnt > 0 {
                buckets.push(TimelineBucket {
                    bucket_key: "all-sorted".to_string(),
                    label: "Sorted A–Z".to_string(),
                    count: cnt,
                    start_offset: 0,
                });
            }
            return Ok(buckets);
        }

        let ym_dir = if sort_str == "oldest" { "ASC" } else { "DESC" };

        if let Some(rec_col) = get_recency_ts_col(filter) {
            let tz_sec = local_offset_sec();
            let sql = format!(
                "SELECT strftime('%Y-%m', ({rec_col} + ?1 * 1000) / 1000.0, 'unixepoch') AS ym, COUNT(*) AS cnt
                 FROM media_items m
                 WHERE {where_sql} AND {rec_col} IS NOT NULL AND {rec_col} BETWEEN ?2 AND ?3
                 GROUP BY ym ORDER BY ym {ym_dir}"
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![tz_sec, MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| {
                    Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                buckets.push(TimelineBucket {
                    bucket_key: r.0.clone().unwrap_or_else(|| "unknown-date".to_string()),
                    label: format_month_label(r.0.as_deref()),
                    count: r.1,
                    start_offset: offset,
                });
                offset += r.1;
            }
            let oor_sql = format!(
                "SELECT (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {rec_col} < ?1) +
                        (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {rec_col} > ?2)"
            );
            let oor: i64 = conn
                .query_row(&oor_sql, params![MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| r.get(0))
                .unwrap_or(0);
            if oor > 0 {
                buckets.push(TimelineBucket {
                    bucket_key: "unknown-date".to_string(),
                    label: "Undated".to_string(),
                    count: oor,
                    start_offset: offset,
                });
                offset += oor;
            }
            let undated_sql = format!("SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {rec_col} IS NULL");
            let undated: i64 = conn.query_row(&undated_sql, [], |r| r.get(0)).unwrap_or(0);
            if undated > 0 {
                buckets.push(TimelineBucket {
                    bucket_key: "undated".to_string(),
                    label: "Undated".to_string(),
                    count: undated,
                    start_offset: offset,
                });
            }
            return Ok(buckets);
        }

        let sql = format!(
            "SELECT strftime('%Y-%m', (m.capture_ts_utc + (CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END) * 1000) / 1000.0, 'unixepoch') AS ym,
                    COUNT(*) AS cnt
             FROM media_items m
             WHERE {where_sql} AND m.capture_ts_utc BETWEEN ?1 AND ?2
             GROUP BY ym ORDER BY ym {ym_dir}"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| {
                Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for r in rows.flatten() {
            buckets.push(TimelineBucket {
                bucket_key: r.0.clone().unwrap_or_else(|| "unknown-date".to_string()),
                label: format_month_label(r.0.as_deref()),
                count: r.1,
                start_offset: offset,
            });
            offset += r.1;
        }
        let oor_sql = format!(
            "SELECT (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND m.capture_ts_utc < ?1) +
                    (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND m.capture_ts_utc > ?2)"
        );
        let oor: i64 = conn
            .query_row(&oor_sql, params![MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| r.get(0))
            .unwrap_or(0);
        if oor > 0 {
            buckets.push(TimelineBucket {
                bucket_key: "unknown-date".to_string(),
                label: "Undated".to_string(),
                count: oor,
                start_offset: offset,
            });
            offset += oor;
        }
        let undated_sql = format!("SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND m.capture_ts_utc IS NULL");
        let undated: i64 = conn.query_row(&undated_sql, [], |r| r.get(0)).unwrap_or(0);
        if undated > 0 {
            buckets.push(TimelineBucket {
                bucket_key: "undated".to_string(),
                label: "Undated".to_string(),
                count: undated,
                start_offset: offset,
            });
        }
        Ok(buckets)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn timeline_get_level_summaries(
    state: State<'_, AppState>,
    level: String,
    view_filter: Option<String>,
    sub_filter: Option<String>,
    year_filter: Option<String>,
    month_filter: Option<String>,
) -> Result<Vec<TimelineLevelSummary>, String> {
    if view_filter.as_deref() == Some("archive") && !state.is_hidden_unlocked() {
        return Ok(Vec::new());
    }
    let app_support = state.app_support_dir.clone();
    let tok = state.media_token.clone();
    let port = state.media_port;
    tokio::task::spawn_blocking(move || {
        let filter = view_filter.as_deref().unwrap_or("library");
        let where_sql = build_timeline_where_with_date_sql(
            filter,
            sub_filter.as_deref(),
            year_filter.as_deref(),
            month_filter.as_deref(),
        );
        let rec_col = get_recency_ts_col(filter);
        let ts_col = rec_col.unwrap_or("m.capture_ts_utc");
        let tz_expr = if rec_col.is_some() {
            local_offset_sec().to_string()
        } else {
            "(CASE WHEN m.tz_offset_sec BETWEEN -50400 AND 50400 THEN m.tz_offset_sec ELSE 0 END)".to_string()
        };
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;

        let sql = format!(
            "WITH dated AS (
               SELECT m.media_id, {ts_col} AS sort_ts, m.media_type, m.is_favorite, m.presence_state,
                      strftime('%Y-%m', ({ts_col} + {tz_expr} * 1000) / 1000.0, 'unixepoch') AS ym
               FROM media_items m
               WHERE {where_sql} AND {ts_col} IS NOT NULL AND {ts_col} BETWEEN ?1 AND ?2
             ),
             ranked AS (
               SELECT ym, media_id,
                      COUNT(*) OVER (PARTITION BY ym) AS cnt,
                      ROW_NUMBER() OVER (
                        PARTITION BY ym
                        ORDER BY (presence_state = 'online') DESC, (media_type = 'photo') DESC, is_favorite DESC, sort_ts DESC, media_id DESC
                      ) AS rn
               FROM dated
             )
             SELECT ym, cnt, media_id FROM ranked WHERE rn <= 8 ORDER BY ym DESC, rn ASC"
        );

        let mut grouped: BTreeMap<String, (i64, Vec<String>)> = BTreeMap::new();
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![MIN_VALID_TS_MS, MAX_VALID_TS_MS], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows.flatten() {
            let key = r.0.unwrap_or_else(|| "unknown-date".to_string());
            let entry = grouped.entry(key).or_insert_with(|| (r.1, Vec::new()));
            if let Some(id) = r.2 {
                entry.1.push(id);
            }
        }

        let mut months: Vec<(String, String, i64, i64, Option<String>)> = Vec::new();
        let mut offset = 0i64;
        for (key, (cnt, candidates)) in grouped.into_iter().rev() {
            let cover = pick_cached_cover_id(&app_support, &candidates);
            months.push((
                key.clone(),
                format_month_label(if key == "unknown-date" { None } else { Some(&key) }),
                cnt,
                offset,
                cover,
            ));
            offset += cnt;
        }

        let undated_sql = format!(
            "SELECT COUNT(*), (SELECT m2.media_id FROM media_items m2 WHERE {} AND {} IS NULL LIMIT 1)
             FROM media_items m WHERE {where_sql} AND {ts_col} IS NULL",
            where_sql.replace("m.", "m2."),
            ts_col.replace("m.", "m2.")
        );
        if let Ok((ucnt, ucov)) = conn.query_row(&undated_sql, [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))) {
            if ucnt > 0 {
                months.push(("undated".to_string(), "Undated".to_string(), ucnt, offset, ucov));
            }
        }

        if level == "months" {
            return Ok(months
                .into_iter()
                .map(|(k, lbl, count, start_offset, cov)| TimelineLevelSummary {
                    first_month_key: k.clone(),
                    key: k,
                    label: lbl,
                    count,
                    start_offset,
                    cover_thumb_url: cov.map(|id| media_url(port, &tok, &id, "grid", false, None)),
                })
                .collect());
        }

        let mut years: Vec<TimelineLevelSummary> = Vec::new();
        let mut cur: Option<TimelineLevelSummary> = None;
        for (mkey, _lbl, count, start_offset, cov) in months {
            let ykey = if mkey == "undated" || mkey == "unknown-date" {
                mkey.clone()
            } else {
                mkey.chars().take(4).collect()
            };
            let ylabel = if ykey == "undated" || ykey == "unknown-date" {
                "Undated".to_string()
            } else {
                ykey.clone()
            };
            if let Some(ref mut c) = cur {
                if c.key == ykey {
                    c.count += count;
                    if c.cover_thumb_url.is_none() {
                        c.cover_thumb_url = cov.map(|id| media_url(port, &tok, &id, "grid", false, None));
                    }
                    continue;
                }
            }
            if let Some(prev) = cur.take() {
                years.push(prev);
            }
            cur = Some(TimelineLevelSummary {
                key: ykey,
                label: ylabel,
                count,
                start_offset,
                first_month_key: mkey,
                cover_thumb_url: cov.map(|id| media_url(port, &tok, &id, "grid", false, None)),
            });
        }
        if let Some(last) = cur {
            years.push(last);
        }
        Ok(years)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn timeline_get_range(
    state: State<'_, AppState>,
    offset: i64,
    limit: i64,
    view_filter: Option<String>,
    sub_filter: Option<String>,
    sort_mode: Option<String>,
    year_filter: Option<String>,
    month_filter: Option<String>,
) -> Result<Vec<TimelineItemDescriptor>, String> {
    if view_filter.as_deref() == Some("archive") && !state.is_hidden_unlocked() {
        return Ok(Vec::new());
    }
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let filter = view_filter.as_deref().unwrap_or("library");
        let where_sql = build_timeline_where_with_date_sql(
            filter,
            sub_filter.as_deref(),
            year_filter.as_deref(),
            month_filter.as_deref(),
        );
        let safe_limit = limit.clamp(1, 2000);
        let safe_offset = offset.max(0);
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let rec_col = get_recency_ts_col(filter);
        let ts_col = rec_col.unwrap_or("m.capture_ts_utc");
        let sort_str = sort_mode.as_deref().unwrap_or("newest");
        let order_sql = build_timeline_order_sql(Some(sort_str), ts_col);
        let local_tz = local_offset_sec();

        let select_cols = "m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
            m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
            m.last_edited_at, m.indexed_at,
            CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0 AND s.is_hidden_companion = 0 AND s.presence_state != 'missing') ELSE 1 END AS stack_count";

        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<TimelineItemDescriptor> {
            let id: String = r.get(0)?;
            let cap_ts: Option<i64> = r.get(1)?;
            let tz: Option<i64> = r.get(2)?;
            let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
            let mtype: String = r.get(4)?;
            let stack_id: Option<String> = r.get(5)?;
            let live_id: Option<String> = r.get(6)?;
            let is_fav: i64 = r.get(7)?;
            let pstate: String = r.get(8)?;
            let dur: Option<i64> = r.get(9)?;
            let last_ed: Option<i64> = r.get(10)?;
            let idx_at: i64 = r.get(11)?;
            let stack_count: i64 = r.get(12)?;
            Ok(TimelineItemDescriptor {
                thumb_url: media_url(port, &tok, &id, "grid", false, last_ed),
                id,
                ts: if rec_col.is_some() { Some(idx_at) } else { cap_ts },
                tz_offset_sec: if rec_col.is_some() { Some(local_tz) } else { tz },
                ar: if ar > 0.0 { ar } else { 1.0 },
                media_type: mtype,
                stack_id,
                stack_count: stack_count.max(1),
                live_companion_id: live_id,
                is_fav: is_fav != 0,
                is_offline: pstate != "online",
                duration_ms: dur,
            })
        };

        if sort_str == "filename" {
            let sql = format!(
                "SELECT {select_cols} FROM media_items m
                 WHERE {where_sql}
                 ORDER BY {order_sql} LIMIT ?1 OFFSET ?2"
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![safe_limit, safe_offset], map_row).map_err(|e| e.to_string())?;
            return Ok(rows.filter_map(Result::ok).collect());
        }

        let sql_valid = format!(
            "SELECT {select_cols} FROM media_items m
             WHERE {where_sql} AND {ts_col} BETWEEN ?1 AND ?2
             ORDER BY {order_sql} LIMIT ?3 OFFSET ?4"
        );
        let mut items: Vec<TimelineItemDescriptor> = Vec::new();
        {
            let mut stmt = conn.prepare(&sql_valid).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![MIN_VALID_TS_MS, MAX_VALID_TS_MS, safe_limit, safe_offset], map_row)
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                items.push(r);
            }
        }

        if (items.len() as i64) < safe_limit {
            let rem = safe_limit - (items.len() as i64);
            let valid_count: i64 = if items.is_empty() {
                conn.query_row(
                    &format!("SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {ts_col} BETWEEN ?1 AND ?2"),
                    params![MIN_VALID_TS_MS, MAX_VALID_TS_MS],
                    |r| r.get(0),
                )
                .unwrap_or(0)
            } else {
                0
            };
            let oor_off = if items.is_empty() { (safe_offset - valid_count).max(0) } else { 0 };
            let sql_oor = format!(
                "SELECT {select_cols} FROM media_items m
                 WHERE {where_sql} AND {ts_col} IS NOT NULL AND ({ts_col} < ?1 OR {ts_col} > ?2)
                 ORDER BY {order_sql} LIMIT ?3 OFFSET ?4"
            );
            {
                let mut stmt = conn.prepare(&sql_oor).map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![MIN_VALID_TS_MS, MAX_VALID_TS_MS, rem, oor_off], map_row)
                    .map_err(|e| e.to_string())?;
                for r in rows.flatten() {
                    items.push(r);
                }
            }
            if (items.len() as i64) < safe_limit {
                let rem2 = safe_limit - (items.len() as i64);
                let oor_cnt: i64 = if items.is_empty() {
                    conn.query_row(
                        &format!(
                            "SELECT (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {ts_col} < ?1) +
                                    (SELECT COUNT(*) FROM media_items m WHERE {where_sql} AND {ts_col} > ?2)"
                        ),
                        params![MIN_VALID_TS_MS, MAX_VALID_TS_MS],
                        |r| r.get(0),
                    )
                    .unwrap_or(0)
                } else {
                    0
                };
                let und_off = if items.is_empty() { (safe_offset - valid_count - oor_cnt).max(0) } else { 0 };
                let sql_und = format!(
                    "SELECT {select_cols} FROM media_items m
                     WHERE {where_sql} AND {ts_col} IS NULL
                     ORDER BY m.media_id DESC LIMIT ?1 OFFSET ?2"
                );
                let mut stmt = conn.prepare(&sql_und).map_err(|e| e.to_string())?;
                let rows = stmt.query_map(params![rem2, und_off], map_row).map_err(|e| e.to_string())?;
                for r in rows.flatten() {
                    items.push(r);
                }
            }
        }

        Ok(items)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn load_media_detail(
    conn: &Connection,
    port: u16,
    tok: &str,
    media_id: &str,
    mark_viewed: bool,
) -> Result<Option<MediaDetail>, String> {
    if mark_viewed {
        let now = Utc::now().timestamp_millis();
        let _ = conn.execute("UPDATE media_items SET last_viewed_at = ?1 WHERE media_id = ?2", params![now, media_id]);
    }

    let row = conn
        .query_row(
            "SELECT m.media_id, m.filename, m.extension, m.sniffed_mime, m.media_type, m.size_bytes,
                    m.width, m.height, m.duration_ms, m.capture_ts_utc, m.tz_offset_sec, m.date_source,
                    m.gps_lat, m.gps_lon, m.gps_alt_m, m.geo_source, m.geo_confidence,
                    m.place_city, m.place_region, m.place_country, m.camera_make, m.camera_model, m.exif_json,
                    m.is_favorite, m.is_archived, m.is_trashed, m.presence_state, v.display_name, m.relative_path,
                    m.live_companion_id, m.stack_id, m.custom_title, m.custom_caption, m.custom_keywords_json,
                    m.date_offset_sec, m.edit_adjustments_json, m.edited_preview_path, m.last_edited_at
             FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id WHERE m.media_id = ?1",
            [media_id],
            |r| {
                Ok((
                    (
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, Option<i64>>(8)?,
                        r.get::<_, Option<i64>>(9)?,
                        r.get::<_, Option<i64>>(10)?,
                        r.get::<_, String>(11)?,
                    ),
                    (
                        r.get::<_, Option<f64>>(12)?,
                        r.get::<_, Option<f64>>(13)?,
                        r.get::<_, Option<f64>>(14)?,
                        r.get::<_, Option<String>>(15)?,
                        r.get::<_, Option<f64>>(16)?,
                        r.get::<_, Option<String>>(17)?,
                        r.get::<_, Option<String>>(18)?,
                        r.get::<_, Option<String>>(19)?,
                        r.get::<_, Option<String>>(20)?,
                        r.get::<_, Option<String>>(21)?,
                        r.get::<_, Option<String>>(22)?,
                    ),
                    (
                        r.get::<_, i64>(23)?,
                        r.get::<_, i64>(24)?,
                        r.get::<_, i64>(25)?,
                        r.get::<_, String>(26)?,
                        r.get::<_, String>(27)?,
                        r.get::<_, String>(28)?,
                        r.get::<_, Option<String>>(29)?,
                        r.get::<_, Option<String>>(30)?,
                        r.get::<_, Option<String>>(31)?,
                        r.get::<_, Option<String>>(32)?,
                        r.get::<_, Option<String>>(33)?,
                        r.get::<_, i64>(34)?,
                        r.get::<_, Option<String>>(35)?,
                        r.get::<_, Option<String>>(36)?,
                        r.get::<_, Option<i64>>(37)?,
                    ),
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let Some((a, b, c)) = row else {
        return Ok(None);
    };

    let exif: Option<ExifDetails> = b.10.as_deref().and_then(|s| serde_json::from_str(s).ok());
    let ai_caption: Option<String> = conn
        .query_row("SELECT caption FROM ai_annotations WHERE media_id = ?1", [&a.0], |r| r.get(0))
        .ok()
        .flatten();

    let keywords: Vec<String> = c
        .10
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();

    let mut stack_members = Vec::new();
    if let Some(ref sid) = c.7 {
        let top_pick: Option<String> = conn
            .query_row("SELECT top_pick_media_id FROM media_stacks WHERE stack_id = ?1", [sid], |r| r.get(0))
            .ok();
        let mut stmt = conn
            .prepare(
                "SELECT media_id, filename, extension, media_type, last_edited_at FROM media_items
                 WHERE stack_id = ?1 AND is_trashed = 0 AND is_hidden_companion = 0 AND presence_state != 'missing'
                 ORDER BY (media_id = ?2) DESC, filename ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid, top_pick.unwrap_or_default()], |r| {
                let id: String = r.get(0)?;
                let ed: Option<i64> = r.get(4)?;
                Ok(StackMemberDetail {
                    is_top_pick: false,
                    preview_url: media_url(port, tok, &id, "preview", false, ed),
                    original_url: media_url(port, tok, &id, "original", false, None),
                    media_id: id,
                    filename: r.get(1)?,
                    extension: r.get(2)?,
                    media_type: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for m in rows.flatten() {
            stack_members.push(m);
        }
    }

    let has_edits = c.12.is_some() || c.13.is_some();
    Ok(Some(MediaDetail {
        preview_url: media_url(port, tok, &a.0, "preview", false, c.14),
        original_url: media_url(port, tok, &a.0, "original", false, None),
        live_video_url: c.6.as_ref().map(|id| media_url(port, tok, id, "original", false, None)),
        unedited_preview_url: if has_edits {
            Some(media_url(port, tok, &a.0, "preview", true, None))
        } else {
            None
        },
        media_id: a.0,
        filename: a.1,
        extension: a.2,
        sniffed_mime: a.3,
        media_type: a.4,
        size_bytes: a.5,
        width: a.6,
        height: a.7,
        duration_ms: a.8,
        capture_ts_utc: a.9,
        tz_offset_sec: a.10,
        date_source: a.11,
        gps_lat: b.0,
        gps_lon: b.1,
        gps_alt_m: b.2,
        geo_source: b.3,
        geo_confidence: b.4,
        place_city: b.5,
        place_region: b.6,
        place_country: b.7,
        camera_make: b.8,
        camera_model: b.9,
        exif,
        is_favorite: c.0 != 0,
        is_archived: c.1 != 0,
        is_trashed: c.2 != 0,
        presence_state: c.3,
        volume_name: c.4,
        relative_path: c.5,
        stack_members,
        title: c.8,
        caption: c.9,
        ai_caption,
        keywords,
        date_offset_sec: c.11,
        has_edits,
        edit_state_json: c.12,
        last_edited_at: c.14,
    }))
}

#[tauri::command]
pub async fn timeline_get_detail(state: State<'_, AppState>, media_id: String) -> Result<Option<MediaDetail>, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        load_media_detail(&conn, port, &tok, &media_id, true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_save_edit(
    state: State<'_, AppState>,
    media_id: String,
    edit_state_json: String,
    rendered_data_url: String,
) -> Result<Option<MediaDetail>, String> {
    let edits_dir = state.app_support_dir.join("edits");
    std::fs::create_dir_all(&edits_dir).map_err(|e| e.to_string())?;
    let preview_path = edits_dir.join(format!("{media_id}.jpg"));
    let b64 = rendered_data_url
        .split_once(',')
        .map(|(_, right)| right)
        .unwrap_or(&rendered_data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid image payload: {e}"))?;
    std::fs::write(&preview_path, bytes).map_err(|e| e.to_string())?;
    let now = Utc::now().timestamp_millis();
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items
             SET edit_adjustments_json = ?1,
                 edited_preview_path = ?2,
                 last_edited_at = ?3,
                 capture_ts_utc = COALESCE(capture_ts_utc, ?3),
                 date_source = CASE WHEN capture_ts_utc IS NULL THEN 'edited' ELSE date_source END,
                 date_confidence = CASE WHEN capture_ts_utc IS NULL THEN 0.65 ELSE date_confidence END
             WHERE media_id = ?4",
            params![edit_state_json, preview_path.to_string_lossy().to_string(), now, &media_id],
        )
        .map_err(|e| e.to_string())?;
        load_media_detail(&conn, state.media_port, &state.media_token, &media_id, false)
    }
}

#[tauri::command]
pub fn media_revert_edit(state: State<'_, AppState>, media_id: String) -> Result<Option<MediaDetail>, String> {
    let preview_path = state.app_support_dir.join("edits").join(format!("{media_id}.jpg"));
    if preview_path.exists() {
        let _ = std::fs::remove_file(preview_path);
    }
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET edit_adjustments_json = NULL, edited_preview_path = NULL, last_edited_at = NULL WHERE media_id = ?1",
            [&media_id],
        )
        .map_err(|e| e.to_string())?;
        load_media_detail(&conn, state.media_port, &state.media_token, &media_id, false)
    }
}

#[tauri::command]
pub fn media_update_metadata(
    state: State<'_, AppState>,
    media_id: String,
    input: UpdateMediaMetadataInput,
) -> Result<Option<MediaDetail>, String> {
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        if let Some(t) = input.title {
            conn.execute("UPDATE media_items SET custom_title = ?1 WHERE media_id = ?2", params![t, &media_id])
                .map_err(|e| e.to_string())?;
        }
        if let Some(c) = input.caption {
            conn.execute("UPDATE media_items SET custom_caption = ?1 WHERE media_id = ?2", params![c, &media_id])
                .map_err(|e| e.to_string())?;
        }
        if let Some(kw) = input.keywords {
            let j = serde_json::to_string(&kw).unwrap_or_else(|_| "[]".to_string());
            conn.execute("UPDATE media_items SET custom_keywords_json = ?1 WHERE media_id = ?2", params![j, &media_id])
                .map_err(|e| e.to_string())?;
        }
        if let Some(off) = input.date_offset_sec {
            conn.execute(
                "UPDATE media_items SET date_offset_sec = ?1, capture_ts_utc = CASE WHEN capture_ts_utc IS NOT NULL THEN capture_ts_utc + (?1 - date_offset_sec) * 1000 ELSE NULL END WHERE media_id = ?2",
                params![off, &media_id],
            )
            .map_err(|e| e.to_string())?;
        }
        rebuild_fts_row(&conn, &media_id);
        load_media_detail(&conn, state.media_port, &state.media_token, &media_id, false)
    }
}

fn resolve_media_source_path(conn: &Connection, media_id: &str) -> Option<(PathBuf, String, i64, String)> {
    conn.query_row(
        "SELECT m.relative_path, v.last_mount_path, v.is_online, m.filename
         FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id WHERE m.media_id = ?1",
        [media_id],
        |r| {
            let rel: String = r.get(0)?;
            let mount: Option<String> = r.get(1)?;
            let online: i64 = r.get(2)?;
            let fname: String = r.get(3)?;
            let p = mount
                .map(|m| if m == "/" { PathBuf::from(format!("/{rel}")) } else { PathBuf::from(m).join(&rel) })
                .unwrap_or_default();
            Ok((p, fname, online, rel))
        },
    )
    .ok()
}

#[tauri::command]
pub async fn media_extract_location(state: State<'_, AppState>, media_id: String) -> Result<ExtractLocationResult, String> {
    let app_support = state.app_support_dir.clone();
    let mid = media_id.clone();
    let (found_row, src) = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let row = conn
            .query_row(
                "SELECT gps_lat, gps_lon, gps_alt_m, place_city, place_region, place_country, geo_source
                 FROM media_items WHERE media_id = ?1",
                [&mid],
                |r| {
                    Ok((
                        r.get::<_, Option<f64>>(0)?,
                        r.get::<_, Option<f64>>(1)?,
                        r.get::<_, Option<f64>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;
        let src = if row.0.is_none() || row.1.is_none() {
            resolve_media_source_path(&conn, &mid)
        } else {
            None
        };
        Ok((row, src))
    })
    .await
    .map_err(|e| e.to_string())??;

    let (lat_opt, lon_opt, alt_opt, city, region, country, geo_src) = found_row;
    if let (Some(lat), Some(lon)) = (lat_opt, lon_opt) {
        return Ok(ExtractLocationResult {
            found: true,
            candidate: Some(ExtractedLocationCandidate {
                lat,
                lon,
                alt_m: alt_opt,
                city,
                region,
                country,
                method: geo_src.unwrap_or_else(|| "exif".to_string()),
                confidence: 0.98,
                detail: "Extracted embedded coordinates".to_string(),
            }),
        });
    }

    // Also try re-extracting fresh metadata from source via Swift helper if online
    if let Some((path, _, online, _)) = src {
        if online != 0 && path.exists() {
            if let Ok(val) = state
                .helper
                .call(
                    "extract_metadata",
                    serde_json::json!({ "paths": [path.to_string_lossy()] }),
                )
                .await
            {
                if let Some(first) = val.as_array().and_then(|a| a.first()) {
                    if let (Some(lat), Some(lon)) = (
                        first.get("gpsLat").and_then(|v| v.as_f64()),
                        first.get("gpsLon").and_then(|v| v.as_f64()),
                    ) {
                        return Ok(ExtractLocationResult {
                            found: true,
                            candidate: Some(ExtractedLocationCandidate {
                                lat,
                                lon,
                                alt_m: first.get("gpsAltM").and_then(|v| v.as_f64()),
                                city: None,
                                region: None,
                                country: None,
                                method: "exif".to_string(),
                                confidence: 1.0,
                                detail: "Extracted EXIF GPS from original file".to_string(),
                            }),
                        });
                    }
                }
            }
        }
    }

    Ok(ExtractLocationResult {
        found: false,
        candidate: None,
    })
}

#[tauri::command]
pub fn media_set_location(
    state: State<'_, AppState>,
    media_id: String,
    input: SetMediaLocationInput,
) -> Result<Option<MediaDetail>, String> {
    let levels = fotosk_core::compute_s2_levels(input.lat, input.lon);
    let mut city = input.place_label.clone();
    let mut region: Option<String> = None;
    let mut country: Option<String> = None;
    if let Ok(gaz_guard) = state.gazetteer_db.lock() {
        if let Some(ref gaz) = *gaz_guard {
            if let Ok(m) = gaz.query_row(
                "SELECT c.name, c.admin1_name, c.country_name FROM cities_rtree r JOIN cities c ON c.geoname_id = r.id
                 WHERE r.min_lat >= ?1 AND r.max_lat <= ?2 AND r.min_lon >= ?3 AND r.max_lon <= ?4
                 ORDER BY ((c.lat - ?5)*(c.lat - ?5) + (c.lon - ?6)*(c.lon - ?6)) ASC LIMIT 1",
                params![input.lat - 1.0, input.lat + 1.0, input.lon - 1.0, input.lon + 1.0, input.lat, input.lon],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
            ) {
                if city.is_none() {
                    city = Some(m.0);
                }
                region = Some(m.1);
                country = Some(m.2);
            }
        }
    }

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let rid: i64 = conn
            .query_row(
                "SELECT rowid FROM media_items WHERE media_id = ?1",
                [&media_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET gps_lat = ?1, gps_lon = ?2, geo_source = ?3, geo_confidence = 1.0,
                    place_city = ?4, place_region = ?5, place_country = ?6,
                    s2_l4 = ?7, s2_l8 = ?8, s2_l12 = ?9, s2_l15 = ?10
             WHERE media_id = ?11",
            params![
                input.lat,
                input.lon,
                input.source.unwrap_or_else(|| "manual".to_string()),
                city,
                region,
                country,
                levels.s2_l4,
                levels.s2_l8,
                levels.s2_l12,
                levels.s2_l15,
                &media_id
            ],
        )
        .map_err(|e| e.to_string())?;
        let _ = conn.execute(
            "INSERT OR REPLACE INTO media_rtree(rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?1, ?2, ?2, ?3, ?3)",
            params![rid, input.lat, input.lon],
        );
        rebuild_fts_row(&conn, &media_id);
        load_media_detail(&conn, state.media_port, &state.media_token, &media_id, false)
    }
}

#[tauri::command]
pub fn media_clear_location(state: State<'_, AppState>, media_id: String) -> Result<Option<MediaDetail>, String> {
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let rid: Option<i64> = conn
            .query_row("SELECT rowid FROM media_items WHERE media_id = ?1", [&media_id], |r| r.get(0))
            .ok();
        conn.execute(
            "UPDATE media_items SET gps_lat = NULL, gps_lon = NULL, gps_alt_m = NULL, geo_source = NULL, geo_confidence = NULL,
                    place_city = NULL, place_region = NULL, place_country = NULL,
                    s2_l4 = NULL, s2_l8 = NULL, s2_l12 = NULL, s2_l15 = NULL
             WHERE media_id = ?1",
            [&media_id],
        )
        .map_err(|e| e.to_string())?;
        if let Some(r) = rid {
            let _ = conn.execute("DELETE FROM media_rtree WHERE rowid_ref = ?1", [r]);
        }
        rebuild_fts_row(&conn, &media_id);
        load_media_detail(&conn, state.media_port, &state.media_token, &media_id, false)
    }
}

#[tauri::command]
pub fn media_copy_image(state: State<'_, AppState>, media_id: String) -> Result<CopyImageResult, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let src = resolve_media_source_path(&conn, &media_id);
    drop(conn);

    let (chosen_path, source_kind) = if let Some((p, _, online, _)) = src {
        if online != 0 && p.exists() {
            (p, "original".to_string())
        } else {
            let pv = thumb_cache_path(&state.app_support_dir, &media_id, "preview");
            let gr = thumb_cache_path(&state.app_support_dir, &media_id, "grid");
            let cached = if pv.exists() { pv } else { gr };
            if !cached.exists() {
                return Ok(CopyImageResult {
                    ok: false,
                    source: "error".to_string(),
                    message: Some("Source drive is offline and no cached copy exists".to_string()),
                });
            }
            (cached, "cached_preview".to_string())
        }
    } else {
        return Ok(CopyImageResult {
            ok: false,
            source: "error".to_string(),
            message: Some("Media item not found".to_string()),
        });
    };

    #[cfg(target_os = "macos")]
    {
        if source_kind == "original" {
            let _ = std::process::Command::new("osascript")
                .args([
                    "-e",
                    &format!("set the clipboard to POSIX file \"{}\"", chosen_path.to_string_lossy().replace('"', "\\\"")),
                ])
                .status();
            return Ok(CopyImageResult {
                ok: true,
                source: source_kind,
                message: None,
            });
        }
    }

    if let Ok(img) = image::open(&chosen_path) {
        let rgba = img.to_rgba8();
        let (w, h) = rgba.dimensions();
        if let Ok(mut cb) = arboard::Clipboard::new() {
            let _ = cb.set_image(arboard::ImageData {
                width: w as usize,
                height: h as usize,
                bytes: std::borrow::Cow::Owned(rgba.into_raw()),
            });
            return Ok(CopyImageResult {
                ok: true,
                source: source_kind,
                message: None,
            });
        }
    }

    Ok(CopyImageResult {
        ok: false,
        source: "error".to_string(),
        message: Some("Unable to decode image for clipboard".to_string()),
    })
}

#[tauri::command]
pub fn media_download_item(state: State<'_, AppState>, media_id: String) -> Result<DownloadItemResult, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let src = resolve_media_source_path(&conn, &media_id);
    drop(conn);

    let Some((path, filename, online, _)) = src else {
        return Ok(DownloadItemResult {
            ok: false,
            canceled: None,
            saved_path: None,
            source: None,
            message: Some("Media not found".to_string()),
        });
    };
    let (chosen_path, source_kind) = if online != 0 && path.exists() {
        (path, "original".to_string())
    } else {
        let pv = thumb_cache_path(&state.app_support_dir, &media_id, "preview");
        if pv.exists() {
            (pv, "cached_preview".to_string())
        } else {
            return Ok(DownloadItemResult {
                ok: false,
                canceled: None,
                saved_path: None,
                source: None,
                message: Some("Drive offline and no cached copy available".to_string()),
            });
        }
    };

    let Some(dst) = rfd::FileDialog::new().set_file_name(&filename).save_file() else {
        return Ok(DownloadItemResult {
            ok: false,
            canceled: Some(true),
            saved_path: None,
            source: None,
            message: None,
        });
    };

    std::fs::copy(&chosen_path, &dst).map_err(|e| e.to_string())?;
    Ok(DownloadItemResult {
        ok: true,
        canceled: None,
        saved_path: Some(dst.to_string_lossy().to_string()),
        source: Some(source_kind),
        message: None,
    })
}

#[tauri::command]
pub fn media_reveal_in_finder(state: State<'_, AppState>, media_id: String) -> Result<RevealInFinderResult, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let src = resolve_media_source_path(&conn, &media_id);
    let Some((path, _, _, _)) = src else {
        return Ok(RevealInFinderResult {
            ok: false,
            path: None,
            message: Some("Item not found".to_string()),
        });
    };
    if !path.exists() {
        return Ok(RevealInFinderResult {
            ok: false,
            path: Some(path.to_string_lossy().to_string()),
            message: Some("File is currently offline or missing".to_string()),
        });
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").args(["-R", &path.to_string_lossy()]).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.to_string_lossy()))
            .spawn();
    }
    Ok(RevealInFinderResult {
        ok: true,
        path: Some(path.to_string_lossy().to_string()),
        message: None,
    })
}

fn update_bool_flag(conn: &Connection, col: &str, media_ids: &[String], value: bool) -> Result<i64, String> {
    if media_ids.is_empty() {
        return Ok(0);
    }
    let val = if value { 1 } else { 0 };
    let mut updated = 0i64;
    for id in media_ids {
        updated += conn
            .execute(&format!("UPDATE media_items SET {col} = ?1 WHERE media_id = ?2"), params![val, id])
            .map_err(|e| e.to_string())? as i64;
    }
    Ok(updated)
}

#[tauri::command]
pub fn timeline_set_favorite(state: State<'_, AppState>, media_ids: Vec<String>, value: bool) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    update_bool_flag(&conn, "is_favorite", &media_ids, value)
}

#[tauri::command]
pub fn timeline_set_archived(state: State<'_, AppState>, media_ids: Vec<String>, value: bool) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    update_bool_flag(&conn, "is_archived", &media_ids, value)
}

#[tauri::command]
pub fn timeline_set_trashed(state: State<'_, AppState>, media_ids: Vec<String>, value: bool) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    update_bool_flag(&conn, "is_trashed", &media_ids, value)
}

pub fn batch_shift_date_conn(conn: &Connection, media_ids: &[String], delta_sec: i64) -> Result<i64, String> {
    if media_ids.is_empty() || delta_sec == 0 {
        return Ok(0);
    }
    let delta_ms = delta_sec.saturating_mul(1000);
    let mut updated = 0i64;
    for id in media_ids {
        updated += conn
            .execute(
                "UPDATE media_items
                 SET date_offset_sec = date_offset_sec + ?1,
                     capture_ts_utc = CASE WHEN capture_ts_utc IS NOT NULL THEN capture_ts_utc + ?2 ELSE NULL END
                 WHERE media_id = ?3",
                params![delta_sec, delta_ms, id],
            )
            .map_err(|e| e.to_string())? as i64;
        rebuild_fts_row(conn, id);
    }
    Ok(updated)
}

#[tauri::command]
pub async fn timeline_batch_shift_date(
    state: State<'_, AppState>,
    media_ids: Vec<String>,
    delta_sec: i64,
) -> Result<i64, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        batch_shift_date_conn(&conn, &media_ids, delta_sec)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn quick_rotate_conn(
    conn: &Connection,
    app_support_dir: &PathBuf,
    media_id: &str,
    delta_deg: i64,
) -> Result<PathBuf, String> {
    let edits_dir = app_support_dir.join("edits");
    std::fs::create_dir_all(&edits_dir).map_err(|e| e.to_string())?;
    let edit_path = edits_dir.join(format!("{media_id}.jpg"));
    let preview_cache = crate::media_server::thumb_cache_path(app_support_dir, media_id, "preview");
    let grid_cache = crate::media_server::thumb_cache_path(app_support_dir, media_id, "grid");

    let mut source_candidate: Option<PathBuf> = if edit_path.exists() {
        Some(edit_path.clone())
    } else if preview_cache.exists() {
        Some(preview_cache)
    } else if let Some((src, _, online, _)) = resolve_media_source_path(conn, media_id) {
        if online != 0 && src.exists() {
            Some(src)
        } else if grid_cache.exists() {
            Some(grid_cache)
        } else {
            None
        }
    } else if grid_cache.exists() {
        Some(grid_cache)
    } else {
        None
    };

    let src_path = source_candidate.take().ok_or("No source or cached preview available to rotate")?;
    let img = image::open(&src_path).map_err(|e| format!("Failed to decode image for rotation: {e}"))?;
    let norm = ((delta_deg % 360) + 360) % 360;
    let rotated = match norm {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    rotated
        .to_rgb8()
        .save_with_format(&edit_path, image::ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to save rotated preview: {e}"))?;

    let prev_json: Option<String> = conn
        .query_row("SELECT edit_adjustments_json FROM media_items WHERE media_id = ?1", [media_id], |r| r.get(0))
        .ok()
        .flatten();
    let mut state_val: serde_json::Value = prev_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    let cur_rot = state_val.get("rotateDeg").and_then(|v| v.as_i64()).unwrap_or(0);
    let next_rot = (((cur_rot + delta_deg) % 360) + 360) % 360;
    if let Some(obj) = state_val.as_object_mut() {
        obj.insert("rotateDeg".to_string(), serde_json::json!(next_rot));
    }
    let state_str = serde_json::to_string(&state_val).unwrap_or_else(|_| "{}".to_string());
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE media_items
         SET edit_adjustments_json = ?1,
             edited_preview_path = ?2,
             last_edited_at = ?3,
             capture_ts_utc = COALESCE(capture_ts_utc, ?3),
             date_source = CASE WHEN capture_ts_utc IS NULL THEN 'edited' ELSE date_source END,
             date_confidence = CASE WHEN capture_ts_utc IS NULL THEN 0.65 ELSE date_confidence END
         WHERE media_id = ?4",
        params![state_str, edit_path.to_string_lossy().to_string(), now, media_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(edit_path)
}

#[tauri::command]
pub async fn media_quick_rotate(
    state: State<'_, AppState>,
    media_ids: Vec<String>,
    delta_deg: i64,
) -> Result<i64, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut count = 0i64;
        for id in media_ids {
            if quick_rotate_conn(&conn, &app_support, &id, delta_deg).is_ok() {
                count += 1;
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn albums_list(state: State<'_, AppState>) -> Result<Vec<AlbumRecord>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let mut stmt = conn
        .prepare(
            "SELECT a.album_id, a.title, a.description, a.cover_media_id, a.sort_mode, a.created_at, a.updated_at,
                    COUNT(CASE WHEN m.is_trashed = 0 THEN 1 ELSE NULL END) AS item_count,
                    (SELECT ai2.media_id FROM album_items ai2 JOIN media_items m2 ON m2.media_id = ai2.media_id
                     WHERE ai2.album_id = a.album_id AND m2.is_trashed = 0 ORDER BY ai2.sort_order ASC, ai2.added_at ASC LIMIT 1) AS first_media_id,
                    (SELECT m3.is_trashed FROM media_items m3 WHERE m3.media_id = a.cover_media_id) AS cover_trashed
             FROM albums a LEFT JOIN album_items ai ON ai.album_id = a.album_id LEFT JOIN media_items m ON m.media_id = ai.media_id
             WHERE a.is_smart = 0 GROUP BY a.album_id ORDER BY a.updated_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |r| {
            let explicit: Option<String> = r.get(3)?;
            let first: Option<String> = r.get(8)?;
            let trashed: i64 = r.get::<_, Option<i64>>(9)?.unwrap_or(0);
            let eff = if explicit.is_some() && trashed == 0 { explicit } else { first };
            Ok(AlbumRecord {
                album_id: r.get(0)?,
                title: r.get(1)?,
                description: r.get(2)?,
                cover_thumb_url: eff.as_ref().map(|id| media_url(port, tok, id, "grid", false, None)),
                cover_media_id: eff,
                sort_mode: r.get(4)?,
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
                item_count: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn albums_create(
    state: State<'_, AppState>,
    title: String,
    description: Option<String>,
    initial_media_ids: Option<Vec<String>>,
) -> Result<String, String> {
    let album_id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    let clean = if title.trim().is_empty() { "Untitled Album" } else { title.trim() };
    let initial = initial_media_ids.unwrap_or_default();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO albums (album_id, title, description, cover_media_id, sort_mode, is_smart, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'date_asc', 0, ?5, ?5)",
        params![&album_id, clean, description.map(|d| d.trim().to_string()), initial.first().cloned(), now],
    )
    .map_err(|e| e.to_string())?;
    for (idx, mid) in initial.iter().enumerate() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![&album_id, mid, idx as i64, now],
        );
    }
    Ok(album_id)
}

#[tauri::command]
pub fn albums_rename(
    state: State<'_, AppState>,
    album_id: String,
    title: String,
    description: Option<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE albums SET title = ?1, description = COALESCE(?2, description), updated_at = ?3 WHERE album_id = ?4",
        params![title.trim(), description, Utc::now().timestamp_millis(), &album_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn albums_delete(state: State<'_, AppState>, album_id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM albums WHERE album_id = ?1", [&album_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn albums_set_cover(
    state: State<'_, AppState>,
    album_id: String,
    cover_media_id: Option<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE albums SET cover_media_id = ?1, updated_at = ?2 WHERE album_id = ?3",
        params![cover_media_id, Utc::now().timestamp_millis(), &album_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn albums_set_sort(state: State<'_, AppState>, album_id: String, sort_mode: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE albums SET sort_mode = ?1, updated_at = ?2 WHERE album_id = ?3",
        params![sort_mode, Utc::now().timestamp_millis(), &album_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn albums_add_items(
    state: State<'_, AppState>,
    album_id: String,
    media_ids: Vec<String>,
) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let max_ord: i64 = conn
        .query_row("SELECT COALESCE(MAX(sort_order), -1) FROM album_items WHERE album_id = ?1", [&album_id], |r| r.get(0))
        .unwrap_or(-1);
    let now = Utc::now().timestamp_millis();
    let mut added = 0i64;
    for (idx, mid) in media_ids.iter().enumerate() {
        added += conn
            .execute(
                "INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?1, ?2, ?3, ?4)",
                params![&album_id, mid, max_ord + 1 + idx as i64, now],
            )
            .unwrap_or(0) as i64;
    }
    let _ = conn.execute(
        "UPDATE albums SET updated_at = ?1, cover_media_id = COALESCE(cover_media_id, ?2) WHERE album_id = ?3",
        params![now, media_ids.first().cloned(), &album_id],
    );
    Ok(added)
}

#[tauri::command]
pub fn albums_remove_items(
    state: State<'_, AppState>,
    album_id: String,
    media_ids: Vec<String>,
) -> Result<i64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let mut removed = 0i64;
    for mid in media_ids {
        removed += conn
            .execute("DELETE FROM album_items WHERE album_id = ?1 AND media_id = ?2", params![&album_id, mid])
            .unwrap_or(0) as i64;
    }
    let _ = conn.execute("UPDATE albums SET updated_at = ?1 WHERE album_id = ?2", params![Utc::now().timestamp_millis(), &album_id]);
    Ok(removed)
}

#[tauri::command]
pub fn albums_get_items(state: State<'_, AppState>, album_id: String) -> Result<Vec<TimelineItemDescriptor>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let sort_mode: String = conn
        .query_row("SELECT sort_mode FROM albums WHERE album_id = ?1", [&album_id], |r| r.get(0))
        .unwrap_or_else(|_| "date_asc".to_string());
    let order = match sort_mode.as_str() {
        "custom" => "ai.sort_order ASC, ai.added_at ASC",
        "date_desc" => "m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC",
        _ => "m.capture_ts_utc IS NULL ASC, m.capture_ts_utc ASC",
    };
    let sql = format!(
        "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
                CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
         FROM album_items ai JOIN media_items m ON m.media_id = ai.media_id
         WHERE ai.album_id = ?1 AND m.is_trashed = 0 ORDER BY {order}"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&album_id], |r| {
            let id: String = r.get(0)?;
            let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
            let ed: Option<i64> = r.get(10)?;
            Ok(TimelineItemDescriptor {
                thumb_url: media_url(port, tok, &id, "grid", false, ed),
                id,
                ts: r.get(1)?,
                tz_offset_sec: r.get(2)?,
                ar: if ar > 0.0 { ar } else { 1.0 },
                media_type: r.get(4)?,
                stack_id: r.get(5)?,
                stack_count: r.get::<_, i64>(11)?.max(1),
                live_companion_id: r.get(6)?,
                is_fav: r.get::<_, i64>(7)? != 0,
                is_offline: r.get::<_, String>(8)? != "online",
                duration_ms: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

fn collections_counts_conn(conn: &Connection) -> Result<SmartCollectionCounts, String> {
    conn.query_row(
        "SELECT
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_favorite = 1 THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'video' THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.media_type = 'photo' AND (LOWER(COALESCE(m.exif_json,'')) LIKE '%portrait%' OR EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.media_id))) THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'raw' THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.is_screenshot = 1 OR a.doc_type = 'screenshot') THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_document = 1 AND m.media_type != 'video' THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.camera_make IS NOT NULL AND m.camera_make != '' THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_viewed_at IS NOT NULL THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_edited_at IS NOT NULL THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 1 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(CASE WHEN m.is_trashed = 1 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END), 0)
         FROM media_items m LEFT JOIN ai_annotations a ON a.media_id = m.media_id WHERE m.presence_state != 'missing'",
        [],
        |r| {
            Ok(SmartCollectionCounts {
                favorites: r.get(0)?,
                videos: r.get(1)?,
                portrait: r.get(2)?,
                raw: r.get(3)?,
                screenshots: r.get(4)?,
                documents: r.get(5)?,
                captured_by_me: r.get(6)?,
                recently_added: r.get(7)?,
                recently_viewed: r.get(8)?,
                recently_edited: r.get(9)?,
                archive: r.get(10)?,
                trash: r.get(11)?,
            })
        },
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn collections_get_counts(state: State<'_, AppState>) -> Result<SmartCollectionCounts, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        collections_counts_conn(&conn)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn discover_folder_albums_conn(conn: &Connection, port: u16, tok: &str) -> Vec<FolderAlbumRecord> {
    struct Acc {
        volume_id: String,
        volume_name: String,
        rel_prefix: String,
        title: String,
        parent: String,
        count: i64,
        cover_id: Option<String>,
        cover_edited: Option<i64>,
        latest_ts: Option<i64>,
    }
    let mut map: std::collections::HashMap<String, Acc> = std::collections::HashMap::new();
    let Ok(mut stmt) = conn.prepare(
        "SELECT m.media_id, m.volume_id, v.display_name, m.relative_path, m.capture_ts_utc, m.last_edited_at
         FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'",
    ) else {
        return Vec::new();
    };
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, Option<i64>>(5)?,
            ))
        })
        .ok();
    if let Some(it) = rows {
        for (mid, vid, vname, rel, ts, ed) in it.flatten() {
            let trimmed = rel.trim_start_matches('/');
            let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
            if parts.len() <= 1 {
                continue;
            }
            let first = parts[0];
            if matches!(
                first,
                "_Exact Duplicates Archive" | ".Trashes" | ".Trash" | ".Spotlight-V100" | "$RECYCLE.BIN"
            ) || first.starts_with('.')
            {
                continue;
            }
            // Group depth-2 folder when nested (e.g. Weddings/Trinkle Bhua, Takeout/Trip), else depth-1
            let (rel_prefix, title, parent) = if parts.len() >= 3 {
                (
                    format!("{}/{}", parts[0], parts[1]),
                    parts[1].to_string(),
                    parts[0].to_string(),
                )
            } else {
                (parts[0].to_string(), parts[0].to_string(), String::new())
            };
            let key = format!("{vid}||{rel_prefix}");
            let entry = map.entry(key).or_insert_with(|| Acc {
                volume_id: vid,
                volume_name: vname,
                rel_prefix,
                title,
                parent,
                count: 0,
                cover_id: None,
                cover_edited: None,
                latest_ts: None,
            });
            entry.count += 1;
            let newer = match (entry.latest_ts, ts) {
                (None, Some(_)) => true,
                (Some(cur), Some(cand)) => cand > cur,
                _ => entry.cover_id.is_none(),
            };
            if newer {
                entry.latest_ts = ts.or(entry.latest_ts);
                entry.cover_id = Some(mid);
                entry.cover_edited = ed;
            }
        }
    }
    let mut out: Vec<FolderAlbumRecord> = map
        .into_iter()
        .filter(|(_, a)| a.count >= 2)
        .map(|(folder_key, a)| {
            let subtitle = if a.parent.is_empty() {
                a.volume_name.clone()
            } else {
                format!("{} · {}", a.parent, a.volume_name)
            };
            FolderAlbumRecord {
                folder_key,
                volume_id: a.volume_id,
                volume_name: a.volume_name,
                rel_prefix: a.rel_prefix,
                title: a.title,
                subtitle,
                item_count: a.count,
                cover_thumb_url: a
                    .cover_id
                    .as_ref()
                    .map(|id| media_url(port, tok, id, "grid", false, a.cover_edited)),
                latest_ts: a.latest_ts,
            }
        })
        .collect();
    out.sort_by(|a, b| b.item_count.cmp(&a.item_count).then_with(|| a.title.cmp(&b.title)));
    out.truncate(80);
    out
}

#[tauri::command]
pub async fn albums_get_overview(state: State<'_, AppState>) -> Result<AlbumsOverview, String> {
    let app_support = state.app_support_dir.clone();
    let port = state.media_port;
    let tok = state.media_token.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT a.album_id, a.title, a.description, a.cover_media_id, a.sort_mode, a.created_at, a.updated_at,
                        COUNT(CASE WHEN m.is_trashed = 0 THEN 1 ELSE NULL END) AS item_count,
                        (SELECT ai2.media_id FROM album_items ai2 JOIN media_items m2 ON m2.media_id = ai2.media_id
                         WHERE ai2.album_id = a.album_id AND m2.is_trashed = 0 ORDER BY ai2.sort_order ASC, ai2.added_at ASC LIMIT 1) AS first_media_id,
                        (SELECT m3.is_trashed FROM media_items m3 WHERE m3.media_id = a.cover_media_id) AS cover_trashed
                 FROM albums a LEFT JOIN album_items ai ON ai.album_id = a.album_id LEFT JOIN media_items m ON m.media_id = ai.media_id
                 WHERE a.is_smart = 0 GROUP BY a.album_id ORDER BY a.updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let explicit: Option<String> = r.get(3)?;
                let first: Option<String> = r.get(8)?;
                let trashed: i64 = r.get::<_, Option<i64>>(9)?.unwrap_or(0);
                let eff = if explicit.is_some() && trashed == 0 { explicit } else { first };
                Ok(AlbumRecord {
                    album_id: r.get(0)?,
                    title: r.get(1)?,
                    description: r.get(2)?,
                    cover_thumb_url: eff.as_ref().map(|id| media_url(port, &tok, id, "grid", false, None)),
                    cover_media_id: eff,
                    sort_mode: r.get(4)?,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                    item_count: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let virtual_albums: Vec<AlbumRecord> = rows.filter_map(Result::ok).collect();
        let folder_albums = discover_folder_albums_conn(&conn, port, &tok);
        let smart_counts = collections_counts_conn(&conn)?;
        Ok(AlbumsOverview {
            virtual_albums,
            folder_albums,
            smart_counts,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn albums_get_folder_items(
    state: State<'_, AppState>,
    folder_key: String,
    limit: Option<i64>,
) -> Result<Vec<TimelineItemDescriptor>, String> {
    let Some((vol_id, rel_prefix)) = folder_key.split_once("||") else {
        return Err("Invalid folder key".to_string());
    };
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let pat = format!("{}/%", rel_prefix.trim_start_matches('/').trim_end_matches('/'));
    let lim = limit.unwrap_or(5000).clamp(1, 20000);
    let mut stmt = conn
        .prepare(
            "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                    m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms, m.last_edited_at,
                    CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
             FROM media_items m
             WHERE m.volume_id = ?1 AND m.relative_path LIKE ?2 AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing'
             ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC, m.media_id DESC LIMIT ?3",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![vol_id, &pat, lim], |r| {
            let id: String = r.get(0)?;
            let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
            let ed: Option<i64> = r.get(10)?;
            Ok(TimelineItemDescriptor {
                thumb_url: media_url(port, tok, &id, "grid", false, ed),
                id,
                ts: r.get(1)?,
                tz_offset_sec: r.get(2)?,
                ar: if ar > 0.0 { ar } else { 1.0 },
                media_type: r.get(4)?,
                stack_id: r.get(5)?,
                stack_count: r.get::<_, i64>(11)?.max(1),
                live_companion_id: r.get(6)?,
                is_fav: r.get::<_, i64>(7)? != 0,
                is_offline: r.get::<_, String>(8)? != "online",
                duration_ms: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn albums_save_folder_as_album(
    state: State<'_, AppState>,
    folder_key: String,
    title: String,
) -> Result<String, String> {
    let Some((vol_id, rel_prefix)) = folder_key.split_once("||") else {
        return Err("Invalid folder key".to_string());
    };
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let pat = format!("{}/%", rel_prefix.trim_start_matches('/').trim_end_matches('/'));
    let mut stmt = conn
        .prepare(
            "SELECT media_id FROM media_items
             WHERE volume_id = ?1 AND relative_path LIKE ?2 AND is_trashed = 0 AND is_hidden_companion = 0 AND presence_state != 'missing'
             ORDER BY capture_ts_utc ASC",
        )
        .map_err(|e| e.to_string())?;
    let ids: Vec<String> = stmt
        .query_map(params![vol_id, &pat], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let album_id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    let clean = if title.trim().is_empty() { rel_prefix } else { title.trim() };
    conn.execute(
        "INSERT INTO albums (album_id, title, description, cover_media_id, sort_mode, is_smart, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'date_asc', 0, ?5, ?5)",
        params![&album_id, clean, format!("Imported folder album: {rel_prefix}"), ids.first().cloned(), now],
    )
    .map_err(|e| e.to_string())?;
    for (idx, mid) in ids.iter().enumerate() {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO album_items (album_id, media_id, sort_order, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![&album_id, mid, idx as i64, now],
        );
    }
    Ok(album_id)
}

#[tauri::command]
pub fn export_pick_destination() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string()))
}

fn export_ids(conn: &Connection, media_ids: &[String], dest_dir: &str) -> Result<crate::models::ExportResult, String> {
    let dest = PathBuf::from(dest_dir);
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let mut exported = 0i64;
    let mut skipped = 0i64;
    let mut paths = Vec::new();
    for id in media_ids {
        let Some((src, fname, online, _)) = resolve_media_source_path(conn, id) else {
            skipped += 1;
            continue;
        };
        if online == 0 || !src.exists() {
            skipped += 1;
            continue;
        }
        let mut target = dest.join(&fname);
        let mut counter = 1;
        while target.exists() {
            let stem = PathBuf::from(&fname)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".to_string());
            let ext = PathBuf::from(&fname)
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            target = dest.join(format!("{stem}_{counter}{ext}"));
            counter += 1;
        }
        if fotosk_core::copy_and_verify_sha256(&src.to_string_lossy(), &target.to_string_lossy()).is_ok() {
            exported += 1;
            paths.push(target.to_string_lossy().to_string());
        } else {
            skipped += 1;
        }
    }
    Ok(crate::models::ExportResult {
        dest_dir: dest_dir.to_string(),
        exported_count: exported,
        apfs_cloned_count: 0,
        copied_count: exported,
        skipped_offline_count: skipped,
        exported_paths: paths,
    })
}

#[tauri::command]
pub async fn export_album(state: State<'_, AppState>, album_id: String, dest_dir: String) -> Result<crate::models::ExportResult, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT media_id FROM album_items WHERE album_id = ?1")
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map([&album_id], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        export_ids(&conn, &ids, &dest_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_media(state: State<'_, AppState>, media_ids: Vec<String>, dest_dir: String) -> Result<crate::models::ExportResult, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        export_ids(&conn, &media_ids, &dest_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

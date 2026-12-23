use crate::db::{resolve_resource, AppState};
use crate::media_server::{asset_url, maptile_template, media_url};
use crate::models::{
    LocationSearchHit, MapBounds, MapCityLabel, MapConfig, PlaceCluster, PlaceDirectoryEntry,
    PlacesTimelineItem,
};
use rusqlite::params;
use tauri::State;

fn geo_filter_clause(include_estimated: bool) -> &'static str {
    if include_estimated {
        "m.geo_source IN ('exif', 'quicktime', 'takeout_json', 'manual', 'extracted', 'estimated_temporal', 'estimated_folder')"
    } else {
        "m.geo_source IN ('exif', 'quicktime', 'takeout_json', 'manual', 'extracted')"
    }
}

fn cluster_sql_parts(zoom: f64) -> (&'static str, &'static str, &'static str) {
    if zoom < 4.0 {
        ("CAST(m.s2_l4 AS TEXT)", "m.s2_l4", "m.s2_l4 IS NOT NULL")
    } else if zoom < 8.0 {
        ("CAST(m.s2_l8 AS TEXT)", "m.s2_l8", "m.s2_l8 IS NOT NULL")
    } else if zoom < 12.0 {
        ("CAST(m.s2_l12 AS TEXT)", "m.s2_l12", "m.s2_l12 IS NOT NULL")
    } else if zoom < 15.5 {
        ("CAST(m.s2_l15 AS TEXT)", "m.s2_l15", "m.s2_l15 IS NOT NULL")
    } else if zoom < 17.5 {
        ("printf('%.4f:%.4f', m.gps_lat, m.gps_lon)", "printf('%.4f:%.4f', m.gps_lat, m.gps_lon)", "m.s2_l4 IS NOT NULL")
    } else {
        ("printf('%.5f:%.5f', m.gps_lat, m.gps_lon)", "printf('%.5f:%.5f', m.gps_lat, m.gps_lon)", "m.s2_l4 IS NOT NULL")
    }
}

#[tauri::command]
pub fn places_get_map_config(state: State<'_, AppState>) -> MapConfig {
    let pmtiles = resolve_resource(
        &state.app_support_dir,
        state.resources_dir.as_deref(),
        "assets/basemap-z0-6.pmtiles",
    );
    let glyphs = resolve_resource(
        &state.app_support_dir,
        state.resources_dir.as_deref(),
        "assets/glyphs/Open Sans Semibold/0-255.pbf",
    );
    let has_offline = pmtiles.exists() && glyphs.exists();
    let port = state.media_port;
    let tok = &state.media_token;
    MapConfig {
        has_offline_assets: has_offline,
        pmtiles_url: if has_offline {
            Some(asset_url(port, tok, "basemap-z0-6.pmtiles"))
        } else {
            None
        },
        glyphs_url: if has_offline {
            Some(asset_url(port, tok, "glyphs/{fontstack}/{range}.pbf"))
        } else {
            None
        },
        satellite_tile_url: maptile_template(port, tok, "satellite"),
        street_tile_url: maptile_template(port, tok, "street"),
        attribution_text: "Satellite © Apple Maps / Google · Street © CARTO / OpenStreetMap · Offline Vector © Natural Earth & GeoNames · MapLibre GL".to_string(),
        offline_only: std::env::var("FOTOSK_OFFLINE_ONLY").ok().as_deref() == Some("1"),
    }
}

#[tauri::command]
pub fn places_get_map_labels(
    state: State<'_, AppState>,
    bounds: MapBounds,
    zoom: f64,
) -> Result<Vec<MapCityLabel>, String> {
    let guard = state.gazetteer_db.lock().map_err(|e| e.to_string())?;
    let Some(ref gaz) = *guard else {
        return Ok(Vec::new());
    };
    let min_pop = if zoom < 3.5 {
        500_000
    } else if zoom < 5.5 {
        150_000
    } else if zoom < 8.0 {
        40_000
    } else {
        0
    };
    let mut stmt = gaz
        .prepare(
            "SELECT c.geoname_id, c.name, c.admin1_name, c.country_name, c.lat, c.lon, c.population
             FROM cities_rtree r JOIN cities c ON c.geoname_id = r.id
             WHERE r.min_lat >= ?1 AND r.max_lat <= ?2 AND r.min_lon >= ?3 AND r.max_lon <= ?4 AND c.population >= ?5
             ORDER BY c.population DESC LIMIT 85",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            params![bounds.min_lat, bounds.max_lat, bounds.min_lon, bounds.max_lon, min_pop],
            |r| {
                Ok(MapCityLabel {
                    geoname_id: r.get(0)?,
                    name: r.get(1)?,
                    region: r.get(2)?,
                    country: r.get(3)?,
                    lat: r.get(4)?,
                    lon: r.get(5)?,
                    population: r.get(6)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn places_search_locations(
    state: State<'_, AppState>,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<LocationSearchHit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let lim = limit.unwrap_or(12).clamp(1, 50);
    let mut hits = Vec::new();
    let lower = q.to_lowercase();
    let like = format!("%{lower}%");
    let prefix = format!("{lower}%");

    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(place_city, 'Unknown City'), COALESCE(place_region, ''), COALESCE(place_country, ''),
                        COUNT(*) AS cnt, AVG(gps_lat), AVG(gps_lon)
                 FROM media_items
                 WHERE is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND presence_state != 'missing' AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
                   AND (lower(COALESCE(place_city,'')) LIKE ?1 OR lower(COALESCE(place_region,'')) LIKE ?1 OR lower(COALESCE(place_country,'')) LIKE ?1)
                 GROUP BY place_country, place_region, place_city
                 ORDER BY cnt DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![&like, lim], |r| {
                let city: String = r.get(0)?;
                let region: String = r.get(1)?;
                let country: String = r.get(2)?;
                let cnt: i64 = r.get(3)?;
                let sub = [region, country].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
                Ok(LocationSearchHit {
                    name: city,
                    subtitle: sub,
                    lat: r.get(4)?,
                    lon: r.get(5)?,
                    source: "library".to_string(),
                    photo_count: Some(cnt),
                })
            })
            .map_err(|e| e.to_string())?;
        for h in rows.flatten() {
            hits.push(h);
        }
    }

    if let Ok(guard) = state.gazetteer_db.lock() {
        if let Some(ref gaz) = *guard {
            if let Ok(mut stmt) = gaz.prepare(
                "SELECT name, admin1_name, country_name, lat, lon
                 FROM cities
                 WHERE lower(ascii_name) LIKE ?1 OR lower(name) LIKE ?1 OR lower(country_name) LIKE ?1
                 ORDER BY (lower(ascii_name) = ?2) DESC, (lower(ascii_name) LIKE ?3) DESC, population DESC
                 LIMIT ?4",
            ) {
                if let Ok(rows) = stmt.query_map(params![&like, &lower, &prefix, lim], |r| {
                    let reg: String = r.get(1)?;
                    let ctry: String = r.get(2)?;
                    Ok(LocationSearchHit {
                        name: r.get(0)?,
                        subtitle: [reg, ctry].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", "),
                        lat: r.get(3)?,
                        lon: r.get(4)?,
                        source: "gazetteer".to_string(),
                        photo_count: None,
                    })
                }) {
                    for h in rows.flatten() {
                        if hits.len() < lim as usize {
                            hits.push(h);
                        }
                    }
                }
            }
        }
    }

    Ok(hits)
}

#[tauri::command]
pub fn places_get_clusters(
    state: State<'_, AppState>,
    bounds: MapBounds,
    zoom: f64,
    include_estimated: bool,
) -> Result<Vec<PlaceCluster>, String> {
    let (cell_expr, group_expr, s2_pred) = cluster_sql_parts(zoom);
    let geo_where = geo_filter_clause(include_estimated);
    let is_global = bounds.max_lat - bounds.min_lat >= 150.0 && bounds.max_lon - bounds.min_lon >= 300.0;
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;

    let sql = if is_global {
        format!(
            "SELECT {cell_expr}, COUNT(*), MIN(m.media_id), AVG(m.gps_lat), AVG(m.gps_lon),
                    MAX(CASE WHEN m.geo_source LIKE 'estimated_%' THEN 1 ELSE 0 END)
             FROM media_items m
             WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {s2_pred}
               AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
             GROUP BY {group_expr}"
        )
    } else {
        format!(
            "SELECT {cell_expr}, COUNT(*), MIN(m.media_id), AVG(m.gps_lat), AVG(m.gps_lon),
                    MAX(CASE WHEN m.geo_source LIKE 'estimated_%' THEN 1 ELSE 0 END)
             FROM media_rtree r CROSS JOIN media_items m ON m.rowid = r.rowid_ref
             WHERE r.min_lat >= ?1 AND r.max_lat <= ?2 AND r.min_lon >= ?3 AND r.max_lon <= ?4
               AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {s2_pred}
               AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
             GROUP BY {group_expr}"
        )
    };

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<PlaceCluster> {
        let cover_id: String = r.get(2)?;
        Ok(PlaceCluster {
            cell_id: r.get(0)?,
            count: r.get(1)?,
            cover_thumb_url: media_url(port, tok, &cover_id, "grid", false, None),
            cover_media_id: cover_id,
            lat: r.get(3)?,
            lon: r.get(4)?,
            has_estimated: r.get::<_, i64>(5)? != 0,
        })
    };

    let clusters = if is_global {
        stmt.query_map([], map_row)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect()
    } else {
        stmt.query_map(
            params![bounds.min_lat, bounds.max_lat, bounds.min_lon, bounds.max_lon],
            map_row,
        )
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect()
    };
    Ok(clusters)
}

#[tauri::command]
pub fn places_get_viewport_items(
    state: State<'_, AppState>,
    bounds: MapBounds,
    include_estimated: bool,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<PlacesTimelineItem>, String> {
    let geo_where = geo_filter_clause(include_estimated);
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let sql = format!(
        "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
                m.gps_lat, m.gps_lon, m.geo_source,
                CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
         FROM media_rtree r JOIN media_items m ON m.rowid = r.rowid_ref
         WHERE r.min_lat >= ?1 AND r.max_lat <= ?2 AND r.min_lon >= ?3 AND r.max_lon <= ?4
           AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND {geo_where}
         ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC LIMIT ?5 OFFSET ?6"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            params![
                bounds.min_lat,
                bounds.max_lat,
                bounds.min_lon,
                bounds.max_lon,
                limit.unwrap_or(200),
                offset.unwrap_or(0)
            ],
            |r| {
                let id: String = r.get(0)?;
                let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
                Ok(PlacesTimelineItem {
                    thumb_url: media_url(port, tok, &id, "grid", false, None),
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
                    lat: r.get(10)?,
                    lon: r.get(11)?,
                    geo_source: r.get(12)?,
                    stack_count: r.get::<_, i64>(13)?.max(1),
                })
            },
        )
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn places_get_directory(
    state: State<'_, AppState>,
    include_estimated: bool,
) -> Result<Vec<PlaceDirectoryEntry>, String> {
    let geo_where = geo_filter_clause(include_estimated);
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let sql = format!(
        "SELECT COALESCE(m.place_country, 'Unknown'), COALESCE(m.place_region, ''), COALESCE(m.place_city, 'Unknown City'),
                COUNT(*), AVG(m.gps_lat), AVG(m.gps_lon), MIN(m.media_id)
         FROM media_items m
         WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
         GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1 ASC, 3 ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let cid: String = r.get(6)?;
            Ok(PlaceDirectoryEntry {
                country: r.get(0)?,
                region: r.get(1)?,
                city: r.get(2)?,
                count: r.get(3)?,
                lat: r.get(4)?,
                lon: r.get(5)?,
                cover_thumb_url: media_url(port, tok, &cid, "grid", false, None),
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn places_get_city_items(
    state: State<'_, AppState>,
    country: String,
    city: String,
    include_estimated: bool,
    region: Option<String>,
) -> Result<Vec<PlacesTimelineItem>, String> {
    let geo_where = geo_filter_clause(include_estimated);
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let port = state.media_port;
    let tok = &state.media_token;
    let reg_clause = if region.is_some() {
        " AND COALESCE(m.place_region, '') = ?3"
    } else {
        ""
    };
    let sql = format!(
        "SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
                m.gps_lat, m.gps_lon, m.geo_source,
                CASE WHEN m.stack_id IS NOT NULL THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0) ELSE 1 END
         FROM media_items m
         WHERE m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.presence_state != 'missing' AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
           AND COALESCE(m.place_country, 'Unknown') = ?1 AND COALESCE(m.place_city, 'Unknown City') = ?2{reg_clause}
         ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<PlacesTimelineItem> {
        let id: String = r.get(0)?;
        let ar: f64 = r.get::<_, f64>(3).unwrap_or(1.0);
        Ok(PlacesTimelineItem {
            thumb_url: media_url(port, tok, &id, "grid", false, None),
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
            lat: r.get(10)?,
            lon: r.get(11)?,
            geo_source: r.get(12)?,
            stack_count: r.get::<_, i64>(13)?.max(1),
        })
    };
    let rows: Vec<PlacesTimelineItem> = if let Some(ref reg) = region {
        stmt.query_map(params![country, city, reg], map_row)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect()
    } else {
        stmt.query_map(params![country, city], map_row)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect()
    };
    Ok(rows)
}

#[tauri::command]
pub fn places_run_estimated(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let gaz_guard = state.gazetteer_db.lock().map_err(|e| e.to_string())?;

    let mut anchors: Vec<(i64, f64, f64, String, String, String)> = conn
        .prepare(
            "SELECT capture_ts_utc, gps_lat, gps_lon, COALESCE(place_country,''), COALESCE(place_region,''), COALESCE(place_city,'')
             FROM media_items
             WHERE is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND presence_state != 'missing' AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
               AND capture_ts_utc IS NOT NULL AND geo_source IN ('exif','quicktime','takeout_json','manual','extracted')
             ORDER BY capture_ts_utc ASC",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();
    anchors.sort_by_key(|a| a.0);

    let targets: Vec<(i64, String, Option<i64>, String)> = conn
        .prepare(
            "SELECT rowid, media_id, capture_ts_utc, relative_path
             FROM media_items
             WHERE is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND presence_state != 'missing' AND (gps_lat IS NULL OR gps_lon IS NULL)",
        )
        .ok()
        .and_then(|mut s| {
            s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
        })
        .unwrap_or_default();

    let mut temporal_count = 0i64;
    let mut folder_count = 0i64;
    let six_h_ms = 6 * 3600 * 1000i64;
    let day_ms = 24 * 3600 * 1000i64;

    for (rowid, mid, cap_ts, rel_path) in targets {
        let mut applied: Option<(f64, f64, String, String, String, &'static str, f64)> = None;

        if let Some(ts) = cap_ts {
            if !anchors.is_empty() {
                let pos = anchors.partition_point(|a| a.0 < ts);
                let prev = pos.checked_sub(1).and_then(|i| anchors.get(i));
                let next = anchors.get(pos);
                match (prev, next) {
                    (Some(p), Some(n)) if (ts - p.0) <= day_ms && (n.0 - ts) <= day_ms => {
                        let span = ((n.0 - p.0).max(1)) as f64;
                        let t = ((ts - p.0) as f64) / span;
                        let la = p.1 * (1.0 - t) + n.1 * t;
                        let lo = p.2 * (1.0 - t) + n.2 * t;
                        let use_p = t < 0.5;
                        let ref_a = if use_p { p } else { n };
                        applied = Some((la, lo, ref_a.3.clone(), ref_a.4.clone(), ref_a.5.clone(), "estimated_temporal", 0.55));
                    }
                    (Some(p), _) if (ts - p.0) <= six_h_ms => {
                        applied = Some((p.1, p.2, p.3.clone(), p.4.clone(), p.5.clone(), "estimated_temporal", 0.48));
                    }
                    (_, Some(n)) if (n.0 - ts) <= six_h_ms => {
                        applied = Some((n.1, n.2, n.3.clone(), n.4.clone(), n.5.clone(), "estimated_temporal", 0.48));
                    }
                    _ => {}
                }
            }
        }

        if applied.is_none() {
            if let Some(ref gaz) = *gaz_guard {
                let segments: Vec<&str> = rel_path
                    .split('/')
                    .filter(|s| s.len() >= 4 && !s.contains('.'))
                    .collect();
                for seg in segments.into_iter().rev() {
                    let tokens: Vec<String> = seg
                        .split(|c: char| !c.is_alphabetic())
                        .filter(|w| w.len() >= 4)
                        .map(|w| w.to_lowercase())
                        .collect();
                    for tok in tokens {
                        if let Ok(hit) = gaz.query_row(
                            "SELECT lat, lon, country_name, admin1_name, name FROM cities WHERE lower(ascii_name) = ?1 AND population >= 15000 ORDER BY population DESC LIMIT 1",
                            [&tok],
                            |r| Ok((r.get::<_, f64>(0)?, r.get::<_, f64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)),
                        ) {
                            applied = Some((hit.0, hit.1, hit.2, hit.3, hit.4, "estimated_folder", 0.38));
                            break;
                        }
                    }
                    if applied.is_some() {
                        break;
                    }
                }
            }
        }

        if let Some((la, lo, country, region, city, src, conf)) = applied {
            let s2 = fotosk_core::compute_s2_levels(la, lo);
            let _ = conn.execute(
                "UPDATE media_items SET gps_lat = ?1, gps_lon = ?2, geo_source = ?3, geo_confidence = ?4,
                 place_country = CASE WHEN ?5 != '' THEN ?5 ELSE place_country END,
                 place_region = CASE WHEN ?6 != '' THEN ?6 ELSE place_region END,
                 place_city = CASE WHEN ?7 != '' THEN ?7 ELSE place_city END,
                 s2_l4 = ?8, s2_l8 = ?9, s2_l12 = ?10, s2_l15 = ?11
                 WHERE media_id = ?12",
                params![la, lo, src, conf, country, region, city, s2.s2_l4, s2.s2_l8, s2.s2_l12, s2.s2_l15, &mid],
            );
            let _ = conn.execute(
                "INSERT OR REPLACE INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?1, ?2, ?2, ?3, ?3)",
                params![rowid, la, lo],
            );
            crate::commands_timeline::rebuild_fts_row(&conn, &mid);
            if src == "estimated_temporal" {
                temporal_count += 1;
            } else {
                folder_count += 1;
            }
        }
    }

    Ok(serde_json::json!({ "temporalCount": temporal_count, "folderCount": folder_count }))
}

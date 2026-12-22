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
                 WHERE is_trashed = 0 AND is_hidden_companion = 0 AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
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
             WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND {s2_pred}
               AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
             GROUP BY {group_expr}"
        )
    } else {
        format!(
            "SELECT {cell_expr}, COUNT(*), MIN(m.media_id), AVG(m.gps_lat), AVG(m.gps_lon),
                    MAX(CASE WHEN m.geo_source LIKE 'estimated_%' THEN 1 ELSE 0 END)
             FROM media_rtree r CROSS JOIN media_items m ON m.rowid = r.rowid_ref
             WHERE r.min_lat >= ?1 AND r.max_lat <= ?2 AND r.min_lon >= ?3 AND r.max_lon <= ?4
               AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND {s2_pred}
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
           AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND {geo_where}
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
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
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
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL AND {geo_where}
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
pub fn places_run_estimated(_state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "temporalCount": 0, "folderCount": 0 }))
}

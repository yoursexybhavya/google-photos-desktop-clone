use crate::db::{open_readonly_library_db, resolve_resource};
use crate::helper::HelperClient;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tower_http::cors::{Any, CorsLayer};

const TRANSPARENT_TILE_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0B, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x60, 0x00, 0x02, 0x00,
    0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
    0xAE, 0x42, 0x60, 0x82,
];

#[derive(Clone)]
pub struct MediaServerState {
    pub app_support_dir: PathBuf,
    pub resources_dir: Option<PathBuf>,
    pub token: String,
    pub helper: HelperClient,
    pub http_client: reqwest::Client,
    pub mapkit_session: Arc<tokio::sync::Mutex<Option<AppleSession>>>,
    pub mapkit_refresh_lock: Arc<tokio::sync::Mutex<()>>,
    pub edited_media_ids: Arc<Mutex<HashSet<String>>>,
}

#[derive(Clone)]
pub struct AppleSession {
    pub domain: String,
    pub path_template: String,
    pub fetched_at_ms: u128,
}

#[derive(Deserialize)]
pub struct MediaQuery {
    tier: Option<String>,
    raw: Option<String>,
    unedited: Option<String>,
    token: Option<String>,
}

#[derive(Deserialize)]
pub struct TokenQuery {
    token: Option<String>,
}

pub fn shard_for_id(id: &str) -> String {
    id.chars().take(2).collect::<String>().to_lowercase()
}

pub fn thumb_cache_path(app_support_dir: &Path, media_id: &str, tier: &str) -> PathBuf {
    app_support_dir
        .join("cache")
        .join(tier)
        .join(shard_for_id(media_id))
        .join(format!("{media_id}.jpg"))
}

pub fn face_cache_path(app_support_dir: &Path, face_id: &str) -> PathBuf {
    app_support_dir
        .join("cache")
        .join("faces")
        .join(shard_for_id(face_id))
        .join(format!("{face_id}.jpg"))
}

pub fn transcode_cache_path(app_support_dir: &Path, media_id: &str) -> PathBuf {
    app_support_dir
        .join("cache")
        .join("transcode")
        .join(shard_for_id(media_id))
        .join(format!("{media_id}.mp4"))
}

pub fn media_url(port: u16, token: &str, media_id: &str, tier: &str, unedited: bool, version: Option<i64>) -> String {
    let mut url = format!(
        "http://127.0.0.1:{port}/media/{}?tier={tier}&token={token}",
        urlencoding::encode(media_id)
    );
    if unedited {
        url.push_str("&unedited=1");
    }
    if let Some(v) = version {
        url.push_str(&format!("&v={v}"));
    }
    url
}

pub fn studio_media_url(port: u16, token: &str, studio_id: &str, tier: &str, unedited: bool, version: Option<i64>) -> String {
    let mut url = format!(
        "http://127.0.0.1:{port}/studio-media/{}?tier={tier}&token={token}",
        urlencoding::encode(studio_id)
    );
    if unedited {
        url.push_str("&unedited=1");
    }
    if let Some(v) = version {
        url.push_str(&format!("&v={v}"));
    }
    url
}

pub fn face_url(port: u16, token: &str, face_id: &str) -> String {
    format!(
        "http://127.0.0.1:{port}/faces/{}?token={token}",
        urlencoding::encode(face_id)
    )
}

pub fn asset_url(port: u16, token: &str, rel_path: &str) -> String {
    format!("http://127.0.0.1:{port}/assets/{rel_path}?token={token}")
}

pub fn maptile_template(port: u16, token: &str, layer: &str) -> String {
    format!("http://127.0.0.1:{port}/maptile/{layer}/{{z}}/{{x}}/{{y}}?token={token}")
}

pub fn pick_cached_cover_id(app_support_dir: &Path, candidate_ids: &[String]) -> Option<String> {
    if candidate_ids.is_empty() {
        return None;
    }
    let paths: Vec<String> = candidate_ids
        .iter()
        .map(|id| thumb_cache_path(app_support_dir, id, "grid").to_string_lossy().into_owned())
        .collect();
    let exists = fotosk_core::filter_existing_files_batch(&paths);
    if let Some(idx) = exists.iter().position(|&b| b) {
        return candidate_ids.get(idx).cloned();
    }
    candidate_ids.first().cloned()
}

pub async fn start_media_server(
    app_support_dir: PathBuf,
    resources_dir: Option<PathBuf>,
    helper: HelperClient,
) -> Result<(u16, String), String> {
    let token = uuid::Uuid::new_v4().simple().to_string() + &uuid::Uuid::new_v4().simple().to_string();
    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let mut initial_edited = HashSet::new();
    if let Ok(conn) = open_readonly_library_db(&app_support_dir) {
        if let Ok(mut stmt) = conn.prepare("SELECT media_id FROM media_items WHERE edited_preview_path IS NOT NULL") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for id in rows.flatten() {
                    initial_edited.insert(id);
                }
            }
        }
    }

    let state = MediaServerState {
        app_support_dir,
        resources_dir,
        token: token.clone(),
        helper,
        http_client,
        mapkit_session: Arc::new(tokio::sync::Mutex::new(None)),
        mapkit_refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
        edited_media_ids: Arc::new(Mutex::new(initial_edited)),
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::HEAD, Method::OPTIONS])
        .allow_headers(Any);

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/diag", axum::routing::post(diag_handler))
        .route("/media/:id", get(media_handler))
        .route("/studio-media/:id", get(studio_media_handler))
        .route("/faces/:face_id", get(face_handler))
        .route("/assets/*path", get(asset_handler))
        .route("/maptile/:layer/:z/:x/:y", get(maptile_handler))
        .layer(cors.clone())
        .with_state(state.clone());

    if std::env::var("GPHOTOS_UI_AUDIT").ok().as_deref() == Some("1") {
        let app_diag = Router::new()
            .route("/diag", axum::routing::post(diag_handler))
            .layer(cors)
            .with_state(state);
        let diag_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind diag server: {e}"))?;
        let diag_port = diag_listener.local_addr().map_err(|e| e.to_string())?.port();
        let _ = std::fs::write(std::env::temp_dir().join("fotosk-diag-port.txt"), diag_port.to_string());
        tokio::spawn(async move {
            let _ = axum::serve(diag_listener, app_diag).await;
        });
    } else {
        drop(state);
        drop(cors);
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind media server: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok((port, token))
}

fn check_token(state: &MediaServerState, headers: &HeaderMap, query_token: Option<&str>) -> bool {
    let provided = query_token.or_else(|| {
        headers
            .get("x-media-token")
            .and_then(|v| v.to_str().ok())
    });
    provided == Some(state.token.as_str())
}

async fn health_handler() -> impl IntoResponse {
    (StatusCode::OK, axum::Json(json!({ "ok": true, "rust": true })))
}

async fn diag_handler(
    State(state): State<MediaServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return StatusCode::UNAUTHORIZED;
    }
    let msg = String::from_utf8_lossy(&body).to_string();
    eprintln!("[SYNC_UI_DIAG] {msg}");
    let p = state.app_support_dir.join("ui-runtime.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
        use std::io::Write;
        let _ = f.write_all(format!("[{}] [sync_diag] {msg}\n", chrono::Utc::now().to_rfc3339()).as_bytes());
    }
    StatusCode::OK
}

async fn resolve_media_source_path(
    state: &MediaServerState,
    media_id: &str,
    mp: &str,
    rel_path: &str,
) -> Option<PathBuf> {
    if crate::commands_cloud::parse_cloud_mount_path(mp).is_some() {
        return crate::commands_cloud::materialize_cloud_source_if_needed(
            &state.app_support_dir,
            state.resources_dir.as_deref(),
            media_id,
            mp,
            rel_path,
        )
        .await;
    }
    let src = if mp == "/" {
        PathBuf::from(format!("/{rel_path}"))
    } else {
        PathBuf::from(mp).join(rel_path)
    };
    if src.exists() {
        Some(src)
    } else {
        None
    }
}

fn stream_file_response(headers: &HeaderMap, file_path: &Path, mime_type: &str, cache_control: &str) -> Response {
    let Ok(mut file) = std::fs::File::open(file_path) else {
        return (StatusCode::NOT_FOUND, "not_found").into_response();
    };
    let Ok(meta) = file.metadata() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "stat_failed").into_response();
    };
    let total = meta.len();

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let parts: Vec<&str> = spec.split('-').collect();
            if parts.len() == 2 {
                let start: u64 = parts[0].parse().unwrap_or(0);
                let end: u64 = if parts[1].is_empty() {
                    total.saturating_sub(1)
                } else {
                    parts[1].parse::<u64>().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))
                };
                if start <= end && start < total {
                    let len = end - start + 1;
                    let mut buf = vec![0u8; len as usize];
                    if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut buf).is_ok() {
                        return Response::builder()
                            .status(StatusCode::PARTIAL_CONTENT)
                            .header(header::CONTENT_TYPE, mime_type)
                            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
                            .header(header::ACCEPT_RANGES, "bytes")
                            .header(header::CONTENT_LENGTH, len.to_string())
                            .header(header::CACHE_CONTROL, cache_control)
                            .body(Body::from(buf))
                            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                    }
                }
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
            }
        }
    }

    let bytes = std::fs::read(file_path).unwrap_or_default();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::CONTENT_LENGTH, bytes.len().to_string())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, cache_control)
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn studio_media_handler(
    State(state): State<MediaServerState>,
    AxumPath(studio_id): AxumPath<String>,
    Query(q): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let tier = q.tier.as_deref().unwrap_or("grid");
    let unedited = q.unedited.as_deref() == Some("1");
    let lookup = open_readonly_library_db(&state.app_support_dir).ok().and_then(|conn| {
        conn.query_row(
            "SELECT source_path, media_type, sniffed_mime, edited_preview_path FROM studio_items WHERE studio_id = ?1",
            [&studio_id],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?)),
        )
        .ok()
    });
    let Some((src_path, media_type, sniffed_mime, edited_preview)) = lookup else {
        return (StatusCode::NOT_FOUND, "studio_item_not_found").into_response();
    };
    if !unedited && tier != "original" {
        if let Some(ep) = edited_preview {
            let p = PathBuf::from(ep);
            if p.exists() {
                return stream_file_response(&headers, &p, "image/jpeg", "private, no-cache");
            }
        }
    }
    let Some(sp) = src_path else {
        return (StatusCode::NOT_FOUND, "source_missing").into_response();
    };
    let src = PathBuf::from(sp);
    if !src.exists() {
        return (StatusCode::NOT_FOUND, "source_missing").into_response();
    }
    if tier == "original" {
        return stream_file_response(&headers, &src, &sniffed_mime, "private, max-age=3600");
    }
    let cache_id = format!("st_{studio_id}");
    let out_path = thumb_cache_path(&state.app_support_dir, &cache_id, tier);
    if out_path.exists() {
        return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
    }
    if let Some(p) = out_path.parent() {
        std::fs::create_dir_all(p).ok();
    }
    let max_edge = if tier == "grid" { 420 } else { 1800 };
    let quality = if tier == "grid" { 0.80 } else { 0.88 };
    if media_type != "video" && fotosk_core::supports_fast_rust_thumb(&src.to_string_lossy(), Some(&sniffed_mime)) {
        let src_s = src.to_string_lossy().to_string();
        let dst_s = out_path.to_string_lossy().to_string();
        if tokio::task::spawn_blocking(move || fotosk_core::generate_fast_thumbnail(&src_s, &dst_s, max_edge, (quality * 100.0) as u8, 1))
            .await
            .map(|r| r.is_ok())
            .unwrap_or(false)
            && out_path.exists()
        {
            return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
        }
    }
    let _ = state
        .helper
        .call(
            "thumb",
            json!({
                "sourcePath": src.to_string_lossy(),
                "outputPath": out_path.to_string_lossy(),
                "maxEdgePx": max_edge,
                "quality": quality,
                "mediaType": media_type,
                "orientation": 1,
                "sniffedMime": sniffed_mime
            }),
        )
        .await;
    if out_path.exists() {
        return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
    }
    (StatusCode::INTERNAL_SERVER_ERROR, "studio_thumb_failed").into_response()
}

async fn face_handler(
    State(state): State<MediaServerState>,
    AxumPath(raw_id): AxumPath<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let clean: String = raw_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if clean.is_empty() {
        return (StatusCode::NOT_FOUND, "face_not_found").into_response();
    }
    let p = face_cache_path(&state.app_support_dir, &clean);
    if !p.exists() {
        return (StatusCode::NOT_FOUND, "face_not_found").into_response();
    }
    stream_file_response(&headers, &p, "image/jpeg", "private, max-age=86400")
}

async fn asset_handler(
    State(state): State<MediaServerState>,
    AxumPath(rel_path): AxumPath<String>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let sanitized = rel_path.trim_start_matches('/');
    if sanitized.contains("..") {
        return (StatusCode::BAD_REQUEST, "invalid_path").into_response();
    }
    let resolved = resolve_resource(
        &state.app_support_dir,
        state.resources_dir.as_deref(),
        &format!("assets/{sanitized}"),
    );
    if !resolved.is_file() {
        return (StatusCode::NOT_FOUND, "asset_not_found").into_response();
    }
    let mime = if sanitized.ends_with(".pmtiles") {
        "application/octet-stream"
    } else if sanitized.ends_with(".pbf") {
        "application/x-protobuf"
    } else {
        "application/json"
    };
    stream_file_response(&headers, &resolved, mime, "public, max-age=86400")
}

async fn media_handler(
    State(state): State<MediaServerState>,
    AxumPath(media_id): AxumPath<String>,
    Query(q): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let tier = q.tier.as_deref().unwrap_or("grid");
    let unedited = q.unedited.as_deref() == Some("1");
    let raw = q.raw.as_deref() == Some("1");

    if tier == "grid" || tier == "preview" {
        let edit_path = state.app_support_dir.join("edits").join(format!("{media_id}.jpg"));
        if !unedited && edit_path.exists() {
            return stream_file_response(&headers, &edit_path, "image/jpeg", "private, no-cache");
        }
        if tier == "grid" {
            let fast = thumb_cache_path(&state.app_support_dir, &media_id, "grid");
            if fast.exists() {
                return stream_file_response(&headers, &fast, "image/jpeg", "private, max-age=86400");
            }
        }

        let out_path = thumb_cache_path(&state.app_support_dir, &media_id, tier);
        if out_path.exists() && !(tier == "preview" && !unedited) {
            return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
        }

        let lookup = open_readonly_library_db(&state.app_support_dir).ok().and_then(|conn| {
            conn.query_row(
                "SELECT m.relative_path, m.media_type, m.sniffed_mime, m.exif_orientation, m.edited_preview_path, v.last_mount_path, v.is_online
                 FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id WHERE m.media_id = ?1",
                [&media_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, i64>(6)?,
                    ))
                },
            )
            .ok()
        });

        let Some((rel_path, media_type, sniffed_mime, orientation, edited_preview_path, mount_path, is_online)) = lookup else {
            return (StatusCode::NOT_FOUND, "media_not_found").into_response();
        };

        if !unedited {
            if let Some(ep) = edited_preview_path {
                let p = PathBuf::from(ep);
                if p.exists() {
                    return stream_file_response(&headers, &p, "image/jpeg", "private, no-cache");
                }
            }
        }

        if out_path.exists() {
            return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
        }

        if is_online == 0 || mount_path.is_none() {
            if tier == "preview" {
                let grid_fb = thumb_cache_path(&state.app_support_dir, &media_id, "grid");
                if grid_fb.exists() {
                    return stream_file_response(&headers, &grid_fb, "image/jpeg", "no-cache");
                }
            }
            return (StatusCode::NOT_FOUND, "drive_offline").into_response();
        }

        let mp = mount_path.unwrap();
        let Some(src) = resolve_media_source_path(&state, &media_id, &mp, &rel_path).await else {
            return (StatusCode::NOT_FOUND, "source_missing").into_response();
        };

        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        let max_edge = if tier == "grid" { 384 } else { 1600 };
        let quality: f64 = if tier == "grid" { 0.78 } else { 0.86 };
        let q_u8 = (quality * 100.0).round() as u8;

        // Fast native Rust decode + resize + EXIF orientation + DCT pHash path for standard photos
        if media_type != "video" && fotosk_core::supports_fast_rust_thumb(&src.to_string_lossy(), Some(&sniffed_mime)) {
            let src_s = src.to_string_lossy().to_string();
            let dst_s = out_path.to_string_lossy().to_string();
            let orient_u = orientation.max(1) as u32;
            if let Ok(Ok(fast)) = tokio::task::spawn_blocking(move || {
                fotosk_core::generate_fast_thumbnail(&src_s, &dst_s, max_edge as u32, q_u8, orient_u)
            })
            .await
            {
                if fast.phash64 != 0 && out_path.exists() {
                    let app_s = state.app_support_dir.clone();
                    let mid_c = media_id.clone();
                    let ph = fast.phash64;
                    tokio::task::spawn_blocking(move || {
                        if let Ok(wconn) = crate::db::open_library_db(&app_s) {
                            let _ = wconn.execute(
                                "UPDATE media_items SET phash_64 = ?1 WHERE media_id = ?2 AND phash_64 IS NULL",
                                rusqlite::params![ph, &mid_c],
                            );
                        }
                    });
                }
                if out_path.exists() {
                    return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
                }
            }
        }

        let res = state
            .helper
            .call(
                "thumb",
                json!({
                    "sourcePath": src.to_string_lossy(),
                    "outputPath": out_path.to_string_lossy(),
                    "maxEdgePx": max_edge,
                    "quality": quality,
                    "mediaType": media_type,
                    "orientation": orientation,
                    "sniffedMime": sniffed_mime
                }),
            )
            .await;

        if res.is_ok() && out_path.exists() {
            return stream_file_response(&headers, &out_path, "image/jpeg", "private, max-age=86400");
        }
        return (StatusCode::INTERNAL_SERVER_ERROR, "thumb_failed").into_response();
    }

    if tier == "original" {
        let lookup = open_readonly_library_db(&state.app_support_dir).ok().and_then(|conn| {
            conn.query_row(
                "SELECT m.relative_path, m.media_type, m.sniffed_mime, v.last_mount_path, v.is_online
                 FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id WHERE m.media_id = ?1",
                [&media_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                },
            )
            .ok()
        });
        let Some((rel_path, media_type, sniffed_mime, mount_path, is_online)) = lookup else {
            return (StatusCode::NOT_FOUND, "media_not_found").into_response();
        };

        if is_online == 0 || mount_path.is_none() {
            let pv = thumb_cache_path(&state.app_support_dir, &media_id, "preview");
            if pv.exists() {
                return stream_file_response(&headers, &pv, "image/jpeg", "no-cache");
            }
            let gr = thumb_cache_path(&state.app_support_dir, &media_id, "grid");
            if gr.exists() {
                return stream_file_response(&headers, &gr, "image/jpeg", "no-cache");
            }
            return (StatusCode::NOT_FOUND, "drive_offline").into_response();
        }

        let mp = mount_path.unwrap();
        let Some(src) = resolve_media_source_path(&state, &media_id, &mp, &rel_path).await else {
            return (StatusCode::NOT_FOUND, "source_missing").into_response();
        };

        if media_type == "video" && !raw {
            let tc = transcode_cache_path(&state.app_support_dir, &media_id);
            if tc.exists() {
                return stream_file_response(&headers, &tc, "video/mp4", "private, max-age=3600");
            }
            let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            // Apple WKWebView/AVFoundation supports MP4, M4V, WebM, and QuickTime MOV (H.264/HEVC) natively with Range seeking
            if matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "mov") {
                let mime = if ext == "mov" { "video/quicktime" } else { &sniffed_mime };
                return stream_file_response(&headers, &src, mime, "private, max-age=3600");
            }
            if let Some(parent) = tc.parent() {
                std::fs::create_dir_all(parent).ok();
            }
            let ffmpeg_bin = state
                .resources_dir
                .as_ref()
                .map(|r| r.join("bin/ffmpeg"))
                .filter(|p| p.exists())
                .unwrap_or_else(|| PathBuf::from("ffmpeg"));
            let src_c = src.clone();
            let tc_c = tc.clone();
            let tmp = tc.with_extension("part.mp4");
            let tmp_c = tmp.clone();
            let ok = tokio::task::spawn_blocking(move || {
                let st = std::process::Command::new(ffmpeg_bin)
                    .args([
                        "-y", "-i", &src_c.to_string_lossy(),
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
                        "-movflags", "+faststart",
                        &tmp_c.to_string_lossy(),
                    ])
                    .status();
                if st.map(|s| s.success()).unwrap_or(false) && tmp_c.exists() {
                    let _ = std::fs::rename(&tmp_c, &tc_c);
                    true
                } else {
                    false
                }
            })
            .await
            .unwrap_or(false);
            if ok && tc.exists() {
                return stream_file_response(&headers, &tc, "video/mp4", "private, max-age=3600");
            }
            return stream_file_response(&headers, &src, &sniffed_mime, "private, max-age=3600");
        }

        let web_ok = matches!(sniffed_mime.as_str(), "image/jpeg" | "image/png" | "image/gif" | "image/webp");
        if !raw && media_type != "video" && !web_ok {
            let full = state.app_support_dir.join("cache/fullview").join(format!("{media_id}.jpg"));
            if !full.exists() {
                if let Some(p) = full.parent() {
                    std::fs::create_dir_all(p).ok();
                }
                let _ = state
                    .helper
                    .call(
                        "thumb",
                        json!({
                            "sourcePath": src.to_string_lossy(),
                            "outputPath": full.to_string_lossy(),
                            "maxEdgePx": 2400,
                            "quality": 0.9,
                            "mediaType": media_type,
                            "orientation": 1,
                            "sniffedMime": sniffed_mime
                        }),
                    )
                    .await;
            }
            if full.exists() {
                return stream_file_response(&headers, &full, "image/jpeg", "private, max-age=3600");
            }
        }
        return stream_file_response(&headers, &src, &sniffed_mime, "private, max-age=3600");
    }

    (StatusCode::BAD_REQUEST, "invalid_tier").into_response()
}

fn write_tile_atomic(path: &Path, data: &[u8]) {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).ok();
    }
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, data).is_ok() {
        let _ = std::fs::rename(tmp, path);
    }
}

async fn get_apple_session(state: &MediaServerState, force: bool) -> Option<AppleSession> {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    if !force {
        let guard = state.mapkit_session.lock().await;
        if let Some(s) = guard.as_ref() {
            if now_ms.saturating_sub(s.fetched_at_ms) < 20 * 60 * 1000 {
                return Some(s.clone());
            }
        }
    }
    let _refresh_guard = state.mapkit_refresh_lock.lock().await;
    if !force {
        let guard = state.mapkit_session.lock().await;
        if let Some(s) = guard.as_ref() {
            if now_ms.saturating_sub(s.fetched_at_ms) < 20 * 60 * 1000 {
                return Some(s.clone());
            }
        }
    }
    let ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
    let tok = state
        .http_client
        .get("https://duckduckgo.com/local.js?get_mk_token=1")
        .header("User-Agent", ua)
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()?;
    let tok = tok.trim();
    if tok.len() < 40 {
        return None;
    }
    let boot: serde_json::Value = state
        .http_client
        .get("https://cdn.apple-mapkit.com/ma/bootstrap?apiVersion=2&mkjsVersion=5.78.1&poi=1")
        .header("Authorization", format!("Bearer {tok}"))
        .header("Origin", "https://duckduckgo.com")
        .header("Referer", "https://duckduckgo.com/")
        .header("User-Agent", ua)
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let sources = boot.get("tileSources")?.as_array()?;
    let sat = sources
        .iter()
        .find(|s| s.get("tileSource").and_then(|v| v.as_str()) == Some("satellite"))?;
    let domain = sat.get("domains")?.as_array()?.first()?.as_str()?.to_string();
    let path_template = sat.get("path")?.as_str()?.to_string();
    let session = AppleSession {
        domain,
        path_template,
        fetched_at_ms: now_ms,
    };
    let mut guard = state.mapkit_session.lock().await;
    *guard = Some(session.clone());
    Some(session)
}

fn build_apple_tile_url(sess: &AppleSession, z: u32, x: u32, y: u32) -> String {
    let url_path = sess
        .path_template
        .replace("{{tileSizeIndex}}", "2")
        .replace("{tileSizeIndex}", "2")
        .replace("{{resolution}}", "1")
        .replace("{resolution}", "1")
        .replace("{{z}}", &z.to_string())
        .replace("{z}", &z.to_string())
        .replace("{{x}}", &x.to_string())
        .replace("{x}", &x.to_string())
        .replace("{{y}}", &y.to_string())
        .replace("{y}", &y.to_string())
        .replace("{{scale}}", "2")
        .replace("{scale}", "2");
    format!("https://{}{url_path}", sess.domain)
}

fn is_valid_jpeg(bytes: &[u8]) -> bool {
    bytes.len() > 300 && bytes[0] == 0xFF && bytes[1] == 0xD8
}

async fn maptile_handler(
    State(state): State<MediaServerState>,
    AxumPath((layer, z, x, y)): AxumPath<(String, u32, u32, u32)>,
    Query(q): Query<TokenQuery>,
    headers: HeaderMap,
) -> Response {
    if !check_token(&state, &headers, q.token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let max_coord = 1u32.checked_shl(z.min(21)).unwrap_or(0);
    if z > 20 || x >= max_coord || y >= max_coord {
        return (StatusCode::NOT_FOUND, "out_of_bounds").into_response();
    }

    let offline = std::env::var("FOTOSK_OFFLINE_ONLY").ok().as_deref() == Some("1");
    if layer == "street" {
        let p = state
            .app_support_dir
            .join(format!("cache/maptiles-v5/street/{z}/{x}/{y}.png"));
        if p.exists() {
            let bytes = std::fs::read(&p).unwrap_or_default();
            if bytes.len() > 100 && bytes.starts_with(b"\x89PNG") {
                return ([
                    (header::CONTENT_TYPE, "image/png"),
                    (header::CACHE_CONTROL, "public, max-age=2592000"),
                ], bytes).into_response();
            }
            let _ = std::fs::remove_file(&p);
        }
        if !offline {
            for url in [
                format!("https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png"),
                format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png"),
            ] {
                if let Ok(resp) = state
                    .http_client
                    .get(&url)
                    .header("User-Agent", "FOTOSK/1.0")
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(bytes) = resp.bytes().await {
                            if bytes.len() > 100 && bytes.starts_with(b"\x89PNG") {
                                write_tile_atomic(&p, &bytes);
                                return ([
                                    (header::CONTENT_TYPE, "image/png"),
                                    (header::CACHE_CONTROL, "public, max-age=2592000"),
                                ], bytes.to_vec()).into_response();
                            }
                        }
                    }
                }
            }
        }
        return ([(header::CONTENT_TYPE, "image/png")], TRANSPARENT_TILE_PNG).into_response();
    }

    let apple_cache = state
        .app_support_dir
        .join(format!("cache/maptiles-v5/apple_sat/{z}/{x}/{y}.jpg"));
    if apple_cache.exists() {
        let bytes = std::fs::read(&apple_cache).unwrap_or_default();
        if is_valid_jpeg(&bytes) {
            return ([
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "public, max-age=2592000"),
            ], bytes).into_response();
        }
        let _ = std::fs::remove_file(&apple_cache);
    }

    let google_cache = state
        .app_support_dir
        .join(format!("cache/maptiles-v5/google_sat_2x/{z}/{x}/{y}.jpg"));
    if !offline {
        let apple_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
        for attempt in 0..2 {
            if let Some(sess) = get_apple_session(&state, attempt > 0).await {
                let url = build_apple_tile_url(&sess, z, x, y);
                if let Ok(resp) = state
                    .http_client
                    .get(&url)
                    .header("User-Agent", apple_ua)
                    .header("Origin", "https://duckduckgo.com")
                    .header("Referer", "https://duckduckgo.com/")
                    .send()
                    .await
                {
                    let status = resp.status();
                    if (status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN) && attempt == 0 {
                        continue;
                    }
                    if status.is_success() {
                        if let Ok(bytes) = resp.bytes().await {
                            if is_valid_jpeg(&bytes) {
                                write_tile_atomic(&apple_cache, &bytes);
                                return ([
                                    (header::CONTENT_TYPE, "image/jpeg"),
                                    (header::CACHE_CONTROL, "public, max-age=2592000"),
                                ], bytes.to_vec()).into_response();
                            }
                        }
                    }
                }
            }
            break;
        }

        if google_cache.exists() {
            let bytes = std::fs::read(&google_cache).unwrap_or_default();
            if is_valid_jpeg(&bytes) {
                return ([
                    (header::CONTENT_TYPE, "image/jpeg"),
                    (header::CACHE_CONTROL, "public, max-age=604800"),
                ], bytes).into_response();
            }
            let _ = std::fs::remove_file(&google_cache);
        }

        let shard = (x + y) % 4;
        let g_url = format!("https://mt{shard}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}&scale=2");
        if let Ok(resp) = state
            .http_client
            .get(&g_url)
            .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if is_valid_jpeg(&bytes) {
                        write_tile_atomic(&google_cache, &bytes);
                        return ([
                            (header::CONTENT_TYPE, "image/jpeg"),
                            (header::CACHE_CONTROL, "public, max-age=2592000"),
                        ], bytes.to_vec()).into_response();
                    }
                }
            }
        }
    } else if google_cache.exists() {
        let bytes = std::fs::read(&google_cache).unwrap_or_default();
        if is_valid_jpeg(&bytes) {
            return ([
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, "public, max-age=604800"),
            ], bytes).into_response();
        }
    }

    (StatusCode::NOT_FOUND, "tile_unavailable").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apple_tile_url_expands_double_braces() {
        let sess = AppleSession {
            domain: "sat-cdn.apple-mapkit.com".to_string(),
            path_template: "/tile?style=7&size={{tileSizeIndex}}&scale={{resolution}}&z={{z}}&x={{x}}&y={{y}}&v=10491".to_string(),
            fetched_at_ms: 0,
        };
        let url = build_apple_tile_url(&sess, 12, 2878, 1723);
        assert_eq!(
            url,
            "https://sat-cdn.apple-mapkit.com/tile?style=7&size=2&scale=1&z=12&x=2878&y=1723&v=10491"
        );
        assert!(!url.contains('{'));
        assert!(!is_valid_jpeg(&[0x89, 0x50, 0x4E, 0x47]));
    }
}

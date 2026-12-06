import fs from 'node:fs';
import path from 'node:path';
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  MapBounds,
  MapConfig,
  MediaType,
  PlaceCluster,
  PlaceDirectoryEntry,
  PlacesTimelineItem,
} from '../../shared/platform-bridge';
import { LocalMediaServer } from '../media-server';
import { resolveAppResource } from '../db/database';
import { OfflineGazetteer, populatePlaceMetadata } from '../geo/gazetteer';
import { estimateMissingLocations } from '../geo/estimated-location';

function s2ColumnForZoom(zoom: number): 's2_l4' | 's2_l8' | 's2_l12' | 's2_l15' {
  if (zoom < 4) return 's2_l4';
  if (zoom < 8) return 's2_l8';
  if (zoom < 12) return 's2_l12';
  return 's2_l15';
}

function geoFilterClause(includeEstimated: boolean): string {
  return includeEstimated
    ? "m.geo_source IN ('exif', 'quicktime', 'takeout_json', 'estimated_temporal', 'estimated_folder')"
    : "m.geo_source IN ('exif', 'quicktime', 'takeout_json')";
}

export function getPlaceClusters(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  bounds: MapBounds,
  zoom: number,
  includeEstimated: boolean
): PlaceCluster[] {
  const s2Col = s2ColumnForZoom(zoom);
  const geoWhere = geoFilterClause(includeEstimated);
  const isGlobalSpan = bounds.maxLat - bounds.minLat >= 150 && bounds.maxLon - bounds.minLon >= 300;

  const rows = (
    isGlobalSpan
      ? db
          .prepare(
            `SELECT m.${s2Col} AS cell_id,
                    COUNT(*) AS cnt,
                    MIN(m.media_id) AS cover_media_id,
                    AVG(m.gps_lat) AS avg_lat,
                    AVG(m.gps_lon) AS avg_lon,
                    MAX(CASE WHEN m.geo_source LIKE 'estimated_%' THEN 1 ELSE 0 END) AS has_estimated
             FROM media_items m
             WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0
               AND m.${s2Col} IS NOT NULL AND ${geoWhere}
             GROUP BY m.${s2Col}`
          )
          .all()
      : db
          .prepare(
            `SELECT m.${s2Col} AS cell_id,
                    COUNT(*) AS cnt,
                    MIN(m.media_id) AS cover_media_id,
                    AVG(m.gps_lat) AS avg_lat,
                    AVG(m.gps_lon) AS avg_lon,
                    MAX(CASE WHEN m.geo_source LIKE 'estimated_%' THEN 1 ELSE 0 END) AS has_estimated
             FROM media_rtree r
             CROSS JOIN media_items m ON m.rowid = r.rowid_ref
             WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?
               AND m.is_trashed = 0 AND m.is_hidden_companion = 0
               AND m.${s2Col} IS NOT NULL AND ${geoWhere}
             GROUP BY m.${s2Col}`
          )
          .all(bounds.minLat, bounds.maxLat, bounds.minLon, bounds.maxLon)
  ) as Array<{
    cell_id: number | bigint;
    cnt: number;
    cover_media_id: string;
    avg_lat: number;
    avg_lon: number;
    has_estimated: number;
  }>;

  return rows.map((r) => ({
    cellId: String(r.cell_id),
    lat: r.avg_lat,
    lon: r.avg_lon,
    count: r.cnt,
    coverMediaId: r.cover_media_id,
    coverThumbUrl: mediaServer.getMediaUrl(r.cover_media_id, 'grid'),
    hasEstimated: Boolean(r.has_estimated),
  }));
}

export function getViewportPlacesItems(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  bounds: MapBounds,
  includeEstimated: boolean,
  limit = 200,
  offset = 0
): PlacesTimelineItem[] {
  const geoWhere = geoFilterClause(includeEstimated);
  const rows = db
    .prepare(
      `SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
              m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
              m.gps_lat, m.gps_lon, m.geo_source
       FROM media_rtree r
       JOIN media_items m ON m.rowid = r.rowid_ref
       WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?
         AND m.is_trashed = 0 AND m.is_hidden_companion = 0 AND ${geoWhere}
       ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC
       LIMIT ? OFFSET ?`
    )
    .all(bounds.minLat, bounds.maxLat, bounds.minLon, bounds.maxLon, limit, offset) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.media_id),
    ts: typeof r.capture_ts_utc === 'number' ? r.capture_ts_utc : null,
    tzOffsetSec: typeof r.tz_offset_sec === 'number' ? r.tz_offset_sec : null,
    ar: Number(r.aspect_ratio) > 0 ? Number(r.aspect_ratio) : 1,
    mediaType: r.media_type as MediaType,
    stackId: typeof r.stack_id === 'string' ? r.stack_id : null,
    stackCount: 1,
    liveCompanionId: typeof r.live_companion_id === 'string' ? r.live_companion_id : null,
    isFav: Boolean(r.is_favorite),
    isOffline: String(r.presence_state) !== 'online',
    durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
    thumbUrl: mediaServer.getMediaUrl(String(r.media_id), 'grid'),
    lat: typeof r.gps_lat === 'number' ? r.gps_lat : null,
    lon: typeof r.gps_lon === 'number' ? r.gps_lon : null,
    geoSource: typeof r.geo_source === 'string' ? r.geo_source : null,
  }));
}

export function getPlacesDirectory(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  includeEstimated: boolean
): PlaceDirectoryEntry[] {
  const geoWhere = geoFilterClause(includeEstimated);
  const rows = db
    .prepare(
      `SELECT COALESCE(m.place_country, 'Unknown') AS country,
              COALESCE(m.place_region, '') AS region,
              COALESCE(m.place_city, 'Unknown City') AS city,
              COUNT(*) AS cnt,
              MIN(m.media_id) AS cover_media_id
       FROM media_items m
       WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0
         AND m.gps_lat IS NOT NULL AND ${geoWhere}
       GROUP BY country, region, city
       ORDER BY cnt DESC, country ASC, city ASC`
    )
    .all() as Array<{ country: string; region: string; city: string; cnt: number; cover_media_id: string }>;

  return rows.map((r) => ({
    country: r.country,
    region: r.region,
    city: r.city,
    count: r.cnt,
    coverThumbUrl: mediaServer.getMediaUrl(r.cover_media_id, 'grid'),
  }));
}

export function registerPlacesIpc(
  db: Database.Database,
  mediaServer: LocalMediaServer,
  appSupportDir: string
): { refreshPlaces: (rootId?: string) => void; closeGazetteer: () => void } {
  const gazPath = resolveAppResource(appSupportDir, 'gazetteer.sqlite');
  let gazetteer: OfflineGazetteer | null = null;
  const getGazetteer = (): OfflineGazetteer | null => {
    if (!gazetteer && fs.existsSync(gazPath)) {
      gazetteer = new OfflineGazetteer(gazPath);
    }
    return gazetteer;
  };

  const refreshPlaces = (rootId?: string) => {
    populatePlaceMetadata(db, getGazetteer(), rootId);
  };

  ipcMain.handle('places:get-map-config', (): MapConfig => {
    const pmtilesPath = resolveAppResource(appSupportDir, path.join('assets', 'basemap-z0-6.pmtiles'));
    const glyphsPath = resolveAppResource(appSupportDir, path.join('assets', 'glyphs', 'Open Sans Semibold', '0-255.pbf'));
    const hasOfflineAssets = fs.existsSync(pmtilesPath) && fs.existsSync(glyphsPath);
    return {
      hasOfflineAssets,
      pmtilesUrl: hasOfflineAssets ? mediaServer.getAssetUrl('basemap-z0-6.pmtiles') : null,
      glyphsUrl: hasOfflineAssets ? mediaServer.getAssetUrl('glyphs/{fontstack}/{range}.pbf') : null,
    };
  });

  ipcMain.handle('places:get-clusters', (_ev, bounds: MapBounds, zoom: number, includeEstimated: boolean) =>
    getPlaceClusters(db, mediaServer, bounds, zoom, includeEstimated)
  );

  ipcMain.handle(
    'places:get-viewport-items',
    (_ev, bounds: MapBounds, includeEstimated: boolean, limit = 200, offset = 0) =>
      getViewportPlacesItems(db, mediaServer, bounds, includeEstimated, limit, offset)
  );

  ipcMain.handle('places:get-directory', (_ev, includeEstimated: boolean) =>
    getPlacesDirectory(db, mediaServer, includeEstimated)
  );

  ipcMain.handle('places:get-city-items', (_ev, country: string, city: string, includeEstimated: boolean) => {
    const geoWhere = geoFilterClause(includeEstimated);
    const rows = db
      .prepare(
        `SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
                m.gps_lat, m.gps_lon, m.geo_source
         FROM media_items m
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND ${geoWhere}
           AND COALESCE(m.place_country, 'Unknown') = ? AND COALESCE(m.place_city, 'Unknown City') = ?
         ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC`
      )
      .all(country, city) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.media_id),
      ts: typeof r.capture_ts_utc === 'number' ? r.capture_ts_utc : null,
      tzOffsetSec: typeof r.tz_offset_sec === 'number' ? r.tz_offset_sec : null,
      ar: Number(r.aspect_ratio) > 0 ? Number(r.aspect_ratio) : 1,
      mediaType: r.media_type as MediaType,
      stackId: typeof r.stack_id === 'string' ? r.stack_id : null,
      stackCount: 1,
      liveCompanionId: typeof r.live_companion_id === 'string' ? r.live_companion_id : null,
      isFav: Boolean(r.is_favorite),
      isOffline: String(r.presence_state) !== 'online',
      durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
      thumbUrl: mediaServer.getMediaUrl(String(r.media_id), 'grid'),
      lat: typeof r.gps_lat === 'number' ? r.gps_lat : null,
      lon: typeof r.gps_lon === 'number' ? r.gps_lon : null,
      geoSource: typeof r.geo_source === 'string' ? r.geo_source : null,
    }));
  });

  ipcMain.handle('places:run-estimated', () => {
    const g = getGazetteer();
    if (!g) return { temporalCount: 0, folderCount: 0 };
    return estimateMissingLocations(db, g);
  });

  return {
    refreshPlaces,
    closeGazetteer: () => gazetteer?.close(),
  };
}

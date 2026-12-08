import type Database from 'better-sqlite3';
import { rebuildFtsRow } from '../db/fts-sync';
import { OfflineGazetteer } from './gazetteer';
import { computeS2Levels } from './s2-geometry';

const STOPWORDS = new Set([
  'photos', 'photo', 'videos', 'video', 'documents', 'document', 'screenshots', 'screenshot',
  'downloads', 'saved', 'undated', 'google', 'organized', 'trip', 'gathering', 'album',
  'img', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
  'users', 'pictures', 'iphone', 'volumes', 'wedding', 'weddings', 'home', 'wall', 'drop',
  'papa', 'mama', 'dada', 'nana', 'studio', 'camera', 'whatsapp', 'untitled', 'mount',
  'pics', 'family', 'memories', 'backup', 'new', 'old', 'all', 'edited', 'export',
]);

const TEMPORAL_WINDOW_MS = 30 * 60 * 1000;

/**
 * Opt-in low-confidence location inference for non-geotagged media:
 * 1. Nearest geotagged item within +-30 min -> 'estimated_temporal' (0.5)
 * 2. Folder city token match in offline gazetteer (e.g. 'Jodhpur') -> 'estimated_folder' (0.3)
 * Never overwrites embedded EXIF / QuickTime / Takeout locations.
 */
export function estimateMissingLocations(
  libraryDb: Database.Database,
  gazetteer: OfflineGazetteer
): { temporalCount: number; folderCount: number } {
  const exactAnchors = libraryDb
    .prepare(
      `SELECT capture_ts_utc, gps_lat, gps_lon, place_country, place_region, place_city
       FROM media_items
       WHERE geo_source IN ('exif', 'quicktime', 'takeout_json')
         AND capture_ts_utc IS NOT NULL AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
       ORDER BY capture_ts_utc ASC`
    )
    .all() as Array<{
    capture_ts_utc: number;
    gps_lat: number;
    gps_lon: number;
    place_country: string | null;
    place_region: string | null;
    place_city: string | null;
  }>;

  const missingRows = libraryDb
    .prepare(
      `SELECT rowid, media_id, relative_path, capture_ts_utc
       FROM media_items
       WHERE gps_lat IS NULL AND gps_lon IS NULL AND geo_source IS NULL`
    )
    .all() as Array<{ rowid: number; media_id: string; relative_path: string; capture_ts_utc: number | null }>;

  if (missingRows.length === 0) return { temporalCount: 0, folderCount: 0 };

  const upd = libraryDb.prepare(
    `UPDATE media_items
     SET gps_lat = ?, gps_lon = ?, geo_source = ?, geo_confidence = ?,
         place_country = ?, place_region = ?, place_city = ?,
         s2_l4 = ?, s2_l8 = ?, s2_l12 = ?, s2_l15 = ?
     WHERE media_id = ?`
  );
  const delRtree = libraryDb.prepare('DELETE FROM media_rtree WHERE rowid_ref = ?');
  const insRtree = libraryDb.prepare(
    'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
  );

  let temporalCount = 0;
  let folderCount = 0;

  const findNearestTemporal = (ts: number) => {
    let lo = 0;
    let hi = exactAnchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (exactAnchors[mid].capture_ts_utc < ts) lo = mid + 1;
      else hi = mid;
    }
    let best = null;
    let bestDelta = TEMPORAL_WINDOW_MS + 1;
    for (const idx of [lo - 1, lo, lo + 1]) {
      const a = exactAnchors[idx];
      if (!a) continue;
      const d = Math.abs(a.capture_ts_utc - ts);
      if (d <= TEMPORAL_WINDOW_MS && d < bestDelta) {
        bestDelta = d;
        best = a;
      }
    }
    return best;
  };

  const folderCityCache = new Map<string, ReturnType<OfflineGazetteer['lookupCityByName']>>();

  const tx = libraryDb.transaction(() => {
    for (const row of missingRows) {
      if (row.capture_ts_utc !== null && exactAnchors.length > 0) {
        const anchor = findNearestTemporal(row.capture_ts_utc);
        if (anchor) {
          const s2 = computeS2Levels(anchor.gps_lat, anchor.gps_lon);
          upd.run(
            anchor.gps_lat,
            anchor.gps_lon,
            'estimated_temporal',
            0.5,
            anchor.place_country,
            anchor.place_region,
            anchor.place_city,
            s2.s2L4,
            s2.s2L8,
            s2.s2L12,
            s2.s2L15,
            row.media_id
          );
          delRtree.run(row.rowid);
          insRtree.run(row.rowid, anchor.gps_lat, anchor.gps_lat, anchor.gps_lon, anchor.gps_lon);
          rebuildFtsRow(libraryDb, row.media_id);
          temporalCount++;
          continue;
        }
      }

      // Check parent directory segments for city names
      const dirSegments = row.relative_path.split('/').slice(0, -1).reverse();
      let matchedCity = null;
      for (const seg of dirSegments) {
        const words = seg
          .replace(/[^A-Za-z\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !STOPWORDS.has(w.toLowerCase()));
        for (const w of words) {
          if (!folderCityCache.has(w.toLowerCase())) {
            folderCityCache.set(w.toLowerCase(), gazetteer.lookupCityByName(w));
          }
          const hit = folderCityCache.get(w.toLowerCase()) ?? null;
          if (hit) {
            matchedCity = hit;
            break;
          }
        }
        if (matchedCity) break;
      }

      if (matchedCity) {
        const s2 = computeS2Levels(matchedCity.lat, matchedCity.lon);
        upd.run(
          matchedCity.lat,
          matchedCity.lon,
          'estimated_folder',
          0.3,
          matchedCity.country,
          matchedCity.region,
          matchedCity.city,
          s2.s2L4,
          s2.s2L8,
          s2.s2L12,
          s2.s2L15,
          row.media_id
        );
        delRtree.run(row.rowid);
        insRtree.run(row.rowid, matchedCity.lat, matchedCity.lat, matchedCity.lon, matchedCity.lon);
        rebuildFtsRow(libraryDb, row.media_id);
        folderCount++;
      }
    }
  });
  tx();
  return { temporalCount, folderCount };
}

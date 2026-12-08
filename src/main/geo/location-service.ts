import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type {
  ExtractedLocationCandidate,
  ExtractLocationResult,
  LocationSearchHit,
  PlatformBridge,
  SetMediaLocationInput,
} from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import { readTakeoutSidecar } from '../indexer/takeout-sidecar';
import { OfflineGazetteer } from './gazetteer';
import { computeS2Levels } from './s2-geometry';

const EXTRACT_STOPWORDS = new Set([
  'photos', 'photo', 'videos', 'video', 'documents', 'document', 'screenshots', 'screenshot',
  'downloads', 'saved', 'undated', 'google', 'organized', 'trip', 'gathering', 'album',
  'img', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
  'users', 'pictures', 'iphone', 'volumes', 'dcim', 'camera', 'media', 'imported',
]);

function dmsToDecimal(deg: number, min: number, sec: number, hemi: string): number {
  const abs = Math.abs(deg) + min / 60 + sec / 3600;
  const h = hemi.toUpperCase();
  return h === 'S' || h === 'W' ? -abs : abs;
}

/**
 * Parses Google Photos / Apple Maps coordinate strings:
 * - Decimal: "26.2389, 73.0243" or "26.2389 73.0243"
 * - geo URI: "geo:26.2389,73.0243"
 * - Google Maps / Apple Maps URLs: "@27.50003,75.17293" or "ll=27.50003,75.17293" or "!3d27.5!4d75.1"
 * - DMS: `26°14'20.0"N 73°01'27.5"E`
 */
export function parseDirectCoordinates(rawInput: string): { lat: number; lon: number } | null {
  const text = rawInput.trim();
  if (!text) return null;

  // 1. DMS pair (e.g. 26°14'20.0"N 73°01'27.5"E or 26°14.33'N, 73°01.46'E)
  const dmsPattern =
    /(\d{1,3})\s*[°d]\s*(\d{1,2}(?:\.\d+)?)\s*(?:'|′|m)?\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|″|s)?)?\s*([NS])[\s,;]+(\d{1,3})\s*[°d]\s*(\d{1,2}(?:\.\d+)?)\s*(?:'|′|m)?\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|″|s)?)?\s*([EW])/i;
  const dms = text.match(dmsPattern);
  if (dms) {
    const lat = dmsToDecimal(Number(dms[1]), Number(dms[2]), Number(dms[3] ?? 0), dms[4]);
    const lon = dmsToDecimal(Number(dms[5]), Number(dms[6]), Number(dms[7] ?? 0), dms[8]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon };
    }
  }

  // 2. Google / Apple Maps URL parameters (!3dLAT!4dLON or @LAT,LON or ll=LAT,LON or q=LAT,LON)
  const bangMatch = text.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (bangMatch) {
    const lat = Number(bangMatch[1]);
    const lon = Number(bangMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon };
    }
  }

  // 3. geo:, @lat,lon, ll=lat,lon, or plain decimal pair
  const decMatch = text.match(
    /(?:^|geo:|@|[?&](?:q|ll|sll|center)=)\s*([+-]?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d+)?)/i
  );
  if (decMatch) {
    const lat = Number(decMatch[1]);
    const lon = Number(decMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon };
    }
  }

  return null;
}

/**
 * Searches direct coordinates, indexed photo cities/places, and offline GeoNames gazetteer entries.
 */
export function searchLocations(
  db: Database.Database,
  gazetteer: OfflineGazetteer | null,
  rawQuery: string,
  limit = 12
): LocationSearchHit[] {
  const query = rawQuery.trim();
  const safeLimit = Math.max(1, Math.min(30, limit));
  const results: LocationSearchHit[] = [];
  const seenKeys = new Set<string>();

  if (!query) {
    // Return top places from user's own photo library when search opens empty
    const libTop = db
      .prepare(
        `SELECT COALESCE(place_city, place_region, place_country) AS label,
                place_city, place_region, place_country,
                COUNT(*) AS cnt, AVG(gps_lat) AS lat, AVG(gps_lon) AS lon
         FROM media_items
         WHERE is_trashed = 0 AND is_hidden_companion = 0
           AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
           AND (place_city IS NOT NULL OR place_region IS NOT NULL OR place_country IS NOT NULL)
         GROUP BY COALESCE(place_city, ''), COALESCE(place_region, ''), COALESCE(place_country, '')
         ORDER BY cnt DESC
         LIMIT ?`
      )
      .all(safeLimit) as Array<{
      label: string;
      place_city: string | null;
      place_region: string | null;
      place_country: string | null;
      cnt: number;
      lat: number;
      lon: number;
    }>;

    for (const r of libTop) {
      const sub = [r.place_region, r.place_country].filter((s) => s && s !== r.label).join(', ');
      results.push({
        name: r.label,
        subtitle: sub ? `${sub} · ${r.cnt.toLocaleString()} photos` : `${r.cnt.toLocaleString()} photos`,
        lat: r.lat,
        lon: r.lon,
        source: 'library',
        photoCount: r.cnt,
      });
    }
    return results;
  }

  // 1. Direct coordinates
  const coords = parseDirectCoordinates(query);
  if (coords) {
    const rev = gazetteer?.reverseGeocode(coords.lat, coords.lon) ?? null;
    const placeSub = rev ? [rev.city, rev.region, rev.country].filter(Boolean).join(', ') : 'Direct geographic coordinates';
    results.push({
      name: `${coords.lat.toFixed(6)}, ${coords.lon.toFixed(6)}`,
      subtitle: placeSub,
      lat: coords.lat,
      lon: coords.lon,
      source: 'coordinates',
    });
  }

  // 2. Indexed library cities/regions matching query
  const like = `%${query.toLowerCase()}%`;
  const libMatches = db
    .prepare(
      `SELECT COALESCE(place_city, place_region, place_country) AS label,
              place_city, place_region, place_country,
              COUNT(*) AS cnt, AVG(gps_lat) AS lat, AVG(gps_lon) AS lon
       FROM media_items
       WHERE is_trashed = 0 AND is_hidden_companion = 0
         AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
         AND (lower(place_city) LIKE ? OR lower(place_region) LIKE ? OR lower(place_country) LIKE ?)
       GROUP BY COALESCE(place_city, ''), COALESCE(place_region, ''), COALESCE(place_country, '')
       ORDER BY cnt DESC
       LIMIT ?`
    )
    .all(like, like, like, safeLimit) as Array<{
    label: string;
    place_city: string | null;
    place_region: string | null;
    place_country: string | null;
    cnt: number;
    lat: number;
    lon: number;
  }>;

  for (const r of libMatches) {
    if (!r.label) continue;
    const dedupKey = `${r.label.toLowerCase()}|${(r.place_country ?? '').toLowerCase()}`;
    seenKeys.add(dedupKey);
    const sub = [r.place_region, r.place_country].filter((s) => s && s !== r.label).join(', ');
    results.push({
      name: r.label,
      subtitle: sub ? `${sub} · ${r.cnt.toLocaleString()} photos` : `${r.cnt.toLocaleString()} photos`,
      lat: r.lat,
      lon: r.lon,
      source: 'library',
      photoCount: r.cnt,
    });
  }

  // 3. Offline GeoNames gazetteer matches
  if (gazetteer && results.length < safeLimit) {
    const gazMatches = gazetteer.searchPlaces(query, safeLimit);
    for (const g of gazMatches) {
      const dedupKey = `${g.name.toLowerCase()}|${g.country.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      results.push({
        name: g.name,
        subtitle: [g.region, g.country].filter(Boolean).join(', '),
        lat: g.lat,
        lon: g.lon,
        source: 'gazetteer',
      });
      if (results.length >= safeLimit) break;
    }
  }

  return results.slice(0, safeLimit);
}

/**
 * Non-destructively extracts a candidate location from a photo using:
 * 1) Re-reading embedded EXIF GPS / QuickTime ISO-6709 / Google Takeout JSON sidecar on disk
 * 2) OCR text, AI labels, and folder/filename city clues matched against OfflineGazetteer
 * 3) Nearest geotagged neighbor photo within +/- 2 hours
 */
export async function extractLocationFromPhoto(
  db: Database.Database,
  bridge: Pick<PlatformBridge, 'extractMetadataBatch'>,
  gazetteer: OfflineGazetteer | null,
  mediaId: string
): Promise<ExtractLocationResult> {
  const row = db
    .prepare(
      `SELECT m.media_id, m.relative_path, m.filename, m.capture_ts_utc,
              m.gps_lat, m.gps_lon, m.gps_alt_m, m.geo_source,
              m.place_city, m.place_region, m.place_country,
              v.last_mount_path, v.is_online,
              a.ocr_text, a.labels_json
       FROM media_items m
       JOIN volumes v ON v.volume_id = m.volume_id
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as
    | {
        media_id: string;
        relative_path: string;
        filename: string;
        capture_ts_utc: number | null;
        gps_lat: number | null;
        gps_lon: number | null;
        gps_alt_m: number | null;
        geo_source: string | null;
        place_city: string | null;
        place_region: string | null;
        place_country: string | null;
        last_mount_path: string | null;
        is_online: number;
        ocr_text: string | null;
        labels_json: string | null;
      }
    | undefined;

  if (!row) return { found: false, candidate: null };

  // Signal 1: Re-read original file EXIF / QuickTime / Takeout JSON when source volume is mounted
  if (row.is_online && row.last_mount_path) {
    const fullPath =
      row.last_mount_path === '/' ? `/${row.relative_path}` : path.join(row.last_mount_path, row.relative_path);
    if (fs.existsSync(fullPath)) {
      try {
        const [meta] = await bridge.extractMetadataBatch([fullPath]);
        if (meta && typeof meta.gpsLat === 'number' && typeof meta.gpsLon === 'number') {
          const rev = gazetteer?.reverseGeocode(meta.gpsLat, meta.gpsLon) ?? null;
          const method = meta.geoSource === 'quicktime' ? 'quicktime' : 'exif';
          return {
            found: true,
            candidate: {
              lat: meta.gpsLat,
              lon: meta.gpsLon,
              altM: meta.gpsAltM ?? null,
              city: rev?.city ?? row.place_city,
              region: rev?.region ?? row.place_region,
              country: rev?.country ?? row.place_country,
              method,
              confidence: 1.0,
              detail:
                method === 'quicktime'
                  ? `Extracted QuickTime ISO-6709 coordinates from ${row.filename}`
                  : `Extracted EXIF GPS from ${row.filename}`,
            },
          };
        }
      } catch {
        // Continue to sidecar and other clues cleanly
      }

      const sidecar = readTakeoutSidecar(fullPath);
      if (sidecar && typeof sidecar.gpsLat === 'number' && typeof sidecar.gpsLon === 'number') {
        const rev = gazetteer?.reverseGeocode(sidecar.gpsLat, sidecar.gpsLon) ?? null;
        return {
          found: true,
          candidate: {
            lat: sidecar.gpsLat,
            lon: sidecar.gpsLon,
            altM: null,
            city: rev?.city ?? row.place_city,
            region: rev?.region ?? row.place_region,
            country: rev?.country ?? row.place_country,
            method: 'takeout_json',
            confidence: 0.95,
            detail: 'Extracted coordinates from adjacent Google Takeout JSON sidecar',
          },
        };
      }
    }
  }

  // Signal 2: Direct coordinate string inside OCR text or folder/filename
  for (const rawSource of [row.ocr_text, row.relative_path]) {
    if (!rawSource) continue;
    const coord = parseDirectCoordinates(rawSource);
    if (coord) {
      const rev = gazetteer?.reverseGeocode(coord.lat, coord.lon) ?? null;
      return {
        found: true,
        candidate: {
          lat: coord.lat,
          lon: coord.lon,
          altM: null,
          city: rev?.city ?? null,
          region: rev?.region ?? null,
          country: rev?.country ?? null,
          method: rawSource === row.ocr_text ? 'ocr_text' : 'folder',
          confidence: 0.85,
          detail: 'Parsed coordinates from embedded text',
        },
      };
    }
  }

  // Signal 3: OCR / AI label / folder city name matched against OfflineGazetteer
  if (gazetteer) {
    const textSources: Array<{ text: string; method: 'ocr_text' | 'folder' }> = [];
    if (row.ocr_text) textSources.push({ text: row.ocr_text, method: 'ocr_text' });
    if (row.labels_json) {
      try {
        const arr = JSON.parse(row.labels_json) as unknown[];
        textSources.push({ text: arr.map(String).join(' '), method: 'ocr_text' });
      } catch {
        // ignore malformed labels json
      }
    }
    textSources.push({ text: row.relative_path.split('/').slice(0, -1).reverse().join(' '), method: 'folder' });

    for (const src of textSources) {
      const words = src.text
        .split(/[\s,._\-/\\():;]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 3 && !EXTRACT_STOPWORDS.has(w.toLowerCase()) && !/^\d+$/.test(w));

      const candidates: string[] = [];
      for (let i = 0; i < words.length; i++) {
        if (i + 1 < words.length) candidates.push(`${words[i]} ${words[i + 1]}`);
        candidates.push(words[i]);
      }

      for (const token of candidates) {
        const hit = gazetteer.lookupCityByName(token);
        if (hit && hit.population >= 15_000) {
          return {
            found: true,
            candidate: {
              lat: hit.lat,
              lon: hit.lon,
              altM: null,
              city: hit.city,
              region: hit.region,
              country: hit.country,
              method: src.method,
              confidence: src.method === 'ocr_text' ? 0.65 : 0.45,
              detail:
                src.method === 'ocr_text'
                  ? `Matched place name “${hit.city}” in image OCR / labels`
                  : `Matched place name “${hit.city}” in folder path`,
            },
          };
        }
      }
    }
  }

  // Signal 4: Nearest geotagged photo captured within +/- 2 hours
  if (row.capture_ts_utc !== null) {
    const windowMs = 2 * 60 * 60 * 1000;
    const anchor = db
      .prepare(
        `SELECT filename, capture_ts_utc, gps_lat, gps_lon, place_city, place_region, place_country
         FROM media_items
         WHERE media_id != ?
           AND is_trashed = 0
           AND geo_source IN ('exif', 'quicktime', 'takeout_json', 'manual')
           AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
           AND capture_ts_utc BETWEEN ? AND ?
         ORDER BY ABS(capture_ts_utc - ?) ASC
         LIMIT 1`
      )
      .get(mediaId, row.capture_ts_utc - windowMs, row.capture_ts_utc + windowMs, row.capture_ts_utc) as
      | {
          filename: string;
          capture_ts_utc: number;
          gps_lat: number;
          gps_lon: number;
          place_city: string | null;
          place_region: string | null;
          place_country: string | null;
        }
      | undefined;

    if (anchor) {
      const rev = gazetteer?.reverseGeocode(anchor.gps_lat, anchor.gps_lon) ?? null;
      const mins = Math.round(Math.abs(anchor.capture_ts_utc - row.capture_ts_utc) / 60_000);
      return {
        found: true,
        candidate: {
          lat: anchor.gps_lat,
          lon: anchor.gps_lon,
          altM: null,
          city: rev?.city ?? anchor.place_city,
          region: rev?.region ?? anchor.place_region,
          country: rev?.country ?? anchor.place_country,
          method: 'temporal',
          confidence: 0.6,
          detail: `Matched ${anchor.filename} taken ${mins} min apart`,
        },
      };
    }
  }

  // Fallback: if DB already has coordinates (e.g. re-extract clicked on an already tagged item)
  if (row.gps_lat !== null && row.gps_lon !== null) {
    const rev = gazetteer?.reverseGeocode(row.gps_lat, row.gps_lon) ?? null;
    return {
      found: true,
      candidate: {
        lat: row.gps_lat,
        lon: row.gps_lon,
        altM: row.gps_alt_m,
        city: rev?.city ?? row.place_city,
        region: rev?.region ?? row.place_region,
        country: rev?.country ?? row.place_country,
        method: row.geo_source === 'quicktime' ? 'quicktime' : 'exif',
        confidence: 1.0,
        detail: 'Verified coordinates from local index',
      },
    };
  }

  return { found: false, candidate: null };
}

/**
 * Assigns direct geographic coordinates (manual or extracted) to a media item non-destructively
 * in SQLite, recomputing S2 geometry, reverse-geocoded labels, R-Tree bounds, and FTS5 index.
 */
export function setMediaLocation(
  db: Database.Database,
  gazetteer: OfflineGazetteer | null,
  mediaId: string,
  input: SetMediaLocationInput
): ExtractedLocationCandidate | null {
  const { lat, lon } = input;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error(`Invalid coordinates: lat=${lat}, lon=${lon}`);
  }

  const row = db
    .prepare('SELECT rowid, gps_alt_m FROM media_items WHERE media_id = ?')
    .get(mediaId) as { rowid: number; gps_alt_m: number | null } | undefined;
  if (!row) return null;

  const rev = gazetteer?.reverseGeocode(lat, lon) ?? null;
  const customCity = input.placeLabel?.trim() || null;
  const city = customCity ?? rev?.city ?? null;
  const region = rev?.region ?? null;
  const country = rev?.country ?? null;
  const s2 = computeS2Levels(lat, lon);
  const geoSource = input.source === 'extracted' ? 'extracted' : 'manual';

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE media_items
       SET gps_lat = ?, gps_lon = ?, geo_source = ?, geo_confidence = 1.0,
           place_country = ?, place_region = ?, place_city = ?,
           s2_l4 = ?, s2_l8 = ?, s2_l12 = ?, s2_l15 = ?
       WHERE media_id = ?`
    ).run(lat, lon, geoSource, country, region, city, s2.s2L4, s2.s2L8, s2.s2L12, s2.s2L15, mediaId);

    db.prepare('DELETE FROM media_rtree WHERE rowid_ref = ?').run(row.rowid);
    db.prepare('INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)').run(
      row.rowid,
      lat,
      lat,
      lon,
      lon
    );
    rebuildFtsRow(db, mediaId);
  });
  tx();

  return {
    lat,
    lon,
    altM: row.gps_alt_m,
    city,
    region,
    country,
    method: 'exif',
    confidence: 1.0,
    detail: 'Saved location to library index',
  };
}

/**
 * Removes assigned coordinates and spatial index entries from a media item in SQLite.
 */
export function clearMediaLocation(db: Database.Database, mediaId: string): boolean {
  const row = db
    .prepare('SELECT rowid FROM media_items WHERE media_id = ?')
    .get(mediaId) as { rowid: number } | undefined;
  if (!row) return false;

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE media_items
       SET gps_lat = NULL, gps_lon = NULL, gps_alt_m = NULL,
           geo_source = NULL, geo_confidence = NULL,
           place_country = NULL, place_region = NULL, place_city = NULL,
           s2_l4 = NULL, s2_l8 = NULL, s2_l12 = NULL, s2_l15 = NULL
       WHERE media_id = ?`
    ).run(mediaId);
    db.prepare('DELETE FROM media_rtree WHERE rowid_ref = ?').run(row.rowid);
    rebuildFtsRow(db, mediaId);
  });
  tx();
  return true;
}

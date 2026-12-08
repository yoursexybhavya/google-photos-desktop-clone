import fs from 'node:fs';
import Database from 'better-sqlite3';
import { rebuildFtsRow } from '../db/fts-sync';
import { computeS2Levels } from './s2-geometry';

export interface ReverseGeocodeMatch {
  geonameId: number;
  city: string;
  region: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
  population: number;
  distanceKm: number;
}

const EARTH_RADIUS_KM = 6371;
const DEG2RAD = Math.PI / 180;

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export class OfflineGazetteer {
  private readonly db: Database.Database;
  private readonly rtreeQuery: Database.Statement;
  private readonly labelsQuery: Database.Statement;
  private readonly nameQuery: Database.Statement;
  private readonly searchQueryStmt: Database.Statement;

  constructor(gazetteerPath: string) {
    if (!fs.existsSync(gazetteerPath)) {
      throw new Error(`Missing offline gazetteer at ${gazetteerPath}`);
    }
    this.db = new Database(gazetteerPath, { readonly: true });
    this.rtreeQuery = this.db.prepare(
      `SELECT c.geoname_id, c.name, c.admin1_name, c.country_name, c.country_code, c.lat, c.lon, c.population
       FROM cities_rtree r
       JOIN cities c ON c.geoname_id = r.id
       WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?
       LIMIT 120`
    );
    this.labelsQuery = this.db.prepare(
      `SELECT c.geoname_id, c.name, c.admin1_name, c.country_name, c.lat, c.lon, c.population
       FROM cities_rtree r
       JOIN cities c ON c.geoname_id = r.id
       WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lon >= ? AND r.max_lon <= ?
         AND c.population >= ?
       ORDER BY c.population DESC
       LIMIT 85`
    );
    this.nameQuery = this.db.prepare(
      `SELECT geoname_id, name, admin1_name, country_name, country_code, lat, lon, population
       FROM cities
       WHERE lower(ascii_name) = ? OR lower(name) = ?
       ORDER BY population DESC
       LIMIT 1`
    );
    this.searchQueryStmt = this.db.prepare(
      `SELECT geoname_id, name, admin1_name, country_name, country_code, lat, lon, population
       FROM cities
       WHERE lower(ascii_name) LIKE ? OR lower(name) LIKE ? OR lower(country_name) LIKE ?
       ORDER BY (lower(ascii_name) = ?) DESC, (lower(ascii_name) LIKE ?) DESC, population DESC
       LIMIT ?`
    );
  }

  reverseGeocode(lat: number, lon: number): ReverseGeocodeMatch | null {
    for (const deltaDeg of [0.5, 2.5]) {
      const candidates = this.rtreeQuery.all(
        lat - deltaDeg,
        lat + deltaDeg,
        lon - deltaDeg,
        lon + deltaDeg
      ) as Array<{
        geoname_id: number;
        name: string;
        admin1_name: string;
        country_name: string;
        country_code: string;
        lat: number;
        lon: number;
        population: number;
      }>;
      if (candidates.length === 0) continue;

      let best: ReverseGeocodeMatch | null = null;
      let bestScore = Number.POSITIVE_INFINITY;
      for (const c of candidates) {
        const dist = haversineKm(lat, lon, c.lat, c.lon);
        // Urban gravity model: metro hubs (1M+) within ~10km outrank small suburbs inside the same city
        const popWeight = 1 + Math.max(0, Math.log10(Math.max(1000, c.population)) - 4) * 1.8;
        const score = dist / popWeight;
        if (score < bestScore) {
          bestScore = score;
          best = {
            geonameId: c.geoname_id,
            city: c.name,
            region: c.admin1_name,
            country: c.country_name,
            countryCode: c.country_code,
            lat: c.lat,
            lon: c.lon,
            population: c.population,
            distanceKm: dist,
          };
        }
      }
      if (best) return best;
    }
    return null;
  }

  lookupCityByName(nameQuery: string): ReverseGeocodeMatch | null {
    const clean = nameQuery.trim().toLowerCase();
    if (clean.length < 3) return null;
    const row = this.nameQuery.get(clean, clean) as
      | {
          geoname_id: number;
          name: string;
          admin1_name: string;
          country_name: string;
          country_code: string;
          lat: number;
          lon: number;
          population: number;
        }
      | undefined;
    if (!row) return null;
    return {
      geonameId: row.geoname_id,
      city: row.name,
      region: row.admin1_name,
      country: row.country_name,
      countryCode: row.country_code,
      lat: row.lat,
      lon: row.lon,
      population: row.population,
      distanceKm: 0,
    };
  }

  /** Lists populated places within viewport bounds filtered by zoom level for offline map labels. */
  listCityLabels(
    bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number },
    zoom: number
  ): Array<{
    geonameId: number;
    name: string;
    region: string;
    country: string;
    lat: number;
    lon: number;
    population: number;
  }> {
    const minPop =
      zoom < 3.5
        ? 1_500_000
        : zoom < 5.2
          ? 450_000
          : zoom < 7.5
            ? 120_000
            : zoom < 10.5
              ? 25_000
              : 2_000;
    const rows = this.labelsQuery.all(
      Math.max(-90, bounds.minLat - 1),
      Math.min(90, bounds.maxLat + 1),
      Math.max(-180, bounds.minLon - 2),
      Math.min(180, bounds.maxLon + 2),
      minPop
    ) as Array<{
      geoname_id: number;
      name: string;
      admin1_name: string;
      country_name: string;
      lat: number;
      lon: number;
      population: number;
    }>;

    // Spatial cell deduplication so major cities never clump tightly at low zoom levels
    const cellDeg = zoom < 3.5 ? 14 : zoom < 5.5 ? 4.5 : zoom < 8.5 ? 1.2 : 0.25;
    const seenCells = new Set<string>();
    const out: Array<{
      geonameId: number;
      name: string;
      region: string;
      country: string;
      lat: number;
      lon: number;
      population: number;
    }> = [];
    for (const r of rows) {
      const cellKey = `${Math.floor(r.lat / cellDeg)}:${Math.floor(r.lon / cellDeg)}`;
      if (seenCells.has(cellKey)) continue;
      seenCells.add(cellKey);
      out.push({
        geonameId: r.geoname_id,
        name: r.name,
        region: r.admin1_name,
        country: r.country_name,
        lat: r.lat,
        lon: r.lon,
        population: r.population,
      });
      if (out.length >= 28) break;
    }
    return out;
  }

  /** Prefix/substring place search over offline GeoNames cities and countries. */
  searchPlaces(
    rawQuery: string,
    limit = 10
  ): Array<{
    geonameId: number;
    name: string;
    region: string;
    country: string;
    lat: number;
    lon: number;
    population: number;
  }> {
    const clean = rawQuery.trim().toLowerCase();
    if (!clean) return [];
    const sub = `%${clean}%`;
    const prefix = `${clean}%`;
    const safeLimit = Math.max(1, Math.min(30, limit));
    const rows = this.searchQueryStmt.all(sub, sub, sub, clean, prefix, safeLimit) as Array<{
      geoname_id: number;
      name: string;
      admin1_name: string;
      country_name: string;
      lat: number;
      lon: number;
      population: number;
    }>;
    return rows.map((r) => ({
      geonameId: r.geoname_id,
      name: r.name,
      region: r.admin1_name,
      country: r.country_name,
      lat: r.lat,
      lon: r.lon,
      population: r.population,
    }));
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}

/**
 * Populates S2 L4/L8/L12/L15 cells and offline reverse-geocoded place labels
 * for all geotagged media items and refreshes fts_media cleanly via rebuildFtsRow.
 */
export function populatePlaceMetadata(
  libraryDb: Database.Database,
  gazetteer: OfflineGazetteer | null,
  rootId?: string
): number {
  const rows = (
    rootId
      ? libraryDb
          .prepare(
            `SELECT media_id, gps_lat, gps_lon
             FROM media_items
             WHERE root_id = ? AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND (s2_l8 IS NULL OR place_country IS NULL)`
          )
          .all(rootId)
      : libraryDb
          .prepare(
            `SELECT media_id, gps_lat, gps_lon
             FROM media_items
             WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND (s2_l8 IS NULL OR place_country IS NULL)`
          )
          .all()
  ) as Array<{ media_id: string; gps_lat: number; gps_lon: number }>;

  if (rows.length === 0) return 0;

  const upd = libraryDb.prepare(
    `UPDATE media_items
     SET s2_l4 = ?, s2_l8 = ?, s2_l12 = ?, s2_l15 = ?,
         place_country = ?, place_region = ?, place_city = ?
     WHERE media_id = ?`
  );

  const tx = libraryDb.transaction(() => {
    for (const r of rows) {
      const s2 = computeS2Levels(r.gps_lat, r.gps_lon);
      const geo = gazetteer?.reverseGeocode(r.gps_lat, r.gps_lon) ?? null;
      upd.run(
        s2.s2L4,
        s2.s2L8,
        s2.s2L12,
        s2.s2L15,
        geo?.country ?? null,
        geo?.region ?? null,
        geo?.city ?? null,
        r.media_id
      );
      rebuildFtsRow(libraryDb, r.media_id);
    }
  });
  tx();
  return rows.length;
}

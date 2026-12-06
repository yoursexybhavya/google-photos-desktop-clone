import fs from 'node:fs';
import path from 'node:path';

export interface TakeoutMetadata {
  captureTsUtc: number | null;
  gpsLat: number | null;
  gpsLon: number | null;
  gpsAltM: number | null;
}

/**
 * Resolves Google Takeout companion JSON sidecar metadata if present.
 * Ported & extended from claude-photo-sorter/scripts/scan.py sidecar().
 */
export function readTakeoutSidecar(mediaPath: string): TakeoutMetadata | null {
  const dir = path.dirname(mediaPath);
  const base = path.basename(mediaPath);
  const stem = path.basename(mediaPath, path.extname(mediaPath));

  const candidates = [
    path.join(dir, `${base}.json`),
    path.join(dir, `${base}.supplemental-metadata.json`),
    path.join(dir, `${stem}.json`),
  ];

  // Google Takeout truncates stem+suffix filenames around 46 chars before .json
  if (base.length > 46) {
    candidates.push(path.join(dir, `${base.slice(0, 46)}.json`));
  }

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      const takenObj = (raw.photoTakenTime ?? raw.creationTime) as { timestamp?: string | number } | undefined;
      let captureTsUtc: number | null = null;
      if (takenObj?.timestamp !== undefined) {
        const sec = Number(takenObj.timestamp);
        if (Number.isFinite(sec) && sec > 0) {
          captureTsUtc = sec * 1000;
        }
      }

      const geoObj = (raw.geoDataExif ?? raw.geoData) as
        | { latitude?: number; longitude?: number; altitude?: number }
        | undefined;
      let gpsLat: number | null = null;
      let gpsLon: number | null = null;
      let gpsAltM: number | null = null;
      if (
        geoObj &&
        typeof geoObj.latitude === 'number' &&
        typeof geoObj.longitude === 'number' &&
        (geoObj.latitude !== 0 || geoObj.longitude !== 0)
      ) {
        gpsLat = geoObj.latitude;
        gpsLon = geoObj.longitude;
        gpsAltM = typeof geoObj.altitude === 'number' ? geoObj.altitude : null;
      }

      if (captureTsUtc !== null || gpsLat !== null) {
        return { captureTsUtc, gpsLat, gpsLon, gpsAltM };
      }
    } catch {
      // Malformed sidecar JSON ignored cleanly
    }
  }

  return null;
}

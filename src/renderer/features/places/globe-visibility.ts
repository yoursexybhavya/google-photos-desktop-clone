import { getWasm } from '../../wasm-bridge';

const DEG_TO_RAD = Math.PI / 180;

/**
 * Returns the 3D dot product (cosine of central angle) on the unit sphere
 * between camera center `(centerLat, centerLon)` and point `(lat, lon)`.
 */
export function sphericalCenterDot(
  centerLat: number,
  centerLon: number,
  lat: number,
  lon: number
): number {
  const w = getWasm();
  if (w) return w.wasm_spherical_center_dot(centerLat, centerLon, lat, lon);
  const phi0 = centerLat * DEG_TO_RAD;
  const phi1 = lat * DEG_TO_RAD;
  const dLambda = (lon - centerLon) * DEG_TO_RAD;
  return Math.sin(phi0) * Math.sin(phi1) + Math.cos(phi0) * Math.cos(phi1) * Math.cos(dLambda);
}

/**
 * Computes whether a geographic point lies cleanly on the camera-facing front hemisphere
 * of the 3D globe at the given zoom level. At high zoom (>= 6) MapLibre flattens toward
 * planar projection, so viewport checks apply cleanly.
 */
export function isPointVisibleOnGlobe(
  centerLat: number,
  centerLon: number,
  zoom: number,
  lat: number,
  lon: number
): boolean {
  const w = getWasm();
  if (w) return w.wasm_globe_point_visible(centerLat, centerLon, zoom, lat, lon) === 1;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (zoom >= 6) return true;
  // Perspective horizon margin on finite-distance 3D globe (prevents far-side & limb bleed)
  const minDot = zoom < 3 ? 0.14 : 0.08;
  return sphericalCenterDot(centerLat, centerLon, lat, lon) >= minDot;
}

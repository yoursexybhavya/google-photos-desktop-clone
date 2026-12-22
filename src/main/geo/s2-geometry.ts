/**
 * Pure TypeScript 64-bit S2 Geometry encoder & centroid decoder for zoom-level
 * SQLite spatial clustering (L4, L8, L12, L15) without network dependencies.
 */
import { getRustNative } from '../rust-native';

const MAX_SIZE = 1 << 30;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function uvToSt(u: number): number {
  return u >= 0 ? 0.5 * Math.sqrt(1 + 3 * u) : 1 - 0.5 * Math.sqrt(1 - 3 * u);
}

function stToUv(s: number): number {
  return s >= 0.5 ? (1 / 3) * (4 * s * s - 1) : (1 / 3) * (1 - 4 * (1 - s) * (1 - s));
}

function xyzToFaceUv(x: number, y: number, z: number): { face: number; u: number; v: number } {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);

  let face = 0;
  if (ax >= ay && ax >= az) face = x < 0 ? 3 : 0;
  else if (ay >= az) face = y < 0 ? 4 : 1;
  else face = z < 0 ? 5 : 2;

  switch (face) {
    case 0: return { face, u: y / x, v: z / x };
    case 1: return { face, u: -x / y, v: z / y };
    case 2: return { face, u: -x / z, v: -y / z };
    case 3: return { face, u: z / x, v: y / x };
    case 4: return { face, u: z / y, v: -x / y };
    default: return { face, u: -y / z, v: -x / z };
  }
}

function faceUvToXyz(face: number, u: number, v: number): [number, number, number] {
  switch (face) {
    case 0: return [1, u, v];
    case 1: return [-u, 1, v];
    case 2: return [-u, -v, 1];
    case 3: return [-1, -v, -u];
    case 4: return [v, -1, -u];
    default: return [v, u, -1];
  }
}

const SWAP_MASK = 1;
const INVERT_MASK = 2;
const POS_TO_IJ = [
  [0, 1, 3, 2],
  [0, 2, 3, 1],
  [3, 2, 0, 1],
  [3, 1, 0, 2],
];
const POS_TO_ORIENT = [SWAP_MASK, 0, 0, INVERT_MASK | SWAP_MASK];

const IJ_TO_POS: number[][] = [
  [0, 1, 3, 2],
  [0, 3, 1, 2],
  [2, 3, 1, 0],
  [2, 1, 3, 0],
];

function ijToHilbert60(i: number, j: number): bigint {
  let bits = 0;
  let result = 0n;
  for (let k = 29; k >= 0; k--) {
    const bitI = (i >> k) & 1;
    const bitJ = (j >> k) & 1;
    const ij = (bitI << 1) | bitJ;
    const pos = IJ_TO_POS[bits][ij];
    result = (result << 2n) | BigInt(pos);
    bits ^= POS_TO_ORIENT[pos];
  }
  return result;
}

function hilbert60ToIj(hilbert: bigint): { i: number; j: number } {
  let i = 0;
  let j = 0;
  let bits = 0;
  for (let k = 29; k >= 0; k--) {
    const pos = Number((hilbert >> BigInt(k * 2)) & 3n);
    const ij = POS_TO_IJ[bits][pos];
    i = (i << 1) | ((ij >> 1) & 1);
    j = (j << 1) | (ij & 1);
    bits ^= POS_TO_ORIENT[pos];
  }
  return { i, j };
}

/** Encodes (lat, lon) into a signed 64-bit S2 Cell ID truncated to level `level` (0..30). */
export function latLonToS2CellId(latDeg: number, lonDeg: number, level: number): bigint {
  const lat = Math.max(-90, Math.min(90, latDeg)) * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const cosLat = Math.cos(lat);
  const x = Math.cos(lon) * cosLat;
  const y = Math.sin(lon) * cosLat;
  const z = Math.sin(lat);

  const { face, u, v } = xyzToFaceUv(x, y, z);
  const s = uvToSt(u);
  const t = uvToSt(v);
  const i = Math.min(MAX_SIZE - 1, Math.max(0, Math.floor(s * MAX_SIZE)));
  const j = Math.min(MAX_SIZE - 1, Math.max(0, Math.floor(t * MAX_SIZE)));

  const leafUnsigned = (BigInt(face) << 61n) | (ijToHilbert60(i, j) << 1n) | 1n;
  const shift = BigInt(2 * (30 - level));
  const lsb = 1n << shift;
  const cellUnsigned = (leafUnsigned & ~(lsb - 1n)) | lsb;
  return BigInt.asIntN(64, cellUnsigned);
}

/** Computes all four canonical indexing S2 levels for SQLite storage via compiled Rust core when loaded. */
export function computeS2Levels(lat: number, lon: number): { s2L4: bigint; s2L8: bigint; s2L12: bigint; s2L15: bigint } {
  const rust = getRustNative();
  if (rust?.computeS2LevelsFast) {
    const r = rust.computeS2LevelsFast(lat, lon);
    return {
      s2L4: BigInt(r.s2L4),
      s2L8: BigInt(r.s2L8),
      s2L12: BigInt(r.s2L12),
      s2L15: BigInt(r.s2L15),
    };
  }
  return {
    s2L4: latLonToS2CellId(lat, lon, 4),
    s2L8: latLonToS2CellId(lat, lon, 8),
    s2L12: latLonToS2CellId(lat, lon, 12),
    s2L15: latLonToS2CellId(lat, lon, 15),
  };
}

/** Decodes any S2 Cell ID back into its geographic center (lat, lon). */
export function s2CellIdToCenter(cellIdSigned: bigint | number): { lat: number; lon: number } {
  const unsigned = BigInt.asUintN(64, BigInt(cellIdSigned));
  const face = Number(unsigned >> 61n);
  const lsb = unsigned & -unsigned;
  const hilbert = ((unsigned ^ lsb) >> 1n) & ((1n << 60n) - 1n);
  const { i, j } = hilbert60ToIj(hilbert);
  const s = (i + 0.5) / MAX_SIZE;
  const t = (j + 0.5) / MAX_SIZE;
  const [x, y, z] = faceUvToXyz(face, stToUv(s), stToUv(t));
  const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * RAD2DEG;
  const lon = Math.atan2(y, x) * RAD2DEG;
  return { lat, lon };
}

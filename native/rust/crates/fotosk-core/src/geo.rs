use rayon::prelude::*;
use std::f64::consts::PI;

const MAX_SIZE: i64 = 1 << 30;
const DEG2RAD: f64 = PI / 180.0;
const RAD2DEG: f64 = 180.0 / PI;
const SWAP_MASK: usize = 1;
const INVERT_MASK: usize = 2;

const POS_TO_IJ: [[i32; 4]; 4] = [
    [0, 1, 3, 2],
    [0, 2, 3, 1],
    [3, 2, 0, 1],
    [3, 1, 0, 2],
];
const POS_TO_ORIENT: [usize; 4] = [SWAP_MASK, 0, 0, INVERT_MASK | SWAP_MASK];
const IJ_TO_POS: [[usize; 4]; 4] = [
    [0, 1, 3, 2],
    [0, 3, 1, 2],
    [2, 3, 1, 0],
    [2, 1, 3, 0],
];

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct S2Levels {
    pub s2_l4: i64,
    pub s2_l8: i64,
    pub s2_l12: i64,
    pub s2_l15: i64,
}

#[inline]
fn uv_to_st(u: f64) -> f64 {
    if u >= 0.0 {
        0.5 * (1.0 + 3.0 * u).sqrt()
    } else {
        1.0 - 0.5 * (1.0 - 3.0 * u).sqrt()
    }
}

#[inline]
fn st_to_uv(s: f64) -> f64 {
    if s >= 0.5 {
        (1.0 / 3.0) * (4.0 * s * s - 1.0)
    } else {
        (1.0 / 3.0) * (1.0 - 4.0 * (1.0 - s) * (1.0 - s))
    }
}

#[inline]
fn xyz_to_face_uv(x: f64, y: f64, z: f64) -> (u8, f64, f64) {
    let ax = x.abs();
    let ay = y.abs();
    let az = z.abs();

    let face = if ax >= ay && ax >= az {
        if x < 0.0 { 3 } else { 0 }
    } else if ay >= az {
        if y < 0.0 { 4 } else { 1 }
    } else if z < 0.0 {
        5
    } else {
        2
    };

    match face {
        0 => (0, y / x, z / x),
        1 => (1, -x / y, z / y),
        2 => (2, -x / z, -y / z),
        3 => (3, z / x, y / x),
        4 => (4, z / y, -x / y),
        _ => (5, -y / z, -x / z),
    }
}

#[inline]
fn face_uv_to_xyz(face: u8, u: f64, v: f64) -> (f64, f64, f64) {
    match face {
        0 => (1.0, u, v),
        1 => (-u, 1.0, v),
        2 => (-u, -v, 1.0),
        3 => (-1.0, -v, -u),
        4 => (v, -1.0, -u),
        _ => (v, u, -1.0),
    }
}

#[inline]
fn ij_to_hilbert60(i: i32, j: i32) -> u64 {
    let mut bits = 0usize;
    let mut result = 0u64;
    for k in (0..30).rev() {
        let bit_i = ((i >> k) & 1) as usize;
        let bit_j = ((j >> k) & 1) as usize;
        let ij = (bit_i << 1) | bit_j;
        let pos = IJ_TO_POS[bits][ij];
        result = (result << 2) | (pos as u64);
        bits ^= POS_TO_ORIENT[pos];
    }
    result
}

#[inline]
fn hilbert60_to_ij(hilbert: u64) -> (i32, i32) {
    let mut i = 0i32;
    let mut j = 0i32;
    let mut bits = 0usize;
    for k in (0..30).rev() {
        let pos = ((hilbert >> (k * 2)) & 3) as usize;
        let ij = POS_TO_IJ[bits][pos];
        i = (i << 1) | ((ij >> 1) & 1);
        j = (j << 1) | (ij & 1);
        bits ^= POS_TO_ORIENT[pos];
    }
    (i, j)
}

#[inline]
pub fn lat_lon_to_s2_cell_id(lat_deg: f64, lon_deg: f64, level: u8) -> i64 {
    let clamped_lat = lat_deg.clamp(-90.0, 90.0) * DEG2RAD;
    let lon = lon_deg * DEG2RAD;
    let cos_lat = clamped_lat.cos();
    let x = lon.cos() * cos_lat;
    let y = lon.sin() * cos_lat;
    let z = clamped_lat.sin();

    let (face, u, v) = xyz_to_face_uv(x, y, z);
    let s = uv_to_st(u);
    let t = uv_to_st(v);
    let i = ((s * (MAX_SIZE as f64)).floor() as i64).clamp(0, MAX_SIZE - 1) as i32;
    let j = ((t * (MAX_SIZE as f64)).floor() as i64).clamp(0, MAX_SIZE - 1) as i32;

    let leaf_unsigned = ((face as u64) << 61) | (ij_to_hilbert60(i, j) << 1) | 1;
    let shift = 2 * (30 - level.min(30));
    let lsb = 1u64 << shift;
    let cell_unsigned = (leaf_unsigned & !(lsb - 1)) | lsb;
    cell_unsigned as i64
}

#[inline]
pub fn compute_s2_levels(lat: f64, lon: f64) -> S2Levels {
    S2Levels {
        s2_l4: lat_lon_to_s2_cell_id(lat, lon, 4),
        s2_l8: lat_lon_to_s2_cell_id(lat, lon, 8),
        s2_l12: lat_lon_to_s2_cell_id(lat, lon, 12),
        s2_l15: lat_lon_to_s2_cell_id(lat, lon, 15),
    }
}

pub fn compute_s2_levels_batch(coords: &[(f64, f64)]) -> Vec<S2Levels> {
    coords
        .par_iter()
        .map(|&(lat, lon)| compute_s2_levels(lat, lon))
        .collect()
}

pub fn s2_cell_id_to_center(cell_id_signed: i64) -> (f64, f64) {
    let unsigned = cell_id_signed as u64;
    let face = (unsigned >> 61) as u8;
    let lsb = unsigned & unsigned.wrapping_neg();
    let mut cell_pos = lsb.trailing_zeros() as i32;
    if unsigned == 0 {
        cell_pos = 0;
    }
    let level = 30 - ((cell_pos - 1) / 2);
    let hilbert = (unsigned & ((1u64 << 61) - 1)) >> 1;
    let (i, j) = hilbert60_to_ij(hilbert);
    let size = 1i64 << (30 - level.max(0));
    let center_i = (i as i64) | (size >> 1);
    let center_j = (j as i64) | (size >> 1);
    let s = (center_i as f64) / (MAX_SIZE as f64);
    let t = (center_j as f64) / (MAX_SIZE as f64);
    let (x, y, z) = face_uv_to_xyz(face, st_to_uv(s), st_to_uv(t));
    let lat = z.atan2((x * x + y * y).sqrt()) * RAD2DEG;
    let lon = y.atan2(x) * RAD2DEG;
    (lat, lon)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s2_roundtrip_jodhpur_and_sao_paulo() {
        let l8 = lat_lon_to_s2_cell_id(26.2389, 73.0243, 8);
        let (lat, lon) = s2_cell_id_to_center(l8);
        assert!((lat - 26.2389).abs() < 0.5, "lat={lat}");
        assert!((lon - 73.0243).abs() < 0.5, "lon={lon}");

        let batch = compute_s2_levels_batch(&[(26.2389, 73.0243), (-23.5505, -46.6333)]);
        assert_eq!(batch.len(), 2);
        assert_ne!(batch[0].s2_l4, batch[1].s2_l4);
    }
}

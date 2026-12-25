use rayon::prelude::*;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorScore {
    pub index: u32,
    pub score: f32,
}

#[inline]
pub fn cosine_sim_slice(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    // 8-wide unrolled accumulator helps LLVM auto-vectorize to ARM NEON / x86 AVX cleanly
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    let chunks = n / 4;
    for i in 0..chunks {
        let base = i * 4;
        s0 += a[base] * b[base];
        s1 += a[base + 1] * b[base + 1];
        s2 += a[base + 2] * b[base + 2];
        s3 += a[base + 3] * b[base + 3];
    }
    let mut sum = (s0 + s1) + (s2 + s3);
    for i in (chunks * 4)..n {
        sum += a[i] * b[i];
    }
    sum
}

/// True L2-normalized cosine similarity `dot(a, b) / (||a|| * ||b||)`, safe against unnormalized centroids.
#[inline]
pub fn cosine_sim_normalized(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for i in 0..n {
        let av = a[i];
        let bv = b[i];
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-8 {
        (dot / denom).clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Computes top-K cosine similarity hits across a contiguous f32 byte matrix `[N x dim]` in parallel.
pub fn search_top_k_f32_bytes(query: &[f32], packed_matrix_bytes: &[u8], top_k: usize) -> Vec<VectorScore> {
    search_top_k_filtered_f32_bytes(query, packed_matrix_bytes, top_k, f32::NEG_INFINITY, 0.0)
}

/// Computes top-K cosine similarity hits enforcing both an absolute floor and a median-contrast floor.
pub fn search_top_k_filtered_f32_bytes(
    query: &[f32],
    packed_matrix_bytes: &[u8],
    top_k: usize,
    min_score: f32,
    min_margin_above_median: f32,
) -> Vec<VectorScore> {
    let dim = query.len();
    if dim == 0 || top_k == 0 {
        return Vec::new();
    }
    let stride_bytes = dim * 4;
    let count = packed_matrix_bytes.len() / stride_bytes;
    if count == 0 {
        return Vec::new();
    }

    let mut scores: Vec<VectorScore> = (0..count)
        .into_par_iter()
        .map(|idx| {
            let start = idx * stride_bytes;
            let slice_bytes = &packed_matrix_bytes[start..start + stride_bytes];
            let mut dot0 = 0.0f32;
            let mut dot1 = 0.0f32;
            for d in 0..(dim / 2) {
                let off0 = (d * 2) * 4;
                let off1 = off0 + 4;
                let v0 = f32::from_le_bytes([
                    slice_bytes[off0],
                    slice_bytes[off0 + 1],
                    slice_bytes[off0 + 2],
                    slice_bytes[off0 + 3],
                ]);
                let v1 = f32::from_le_bytes([
                    slice_bytes[off1],
                    slice_bytes[off1 + 1],
                    slice_bytes[off1 + 2],
                    slice_bytes[off1 + 3],
                ]);
                dot0 += query[d * 2] * v0;
                dot1 += query[d * 2 + 1] * v1;
            }
            if dim % 2 == 1 {
                let off = (dim - 1) * 4;
                let v = f32::from_le_bytes([
                    slice_bytes[off],
                    slice_bytes[off + 1],
                    slice_bytes[off + 2],
                    slice_bytes[off + 3],
                ]);
                dot0 += query[dim - 1] * v;
            }
            VectorScore {
                index: idx as u32,
                score: dot0 + dot1,
            }
        })
        .collect();

    let effective_floor = if min_margin_above_median > 0.0 && scores.len() >= 8 {
        let mid = scores.len() / 2;
        scores.select_nth_unstable_by(mid, |a, b| {
            a.score.partial_cmp(&b.score).unwrap_or(std::cmp::Ordering::Equal)
        });
        let median = scores[mid].score;
        min_score.max(median + min_margin_above_median)
    } else {
        min_score
    };

    if effective_floor.is_finite() {
        scores.retain(|s| s.score >= effective_floor);
    }

    if scores.len() > top_k {
        scores.select_nth_unstable_by(top_k - 1, |a, b| {
            b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal)
        });
        scores.truncate(top_k);
    }
    scores.sort_unstable_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    scores
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtered_vector_search_rejects_uniform_low_similarity_noise() {
        let query = [1.0f32, 0.0, 0.0, 0.0];
        let mut packed = Vec::new();
        for i in 0..10 {
            let v: [f32; 4] = if i == 9 { [0.22, 0.97, 0.0, 0.0] } else { [0.11, 0.99, 0.0, 0.0] };
            for f in v {
                packed.extend_from_slice(&f.to_le_bytes());
            }
        }
        assert!(search_top_k_filtered_f32_bytes(&query, &packed, 10, 0.243, 0.14).is_empty());

        packed.extend_from_slice(&0.30f32.to_le_bytes());
        packed.extend_from_slice(&0.95f32.to_le_bytes());
        packed.extend_from_slice(&0.0f32.to_le_bytes());
        packed.extend_from_slice(&0.0f32.to_le_bytes());
        let hits = search_top_k_filtered_f32_bytes(&query, &packed, 10, 0.243, 0.14);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].index, 10);
    }
}

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhashItem {
    pub id: String,
    pub hash: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhashPair {
    pub a_idx: u32,
    pub b_idx: u32,
    pub distance: u32,
}

/// Exact zero-false-negative Multi-Index Hashing (64-bit pigeonhole slicing) parallelized with Rayon.
/// Matches `max_dist <= 5` fast O(N) lookup across tens of thousands of perceptual hashes in milliseconds.
pub fn find_phash_pairs(items: &[PhashItem], max_dist: u32) -> Vec<PhashPair> {
    let n = items.len();
    if n < 2 {
        return Vec::new();
    }

    if max_dist > 5 {
        return (0..n)
            .into_par_iter()
            .flat_map(|i| {
                let hi = items[i].hash;
                let mut local = Vec::new();
                for j in (i + 1)..n {
                    let dist = (hi ^ items[j].hash).count_ones();
                    if dist <= max_dist {
                        local.push(PhashPair {
                            a_idx: i as u32,
                            b_idx: j as u32,
                            distance: dist,
                        });
                    }
                }
                local
            })
            .collect();
    }

    let num_slices: usize = if max_dist <= 3 {
        4
    } else if max_dist == 4 {
        5
    } else {
        6
    };

    let slice_val = |h: u64, s: usize| -> u16 {
        match num_slices {
            4 => ((h >> (s * 16)) & 0xFFFF) as u16,
            5 => match s {
                0 => (h & 0x1FFF) as u16,
                1 => ((h >> 13) & 0x1FFF) as u16,
                2 => ((h >> 26) & 0x1FFF) as u16,
                3 => ((h >> 39) & 0x1FFF) as u16,
                _ => ((h >> 52) & 0x0FFF) as u16,
            },
            _ => match s {
                0 => (h & 0x7FF) as u16,
                1 => ((h >> 11) & 0x7FF) as u16,
                2 => ((h >> 22) & 0x3FF) as u16,
                3 => ((h >> 32) & 0x7FF) as u16,
                4 => ((h >> 43) & 0x7FF) as u16,
                _ => ((h >> 54) & 0x3FF) as u16,
            },
        }
    };

    let mut tables: Vec<HashMap<u16, Vec<u32>>> = (0..num_slices).map(|_| HashMap::new()).collect();
    for (idx, item) in items.iter().enumerate() {
        for (s, table) in tables.iter_mut().enumerate() {
            let key = slice_val(item.hash, s);
            table.entry(key).or_default().push(idx as u32);
        }
    }

    (0..n)
        .into_par_iter()
        .flat_map(|i| {
            let hi = items[i].hash;
            let mut seen = HashSet::new();
            let mut local = Vec::new();
            for (s, table) in tables.iter().enumerate() {
                let key = slice_val(hi, s);
                if let Some(bucket) = table.get(&key) {
                    for &cand in bucket {
                        let c = cand as usize;
                        if c <= i || !seen.insert(cand) {
                            continue;
                        }
                        let dist = (hi ^ items[c].hash).count_ones();
                        if dist <= max_dist {
                            local.push(PhashPair {
                                a_idx: i as u32,
                                b_idx: cand,
                                distance: dist,
                            });
                        }
                    }
                }
            }
            local
        })
        .collect()
}

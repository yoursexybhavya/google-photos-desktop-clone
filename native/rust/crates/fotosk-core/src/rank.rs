use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct FusedRankEntry {
    pub rowid: i64,
    pub rrf: f64,
    pub has_fts: bool,
    pub has_semantic: bool,
}

/// Performs Reciprocal Rank Fusion (k=60) over FTS5 and semantic similarity hits.
pub fn fuse_hybrid_ranks(
    fts_rowids: &[i64],
    sem_rowids: &[i64],
    limit: usize,
) -> Vec<FusedRankEntry> {
    let k = 60.0f64;
    let mut map: HashMap<i64, (f64, bool, bool)> = HashMap::with_capacity(fts_rowids.len() + sem_rowids.len());

    for (idx, &rowid) in fts_rowids.iter().enumerate() {
        let contrib = 2.5 / (k + (idx as f64) + 1.0);
        let e = map.entry(rowid).or_insert((0.0, false, false));
        if !e.1 {
            e.0 += contrib;
            e.1 = true;
        }
    }

    for (idx, &rowid) in sem_rowids.iter().enumerate() {
        let contrib = 1.0 / (k + (idx as f64) + 1.0);
        let e = map.entry(rowid).or_insert((0.0, false, false));
        if !e.2 {
            e.0 += contrib;
            e.2 = true;
        }
    }

    let mut items: Vec<FusedRankEntry> = map
        .into_iter()
        .map(|(rowid, (rrf, has_fts, has_semantic))| FusedRankEntry {
            rowid,
            rrf,
            has_fts,
            has_semantic,
        })
        .collect();

    items.sort_unstable_by(|a, b| {
        b.rrf
            .total_cmp(&a.rrf)
            .then_with(|| b.rowid.cmp(&a.rowid))
    });
    items.truncate(limit);
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prioritizes_hybrid_overlap_hits() {
        let fused = fuse_hybrid_ranks(&[10, 20, 30], &[20, 40], 10);
        assert_eq!(fused[0].rowid, 20);
        assert!(fused[0].has_fts && fused[0].has_semantic);
    }
}

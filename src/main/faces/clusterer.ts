import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

export const FACE_COSINE_THRESHOLD = 0.62;

export function float32ArrayToBlob(vec: number[]): Buffer {
  const f32 = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) f32[i] = vec[i];
  return Buffer.from(f32.buffer);
}

export function blobToFloat32Array(blob: Buffer): Float32Array {
  return new Float32Array(blob.buffer, blob.byteOffset, Math.floor(blob.byteLength / 4));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return dot;
}

export function computeNormalizedCentroid(vectors: Float32Array[]): Buffer {
  const dim = vectors[0]?.length ?? 512;
  const sum = new Float32Array(dim);
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) sum[i] += v[i];
  }
  let normSq = 0;
  for (let i = 0; i < dim; i++) normSq += sum[i] * sum[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-8) {
    for (let i = 0; i < dim; i++) sum[i] /= norm;
  }
  return Buffer.from(sum.buffer);
}

export function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/**
 * Re-clusters all human faces (preserving manually overridden/named cluster assignments where valid)
 * using cosine similarity graph components while strictly obeying face_constraints
 * (`must_not_link`, `must_link` with canonical face_id_a < face_id_b).
 */
export function clusterAllFaces(db: Database.Database, threshold = FACE_COSINE_THRESHOLD): { clustersCount: number; facesAssigned: number } {
  const faces = db
    .prepare(
      `SELECT face_id, media_id, cluster_id, quality_score, embedding_blob, is_manual_override
       FROM faces
       ORDER BY created_at ASC`
    )
    .all() as Array<{
    face_id: string;
    media_id: string;
    cluster_id: string | null;
    quality_score: number;
    embedding_blob: Buffer;
    is_manual_override: number;
  }>;

  if (faces.length === 0) return { clustersCount: 0, facesAssigned: 0 };

  const constraints = db
    .prepare('SELECT face_id_a, face_id_b, constraint_type FROM face_constraints')
    .all() as Array<{ face_id_a: string; face_id_b: string; constraint_type: 'must_not_link' | 'must_link' }>;

  const mustNotLink = new Set<string>();
  const mustLinkPairs: Array<[string, string]> = [];
  for (const c of constraints) {
    const [a, b] = canonicalPair(c.face_id_a, c.face_id_b);
    if (c.constraint_type === 'must_not_link') {
      mustNotLink.add(`${a}\0${b}`);
    } else {
      mustLinkPairs.push([a, b]);
    }
  }

  const existingNamed = db
    .prepare("SELECT cluster_id, name, hide_mode FROM person_clusters WHERE entity_type = 'human'")
    .all() as Array<{ cluster_id: string; name: string | null; hide_mode: string }>;
  const preservedClusterIds = new Set(existingNamed.filter((c) => c.name !== null || c.hide_mode !== 'none').map((c) => c.cluster_id));

  const vectors = new Map<string, Float32Array>();
  for (const f of faces) vectors.set(f.face_id, blobToFloat32Array(f.embedding_blob));

  // Build connected groups using Union-Find that refuses to merge components containing any must_not_link pair
  const parent = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const f of faces) {
    parent.set(f.face_id, f.face_id);
    members.set(f.face_id, [f.face_id]);
  }

  const find = (x: string): string => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur)!;
    while (parent.get(x) !== cur) {
      const next = parent.get(x)!;
      parent.set(x, cur);
      x = next;
    }
    return cur;
  };

  const canUnion = (ra: string, rb: string): boolean => {
    if (ra === rb) return false;
    const ma = members.get(ra)!;
    const mb = members.get(rb)!;
    let sumSim = 0;
    for (const fa of ma) {
      const va = vectors.get(fa)!;
      for (const fb of mb) {
        const [pa, pb] = canonicalPair(fa, fb);
        if (mustNotLink.has(`${pa}\0${pb}`)) return false;
        sumSim += cosineSimilarity(va, vectors.get(fb)!);
      }
    }
    return sumSim / (ma.length * mb.length) >= threshold * 0.85;
  };

  const union = (a: string, b: string, checkConstraints = true) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (checkConstraints && !canUnion(ra, rb)) return;
    const ma = members.get(ra)!;
    const mb = members.get(rb)!;
    if (ma.length >= mb.length) {
      parent.set(rb, ra);
      ma.push(...mb);
      members.delete(rb);
    } else {
      parent.set(ra, rb);
      mb.push(...ma);
      members.delete(ra);
    }
  };

  // Honor explicit must_link constraints first
  for (const [a, b] of mustLinkPairs) {
    if (parent.has(a) && parent.has(b)) union(a, b, false);
  }

  // Group faces that already belong to preserved (named / manual / hidden) clusters together if not blocked
  const preservedGroups = new Map<string, string[]>();
  for (const f of faces) {
    if (f.cluster_id && (f.is_manual_override === 1 || preservedClusterIds.has(f.cluster_id))) {
      const arr = preservedGroups.get(f.cluster_id) ?? [];
      arr.push(f.face_id);
      preservedGroups.set(f.cluster_id, arr);
    }
  }
  for (const groupFaces of preservedGroups.values()) {
    for (let i = 1; i < groupFaces.length; i++) {
      union(groupFaces[0], groupFaces[i], true);
    }
  }

  // Cosine similarity edges across sorted highest-similarity matches
  const edges: Array<{ a: string; b: string; sim: number }> = [];
  for (let i = 0; i < faces.length; i++) {
    const va = vectors.get(faces[i].face_id)!;
    for (let j = i + 1; j < faces.length; j++) {
      const vb = vectors.get(faces[j].face_id)!;
      const sim = cosineSimilarity(va, vb);
      if (sim >= threshold) {
        edges.push({ a: faces[i].face_id, b: faces[j].face_id, sim });
      }
    }
  }
  edges.sort((x, y) => y.sim - x.sim);

  for (const e of edges) {
    union(e.a, e.b, true);
  }

  // Persist normalized cluster records back to SQLite
  const now = Date.now();
  const faceRowMap = new Map(faces.map((f) => [f.face_id, f]));
  const finalGroups = Array.from(members.values());

  const tx = db.transaction(() => {
    db.prepare('UPDATE faces SET cluster_id = NULL').run();
    db.prepare("DELETE FROM person_clusters WHERE entity_type = 'human' AND name IS NULL AND hide_mode = 'none'").run();

    const insCluster = db.prepare(
      `INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
       VALUES (?, NULL, ?, 'human', 'none', ?, ?, ?)
       ON CONFLICT(cluster_id) DO UPDATE SET
         cover_face_id = excluded.cover_face_id,
         centroid_blob = excluded.centroid_blob,
         face_count = excluded.face_count,
         updated_at = excluded.updated_at`
    );
    const assignFace = db.prepare('UPDATE faces SET cluster_id = ? WHERE face_id = ?');

    const usedClusterIds = new Set<string>();
    for (const group of finalGroups) {
      // Preserve an existing named/hidden cluster ID if any member belonged to one
      let clusterId: string | null = null;
      for (const fid of group) {
        const oldCid = faceRowMap.get(fid)?.cluster_id ?? null;
        if (oldCid && preservedClusterIds.has(oldCid) && !usedClusterIds.has(oldCid)) {
          clusterId = oldCid;
          break;
        }
      }
      if (!clusterId) clusterId = crypto.randomUUID();
      usedClusterIds.add(clusterId);

      let coverFace = group[0];
      let bestQuality = -1;
      const groupVecs: Float32Array[] = [];
      for (const fid of group) {
        const row = faceRowMap.get(fid)!;
        if (row.quality_score > bestQuality) {
          bestQuality = row.quality_score;
          coverFace = fid;
        }
        groupVecs.push(vectors.get(fid)!);
      }
      const centroid = computeNormalizedCentroid(groupVecs);
      insCluster.run(clusterId, coverFace, centroid, group.length, now);
      for (const fid of group) {
        assignFace.run(clusterId, fid);
      }
    }

    // Prune any preserved cluster left with 0 faces
    db.prepare("DELETE FROM person_clusters WHERE entity_type = 'human' AND cluster_id NOT IN (SELECT DISTINCT cluster_id FROM faces WHERE cluster_id IS NOT NULL)").run();
  });

  tx();
  return { clustersCount: finalGroups.length, facesAssigned: faces.length };
}

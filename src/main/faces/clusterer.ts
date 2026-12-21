import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FaceSensitivityMode } from '../../shared/platform-bridge';
import { getRustNative } from '../rust-native';

export const FACE_COSINE_THRESHOLD = 0.58;
export const CLUSTERING_MIN_QUALITY = 0.28;
const CORE_CENTROID_MIN_QUALITY = 0.38;
const LARGE_FACE_CLUSTER_SWITCH = 800;

export const FACE_SENSITIVITY_THRESHOLDS: Record<FaceSensitivityMode, number> = {
  strict: 0.64,
  balanced: 0.58,
  inclusive: 0.50,
};

export function getConfiguredFaceThreshold(db: Database.Database): number {
  try {
    const row = db
      .prepare("SELECT value FROM app_settings WHERE key = 'ai_face_sensitivity'")
      .get() as { value: string } | undefined;
    const mode = (row?.value ?? 'balanced') as FaceSensitivityMode;
    return FACE_SENSITIVITY_THRESHOLDS[mode] ?? FACE_COSINE_THRESHOLD;
  } catch {
    return FACE_COSINE_THRESHOLD;
  }
}

interface ParsedBboxCenter {
  cx: number;
  cy: number;
}

function parseBboxCenter(json: string | null | undefined): ParsedBboxCenter | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { x?: number; y?: number; w?: number; h?: number };
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return {
        cx: parsed.x + (typeof parsed.w === 'number' ? parsed.w * 0.5 : 0),
        cy: parsed.y + (typeof parsed.h === 'number' ? parsed.h * 0.5 : 0),
      };
    }
  } catch {
    // ignore malformed bbox
  }
  return null;
}

function samePhotoDistinctFaceConflict(
  existingBoxes: Map<string, ParsedBboxCenter[]>,
  mediaId: string,
  candidateBox: ParsedBboxCenter | null,
  sim: number
): boolean {
  if (sim >= 0.78 || !candidateBox) return false;
  const arr = existingBoxes.get(mediaId);
  if (!arr || arr.length === 0) return false;
  for (const b of arr) {
    const dx = b.cx - candidateBox.cx;
    const dy = b.cy - candidateBox.cy;
    if (dx * dx + dy * dy > 0.08 * 0.08) {
      return true;
    }
  }
  return false;
}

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
export function clusterAllFaces(db: Database.Database, threshold = getConfiguredFaceThreshold(db)): { clustersCount: number; facesAssigned: number } {
  const allFaces = db
    .prepare(
      `SELECT f.face_id, f.media_id, f.cluster_id, f.quality_score, f.bbox_norm_json, f.embedding_blob, f.is_manual_override,
              (m.is_trashed = 0 AND m.is_hidden_companion = 0) AS is_active
       FROM faces f
       JOIN media_items m ON m.media_id = f.media_id
       ORDER BY f.created_at ASC`
    )
    .all() as Array<{
    face_id: string;
    media_id: string;
    cluster_id: string | null;
    quality_score: number;
    bbox_norm_json: string;
    embedding_blob: Buffer;
    is_manual_override: number;
    is_active: number;
  }>;

  if (allFaces.length === 0) return { clustersCount: 0, facesAssigned: 0 };

  const constraints = db
    .prepare('SELECT face_id_a, face_id_b, constraint_type FROM face_constraints')
    .all() as Array<{ face_id_a: string; face_id_b: string; constraint_type: 'must_not_link' | 'must_link' }>;

  const mustNotLink = new Set<string>();
  const mustLinkPairs: Array<[string, string]> = [];
  const mustLinkIds = new Set<string>();
  for (const c of constraints) {
    const [a, b] = canonicalPair(c.face_id_a, c.face_id_b);
    if (c.constraint_type === 'must_not_link') {
      mustNotLink.add(`${a}\0${b}`);
    } else {
      mustLinkPairs.push([a, b]);
      mustLinkIds.add(a);
      mustLinkIds.add(b);
    }
  }

  const existingNamed = db
    .prepare("SELECT cluster_id, name, hide_mode FROM person_clusters WHERE entity_type = 'human'")
    .all() as Array<{ cluster_id: string; name: string | null; hide_mode: string }>;
  const preservedClusterIds = new Set(existingNamed.filter((c) => c.name !== null || c.hide_mode !== 'none').map((c) => c.cluster_id));
  const namedClusterIds = new Set(existingNamed.filter((c) => c.name !== null).map((c) => c.cluster_id));

  // Filter out noisy / occluded / non-face detections unless explicitly preserved or linked by the user
  const faces = allFaces.filter(
    (f) =>
      f.quality_score >= CLUSTERING_MIN_QUALITY ||
      f.is_manual_override === 1 ||
      mustLinkIds.has(f.face_id) ||
      (f.cluster_id !== null && preservedClusterIds.has(f.cluster_id))
  );

  if (faces.length === 0) {
    db.transaction(() => {
      db.prepare('UPDATE faces SET cluster_id = NULL').run();
      db.prepare("DELETE FROM person_clusters WHERE entity_type = 'human' AND name IS NULL AND hide_mode = 'none'").run();
      db.prepare("UPDATE person_clusters SET face_count = 0, cover_face_id = NULL WHERE entity_type = 'human'").run();
    })();
    return { clustersCount: 0, facesAssigned: 0 };
  }

  const vectors = new Map<string, Float32Array>();
  for (const f of faces) vectors.set(f.face_id, blobToFloat32Array(f.embedding_blob));

  const faceNamedId = new Map<string, string>();
  for (const f of faces) {
    if (f.cluster_id && namedClusterIds.has(f.cluster_id)) {
      faceNamedId.set(f.face_id, f.cluster_id);
    }
  }

  let finalGroups: string[][];

  if (faces.length <= LARGE_FACE_CLUSTER_SWITCH) {
    // Exact graph Union-Find for smaller sets (<= 800 faces)
    const parent = new Map<string, string>();
    const members = new Map<string, string[]>();
    const groupNamed = new Map<string, string | null>();
    for (const f of faces) {
      parent.set(f.face_id, f.face_id);
      members.set(f.face_id, [f.face_id]);
      groupNamed.set(f.face_id, faceNamedId.get(f.face_id) ?? null);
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
      const na = groupNamed.get(ra);
      const nb = groupNamed.get(rb);
      if (na && nb && na !== nb) return false;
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
      const mergedNamed = groupNamed.get(ra) ?? groupNamed.get(rb) ?? null;
      if (ma.length >= mb.length) {
        parent.set(rb, ra);
        ma.push(...mb);
        members.delete(rb);
        groupNamed.set(ra, mergedNamed);
        groupNamed.delete(rb);
      } else {
        parent.set(ra, rb);
        mb.push(...ma);
        members.delete(ra);
        groupNamed.set(rb, mergedNamed);
        groupNamed.delete(ra);
      }
    };

    for (const [a, b] of mustLinkPairs) {
      if (parent.has(a) && parent.has(b)) union(a, b, false);
    }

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
    finalGroups = Array.from(members.values());
  } else {
    // Scalable O(N * K) quality-seeded centroid clustering for large libraries (> 800 faces)
    finalGroups = clusterLargeFacesCentroid(faces, vectors, mustNotLink, mustLinkPairs, preservedClusterIds, namedClusterIds, threshold);
  }

  const now = Date.now();
  const faceRowMap = new Map(faces.map((f) => [f.face_id, f]));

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

      let coverFace: string | null = null;
      let bestQuality = -1;
      let activeCount = 0;
      const activeVecs: Float32Array[] = [];
      const groupVecs: Float32Array[] = [];
      for (const fid of group) {
        const row = faceRowMap.get(fid)!;
        const vec = vectors.get(fid)!;
        groupVecs.push(vec);
        if (row.is_active === 1) {
          activeCount++;
          activeVecs.push(vec);
          if (row.quality_score > bestQuality) {
            bestQuality = row.quality_score;
            coverFace = fid;
          }
        }
      }
      const centroid = computeNormalizedCentroid(activeVecs.length > 0 ? activeVecs : groupVecs);
      insCluster.run(clusterId, coverFace, centroid, activeCount, now);
      for (const fid of group) {
        assignFace.run(clusterId, fid);
      }
    }

    // Prune any preserved cluster left with 0 faces
    db.prepare("DELETE FROM person_clusters WHERE entity_type = 'human' AND cluster_id NOT IN (SELECT DISTINCT cluster_id FROM faces WHERE cluster_id IS NOT NULL)").run();
  });

  tx();
  const clustersCount = (
    db.prepare("SELECT COUNT(*) AS c FROM person_clusters WHERE entity_type = 'human' AND face_count > 0").get() as { c: number }
  ).c;
  return { clustersCount, facesAssigned: faces.length };
}

interface CentroidGroup {
  faces: string[];
  faceSet: Set<string>;
  namedClusterId: string | null;
  seedVec: Float32Array;
  sumVec: Float32Array;
  centroid: Float32Array;
  coreCount: number;
  mediaBoxes: Map<string, ParsedBboxCenter[]>;
}

function normalizeSumVector(sumVec: Float32Array): Float32Array {
  const out = new Float32Array(sumVec.length);
  let normSq = 0;
  for (let i = 0; i < sumVec.length; i++) normSq += sumVec[i] * sumVec[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-8) {
    for (let i = 0; i < sumVec.length; i++) out[i] = sumVec[i] / norm;
  }
  return out;
}

function addVecIntoGroup(
  g: CentroidGroup,
  fid: string,
  vec: Float32Array,
  qualityScore: number,
  mediaId: string,
  bboxCenter: ParsedBboxCenter | null
): void {
  g.faces.push(fid);
  g.faceSet.add(fid);
  if (bboxCenter) {
    const arr = g.mediaBoxes.get(mediaId) ?? [];
    arr.push(bboxCenter);
    g.mediaBoxes.set(mediaId, arr);
  }
  if (qualityScore >= CORE_CENTROID_MIN_QUALITY || g.coreCount < 4) {
    for (let i = 0; i < vec.length; i++) g.sumVec[i] += vec[i];
    g.centroid = normalizeSumVector(g.sumVec);
    g.coreCount += 1;
  }
}

function groupConflictsWithFace(g: CentroidGroup, fid: string, mustNotMap: Map<string, Set<string>>): boolean {
  const blocked = mustNotMap.get(fid);
  if (!blocked || blocked.size === 0) return false;
  for (const b of blocked) {
    if (g.faceSet.has(b)) return true;
  }
  return false;
}

function groupsConflict(a: CentroidGroup, b: CentroidGroup, mustNotMap: Map<string, Set<string>>, pairSim: number): boolean {
  if (a.namedClusterId && b.namedClusterId && a.namedClusterId !== b.namedClusterId) return true;
  if (pairSim < 0.78) {
    for (const [mid, boxesA] of a.mediaBoxes) {
      const boxesB = b.mediaBoxes.get(mid);
      if (!boxesB) continue;
      for (const ba of boxesA) {
        for (const bb of boxesB) {
          const dx = ba.cx - bb.cx;
          const dy = ba.cy - bb.cy;
          if (dx * dx + dy * dy > 0.08 * 0.08) return true;
        }
      }
    }
  }
  const [smaller, larger] = a.faces.length <= b.faces.length ? [a, b] : [b, a];
  for (const fid of smaller.faces) {
    if (groupConflictsWithFace(larger, fid, mustNotMap)) return true;
  }
  return false;
}

function clusterLargeFacesCentroid(
  faces: Array<{ face_id: string; media_id: string; cluster_id: string | null; quality_score: number; bbox_norm_json: string; is_manual_override: number }>,
  vectors: Map<string, Float32Array>,
  mustNotLink: Set<string>,
  mustLinkPairs: Array<[string, string]>,
  preservedClusterIds: Set<string>,
  namedClusterIds: Set<string>,
  threshold: number
): string[][] {
  const rust = getRustNative();
  if (rust && faces.length > 0) {
    const rustFaces = faces.map((f) => {
      const box = parseBboxCenter(f.bbox_norm_json);
      return {
        faceId: f.face_id,
        mediaId: f.media_id,
        clusterId: f.cluster_id ?? undefined,
        qualityScore: f.quality_score,
        bboxCx: box?.cx ?? undefined,
        bboxCy: box?.cy ?? undefined,
        isManualOverride: f.is_manual_override === 1,
        isPreserved: Boolean(f.cluster_id && preservedClusterIds.has(f.cluster_id)),
        isNamed: Boolean(f.cluster_id && namedClusterIds.has(f.cluster_id)),
        embedding: vectors.get(f.face_id)!,
      };
    });
    const mnl = Array.from(mustNotLink).map((k) => {
      const [a, b] = k.split('\0');
      return { a, b };
    });
    const ml = mustLinkPairs.map(([a, b]) => ({ a, b }));
    return rust.clusterLargeFacesFast(rustFaces, mnl, ml, threshold).map((g) => g.faceIds);
  }
  const mustNotMap = new Map<string, Set<string>>();
  for (const key of mustNotLink) {
    const [a, b] = key.split('\0');
    if (!mustNotMap.has(a)) mustNotMap.set(a, new Set());
    if (!mustNotMap.has(b)) mustNotMap.set(b, new Set());
    mustNotMap.get(a)!.add(b);
    mustNotMap.get(b)!.add(a);
  }

  const bboxMap = new Map<string, ParsedBboxCenter | null>();
  const faceMeta = new Map<string, { mediaId: string; qualityScore: number }>();
  for (const f of faces) {
    bboxMap.set(f.face_id, parseBboxCenter(f.bbox_norm_json));
    faceMeta.set(f.face_id, { mediaId: f.media_id, qualityScore: f.quality_score });
  }

  const assigned = new Set<string>();
  const groups: CentroidGroup[] = [];

  const createGroup = (seedId: string, namedClusterId: string | null = null): CentroidGroup => {
    const vec = vectors.get(seedId)!;
    const sumVec = new Float32Array(vec);
    const meta = faceMeta.get(seedId)!;
    const mediaBoxes = new Map<string, ParsedBboxCenter[]>();
    const bc = bboxMap.get(seedId);
    if (bc) mediaBoxes.set(meta.mediaId, [bc]);
    const g: CentroidGroup = {
      faces: [seedId],
      faceSet: new Set([seedId]),
      namedClusterId,
      seedVec: vec,
      sumVec,
      centroid: normalizeSumVector(sumVec),
      coreCount: 1,
      mediaBoxes,
    };
    groups.push(g);
    assigned.add(seedId);
    return g;
  };

  // Seed preserved (named / manual / hidden) groups first, ordered by best quality for strong exemplar
  const preservedBuckets = new Map<string, typeof faces>();
  for (const f of faces) {
    if (f.cluster_id && (f.is_manual_override === 1 || preservedClusterIds.has(f.cluster_id))) {
      const arr = preservedBuckets.get(f.cluster_id) ?? [];
      arr.push(f);
      preservedBuckets.set(f.cluster_id, arr);
    }
  }
  for (const [cid, bucketFaces] of preservedBuckets) {
    bucketFaces.sort((a, b) => b.quality_score - a.quality_score);
    const namedId = namedClusterIds.has(cid) ? cid : null;
    const g = createGroup(bucketFaces[0].face_id, namedId);
    for (let i = 1; i < bucketFaces.length; i++) {
      const f = bucketFaces[i];
      if (!groupConflictsWithFace(g, f.face_id, mustNotMap)) {
        addVecIntoGroup(g, f.face_id, vectors.get(f.face_id)!, f.quality_score, f.media_id, bboxMap.get(f.face_id) ?? null);
        assigned.add(f.face_id);
      }
    }
  }

  // Honor must_link pairs
  const faceToGroup = new Map<string, CentroidGroup>();
  for (const g of groups) {
    for (const fid of g.faces) faceToGroup.set(fid, g);
  }
  for (const [a, b] of mustLinkPairs) {
    if (!vectors.has(a) || !vectors.has(b)) continue;
    const ga = faceToGroup.get(a);
    const gb = faceToGroup.get(b);
    const ma = faceMeta.get(a)!;
    const mb = faceMeta.get(b)!;
    if (!ga && !gb) {
      const g = createGroup(a, null);
      addVecIntoGroup(g, b, vectors.get(b)!, mb.qualityScore, mb.mediaId, bboxMap.get(b) ?? null);
      assigned.add(b);
      faceToGroup.set(a, g);
      faceToGroup.set(b, g);
    } else if (ga && !gb) {
      addVecIntoGroup(ga, b, vectors.get(b)!, mb.qualityScore, mb.mediaId, bboxMap.get(b) ?? null);
      assigned.add(b);
      faceToGroup.set(b, ga);
    } else if (!ga && gb) {
      addVecIntoGroup(gb, a, vectors.get(a)!, ma.qualityScore, ma.mediaId, bboxMap.get(a) ?? null);
      assigned.add(a);
      faceToGroup.set(a, gb);
    } else if (ga && gb && ga !== gb) {
      for (const fid of gb.faces) {
        const mf = faceMeta.get(fid)!;
        addVecIntoGroup(ga, fid, vectors.get(fid)!, mf.qualityScore, mf.mediaId, bboxMap.get(fid) ?? null);
        faceToGroup.set(fid, ga);
      }
      gb.faces = [];
      gb.faceSet.clear();
    }
  }

  // Assign remaining faces sorted by highest quality_score so crisp frontal faces anchor centroids
  const seedGuard = threshold <= 0.52 ? 0.38 : Math.max(0.46, threshold - 0.1);
  const remaining = faces
    .filter((f) => !assigned.has(f.face_id))
    .sort((a, b) => b.quality_score - a.quality_score);

  for (const f of remaining) {
    const vec = vectors.get(f.face_id)!;
    const fBox = bboxMap.get(f.face_id) ?? null;
    let bestGroup: CentroidGroup | null = null;
    let bestSim = threshold;
    for (const g of groups) {
      if (g.faces.length === 0) continue;
      const sim = cosineSimilarity(vec, g.centroid);
      if (
        sim >= bestSim &&
        cosineSimilarity(vec, g.seedVec) >= seedGuard &&
        !samePhotoDistinctFaceConflict(g.mediaBoxes, f.media_id, fBox, sim) &&
        !groupConflictsWithFace(g, f.face_id, mustNotMap)
      ) {
        bestSim = sim;
        bestGroup = g;
      }
    }
    if (bestGroup) {
      addVecIntoGroup(bestGroup, f.face_id, vec, f.quality_score, f.media_id, fBox);
      assigned.add(f.face_id);
    } else {
      createGroup(f.face_id, null);
    }
  }

  // Merge strictly compatible centroids in O(K^2) with reciprocal seed check
  const mergeThresh = threshold <= 0.52 ? 0.57 : Math.max(threshold + 0.06, 0.64);
  const mergeSeedGuard = threshold <= 0.52 ? 0.44 : 0.56;
  let activeGroups = groups.filter((g) => g.faces.length > 0).sort((a, b) => b.faces.length - a.faces.length);
  for (let i = 0; i < activeGroups.length; i++) {
    const gi = activeGroups[i];
    if (gi.faces.length === 0) continue;
    for (let j = i + 1; j < activeGroups.length; j++) {
      const gj = activeGroups[j];
      if (gj.faces.length === 0) continue;
      const sim = cosineSimilarity(gi.centroid, gj.centroid);
      if (
        sim >= mergeThresh &&
        cosineSimilarity(gi.seedVec, gj.centroid) >= mergeSeedGuard &&
        cosineSimilarity(gj.seedVec, gi.centroid) >= mergeSeedGuard &&
        !groupsConflict(gi, gj, mustNotMap, sim)
      ) {
        for (const fid of gj.faces) {
          const mf = faceMeta.get(fid)!;
          addVecIntoGroup(gi, fid, vectors.get(fid)!, mf.qualityScore, mf.mediaId, bboxMap.get(fid) ?? null);
        }
        gi.namedClusterId = gi.namedClusterId ?? gj.namedClusterId;
        gj.faces = [];
        gj.faceSet.clear();
      }
    }
  }
  activeGroups = activeGroups.filter((g) => g.faces.length > 0);
  return activeGroups.map((g) => g.faces);
}

/**
 * Incrementally assigns a batch of newly detected faces to existing or newly created person clusters
 * in O(batch * clusters) time so live UI clusters update smoothly during progressive scanning.
 */
export function assignIncrementalFaces(
  db: Database.Database,
  newFaceIds: string[],
  threshold = FACE_COSINE_THRESHOLD
): { clustersCount: number; updatedClusterIds: string[] } {
  if (newFaceIds.length === 0) {
    const total = (
      db.prepare("SELECT COUNT(*) AS c FROM person_clusters WHERE entity_type = 'human' AND face_count > 0").get() as { c: number }
    ).c;
    return { clustersCount: total, updatedClusterIds: [] };
  }

  const existingClusters = db
    .prepare(
      `SELECT cluster_id, cover_face_id, centroid_blob, face_count
       FROM person_clusters
       WHERE entity_type = 'human' AND centroid_blob IS NOT NULL`
    )
    .all() as Array<{
    cluster_id: string;
    cover_face_id: string | null;
    centroid_blob: Buffer;
    face_count: number;
  }>;

  const coverQualities = new Map<string, number>();
  const coverIds = existingClusters.map((c) => c.cover_face_id).filter((id): id is string => Boolean(id));
  const CHUNK_SIZE = 500;
  for (let i = 0; i < coverIds.length; i += CHUNK_SIZE) {
    const chunk = coverIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const qRows = db
      .prepare(
        `SELECT f.face_id, f.quality_score
         FROM faces f
         JOIN media_items m ON m.media_id = f.media_id
         WHERE f.face_id IN (${placeholders})
           AND m.is_trashed = 0 AND m.is_hidden_companion = 0`
      )
      .all(...chunk) as Array<{ face_id: string; quality_score: number }>;
    for (const q of qRows) coverQualities.set(q.face_id, q.quality_score);
  }

  type NewFaceRow = {
    face_id: string;
    media_id: string;
    quality_score: number;
    embedding_blob: Buffer;
    is_active: number;
  };
  const rawNewFaces: NewFaceRow[] = [];
  for (let i = 0; i < newFaceIds.length; i += CHUNK_SIZE) {
    const chunk = newFaceIds.slice(i, i + CHUNK_SIZE);
    const placeholdersNew = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT f.face_id, f.media_id, f.quality_score, f.embedding_blob,
                (m.is_trashed = 0 AND m.is_hidden_companion = 0) AS is_active
         FROM faces f
         JOIN media_items m ON m.media_id = f.media_id
         WHERE f.face_id IN (${placeholdersNew})`
      )
      .all(...chunk) as NewFaceRow[];
    rawNewFaces.push(...rows);
  }
  const newFaces = rawNewFaces
    .filter((f) => f.quality_score >= CLUSTERING_MIN_QUALITY)
    .sort((a, b) => b.quality_score - a.quality_score);

  interface LiveCluster {
    clusterId: string;
    coverFaceId: string | null;
    coverQuality: number;
    faceCount: number;
    sumVec: Float32Array;
    centroid: Float32Array;
    dirty: boolean;
    isNew: boolean;
  }

  const live: LiveCluster[] = existingClusters.map((c) => {
    const cent = blobToFloat32Array(c.centroid_blob);
    const sumVec = new Float32Array(cent.length);
    const weight = Math.max(1, c.face_count);
    for (let i = 0; i < cent.length; i++) sumVec[i] = cent[i] * weight;
    const hasValidCover = Boolean(c.cover_face_id && coverQualities.has(c.cover_face_id));
    return {
      clusterId: c.cluster_id,
      coverFaceId: hasValidCover ? c.cover_face_id : null,
      coverQuality: hasValidCover ? coverQualities.get(c.cover_face_id!)! : -1,
      faceCount: c.face_count,
      sumVec,
      centroid: cent,
      dirty: false,
      isNew: false,
    };
  });

  const assignments: Array<{ faceId: string; clusterId: string }> = [];
  for (const f of newFaces) {
    const vec = blobToFloat32Array(f.embedding_blob);
    let best: LiveCluster | null = null;
    let bestSim = threshold;
    for (const c of live) {
      const sim = cosineSimilarity(vec, c.centroid);
      if (sim >= bestSim) {
        bestSim = sim;
        best = c;
      }
    }

    if (best) {
      if (f.is_active === 1) {
        best.faceCount += 1;
        if (f.quality_score >= CORE_CENTROID_MIN_QUALITY || best.faceCount <= 4) {
          for (let i = 0; i < vec.length; i++) best.sumVec[i] += vec[i];
          best.centroid = normalizeSumVector(best.sumVec);
        }
        if (f.quality_score > best.coverQuality || !best.coverFaceId) {
          best.coverFaceId = f.face_id;
          best.coverQuality = f.quality_score;
        }
        best.dirty = true;
      }
      assignments.push({ faceId: f.face_id, clusterId: best.clusterId });
    } else {
      const clusterId = crypto.randomUUID();
      const isActive = f.is_active === 1;
      const created: LiveCluster = {
        clusterId,
        coverFaceId: isActive ? f.face_id : null,
        coverQuality: isActive ? f.quality_score : -1,
        faceCount: isActive ? 1 : 0,
        sumVec: new Float32Array(vec),
        centroid: normalizeSumVector(vec),
        dirty: true,
        isNew: true,
      };
      live.push(created);
      assignments.push({ faceId: f.face_id, clusterId });
    }
  }

  const now = Date.now();
  const updatedClusterIds: string[] = [];
  const tx = db.transaction(() => {
    const insCluster = db.prepare(
      `INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
       VALUES (?, NULL, ?, 'human', 'none', ?, ?, ?)`
    );
    const updCluster = db.prepare(
      `UPDATE person_clusters SET cover_face_id = ?, centroid_blob = ?, face_count = ?, updated_at = ? WHERE cluster_id = ?`
    );
    const updFace = db.prepare('UPDATE faces SET cluster_id = ? WHERE face_id = ?');

    for (const c of live) {
      if (!c.dirty) continue;
      updatedClusterIds.push(c.clusterId);
      const centBuf = Buffer.from(c.centroid.buffer, c.centroid.byteOffset, c.centroid.byteLength);
      if (c.isNew) {
        insCluster.run(c.clusterId, c.coverFaceId, centBuf, c.faceCount, now);
      } else {
        updCluster.run(c.coverFaceId, centBuf, c.faceCount, now, c.clusterId);
      }
    }
    for (const a of assignments) {
      updFace.run(a.clusterId, a.faceId);
    }
  });
  tx();

  const total = (
    db.prepare("SELECT COUNT(*) AS c FROM person_clusters WHERE entity_type = 'human' AND face_count > 0").get() as { c: number }
  ).c;
  return { clustersCount: total, updatedClusterIds };
}

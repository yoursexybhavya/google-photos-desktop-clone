import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  FaceScanStatus,
  MediaType,
  MergeCandidateRecord,
  PersonClusterRecord,
  PersonFaceSample,
  PlatformBridge,
  RenameClusterResult,
  TimelineItemDescriptor,
} from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import { resolveModelPath } from '../db/database';
import { LocalMediaServer } from '../media-server';
import { ThumbCacheManager } from '../cache/thumb-cache';
import {
  assignIncrementalFaces,
  blobToFloat32Array,
  canonicalPair,
  CLUSTERING_MIN_QUALITY,
  clusterAllFaces,
  computeNormalizedCentroid,
  cosineSimilarity,
  float32ArrayToBlob,
  getConfiguredFaceThreshold,
} from '../faces/clusterer';

export function ensureCleanFaceClustersIfPolluted(db: Database.Database): void {
  const dirtyRow = db
    .prepare(
      'SELECT 1 AS has_dirty FROM faces WHERE cluster_id IS NOT NULL AND is_manual_override = 0 AND quality_score < ? LIMIT 1'
    )
    .get(CLUSTERING_MIN_QUALITY) as { has_dirty: number } | undefined;
  if (dirtyRow) {
    clusterAllFaces(db);
  }
}

export function listPersonClusters(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getFaceUrl'>,
  options: { showPets?: boolean; includeHidden?: boolean } = {}
): PersonClusterRecord[] {
  ensureCleanFaceClustersIfPolluted(db);
  const showPets = Boolean(options.showPets);
  const includeHidden = Boolean(options.includeHidden);

  const entityWhere = showPets ? "entity_type IN ('human', 'pet')" : "entity_type = 'human'";
  const hideWhere = includeHidden ? '1=1' : "hide_mode != 'blocked'";

  const rows = db
    .prepare(
      `SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count
       FROM person_clusters
       WHERE ${entityWhere} AND ${hideWhere} AND face_count > 0
       ORDER BY (name IS NOT NULL) DESC, face_count DESC, updated_at DESC`
    )
    .all() as Array<{
    cluster_id: string;
    name: string | null;
    cover_face_id: string | null;
    entity_type: 'human' | 'pet';
    hide_mode: 'none' | 'show_less' | 'blocked';
    face_count: number;
  }>;

  return rows.map((r) => ({
    clusterId: r.cluster_id,
    name: r.name,
    coverFaceId: r.cover_face_id,
    coverFaceUrl: r.cover_face_id ? mediaServer.getFaceUrl(r.cover_face_id) : null,
    entityType: r.entity_type,
    hideMode: r.hide_mode,
    faceCount: r.face_count,
  }));
}

export function getPersonMedia(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  clusterId: string
): TimelineItemDescriptor[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
                       m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
                       CASE WHEN m.stack_id IS NOT NULL
                         THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0)
                         ELSE 1
                       END AS stack_count
       FROM faces f
       JOIN media_items m ON m.media_id = f.media_id
       WHERE f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
       ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC`
    )
    .all(clusterId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.media_id),
    ts: typeof r.capture_ts_utc === 'number' ? r.capture_ts_utc : null,
    tzOffsetSec: typeof r.tz_offset_sec === 'number' ? r.tz_offset_sec : null,
    ar: Number(r.aspect_ratio) > 0 ? Number(r.aspect_ratio) : 1,
    mediaType: r.media_type as MediaType,
    stackId: typeof r.stack_id === 'string' ? r.stack_id : null,
    stackCount: typeof r.stack_count === 'number' && r.stack_count > 0 ? r.stack_count : 1,
    liveCompanionId: typeof r.live_companion_id === 'string' ? r.live_companion_id : null,
    isFav: Boolean(r.is_favorite),
    isOffline: String(r.presence_state) !== 'online',
    durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
    thumbUrl: mediaServer.getMediaUrl(String(r.media_id), 'grid'),
  }));
}

export function getPersonFaces(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getFaceUrl'>,
  clusterId: string
): PersonFaceSample[] {
  const rows = db
    .prepare(
      `SELECT f.face_id, f.media_id, f.quality_score, m.filename
       FROM faces f
       JOIN media_items m ON m.media_id = f.media_id
       WHERE f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
       ORDER BY f.quality_score DESC`
    )
    .all(clusterId) as Array<{ face_id: string; media_id: string; quality_score: number; filename: string }>;

  return rows.map((r) => ({
    faceId: r.face_id,
    mediaId: r.media_id,
    filename: r.filename,
    qualityScore: r.quality_score,
    faceUrl: mediaServer.getFaceUrl(r.face_id),
  }));
}

function refreshClusterSummaryAndFts(db: Database.Database, clusterId: string, touchedMediaIds: string[]): void {
  const rows = db
    .prepare(
      `SELECT f.face_id, f.quality_score, f.embedding_blob
       FROM faces f
       JOIN media_items m ON m.media_id = f.media_id
       WHERE f.cluster_id = ? AND m.is_trashed = 0 AND m.is_hidden_companion = 0
       ORDER BY f.quality_score DESC`
    )
    .all(clusterId) as Array<{ face_id: string; quality_score: number; embedding_blob: Buffer }>;

  if (rows.length === 0) {
    const anyFaces = db.prepare('SELECT 1 FROM faces WHERE cluster_id = ? LIMIT 1').get(clusterId);
    if (!anyFaces) {
      db.prepare('DELETE FROM person_clusters WHERE cluster_id = ?').run(clusterId);
    } else {
      db.prepare('UPDATE person_clusters SET cover_face_id = NULL, face_count = 0, updated_at = ? WHERE cluster_id = ?').run(
        Date.now(),
        clusterId
      );
    }
  } else {
    const centroid = computeNormalizedCentroid(rows.map((r) => blobToFloat32Array(r.embedding_blob)));
    db.prepare('UPDATE person_clusters SET cover_face_id = ?, centroid_blob = ?, face_count = ?, updated_at = ? WHERE cluster_id = ?').run(
      rows[0].face_id,
      centroid,
      rows.length,
      Date.now(),
      clusterId
    );
  }

  for (const mid of new Set(touchedMediaIds)) {
    rebuildFtsRow(db, mid);
  }
}

export function getMergeCandidates(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getFaceUrl'>,
  sourceClusterId: string
): MergeCandidateRecord[] {
  const src = db
    .prepare('SELECT cluster_id, entity_type, centroid_blob FROM person_clusters WHERE cluster_id = ?')
    .get(sourceClusterId) as { cluster_id: string; entity_type: 'human' | 'pet'; centroid_blob: Buffer | null } | undefined;
  if (!src) return [];

  const srcVec = src.centroid_blob ? blobToFloat32Array(src.centroid_blob) : null;
  const rows = db
    .prepare(
      `SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count, centroid_blob
       FROM person_clusters
       WHERE entity_type = ? AND cluster_id != ? AND hide_mode != 'blocked' AND face_count > 0`
    )
    .all(src.entity_type, sourceClusterId) as Array<{
    cluster_id: string;
    name: string | null;
    cover_face_id: string | null;
    entity_type: 'human' | 'pet';
    hide_mode: 'none' | 'show_less' | 'blocked';
    face_count: number;
    centroid_blob: Buffer | null;
  }>;

  const candidates: MergeCandidateRecord[] = rows.map((r) => {
    let sim = 0;
    if (srcVec && r.centroid_blob && src.entity_type === 'human') {
      sim = Math.max(0, Math.min(1, cosineSimilarity(srcVec, blobToFloat32Array(r.centroid_blob))));
    }
    return {
      clusterId: r.cluster_id,
      name: r.name,
      coverFaceId: r.cover_face_id,
      coverFaceUrl: r.cover_face_id ? mediaServer.getFaceUrl(r.cover_face_id) : null,
      entityType: r.entity_type,
      hideMode: r.hide_mode,
      faceCount: r.face_count,
      similarity: sim,
    };
  });

  // Sort high-similarity cross-age/angle candidates first, then named people, then largest face groups
  candidates.sort((a, b) => {
    const aLikely = a.similarity >= 0.4 ? 1 : 0;
    const bLikely = b.similarity >= 0.4 ? 1 : 0;
    if (aLikely !== bLikely) return bLikely - aLikely;
    if (aLikely && Math.abs(b.similarity - a.similarity) > 0.02) return b.similarity - a.similarity;
    const aNamed = a.name ? 1 : 0;
    const bNamed = b.name ? 1 : 0;
    if (aNamed !== bNamed) return bNamed - aNamed;
    return b.faceCount - a.faceCount;
  });

  return candidates;
}

export function mergePersonClustersBatch(
  db: Database.Database,
  sourceClusterIds: string[],
  targetClusterId: string
): void {
  const sources = Array.from(new Set(sourceClusterIds)).filter((id) => Boolean(id) && id !== targetClusterId);
  if (sources.length === 0) return;

  const placeholders = sources.map(() => '?').join(',');
  const affectedMedia = (
    db
      .prepare(`SELECT DISTINCT media_id FROM faces WHERE cluster_id IN (${placeholders})`)
      .all(...sources) as Array<{ media_id: string }>
  ).map((r) => r.media_id);

  const now = Date.now();
  const insMerge = db.prepare(
    'INSERT INTO cluster_merges (merge_id, source_cluster_id, target_cluster_id, merged_at) VALUES (?, ?, ?, ?)'
  );
  const updFaces = db.prepare('UPDATE faces SET cluster_id = ?, is_manual_override = 1 WHERE cluster_id = ?');
  const delCluster = db.prepare('DELETE FROM person_clusters WHERE cluster_id = ?');

  const tx = db.transaction(() => {
    for (const sourceClusterId of sources) {
      insMerge.run(crypto.randomUUID(), sourceClusterId, targetClusterId, now);
      updFaces.run(targetClusterId, sourceClusterId);
      delCluster.run(sourceClusterId);
    }
    refreshClusterSummaryAndFts(db, targetClusterId, affectedMedia);
  });
  tx();
}

export function mergePersonClusters(db: Database.Database, sourceClusterId: string, targetClusterId: string): void {
  mergePersonClustersBatch(db, [sourceClusterId], targetClusterId);
}

export function renamePersonCluster(
  db: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getFaceUrl'>,
  clusterId: string,
  rawName: string,
  confirmMerge = false
): RenameClusterResult {
  const cleanName = rawName.trim();
  const existing = db
    .prepare('SELECT cluster_id, name, cover_face_id, entity_type, hide_mode, face_count FROM person_clusters WHERE lower(name) = lower(?) AND cluster_id != ?')
    .get(cleanName, clusterId) as
    | {
        cluster_id: string;
        name: string;
        cover_face_id: string | null;
        entity_type: 'human' | 'pet';
        hide_mode: 'none' | 'show_less' | 'blocked';
        face_count: number;
      }
    | undefined;

  if (existing && !confirmMerge) {
    return {
      status: 'merge_required',
      targetCluster: {
        clusterId: existing.cluster_id,
        name: existing.name,
        coverFaceId: existing.cover_face_id,
        coverFaceUrl: existing.cover_face_id ? mediaServer.getFaceUrl(existing.cover_face_id) : null,
        entityType: existing.entity_type,
        hideMode: existing.hide_mode,
        faceCount: existing.face_count,
      },
    };
  }

  if (existing && confirmMerge) {
    mergePersonClusters(db, clusterId, existing.cluster_id);
    return { status: 'merged', clusterId: existing.cluster_id };
  }

  const affectedMedia = (
    db.prepare('SELECT DISTINCT media_id FROM faces WHERE cluster_id = ?').all(clusterId) as Array<{ media_id: string }>
  ).map((r) => r.media_id);

  const tx = db.transaction(() => {
    db.prepare('UPDATE person_clusters SET name = ?, updated_at = ? WHERE cluster_id = ?').run(
      cleanName || null,
      Date.now(),
      clusterId
    );
    for (const mid of affectedMedia) rebuildFtsRow(db, mid);
  });
  tx();
  return { status: 'renamed', clusterId };
}

export function splitFacesFromCluster(db: Database.Database, clusterId: string, faceIdsToRemove: string[]): string | null {
  if (faceIdsToRemove.length === 0) return null;
  const removeSet = new Set(faceIdsToRemove);
  const kept = db
    .prepare('SELECT face_id FROM faces WHERE cluster_id = ?')
    .all(clusterId) as Array<{ face_id: string }>;
  const keptIds = kept.map((r) => r.face_id).filter((id) => !removeSet.has(id));

  const newClusterId = crypto.randomUUID();
  const affectedMedia = (
    db.prepare('SELECT DISTINCT media_id FROM faces WHERE cluster_id = ?').all(clusterId) as Array<{ media_id: string }>
  ).map((r) => r.media_id);

  const now = Date.now();
  const insConstraint = db.prepare(
    'INSERT OR IGNORE INTO face_constraints (face_id_a, face_id_b, constraint_type) VALUES (?, ?, ?)'
  );

  const tx = db.transaction(() => {
    // Record canonical must_not_link constraints between kept faces and detached faces
    for (const kId of keptIds) {
      for (const rId of removeSet) {
        const [a, b] = canonicalPair(kId, rId);
        insConstraint.run(a, b, 'must_not_link');
      }
    }

    const firstVec = (
      db.prepare('SELECT embedding_blob FROM faces WHERE face_id = ?').get(faceIdsToRemove[0]) as { embedding_blob: Buffer }
    ).embedding_blob;
    db.prepare(
      "INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at) VALUES (?, NULL, ?, 'human', 'none', ?, ?, ?)"
    ).run(newClusterId, faceIdsToRemove[0], firstVec, removeSet.size, now);

    const updFace = db.prepare('UPDATE faces SET cluster_id = ?, is_manual_override = 1 WHERE face_id = ?');
    for (const rId of removeSet) updFace.run(newClusterId, rId);

    refreshClusterSummaryAndFts(db, clusterId, affectedMedia);
    refreshClusterSummaryAndFts(db, newClusterId, affectedMedia);
  });
  tx();
  return newClusterId;
}

export async function detectAndClusterMediaIds(
  db: Database.Database,
  bridge: PlatformBridge,
  appSupportDir: string,
  thumbCache: ThumbCacheManager,
  mediaIds: string[],
  includePets = false,
  options: { incremental?: boolean } = {}
): Promise<{ processed: number; facesDetected: number; clustersCount: number }> {
  const modelPath = resolveModelPath(appSupportDir, 'w600k_r50');
  if (!fs.existsSync(modelPath)) {
    throw new Error(`ArcFace model missing at ${modelPath}. Run uv run scripts/prepare-models.py --target arcface`);
  }
  const facesCacheDir = path.join(appSupportDir, 'cache', 'faces');
  fs.mkdirSync(facesCacheDir, { recursive: true });

  let facesDetected = 0;
  let processed = 0;
  const insertedFaceIds: string[] = [];

  const insFace = db.prepare(
    `INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const insPetCluster = db.prepare(
    `INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
     VALUES (?, ?, ?, 'pet', 'none', ?, 1, ?)`
  );
  const markScanned = db.prepare('UPDATE media_items SET face_scanned_at = ? WHERE media_id = ?');
  const clipModelPath = includePets ? resolveModelPath(appSupportDir, 'mobileclip_s2_vision') : '';
  const hasClipModel = includePets && fs.existsSync(clipModelPath);

  const assignOrCreatePetCluster = (
    petFaceId: string,
    petLabel: string,
    petEmbBlob: Buffer,
    petVec: Float32Array | null,
    now: number
  ): string => {
    if (petVec) {
      const existingPets = db
        .prepare(
          `SELECT cluster_id, cover_face_id, centroid_blob, face_count
           FROM person_clusters
           WHERE entity_type = 'pet' AND centroid_blob IS NOT NULL AND face_count > 0`
        )
        .all() as Array<{ cluster_id: string; cover_face_id: string | null; centroid_blob: Buffer; face_count: number }>;
      let bestId: string | null = null;
      let bestSim = 0.74;
      for (const c of existingPets) {
        const cent = blobToFloat32Array(c.centroid_blob);
        let norm = 0;
        for (let i = 0; i < cent.length; i++) norm += cent[i] * cent[i];
        if (norm < 0.01) continue; // skip legacy zero-vector pet rows
        const sim = cosineSimilarity(petVec, cent);
        if (sim >= bestSim) {
          bestSim = sim;
          bestId = c.cluster_id;
        }
      }
      if (bestId) {
        const prevFaces = db
          .prepare('SELECT embedding_blob FROM faces WHERE cluster_id = ?')
          .all(bestId) as Array<{ embedding_blob: Buffer }>;
        const vecs = [...prevFaces.map((f) => blobToFloat32Array(f.embedding_blob)), petVec].filter((v) => {
          let s = 0;
          for (let i = 0; i < v.length; i++) s += v[i] * v[i];
          return s > 0.01;
        });
        const nextCent = computeNormalizedCentroid(vecs);
        db.prepare('UPDATE person_clusters SET centroid_blob = ?, face_count = face_count + 1, updated_at = ? WHERE cluster_id = ?').run(
          nextCent,
          now,
          bestId
        );
        return bestId;
      }
    }
    const petClusterId = crypto.randomUUID();
    insPetCluster.run(petClusterId, petLabel, petFaceId, petEmbBlob, now);
    return petClusterId;
  };

  for (const mediaId of mediaIds) {
    const row = db
      .prepare(
        `SELECT m.media_id, m.relative_path, m.media_type, m.sniffed_mime, v.last_mount_path, v.is_online
         FROM media_items m JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_id = ? AND m.media_type IN ('photo', 'raw') AND m.is_trashed = 0 AND m.is_hidden_companion = 0`
      )
      .get(mediaId) as
      | { media_id: string; relative_path: string; media_type: string; sniffed_mime: string; last_mount_path: string | null; is_online: number }
      | undefined;

    if (!row) continue;

    // Prefer original source when drive is mounted so Vision gets full-resolution / up to 2048px landmarks;
    // fall back to locally cached preview only if original isn't accessible.
    let inputPath = '';
    if (row.is_online && row.last_mount_path) {
      const origPath = row.last_mount_path === '/' ? `/${row.relative_path}` : path.join(row.last_mount_path, row.relative_path);
      if (fs.existsSync(origPath)) inputPath = origPath;
    }
    if (!inputPath) {
      const cachedPreview = thumbCache.getCachedPath(mediaId, 'preview');
      if (fs.existsSync(cachedPreview)) inputPath = cachedPreview;
    }
    if (!inputPath) continue;

    const detection = await bridge.detectFaces({
      sourcePath: inputPath,
      modelPath,
      facesCacheDir,
      includePets,
      sniffedMime: row.sniffed_mime,
    });
    processed++;

    const petEmbeddings: Array<{
      faceId: string;
      label: string;
      confidence: number;
      bboxNorm: { x: number; y: number; w: number; h: number };
      blob: Buffer;
      vec: Float32Array | null;
    }> = [];
    if (includePets && detection.pets) {
      for (const p of detection.pets) {
        let vecArr: number[] | null = null;
        if (hasClipModel && fs.existsSync(p.avatarPath)) {
          try {
            const emb = await bridge.embedImage(p.avatarPath, clipModelPath, 'image/jpeg');
            if (Array.isArray(emb.embedding) && emb.embedding.length === 512) {
              vecArr = emb.embedding;
            }
          } catch {
            vecArr = null;
          }
        }
        const blob = vecArr ? float32ArrayToBlob(vecArr) : Buffer.alloc(512 * 4);
        petEmbeddings.push({
          faceId: p.faceId,
          label: p.label,
          confidence: p.confidence,
          bboxNorm: p.bboxNorm,
          blob,
          vec: vecArr ? new Float32Array(vecArr) : null,
        });
      }
    }

    const now = Date.now();
    const tx = db.transaction(() => {
      for (const f of detection.faces) {
        insFace.run(
          f.faceId,
          mediaId,
          null,
          JSON.stringify(f.bboxNorm),
          f.qualityScore,
          float32ArrayToBlob(f.embedding),
          now
        );
        insertedFaceIds.push(f.faceId);
        facesDetected++;
      }
      for (const p of petEmbeddings) {
        const petClusterId = assignOrCreatePetCluster(p.faceId, p.label, p.blob, p.vec, now);
        insFace.run(p.faceId, mediaId, petClusterId, JSON.stringify(p.bboxNorm), p.confidence, p.blob, now);
      }
      markScanned.run(now, mediaId);
    });
    tx();

    // Ensure 384px grid thumbnail is persisted on local SSD whenever faces are found so Person views stay browseable offline
    if (row.is_online && (detection.faces.length > 0 || (includePets && (detection.pets?.length ?? 0) > 0))) {
      await thumbCache.ensureThumbnail(mediaId, 'grid').catch(() => undefined);
    }
  }

  const faceThreshold = getConfiguredFaceThreshold(db);
  const clustersCount = options.incremental
    ? assignIncrementalFaces(db, insertedFaceIds, faceThreshold).clustersCount
    : clusterAllFaces(db, faceThreshold).clustersCount;
  return { processed, facesDetected, clustersCount };
}

interface InternalScanState {
  running: boolean;
  cancelRequested: boolean;
  processedInRun: number;
  facesInRun: number;
  lastError: string | null;
}

export function computeFaceScanStatus(
  db: Database.Database,
  state: Partial<InternalScanState> = {}
): FaceScanStatus {
  const totalOnlineEligible = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_type IN ('photo', 'raw') AND m.is_trashed = 0 AND m.is_hidden_companion = 0
           AND v.is_online = 1 AND m.presence_state = 'online'`
      )
      .get() as { c: number }
  ).c;

  const scannedOnline = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_type IN ('photo', 'raw') AND m.is_trashed = 0 AND m.is_hidden_companion = 0
           AND v.is_online = 1 AND m.presence_state = 'online'
           AND m.face_scanned_at IS NOT NULL`
      )
      .get() as { c: number }
  ).c;

  const unscannedOffline = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_type IN ('photo', 'raw') AND m.is_trashed = 0 AND m.is_hidden_companion = 0
           AND (v.is_online = 0 OR m.presence_state != 'online')
           AND m.face_scanned_at IS NULL`
      )
      .get() as { c: number }
  ).c;

  const facesTotal = (db.prepare('SELECT COUNT(*) AS c FROM faces').get() as { c: number }).c;
  const clustersTotal = (
    db.prepare("SELECT COUNT(*) AS c FROM person_clusters WHERE entity_type = 'human' AND face_count > 0").get() as { c: number }
  ).c;

  return {
    running: Boolean(state.running),
    totalOnlineEligible,
    scannedOnline,
    remainingOnline: Math.max(0, totalOnlineEligible - scannedOnline),
    unscannedOffline,
    facesTotal,
    clustersTotal,
    processedInRun: state.processedInRun ?? 0,
    facesInRun: state.facesInRun ?? 0,
    lastError: state.lastError ?? null,
  };
}

function emitFaceScanProgress(status: FaceScanStatus): void {
  if (typeof BrowserWindow?.getAllWindows !== 'function') return;
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('people:scan-progress', status);
  }
}

export function registerPeopleIpc(
  db: Database.Database,
  bridge: PlatformBridge,
  mediaServer: LocalMediaServer,
  thumbCache: ThumbCacheManager,
  appSupportDir: string
): void {
  const scanState: InternalScanState & { activePromise: Promise<void> | null } = {
    running: false,
    cancelRequested: false,
    processedInRun: 0,
    facesInRun: 0,
    lastError: null,
    activePromise: null,
  };

  ipcMain.handle('people:list-clusters', (_ev, showPets = false, includeHidden = false) =>
    listPersonClusters(db, mediaServer, { showPets, includeHidden })
  );
  ipcMain.handle('people:get-merge-candidates', (_ev, clusterId: string) =>
    getMergeCandidates(db, mediaServer, clusterId)
  );
  ipcMain.handle('people:recluster', () => clusterAllFaces(db));
  ipcMain.handle('people:get-media', (_ev, clusterId: string) => getPersonMedia(db, mediaServer, clusterId));
  ipcMain.handle('people:get-faces', (_ev, clusterId: string) => getPersonFaces(db, mediaServer, clusterId));
  ipcMain.handle('people:rename', (_ev, clusterId: string, name: string, confirmMerge = false) =>
    renamePersonCluster(db, mediaServer, clusterId, name, confirmMerge)
  );
  ipcMain.handle('people:merge', (_ev, sourceId: string, targetId: string) => {
    mergePersonClusters(db, sourceId, targetId);
  });
  ipcMain.handle('people:merge-batch', (_ev, sourceIds: string[], targetId: string) => {
    mergePersonClustersBatch(db, sourceIds, targetId);
  });
  ipcMain.handle('people:split-faces', (_ev, clusterId: string, faceIds: string[]) =>
    splitFacesFromCluster(db, clusterId, faceIds)
  );
  ipcMain.handle('people:set-hide-mode', (_ev, clusterId: string, hideMode: 'none' | 'show_less' | 'blocked') => {
    const affectedMedia = (
      db.prepare('SELECT DISTINCT media_id FROM faces WHERE cluster_id = ?').all(clusterId) as Array<{ media_id: string }>
    ).map((r) => r.media_id);
    db.prepare('UPDATE person_clusters SET hide_mode = ?, updated_at = ? WHERE cluster_id = ?').run(hideMode, Date.now(), clusterId);
    for (const mid of affectedMedia) rebuildFtsRow(db, mid);
  });

  ipcMain.handle('people:get-scan-status', () => computeFaceScanStatus(db, scanState));

  ipcMain.handle('people:start-scan', (_ev, includePets = false) => {
    if (scanState.running) return computeFaceScanStatus(db, scanState);
    scanState.running = true;
    scanState.cancelRequested = false;
    scanState.processedInRun = 0;
    scanState.facesInRun = 0;
    scanState.lastError = null;

    const initialStatus = computeFaceScanStatus(db, scanState);
    emitFaceScanProgress(initialStatus);

    const runLoop = async () => {
      try {
        while (!scanState.cancelRequested) {
          const chunk = db
            .prepare(
              `SELECT m.media_id
               FROM media_items m
               JOIN volumes v ON v.volume_id = m.volume_id
               WHERE m.media_type IN ('photo', 'raw')
                 AND m.is_trashed = 0
                 AND m.is_hidden_companion = 0
                 AND m.face_scanned_at IS NULL
                 AND v.is_online = 1
                 AND m.presence_state = 'online'
               ORDER BY m.capture_ts_utc DESC NULLS LAST
               LIMIT 20`
            )
            .all() as Array<{ media_id: string }>;

          if (chunk.length === 0) break;

          const res = await detectAndClusterMediaIds(
            db,
            bridge,
            appSupportDir,
            thumbCache,
            chunk.map((r) => r.media_id),
            includePets,
            { incremental: true }
          );
          scanState.processedInRun += res.processed;
          scanState.facesInRun += res.facesDetected;

          if (res.processed === 0) break; // Avoid tight loop if remaining items have unreadable paths

          emitFaceScanProgress(computeFaceScanStatus(db, scanState));
          await new Promise((r) => setTimeout(r, 15));
        }

        if (!scanState.cancelRequested && scanState.processedInRun > 0) {
          clusterAllFaces(db);
        }
      } catch (err) {
        scanState.lastError = err instanceof Error ? err.message : String(err);
      } finally {
        scanState.running = false;
        scanState.cancelRequested = false;
        scanState.activePromise = null;
        emitFaceScanProgress(computeFaceScanStatus(db, scanState));
      }
    };

    scanState.activePromise = runLoop();
    return initialStatus;
  });

  ipcMain.handle('people:stop-scan', () => {
    if (scanState.running) scanState.cancelRequested = true;
    return computeFaceScanStatus(db, scanState);
  });

  ipcMain.handle('people:reset-scan', async () => {
    if (scanState.running && scanState.activePromise) {
      scanState.cancelRequested = true;
      await scanState.activePromise.catch(() => undefined);
    }
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM faces WHERE is_manual_override = 0').run();
      db.prepare('UPDATE media_items SET face_scanned_at = NULL').run();
      db.prepare("DELETE FROM person_clusters WHERE entity_type = 'human' AND cluster_id NOT IN (SELECT DISTINCT cluster_id FROM faces WHERE cluster_id IS NOT NULL)").run();
    });
    tx();
    clusterAllFaces(db);
    scanState.processedInRun = 0;
    scanState.facesInRun = 0;
    scanState.lastError = null;
    const status = computeFaceScanStatus(db, scanState);
    emitFaceScanProgress(status);
    return status;
  });

  ipcMain.handle('people:scan-unprocessed', async (_ev, includePets = false) => {
    const rows = db
      .prepare(
        `SELECT m.media_id FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_type IN ('photo', 'raw') AND m.is_trashed = 0 AND m.is_hidden_companion = 0
           AND m.face_scanned_at IS NULL AND v.is_online = 1 AND m.presence_state = 'online'`
      )
      .all() as Array<{ media_id: string }>;
    return detectAndClusterMediaIds(
      db,
      bridge,
      appSupportDir,
      thumbCache,
      rows.map((r) => r.media_id),
      includePets
    );
  });
}

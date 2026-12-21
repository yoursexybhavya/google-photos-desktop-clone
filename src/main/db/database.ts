import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import {
  hasStrongScreenshotEvidence,
  isDocumentFilename,
  isDocumentRelativePath,
  V2_SUPPRESS_LABELS,
} from '../utils/smart-collections';

export interface AppDatabases {
  libraryDb: Database.Database;
  vectorsDb: Database.Database;
  appSupportDir: string;
  close(): void;
}

const SCHEMA_VERSION = 4;

const V2_GENUINE_DOC_LABELS = new Set([
  'document',
  'printed_page',
  'handwriting',
  'receipt',
  'invoice',
  'tax_form',
  'bank_statement',
  'newspaper',
  'form',
  'ticket',
  'boarding_pass',
  'id_card',
]);

function parseLowerLabels(labelsJson: string | null): string[] {
  if (!labelsJson) return [];
  try {
    const parsed = JSON.parse(labelsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string').map((s) => s.toLowerCase());
  } catch {
    return [];
  }
}

/**
 * Idempotent V2 cleanup migration: scrubs false-positive document/textile/video/screenshot
 * flags without mutating genuine documents, receipts, screenshots, albums, faces, or locations.
 */
export function applyV2DocumentCleanupMigration(libraryDb: Database.Database): void {
  const tx = libraryDb.transaction(() => {
    // 1. Videos are never documents or screenshots
    libraryDb
      .prepare(
        "UPDATE media_items SET is_document = 0, is_screenshot = 0 WHERE media_type = 'video' AND (is_document = 1 OR is_screenshot = 1)"
      )
      .run();

    const faceMediaIds = new Set(
      (libraryDb.prepare('SELECT DISTINCT media_id FROM faces').all() as Array<{ media_id: string }>).map((r) => r.media_id)
    );

    // 2. Unify screenshot flags, scrub sticky false-positive is_screenshot rows, and keep screenshots out of Documents unless explicit receipt/folder
    const screenRows = libraryDb
      .prepare(
        `SELECT m.media_id, m.filename, m.relative_path, m.extension, m.media_type,
                m.width, m.height, m.camera_make, m.camera_model,
                m.is_screenshot, m.is_document,
                a.doc_type, a.labels_json,
                CASE WHEN a.media_id IS NOT NULL THEN 1 ELSE 0 END AS has_ai
         FROM media_items m
         LEFT JOIN ai_annotations a ON a.media_id = m.media_id
         WHERE a.doc_type = 'screenshot' OR m.is_screenshot = 1`
      )
      .all() as Array<{
      media_id: string;
      filename: string;
      relative_path: string;
      extension: string;
      media_type: string;
      width: number;
      height: number;
      camera_make: string | null;
      camera_model: string | null;
      is_screenshot: number;
      is_document: number;
      doc_type: string | null;
      labels_json: string | null;
      has_ai: number;
    }>;

    const setScreenOnly = libraryDb.prepare('UPDATE media_items SET is_screenshot = 1, is_document = 0 WHERE media_id = ?');
    const setScreenKeepDoc = libraryDb.prepare('UPDATE media_items SET is_screenshot = 1 WHERE media_id = ?');
    const clearScreenFlag = libraryDb.prepare('UPDATE media_items SET is_screenshot = 0 WHERE media_id = ?');
    const clearDocFlag = libraryDb.prepare('UPDATE media_items SET is_document = 0 WHERE media_id = ?');
    const clearAnnDocType = libraryDb.prepare('UPDATE ai_annotations SET doc_type = NULL WHERE media_id = ?');

    for (const r of screenRows) {
      if (r.media_type === 'video') {
        if (r.is_screenshot === 1) clearScreenFlag.run(r.media_id);
        if (r.doc_type === 'screenshot') clearAnnDocType.run(r.media_id);
        continue;
      }

      const inDocsFolder = isDocumentRelativePath(r.relative_path);
      const hasDocName = isDocumentFilename(r.filename);
      const strongScreen = hasStrongScreenshotEvidence(r);
      const labels = parseLowerLabels(r.labels_json);
      const hasSuppress = labels.some((l) => V2_SUPPRESS_LABELS.has(l));
      const hasFaces = faceMediaIds.has(r.media_id);

      if (r.doc_type === 'screenshot') {
        if (!inDocsFolder && !hasDocName) {
          if (r.is_screenshot !== 1 || r.is_document !== 0) {
            setScreenOnly.run(r.media_id);
          }
        } else if (r.is_screenshot !== 1) {
          setScreenKeepDoc.run(r.media_id);
        }
      } else if (!strongScreen && (hasFaces || hasSuppress || r.has_ai === 1)) {
        if (r.is_screenshot === 1) {
          clearScreenFlag.run(r.media_id);
        }
      } else if (r.is_document === 1 && r.doc_type !== 'receipt' && !inDocsFolder && !hasDocName) {
        clearDocFlag.run(r.media_id);
      }
    }

    // 3. Scrub polluted ai_annotations doc_type = 'document' | 'receipt' rows (e.g. "textile" false positives)
    const docAnnRows = libraryDb
      .prepare(
        `SELECT a.media_id, a.doc_type, a.ocr_text, a.labels_json,
                m.filename, m.relative_path, m.media_type, m.is_screenshot
         FROM ai_annotations a
         JOIN media_items m ON m.media_id = a.media_id
         WHERE a.doc_type IN ('document', 'receipt')`
      )
      .all() as Array<{
      media_id: string;
      doc_type: 'document' | 'receipt';
      ocr_text: string | null;
      labels_json: string | null;
      filename: string;
      relative_path: string;
      media_type: string;
      is_screenshot: number;
    }>;

    for (const r of docAnnRows) {
      const labels = parseLowerLabels(r.labels_json);
      const hasGenuineDoc = labels.some((l) => V2_GENUINE_DOC_LABELS.has(l));
      const hasSuppress = labels.some((l) => V2_SUPPRESS_LABELS.has(l));
      const hasFaces = faceMediaIds.has(r.media_id);
      const ocrLen = (r.ocr_text ?? '').trim().length;
      const inDocsFolder = isDocumentRelativePath(r.relative_path);
      const hasDocName = isDocumentFilename(r.filename);

      let shouldClear = false;
      if (r.media_type === 'video') {
        shouldClear = true;
      } else if (r.is_screenshot === 1 && r.doc_type !== 'receipt' && !inDocsFolder && !hasDocName) {
        shouldClear = true;
      } else if (r.doc_type === 'receipt') {
        shouldClear =
          ((hasFaces || hasSuppress) && ocrLen < 30 && !inDocsFolder && !hasDocName) ||
          (!hasGenuineDoc && ocrLen === 0 && !inDocsFolder && !hasDocName);
      } else {
        shouldClear =
          (!hasGenuineDoc && !inDocsFolder && !hasDocName) ||
          ((hasFaces || hasSuppress) && ocrLen < 30 && !inDocsFolder && !hasDocName) ||
          (ocrLen < 15 && !labels.includes('handwriting') && !labels.includes('receipt') && !inDocsFolder && !hasDocName);
      }

      if (shouldClear) {
        clearDocFlag.run(r.media_id);
        clearAnnDocType.run(r.media_id);
      }
    }

    // 4. Clear stray is_document = 1 rows that have no ai_annotations doc_type and no /documents/ or doc filename evidence
    const unannotatedDocs = libraryDb
      .prepare(
        `SELECT m.media_id, m.filename, m.relative_path
         FROM media_items m
         LEFT JOIN ai_annotations a ON a.media_id = m.media_id
         WHERE m.is_document = 1 AND (a.media_id IS NULL OR a.doc_type IS NULL)`
      )
      .all() as Array<{ media_id: string; filename: string; relative_path: string }>;

    for (const r of unannotatedDocs) {
      const inDocsFolder = isDocumentRelativePath(r.relative_path);
      const hasDocName = isDocumentFilename(r.filename);
      if (!inDocsFolder && !hasDocName) {
        clearDocFlag.run(r.media_id);
      }
    }

    // 5. Idempotently resync person_clusters face_count and cover_face_id strictly from active faces
    const now = Date.now();
    libraryDb
      .prepare(
        `UPDATE person_clusters
         SET
           face_count = (
             SELECT COUNT(*)
             FROM faces f
             JOIN media_items m ON m.media_id = f.media_id
             WHERE f.cluster_id = person_clusters.cluster_id
               AND m.is_trashed = 0
               AND m.is_hidden_companion = 0
           ),
           cover_face_id = CASE
             WHEN cover_face_id IS NOT NULL AND EXISTS (
               SELECT 1
               FROM faces f
               JOIN media_items m ON m.media_id = f.media_id
               WHERE f.face_id = person_clusters.cover_face_id
                 AND f.cluster_id = person_clusters.cluster_id
                 AND m.is_trashed = 0
                 AND m.is_hidden_companion = 0
             ) THEN cover_face_id
             ELSE (
               SELECT f.face_id
               FROM faces f
               JOIN media_items m ON m.media_id = f.media_id
               WHERE f.cluster_id = person_clusters.cluster_id
                 AND m.is_trashed = 0
                 AND m.is_hidden_companion = 0
               ORDER BY f.quality_score DESC
               LIMIT 1
             )
           END,
           updated_at = ?
         WHERE face_count != (
             SELECT COUNT(*)
             FROM faces f
             JOIN media_items m ON m.media_id = f.media_id
             WHERE f.cluster_id = person_clusters.cluster_id
               AND m.is_trashed = 0
               AND m.is_hidden_companion = 0
           )
           OR cover_face_id IS NOT (
             CASE
               WHEN cover_face_id IS NOT NULL AND EXISTS (
                 SELECT 1
                 FROM faces f
                 JOIN media_items m ON m.media_id = f.media_id
                 WHERE f.face_id = person_clusters.cover_face_id
                   AND f.cluster_id = person_clusters.cluster_id
                   AND m.is_trashed = 0
                   AND m.is_hidden_companion = 0
               ) THEN cover_face_id
               ELSE (
                 SELECT f.face_id
                 FROM faces f
                 JOIN media_items m ON m.media_id = f.media_id
                 WHERE f.cluster_id = person_clusters.cluster_id
                   AND m.is_trashed = 0
                   AND m.is_hidden_companion = 0
                 ORDER BY f.quality_score DESC
                 LIMIT 1
               )
             END
           )`
      )
      .run(now);

    libraryDb
      .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(2, now);
  });

  tx();
}

export function getDefaultAppSupportDir(): string {
  if (process.env.GPHOTOS_DATA_DIR) {
    return path.resolve(process.env.GPHOTOS_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'GooglePhotosClone');
  }
  return path.join(os.homedir(), 'Library', 'Application Support', 'GooglePhotosClone');
}

export function resolveAppResource(appSupportDir: string, relPath: string): string {
  const userPath = path.join(appSupportDir, relPath);
  if (fs.existsSync(userPath)) return userPath;
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resBase) {
    const resPath = path.join(resBase, relPath);
    if (fs.existsSync(resPath)) return resPath;
  }
  return userPath;
}

export function resolveModelPath(
  appSupportDir: string,
  baseName: 'w600k_r50' | 'mobileclip_s2_vision' | 'mobileclip_s2_text'
): string {
  const preferredExt = process.platform === 'darwin' ? '.mlmodelc' : '.onnx';
  const fallbackExt = process.platform === 'darwin' ? '.onnx' : '.mlmodelc';
  const preferred = resolveAppResource(appSupportDir, path.join('models', `${baseName}${preferredExt}`));
  if (fs.existsSync(preferred)) return preferred;
  const fallback = resolveAppResource(appSupportDir, path.join('models', `${baseName}${fallbackExt}`));
  if (fs.existsSync(fallback)) return fallback;
  return preferred;
}

function configurePragmas(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  db.pragma('mmap_size = 268435456');
}

function resolveSchemaPath(): string {
  const candidates = [
    path.join(__dirname, 'schema.sql'),
    path.join(__dirname, 'main/db/schema.sql'),
    path.resolve(process.cwd(), 'src/main/db/schema.sql'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`schema.sql not found. Checked: ${candidates.join(', ')}`);
  }
  return found;
}

/** Opens and initializes library.sqlite (WAL + R-Tree + FTS5) and vectors.sqlite (vec0). */
export function openDatabases(appSupportDir = getDefaultAppSupportDir()): AppDatabases {
  fs.mkdirSync(appSupportDir, { recursive: true });

  const libraryPath = path.join(appSupportDir, 'library.sqlite');
  const vectorsPath = path.join(appSupportDir, 'vectors.sqlite');
  const schemaPath = resolveSchemaPath();

  const libraryDb = new Database(libraryPath);
  configurePragmas(libraryDb);

  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  libraryDb.exec(schemaSql);

  const cols = libraryDb.prepare('PRAGMA table_info(media_items)').all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('face_scanned_at')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN face_scanned_at INTEGER;');
  }
  if (!colNames.has('custom_title')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN custom_title TEXT;');
  }
  if (!colNames.has('custom_caption')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN custom_caption TEXT;');
  }
  if (!colNames.has('custom_keywords_json')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN custom_keywords_json TEXT;');
  }
  if (!colNames.has('date_offset_sec')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN date_offset_sec INTEGER NOT NULL DEFAULT 0;');
  }
  if (!colNames.has('last_viewed_at')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN last_viewed_at INTEGER;');
  }
  if (!colNames.has('edit_adjustments_json')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN edit_adjustments_json TEXT;');
  }
  if (!colNames.has('edited_preview_path')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN edited_preview_path TEXT;');
  }
  if (!colNames.has('last_edited_at')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN last_edited_at INTEGER;');
  }
  libraryDb.exec(
    "CREATE INDEX IF NOT EXISTS idx_media_face_scan ON media_items(is_trashed, media_type, face_scanned_at) WHERE is_trashed = 0 AND media_type IN ('photo', 'raw');"
  );
  libraryDb.exec('CREATE INDEX IF NOT EXISTS idx_faces_cluster ON faces(cluster_id);');
  libraryDb.exec('CREATE INDEX IF NOT EXISTS idx_faces_media ON faces(media_id);');

  const v2Applied = libraryDb
    .prepare('SELECT version FROM schema_migrations WHERE version = 2')
    .get() as { version: number } | undefined;

  if (!v2Applied) {
    applyV2DocumentCleanupMigration(libraryDb);
  }

  const now = Date.now();
  const insertMigration = libraryDb.prepare(
    'INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)'
  );
  for (let version = 2; version <= SCHEMA_VERSION; version += 1) {
    insertMigration.run(version, now);
  }

  const vectorsDb = new Database(vectorsPath);
  configurePragmas(vectorsDb);
  sqliteVec.load(vectorsDb);
  vectorsDb.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS vec_media USING vec0(
      media_rowid INTEGER PRIMARY KEY,
      embedding float[512] distance_metric=cosine
    );
  `);

  return {
    libraryDb,
    vectorsDb,
    appSupportDir,
    close() {
      if (vectorsDb.open) vectorsDb.close();
      if (libraryDb.open) libraryDb.close();
    },
  };
}

import type Database from 'better-sqlite3';
import type { SmartCollectionCounts } from '../../shared/platform-bridge';

export type { SmartCollectionCounts };

const KNOWN_SCREENSHOT_HEIGHTS = new Set([1334, 1792, 1920, 2096, 2208, 2340, 2436, 2532, 2556, 2622, 2688, 2778, 2796, 2868]);

export const V2_SUPPRESS_LABELS = new Set([
  'people',
  'person',
  'human',
  'adult',
  'child',
  'baby',
  'toddler',
  'teenager',
  'portrait',
  'selfie',
  'crowd',
  'outdoor',
  'landscape',
  'mountain',
  'beach',
  'ocean',
  'sea',
  'sky',
  'tree',
  'forest',
  'grass',
  'plant',
  'flower',
  'garden',
  'park',
  'street',
  'road',
  'clothing',
  'apparel',
  'textile',
  'fabric',
  'shirt',
  'jacket',
  'dress',
  'sari',
  'jeans',
  'footwear',
  'shoes',
  'curtain',
  'furniture',
  'cabinet',
  'bed',
  'bedroom',
  'sofa',
  'pillow',
  'cake',
  'birthday_cake',
  'food',
  'dessert',
  'celebration',
  'animal',
  'dog',
  'cat',
  'bird',
  'pet',
  'wildlife',
]);

const DOC_FILENAME_RE =
  /(?:^|[^a-z0-9])(receipt|invoice|ticket|boarding|id_card|tax_form|bank_statement)(?:$|[^a-z0-9])/i;

export function isDocumentRelativePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  return normalized.startsWith('documents/') || normalized.includes('/documents/');
}

export function isDocumentFilename(filename: string): boolean {
  return DOC_FILENAME_RE.test(filename) || /\.pdf$/i.test(filename);
}

function hasSuppressedVisionLabels(labelsJson: string | null): boolean {
  if (!labelsJson) return false;
  try {
    const parsed = JSON.parse(labelsJson);
    if (!Array.isArray(parsed)) return false;
    return parsed.some((x) => typeof x === 'string' && V2_SUPPRESS_LABELS.has(x.toLowerCase()));
  } catch {
    return false;
  }
}

export interface ScreenshotEvidenceInput {
  filename: string;
  relative_path: string;
  extension: string;
  width: number;
  height: number;
  camera_make: string | null;
  camera_model: string | null;
  doc_type?: string | null;
}

export function hasStrongScreenshotEvidence(input: ScreenshotEvidenceInput): boolean {
  const lowerRel = input.relative_path.replace(/\\/g, '/').toLowerCase();
  const lowerName = input.filename.toLowerCase();
  const hasCam = Boolean(input.camera_make || input.camera_model);
  const maxDim = Math.max(input.width, input.height);
  return (
    input.doc_type === 'screenshot' ||
    lowerName.startsWith('screenshot') ||
    lowerName.startsWith('screen shot') ||
    lowerName.startsWith('clipboard_') ||
    lowerRel.startsWith('screenshots/') ||
    lowerRel.includes('/screenshots/') ||
    (!hasCam && input.extension.toLowerCase() === '.png' && KNOWN_SCREENSHOT_HEIGHTS.has(maxDim))
  );
}

/**
 * Computes deterministic baseline is_screenshot and is_document flags for indexed items
 * (augmented by Phase 7A Vision OCR/classification when run later).
 */
export function refreshBaselineSmartFlags(db: Database.Database, rootId?: string): { screenshots: number; documents: number } {
  const rows = (
    rootId
      ? db
          .prepare(
            `SELECT m.media_id, m.filename, m.relative_path, m.extension, m.media_type,
                    m.width, m.height, m.camera_make, m.camera_model,
                    m.is_screenshot, m.is_document,
                    a.doc_type, a.labels_json,
                    CASE WHEN a.media_id IS NOT NULL THEN 1 ELSE 0 END AS has_ai,
                    EXISTS(SELECT 1 FROM faces f WHERE f.media_id = m.media_id) AS has_faces
             FROM media_items m
             LEFT JOIN ai_annotations a ON a.media_id = m.media_id
             WHERE m.root_id = ?`
          )
          .all(rootId)
      : db
          .prepare(
            `SELECT m.media_id, m.filename, m.relative_path, m.extension, m.media_type,
                    m.width, m.height, m.camera_make, m.camera_model,
                    m.is_screenshot, m.is_document,
                    a.doc_type, a.labels_json,
                    CASE WHEN a.media_id IS NOT NULL THEN 1 ELSE 0 END AS has_ai,
                    EXISTS(SELECT 1 FROM faces f WHERE f.media_id = m.media_id) AS has_faces
             FROM media_items m
             LEFT JOIN ai_annotations a ON a.media_id = m.media_id`
          )
          .all()
  ) as Array<{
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
    has_faces: number;
  }>;

  const upd = db.prepare('UPDATE media_items SET is_screenshot = ?, is_document = ? WHERE media_id = ?');
  let screenshots = 0;
  let documents = 0;

  const tx = db.transaction(() => {
    for (const r of rows) {
      const hasFaces = r.has_faces === 1;
      const hasSuppressLabels = hasSuppressedVisionLabels(r.labels_json);
      const strongScreenEvidence = hasStrongScreenshotEvidence(r);

      const isScreen =
        r.media_type !== 'video' &&
        (strongScreenEvidence || (r.is_screenshot === 1 && r.has_ai === 0 && !hasFaces && !hasSuppressLabels));

      const hasDocFolder = isDocumentRelativePath(r.relative_path);
      const hasDocFilename = isDocumentFilename(r.filename);
      const isDocCandidate =
        r.doc_type === 'receipt' ||
        r.doc_type === 'document' ||
        hasDocFolder ||
        hasDocFilename ||
        (r.has_ai === 0 && r.is_document === 1);

      const isDoc =
        r.media_type !== 'video' &&
        (!isScreen || r.doc_type === 'receipt' || hasDocFolder || hasDocFilename) &&
        isDocCandidate;

      const sFlag = isScreen ? 1 : 0;
      const dFlag = isDoc ? 1 : 0;
      if (sFlag) screenshots++;
      if (dFlag) documents++;
      if (sFlag !== r.is_screenshot || dFlag !== r.is_document) {
        upd.run(sFlag, dFlag, r.media_id);
      }
    }
  });

  tx();
  return { screenshots, documents };
}

export function getSmartCollectionCounts(db: Database.Database): SmartCollectionCounts {
  const row = db
    .prepare(
      `SELECT
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_favorite = 1 THEN 1 ELSE 0 END) AS favorites,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'video' THEN 1 ELSE 0 END) AS videos,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.media_type = 'photo' AND (LOWER(COALESCE(m.exif_json,'')) LIKE '%portrait%' OR EXISTS (SELECT 1 FROM faces f WHERE f.media_id = m.media_id))) THEN 1 ELSE 0 END) AS portrait,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.media_type = 'raw' THEN 1 ELSE 0 END) AS raw_cnt,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND (m.is_screenshot = 1 OR a.doc_type = 'screenshot') THEN 1 ELSE 0 END) AS screenshots,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.is_document = 1 AND m.media_type != 'video' THEN 1 ELSE 0 END) AS documents,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.camera_make IS NOT NULL AND m.camera_make != '' THEN 1 ELSE 0 END) AS captured_by_me,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END) AS recently_added,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_viewed_at IS NOT NULL THEN 1 ELSE 0 END) AS recently_viewed,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0 AND m.last_edited_at IS NOT NULL THEN 1 ELSE 0 END) AS recently_edited,
         SUM(CASE WHEN m.is_trashed = 0 AND m.is_archived = 1 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END) AS archive,
         SUM(CASE WHEN m.is_trashed = 1 AND m.is_hidden_companion = 0 THEN 1 ELSE 0 END) AS trash
       FROM media_items m
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.presence_state != 'missing'`
    )
    .get() as Record<string, number | null>;

  return {
    favorites: Number(row.favorites ?? 0),
    videos: Number(row.videos ?? 0),
    portrait: Number(row.portrait ?? 0),
    raw: Number(row.raw_cnt ?? 0),
    screenshots: Number(row.screenshots ?? 0),
    documents: Number(row.documents ?? 0),
    capturedByMe: Number(row.captured_by_me ?? 0),
    recentlyAdded: Number(row.recently_added ?? 0),
    recentlyViewed: Number(row.recently_viewed ?? 0),
    recentlyEdited: Number(row.recently_edited ?? 0),
    archive: Number(row.archive ?? 0),
    trash: Number(row.trash ?? 0),
  };
}

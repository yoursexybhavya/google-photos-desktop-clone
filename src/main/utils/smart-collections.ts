import type Database from 'better-sqlite3';

export interface SmartCollectionCounts {
  favorites: number;
  videos: number;
  screenshots: number;
  documents: number;
  recentlyAdded: number;
  archive: number;
  trash: number;
}

const KNOWN_SCREENSHOT_HEIGHTS = new Set([1334, 1792, 1920, 2096, 2208, 2340, 2436, 2532, 2556, 2622, 2688, 2778, 2796, 2868]);

/**
 * Computes deterministic baseline is_screenshot and is_document flags for indexed items
 * (augmented by Phase 7A Vision OCR/classification when run later).
 */
export function refreshBaselineSmartFlags(db: Database.Database, rootId?: string): { screenshots: number; documents: number } {
  const rows = (
    rootId
      ? db
          .prepare(
            `SELECT media_id, filename, relative_path, extension, width, height, camera_make, camera_model, is_screenshot, is_document
             FROM media_items WHERE root_id = ?`
          )
          .all(rootId)
      : db
          .prepare(
            `SELECT media_id, filename, relative_path, extension, width, height, camera_make, camera_model, is_screenshot, is_document
             FROM media_items`
          )
          .all()
  ) as Array<{
    media_id: string;
    filename: string;
    relative_path: string;
    extension: string;
    width: number;
    height: number;
    camera_make: string | null;
    camera_model: string | null;
    is_screenshot: number;
    is_document: number;
  }>;

  const upd = db.prepare('UPDATE media_items SET is_screenshot = ?, is_document = ? WHERE media_id = ?');
  let screenshots = 0;
  let documents = 0;

  const tx = db.transaction(() => {
    for (const r of rows) {
      const lowerRel = r.relative_path.toLowerCase();
      const lowerName = r.filename.toLowerCase();
      const hasCam = Boolean(r.camera_make || r.camera_model);
      const maxDim = Math.max(r.width, r.height);

      const isScreen =
        r.is_screenshot === 1 ||
        lowerName.startsWith('screenshot') ||
        lowerName.startsWith('screen shot') ||
        lowerName.startsWith('clipboard_') ||
        lowerRel.includes('/screenshots/') ||
        (!hasCam && r.extension === '.png' && KNOWN_SCREENSHOT_HEIGHTS.has(maxDim));

      const isDoc =
        r.is_document === 1 ||
        lowerRel.includes('/documents/') ||
        /\b(receipt|invoice|ticket|boarding|id_card)\b/i.test(r.filename);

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
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_favorite = 1 THEN 1 ELSE 0 END) AS favorites,
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND media_type = 'video' THEN 1 ELSE 0 END) AS videos,
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_screenshot = 1 THEN 1 ELSE 0 END) AS screenshots,
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 AND is_document = 1 THEN 1 ELSE 0 END) AS documents,
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0 THEN 1 ELSE 0 END) AS recently_added,
         SUM(CASE WHEN is_trashed = 0 AND is_archived = 1 AND is_hidden_companion = 0 THEN 1 ELSE 0 END) AS archive,
         SUM(CASE WHEN is_trashed = 1 AND is_hidden_companion = 0 THEN 1 ELSE 0 END) AS trash
       FROM media_items`
    )
    .get() as Record<string, number | null>;

  return {
    favorites: Number(row.favorites ?? 0),
    videos: Number(row.videos ?? 0),
    screenshots: Number(row.screenshots ?? 0),
    documents: Number(row.documents ?? 0),
    recentlyAdded: Number(row.recently_added ?? 0),
    archive: Number(row.archive ?? 0),
    trash: Number(row.trash ?? 0),
  };
}

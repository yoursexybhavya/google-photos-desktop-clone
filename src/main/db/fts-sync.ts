import type Database from 'better-sqlite3';

interface MediaFtsRow {
  rowid: number;
  filename: string;
  custom_title: string | null;
  custom_caption: string | null;
  custom_keywords_json: string | null;
  place_country: string | null;
  place_region: string | null;
  place_city: string | null;
  ocr_text: string | null;
  labels_json: string | null;
  caption: string | null;
}

function parseLabels(labelsJson: string | null): string {
  if (!labelsJson) return '';
  try {
    const parsed = JSON.parse(labelsJson);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').join(' ') : '';
  } catch {
    return '';
  }
}

/** Deletes a row from fts_media by its aligned media_items.rowid in O(log N). */
export function deleteFtsRow(db: Database.Database, mediaRowId: number): void {
  db.prepare('DELETE FROM fts_media WHERE rowid = ?').run(mediaRowId);
}

/**
 * Rebuilds the FTS5 document for mediaId using rowid === media_items.rowid.
 * Centralizes metadata sync across Phases 1 (ingest), 5 (places), 6 (people), 7A (OCR/vision), 7B (CLI AI), and M5 (user metadata).
 */
export function rebuildFtsRow(db: Database.Database, mediaId: string): boolean {
  const row = db
    .prepare(
      `SELECT m.rowid AS rowid, m.filename, m.custom_title, m.custom_caption, m.custom_keywords_json,
              m.place_country, m.place_region, m.place_city,
              a.ocr_text, a.labels_json, a.caption
       FROM media_items m
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.media_id = ?`
    )
    .get(mediaId) as MediaFtsRow | undefined;

  if (!row) return false;

  const peopleRows = db
    .prepare(
      `SELECT DISTINCT c.name AS name
       FROM faces f
       JOIN person_clusters c ON c.cluster_id = f.cluster_id
       WHERE f.media_id = ? AND c.name IS NOT NULL AND c.hide_mode != 'blocked'`
    )
    .all(mediaId) as Array<{ name: string }>;

  const filenameText = [row.filename, row.custom_title].filter(Boolean).join(' ');
  const placeText = [row.place_city, row.place_region, row.place_country].filter(Boolean).join(' ');
  const peopleNames = peopleRows.map((p) => p.name).join(' ');
  const aiLabels = [parseLabels(row.labels_json), parseLabels(row.custom_keywords_json)].filter(Boolean).join(' ');
  const aiCaption = [row.caption, row.custom_caption].filter(Boolean).join(' ');

  const tx = db.transaction(() => {
    deleteFtsRow(db, row.rowid);
    db.prepare(
      `INSERT INTO fts_media (rowid, filename, place_text, people_names, ocr_text, ai_labels, ai_caption)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.rowid,
      filenameText,
      placeText,
      peopleNames,
      row.ocr_text ?? '',
      aiLabels,
      aiCaption
    );
  });

  tx();
  return true;
}

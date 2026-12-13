import crypto from 'node:crypto';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { MediaType } from '../../shared/platform-bridge';
import { syncAffectedPersonClusterCounts } from '../ipc/timeline-ipc';

interface PairingCandidate {
  media_id: string;
  volume_id: string;
  relative_path: string;
  filename: string;
  extension: string;
  media_type: MediaType;
  aspect_ratio: number;
  phash_64: number | bigint | null;
  duration_ms: number | null;
  capture_ts_utc: number | null;
  date_source: string;
  exif_json: string | null;
}

export interface PairingSummary {
  livePhotoPairs: number;
  editedPairs: number;
  rawPairs: number;
}

const EDITED_STEM_REGEX = /^([A-Za-z0-9_]+?)E(\d+)$/;

function extractContentId(exifJson: string | null): string | null {
  if (!exifJson) return null;
  try {
    const parsed = JSON.parse(exifJson) as { contentIdentifier?: unknown };
    return typeof parsed.contentIdentifier === 'string' && parsed.contentIdentifier.length > 0
      ? parsed.contentIdentifier
      : null;
  } catch {
    return null;
  }
}

function hammingDistance64(a: number | bigint, b: number | bigint): number {
  let x = BigInt.asUintN(64, BigInt(a)) ^ BigInt.asUintN(64, BigInt(b));
  let dist = 0;
  while (x > 0n) {
    x &= x - 1n;
    dist++;
  }
  return dist;
}

/**
 * Deterministic SQLite pairing pass linking Live Photos (.heic/.jpg + .mov/.mp4),
 * edited pairs (^([A-Za-z0-9_]+?)E(\d+)$ -> $1$2), and RAW+JPEG/HEIC pairs.
 */
export function runPairingPass(db: Database.Database, rootId?: string): PairingSummary {
  const query = rootId
    ? `SELECT media_id, volume_id, relative_path, filename, extension, media_type,
              aspect_ratio, phash_64, duration_ms, capture_ts_utc, date_source, exif_json
       FROM media_items
       WHERE root_id = ? AND is_trashed = 0`
    : `SELECT media_id, volume_id, relative_path, filename, extension, media_type,
              aspect_ratio, phash_64, duration_ms, capture_ts_utc, date_source, exif_json
       FROM media_items
       WHERE is_trashed = 0`;

  const rows = (rootId ? db.prepare(query).all(rootId) : db.prepare(query).all()) as PairingCandidate[];

  // Group by (volume_id, parent_dir)
  const dirGroups = new Map<string, PairingCandidate[]>();
  for (const row of rows) {
    const lastSlash = row.relative_path.lastIndexOf('/');
    const parentDir = lastSlash >= 0 ? row.relative_path.slice(0, lastSlash) : '';
    const key = `${row.volume_id}\0${parentDir}`;
    const list = dirGroups.get(key) ?? [];
    list.push(row);
    dirGroups.set(key, list);
  }

  let livePhotoPairs = 0;
  let editedPairs = 0;
  let rawPairs = 0;
  const now = Date.now();

  const tx = db.transaction(() => {
    const pairingScopeWhere =
      "(stack_id IS NULL OR stack_id IN (SELECT stack_id FROM media_stacks WHERE stack_type IN ('edited_pair', 'raw_pair')))";
    const previouslyHiddenRows = (
      rootId
        ? db
            .prepare(`SELECT media_id FROM media_items WHERE root_id = ? AND is_hidden_companion = 1 AND ${pairingScopeWhere}`)
            .all(rootId)
        : db.prepare(`SELECT media_id FROM media_items WHERE is_hidden_companion = 1 AND ${pairingScopeWhere}`).all()
    ) as Array<{ media_id: string }>;
    const affectedHiddenIds = new Set<string>(previouslyHiddenRows.map((r) => r.media_id));

    // Clear previous pairing links for target scope cleanly before recomputing (preserving non-pairing stacks)
    if (rootId) {
      db.prepare(`UPDATE media_items SET is_hidden_companion = 0 WHERE root_id = ? AND ${pairingScopeWhere}`).run(rootId);
      db.prepare('UPDATE media_items SET live_companion_id = NULL WHERE root_id = ?').run(rootId);
      const oldStacks = db
        .prepare(
          `SELECT DISTINCT s.stack_id FROM media_stacks s
           JOIN media_items m ON m.stack_id = s.stack_id
           WHERE m.root_id = ? AND s.stack_type IN ('edited_pair', 'raw_pair')`
        )
        .all(rootId) as Array<{ stack_id: string }>;
      const unlinkStack = db.prepare('UPDATE media_items SET stack_id = NULL WHERE stack_id = ?');
      const delStack = db.prepare('DELETE FROM media_stacks WHERE stack_id = ?');
      for (const s of oldStacks) {
        unlinkStack.run(s.stack_id);
        delStack.run(s.stack_id);
      }
    } else {
      db.prepare(`UPDATE media_items SET is_hidden_companion = 0 WHERE ${pairingScopeWhere}`).run();
      db.prepare('UPDATE media_items SET live_companion_id = NULL').run();
      const oldStacks = db
        .prepare("SELECT stack_id FROM media_stacks WHERE stack_type IN ('edited_pair', 'raw_pair')")
        .all() as Array<{ stack_id: string }>;
      const unlinkStack = db.prepare('UPDATE media_items SET stack_id = NULL WHERE stack_id = ?');
      const delStack = db.prepare('DELETE FROM media_stacks WHERE stack_id = ?');
      for (const s of oldStacks) {
        unlinkStack.run(s.stack_id);
        delStack.run(s.stack_id);
      }
    }

    const setLiveStmt = db.prepare('UPDATE media_items SET live_companion_id = ? WHERE media_id = ?');
    const setHiddenStmt = db.prepare('UPDATE media_items SET is_hidden_companion = 1 WHERE media_id = ?');
    const insertStackStmt = db.prepare(
      'INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at) VALUES (?, ?, ?, ?)'
    );
    const assignStackStmt = db.prepare('UPDATE media_items SET stack_id = ? WHERE media_id = ?');

    for (const group of dirGroups.values()) {
      const byStem = new Map<string, PairingCandidate[]>();
      for (const item of group) {
        const stem = path.basename(item.filename, path.extname(item.filename)).toUpperCase();
        const list = byStem.get(stem) ?? [];
        list.push(item);
        byStem.set(stem, list);
      }

      const hiddenIds = new Set<string>();
      const stackedIds = new Map<string, string>(); // media_id -> stack_id

      // 1. Live Photo Pairing (same (volume_id, parent_dir, stem) + duration <= 5000ms + ts delta <= 5s or ContentIdentifier)
      for (const sameStem of byStem.values()) {
        const stills = sameStem.filter((i) => i.media_type === 'photo' && ['.heic', '.jpg', '.jpeg'].includes(i.extension));
        const clips = sameStem.filter(
          (i) =>
            i.media_type === 'video' &&
            ['.mov', '.mp4'].includes(i.extension) &&
            i.duration_ms !== null &&
            i.duration_ms <= 5000
        );
        if (stills.length === 0 || clips.length === 0) continue;

        for (const still of stills) {
          const stillCid = extractContentId(still.exif_json);
          const matchClip = clips.find((clip) => {
            const clipCid = extractContentId(clip.exif_json);
            if (stillCid && clipCid && stillCid === clipCid) return true;
            if (still.capture_ts_utc !== null && clip.capture_ts_utc !== null) {
              return Math.abs(still.capture_ts_utc - clip.capture_ts_utc) <= 5000;
            }
            // Google-exported .heic + .mp4 Live Photos sometimes strip video creationDate; match strictly <= 4000ms clip
            return clip.extension === '.mp4' && (clip.duration_ms ?? 9999) <= 4000;
          });
          if (matchClip && !hiddenIds.has(matchClip.media_id)) {
            setLiveStmt.run(matchClip.media_id, still.media_id);
            setHiddenStmt.run(matchClip.media_id);
            hiddenIds.add(matchClip.media_id);
            affectedHiddenIds.add(matchClip.media_id);
            livePhotoPairs++;
          }
        }
      }

      // 2. Edited Pairs (^([A-Za-z0-9_]+?)E(\d+)$ -> $1$2)
      for (const [stem, items] of byStem.entries()) {
        const m = stem.match(EDITED_STEM_REGEX);
        if (!m) continue;
        const origStem = `${m[1]}${m[2]}`;
        const origCandidates = byStem.get(origStem);
        if (!origCandidates) continue;

        for (const edited of items) {
          if (hiddenIds.has(edited.media_id) || stackedIds.has(edited.media_id)) continue;
          const orig = origCandidates.find((c) => {
            if (hiddenIds.has(c.media_id) || stackedIds.has(c.media_id)) return false;
            if (c.media_type !== edited.media_type) return false;
            if (edited.capture_ts_utc !== null && c.capture_ts_utc !== null) {
              return Math.abs(edited.capture_ts_utc - c.capture_ts_utc) <= 2000;
            }
            const missingExif = edited.capture_ts_utc === null && c.capture_ts_utc === null;
            if (!missingExif) return false;
            const arDiff = Math.abs(edited.aspect_ratio - c.aspect_ratio) / Math.max(edited.aspect_ratio, c.aspect_ratio);
            if (arDiff <= 0.05) return true;
            if (edited.phash_64 !== null && c.phash_64 !== null) {
              return hammingDistance64(edited.phash_64, c.phash_64) <= 12;
            }
            return false;
          });

          if (orig) {
            const stackId = crypto.randomUUID();
            insertStackStmt.run(stackId, 'edited_pair', edited.media_id, now);
            assignStackStmt.run(stackId, edited.media_id);
            assignStackStmt.run(stackId, orig.media_id);
            setHiddenStmt.run(orig.media_id);
            hiddenIds.add(orig.media_id);
            affectedHiddenIds.add(orig.media_id);
            stackedIds.set(edited.media_id, stackId);
            stackedIds.set(orig.media_id, stackId);
            editedPairs++;
          }
        }
      }

      // 3. RAW + JPEG/HEIC Pairs (joining an existing edited_pair stack if present on same stem)
      for (const sameStem of byStem.values()) {
        const keeper =
          sameStem.find((i) => i.media_type === 'photo' && !hiddenIds.has(i.media_id) && !stackedIds.has(i.media_id)) ??
          sameStem.find((i) => i.media_type === 'photo' && stackedIds.has(i.media_id));
        const raws = sameStem.filter((i) => i.media_type === 'raw' && !stackedIds.has(i.media_id));
        if (!keeper || raws.length === 0) continue;

        const existingStackId = stackedIds.get(keeper.media_id);
        const stackId = existingStackId ?? crypto.randomUUID();
        if (!existingStackId) {
          insertStackStmt.run(stackId, 'raw_pair', keeper.media_id, now);
          assignStackStmt.run(stackId, keeper.media_id);
          stackedIds.set(keeper.media_id, stackId);
        }
        for (const raw of raws) {
          assignStackStmt.run(stackId, raw.media_id);
          setHiddenStmt.run(raw.media_id);
          hiddenIds.add(raw.media_id);
          affectedHiddenIds.add(raw.media_id);
          stackedIds.set(raw.media_id, stackId);
          rawPairs++;
        }
      }
    }

    if (affectedHiddenIds.size > 0) {
      syncAffectedPersonClusterCounts(db, Array.from(affectedHiddenIds));
    }
  });

  tx();
  return { livePhotoPairs, editedPairs, rawPairs };
}

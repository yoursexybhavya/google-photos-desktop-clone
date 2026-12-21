import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { MediaType, PlatformBridge, ThumbResult } from '../../shared/platform-bridge';

export type CacheTier = 'grid' | 'preview';

export interface ThumbCacheOptions {
  previewCacheCapBytes?: number;
  maxConcurrency?: number;
}

interface MediaCacheLookup {
  media_id: string;
  relative_path: string;
  media_type: MediaType;
  sniffed_mime: string;
  exif_orientation: number;
  phash_64: number | bigint | null;
  last_mount_path: string | null;
  is_online: number;
}

const DEFAULT_PREVIEW_CAP_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

export class ThumbCacheManager {
  private readonly cacheDir: string;
  private readonly previewCapBytes: number;
  private readonly maxConcurrency: number;
  private activeCount = 0;
  private waitQueue: Array<() => void> = [];
  private activePreviewCount = 0;
  private previewWaitQueue: Array<() => void> = [];
  private inFlight = new Map<string, Promise<string>>();

  constructor(
    private readonly db: Database.Database,
    private readonly bridge: PlatformBridge,
    appSupportDir: string,
    options: ThumbCacheOptions = {}
  ) {
    this.cacheDir = path.join(appSupportDir, 'cache');
    this.previewCapBytes = options.previewCacheCapBytes ?? DEFAULT_PREVIEW_CAP_BYTES;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 4);
  }

  getCachedPath(mediaId: string, tier: CacheTier): string {
    const shard = mediaId.slice(0, 2).toLowerCase();
    return path.join(this.cacheDir, tier, shard, `${mediaId}.jpg`);
  }

  getTranscodePath(mediaId: string): string {
    const shard = mediaId.slice(0, 2).toLowerCase();
    return path.join(this.cacheDir, 'transcode', shard, `${mediaId}.mp4`);
  }

  private async withSlot<T>(fn: () => Promise<T>, priority: CacheTier = 'grid'): Promise<T> {
    if (priority === 'preview') {
      const previewCap = 2;
      if (this.activePreviewCount >= previewCap) {
        await new Promise<void>((resolve) => this.previewWaitQueue.push(resolve));
      }
      this.activePreviewCount++;
      try {
        return await fn();
      } finally {
        this.activePreviewCount--;
        const next = this.previewWaitQueue.shift();
        if (next) next();
      }
    }

    if (this.activeCount >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount++;
    try {
      return await fn();
    } finally {
      this.activeCount--;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  /**
   * Returns local cached JPEG path (works even while drive is offline if cached).
   * Generates orientation-corrected JPEG cache on demand when source volume is online.
   */
  async ensureThumbnail(mediaId: string, tier: CacheTier): Promise<string> {
    const outPath = this.getCachedPath(mediaId, tier);
    if (fs.existsSync(outPath)) {
      return outPath;
    }

    const key = `${tier}:${mediaId}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = this.generateAndRecord(mediaId, tier, outPath).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async generateAndRecord(mediaId: string, tier: CacheTier, outPath: string): Promise<string> {
    const row = this.db
      .prepare(
        `SELECT m.media_id, m.relative_path, m.media_type, m.sniffed_mime,
                m.exif_orientation, m.phash_64, v.last_mount_path, v.is_online
         FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.media_id = ?`
      )
      .get(mediaId) as MediaCacheLookup | undefined;

    if (!row) {
      throw new Error(`media_not_found:${mediaId}`);
    }
    if (!row.is_online || !row.last_mount_path) {
      // Offline graceful fallback: serve cached grid thumb when high-res preview wasn't cached before disconnect
      if (tier === 'preview') {
        const gridFallback = this.getCachedPath(mediaId, 'grid');
        if (fs.existsSync(gridFallback)) return gridFallback;
      }
      throw new Error(`drive_offline:${mediaId}`);
    }

    const sourcePath =
      row.last_mount_path === '/'
        ? `/${row.relative_path}`
        : path.join(row.last_mount_path, row.relative_path);

    if (!fs.existsSync(sourcePath)) {
      if (tier === 'preview') {
        const gridFallback = this.getCachedPath(mediaId, 'grid');
        if (fs.existsSync(gridFallback)) return gridFallback;
      }
      throw new Error(`source_missing:${mediaId}`);
    }

    const maxEdgePx = tier === 'grid' ? 256 : 1600;
    const quality = tier === 'grid' ? 0.78 : 0.85;

    const res: ThumbResult = await this.withSlot(
      () =>
        this.bridge.thumb({
          sourcePath,
          outputPath: outPath,
          maxEdgePx,
          quality,
          mediaType: row.media_type,
          orientation: row.exif_orientation,
          sniffedMime: row.sniffed_mime,
        }),
      tier
    );

    if (row.phash_64 === null && res.phash64) {
      this.db
        .prepare('UPDATE media_items SET phash_64 = ? WHERE media_id = ? AND phash_64 IS NULL')
        .run(BigInt(res.phash64), mediaId);
    }

    if (tier === 'preview') {
      this.prunePreviewCacheIfNeeded();
    }

    return res.outputPath;
  }

  /**
   * Enforces previewCacheCapBytes LRU eviction while strictly pinning previews
   * belonging to currently offline external drives.
   */
  prunePreviewCacheIfNeeded(): number {
    const previewRoot = path.join(this.cacheDir, 'preview');
    if (!fs.existsSync(previewRoot)) return 0;

    const entries: Array<{ fullPath: string; mediaId: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;

    for (const shard of fs.readdirSync(previewRoot)) {
      const shardDir = path.join(previewRoot, shard);
      if (!fs.statSync(shardDir).isDirectory()) continue;
      for (const file of fs.readdirSync(shardDir)) {
        if (!file.endsWith('.jpg')) continue;
        const fullPath = path.join(shardDir, file);
        const st = fs.statSync(fullPath);
        totalBytes += st.size;
        entries.push({ fullPath, mediaId: file.slice(0, -4), size: st.size, mtimeMs: st.mtimeMs });
      }
    }

    if (totalBytes <= this.previewCapBytes) return 0;

    const offlineSet = new Set<string>(
      (
        this.db
          .prepare("SELECT media_id FROM media_items WHERE presence_state = 'drive_offline'")
          .all() as Array<{ media_id: string }>
      ).map((r) => r.media_id)
    );

    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let evicted = 0;
    for (const item of entries) {
      if (totalBytes <= this.previewCapBytes) break;
      if (offlineSet.has(item.mediaId)) continue;
      try {
        fs.unlinkSync(item.fullPath);
        totalBytes -= item.size;
        evicted++;
      } catch {
        // Ignore transient unlink errors
      }
    }
    return evicted;
  }

  /** Computes local offline SSD cache readiness across indexed online/offline media. */
  getOfflineCacheSummary(rootId?: string): { totalEligible: number; cachedGrid: number; facesCached: number; aiAnnotated: number } {
    const whereRoot = rootId ? 'AND m.root_id = ?' : '';
    const args = rootId ? [rootId] : [];
    const rows = this.db
      .prepare(
        `SELECT m.media_id FROM media_items m
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 ${whereRoot}`
      )
      .all(...args) as Array<{ media_id: string }>;

    const gridRoot = path.join(this.cacheDir, 'grid');
    const existingGridFiles = new Set<string>();
    try {
      for (const shard of fs.readdirSync(gridRoot)) {
        const shardDir = path.join(gridRoot, shard);
        try {
          for (const fname of fs.readdirSync(shardDir)) {
            if (fname.endsWith('.jpg')) existingGridFiles.add(fname.slice(0, -4));
          }
        } catch {
          // Ignore non-directory entries
        }
      }
    } catch {
      // Cache directory not yet created
    }

    let cachedGrid = 0;
    for (const r of rows) {
      if (existingGridFiles.has(r.media_id)) cachedGrid++;
    }
    const facesCached = (
      this.db
        .prepare(
          `SELECT COUNT(DISTINCT f.media_id) AS c FROM faces f
           JOIN media_items m ON m.media_id = f.media_id
           WHERE m.is_trashed = 0 ${whereRoot}`
        )
        .get(...args) as { c: number }
    ).c;
    const aiAnnotated = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM ai_annotations a
           JOIN media_items m ON m.media_id = a.media_id
           WHERE m.is_trashed = 0 ${whereRoot}`
        )
        .get(...args) as { c: number }
    ).c;

    return { totalEligible: rows.length, cachedGrid, facesCached, aiAnnotated };
  }

  /** Pre-warms lightweight 384px grid JPEGs on local SSD while external drive is mounted. */
  async warmGridCache(
    rootId?: string,
    onProgress?: (p: { processed: number; total: number; cached: number; done: boolean }) => void,
    signal?: { cancelled: boolean }
  ): Promise<{ processed: number; total: number; cached: number }> {
    const whereRoot = rootId ? 'AND m.root_id = ?' : '';
    const args = rootId ? [rootId] : [];
    const rows = this.db
      .prepare(
        `SELECT m.media_id FROM media_items m
         JOIN volumes v ON v.volume_id = m.volume_id
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND v.is_online = 1 ${whereRoot}`
      )
      .all(...args) as Array<{ media_id: string }>;

    const missing = rows.filter((r) => !fs.existsSync(this.getCachedPath(r.media_id, 'grid')));
    const total = missing.length;
    let processed = 0;
    let cached = rows.length - missing.length;

    const batchSize = 8;
    for (let i = 0; i < missing.length; i += batchSize) {
      if (signal?.cancelled) break;
      const chunk = missing.slice(i, i + batchSize);
      await Promise.all(
        chunk.map(async (item) => {
          try {
            await this.ensureThumbnail(item.media_id, 'grid');
            cached++;
          } catch {
            // Skip unreadable or newly disconnected files gracefully
          }
          processed++;
        })
      );
      onProgress?.({ processed, total, cached, done: false });
    }
    onProgress?.({ processed, total, cached, done: true });
    return { processed, total, cached };
  }
}

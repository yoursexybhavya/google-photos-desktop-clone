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

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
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
      throw new Error(`drive_offline:${mediaId}`);
    }

    const sourcePath =
      row.last_mount_path === '/'
        ? `/${row.relative_path}`
        : path.join(row.last_mount_path, row.relative_path);

    if (!fs.existsSync(sourcePath)) {
      throw new Error(`source_missing:${mediaId}`);
    }

    const maxEdgePx = tier === 'grid' ? 256 : 1600;
    const quality = tier === 'grid' ? 0.78 : 0.85;

    const res: ThumbResult = await this.withSlot(() =>
      this.bridge.thumb({
        sourcePath,
        outputPath: outPath,
        maxEdgePx,
        quality,
        mediaType: row.media_type,
        orientation: row.exif_orientation,
        sniffedMime: row.sniffed_mime,
      })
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
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { MediaType, PlatformBridge } from '../shared/platform-bridge';
import { ThumbCacheManager } from './cache/thumb-cache';
import { resolvePlayableVideo } from './cache/video-transcoder';

interface MediaServeRow {
  media_id: string;
  relative_path: string;
  media_type: MediaType;
  sniffed_mime: string;
  last_mount_path: string | null;
  is_online: number;
}

export class LocalMediaServer {
  private readonly server: http.Server;
  private readonly token: string;
  private port = 0;

  constructor(
    private readonly db: Database.Database,
    private readonly thumbCache: ThumbCacheManager,
    private readonly bridge: PlatformBridge,
    private readonly appSupportDir: string
  ) {
    this.token = crypto.randomBytes(32).toString('hex');
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  async start(): Promise<{ port: number; token: string }> {
    if (this.port > 0) return { port: this.port, token: this.token };
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });
    return { port: this.port, token: this.token };
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.port = 0;
  }

  getMediaUrl(mediaId: string, tier: 'grid' | 'preview' | 'original' = 'grid'): string {
    return `http://127.0.0.1:${this.port}/media/${encodeURIComponent(mediaId)}?tier=${tier}&token=${this.token}`;
  }

  getAssetUrl(relAssetPath: string): string {
    return `http://127.0.0.1:${this.port}/assets/${relAssetPath}?token=${this.token}`;
  }

  getFaceUrl(faceId: string): string {
    return `http://127.0.0.1:${this.port}/faces/${encodeURIComponent(faceId)}?token=${this.token}`;
  }

  private verifyToken(provided: string | null): boolean {
    if (!provided) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, X-Media-Token');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const headerToken = typeof req.headers['x-media-token'] === 'string' ? req.headers['x-media-token'] : null;
      const queryToken = url.searchParams.get('token');

      if (!this.verifyToken(queryToken ?? headerToken)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      if (url.pathname.startsWith('/assets/')) {
        const rawRel = decodeURIComponent(url.pathname.slice('/assets/'.length));
        const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
        const roots = [
          path.resolve(this.appSupportDir, 'assets'),
          ...(resBase ? [path.resolve(resBase, 'assets')] : []),
        ];
        let resolvedFile: string | null = null;
        for (const root of roots) {
          const candidate = path.resolve(root, rawRel);
          if (candidate.startsWith(root + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            resolvedFile = candidate;
            break;
          }
        }
        if (!resolvedFile) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'asset_not_found' }));
          return;
        }
        const mime = resolvedFile.endsWith('.pmtiles')
          ? 'application/octet-stream'
          : resolvedFile.endsWith('.pbf')
            ? 'application/x-protobuf'
            : 'application/json';
        this.streamFile(req, res, resolvedFile, mime, 'public, max-age=86400');
        return;
      }

      if (url.pathname.startsWith('/faces/')) {
        const faceId = decodeURIComponent(url.pathname.slice('/faces/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
        const shard = faceId.slice(0, 2).toLowerCase();
        const facePath = path.join(this.appSupportDir, 'cache', 'faces', shard, `${faceId}.jpg`);
        if (!faceId || !fs.existsSync(facePath)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'face_not_found' }));
          return;
        }
        this.streamFile(req, res, facePath, 'image/jpeg', 'private, max-age=86400');
        return;
      }

      const match = url.pathname.match(/^\/media\/([^/]+)$/);
      if (!match) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }

      const mediaId = decodeURIComponent(match[1]);
      const tierParam = url.searchParams.get('tier') ?? 'grid';
      const rawParam = url.searchParams.get('raw') === '1';

      if (tierParam === 'grid' || tierParam === 'preview') {
        try {
          const thumbPath = await this.thumbCache.ensureThumbnail(mediaId, tierParam);
          this.streamFile(req, res, thumbPath, 'image/jpeg', 'private, max-age=86400');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.startsWith('drive_offline:') || msg.startsWith('media_not_found:') ? 404 : 500;
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: msg }));
        }
        return;
      }

      if (tierParam === 'original') {
        const row = this.db
          .prepare(
            `SELECT m.media_id, m.relative_path, m.media_type, m.sniffed_mime, v.last_mount_path, v.is_online
             FROM media_items m
             JOIN volumes v ON v.volume_id = m.volume_id
             WHERE m.media_id = ?`
          )
          .get(mediaId) as MediaServeRow | undefined;

        if (!row) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'media_not_found' }));
          return;
        }

        // Offline graceful fallback: serve cached 1600px preview when original drive is disconnected
        if (!row.is_online || !row.last_mount_path) {
          const cachedPreview = this.thumbCache.getCachedPath(mediaId, 'preview');
          if (fs.existsSync(cachedPreview)) {
            this.streamFile(req, res, cachedPreview, 'image/jpeg', 'no-cache');
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'drive_offline' }));
          return;
        }

        const sourcePath =
          row.last_mount_path === '/'
            ? `/${row.relative_path}`
            : path.join(row.last_mount_path, row.relative_path);

        if (!fs.existsSync(sourcePath)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'source_missing' }));
          return;
        }

        if (row.media_type === 'video' && !rawParam) {
          const playable = await resolvePlayableVideo(
            mediaId,
            sourcePath,
            this.thumbCache.getTranscodePath(mediaId)
          );
          this.streamFile(req, res, playable.filePath, playable.mimeType, 'private, max-age=3600');
          return;
        }

        // Convert HEIC/RAW/TIFF/BMP to 2400px JPEG for browser rendering unless ?raw=1
        const webImageMimes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
        if (!rawParam && row.media_type !== 'video' && !webImageMimes.has(row.sniffed_mime)) {
          const outDir = path.join(this.appSupportDir, 'cache', 'fullview');
          const fullViewPath = path.join(outDir, `${mediaId}.jpg`);
          if (!fs.existsSync(fullViewPath)) {
            await this.bridge.thumb({
              sourcePath,
              outputPath: fullViewPath,
              maxEdgePx: 2400,
              quality: 0.9,
              mediaType: row.media_type,
              orientation: 1,
              sniffedMime: row.sniffed_mime,
            });
          }
          this.streamFile(req, res, fullViewPath, 'image/jpeg', 'private, max-age=3600');
          return;
        }

        this.streamFile(req, res, sourcePath, row.sniffed_mime, 'private, max-age=3600');
        return;
      }

      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_tier' }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    }
  }

  private streamFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    filePath: string,
    mimeType: string,
    cacheControl: string
  ): void {
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const rangeHeader = req.headers.range;

    if (rangeHeader) {
      const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (!m) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start > end || start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': mimeType,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Cache-Control': cacheControl,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Type': mimeType,
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { MediaType, PlatformBridge } from '../shared/platform-bridge';
import { ThumbCacheManager } from './cache/thumb-cache';
import { resolvePlayableVideo } from './cache/video-transcoder';
import { getRustNative } from './rust-native';

interface MediaServeRow {
  media_id: string;
  relative_path: string;
  media_type: MediaType;
  sniffed_mime: string;
  last_mount_path: string | null;
  is_online: number;
}

const TRANSPARENT_TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

type MapTileLayer = 'satellite' | 'street';

interface AppleSatelliteSession {
  domain: string;
  pathTemplate: string;
  fetchedAt: number;
}

class AppleMapKitTileClient {
  private session: AppleSatelliteSession | null = null;
  private refreshing: Promise<AppleSatelliteSession | null> | null = null;
  private cooldownUntil = 0;

  private static readonly USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';

  private async refreshSession(force = false): Promise<AppleSatelliteSession | null> {
    if (!force && this.session && Date.now() - this.session.fetchedAt < 20 * 60 * 1000) {
      return this.session;
    }
    if (!force && Date.now() < this.cooldownUntil) {
      return this.session;
    }
    if (this.refreshing) return this.refreshing;

    this.refreshing = (async () => {
      try {
        const tokRes = await fetch('https://duckduckgo.com/local.js?get_mk_token=1', {
          signal: AbortSignal.timeout(4000),
          headers: { 'User-Agent': AppleMapKitTileClient.USER_AGENT },
        });
        if (!tokRes.ok) {
          this.cooldownUntil = Date.now() + 60_000;
          return null;
        }
        const token = (await tokRes.text()).trim();
        if (!token || token.length < 40) {
          this.cooldownUntil = Date.now() + 60_000;
          return null;
        }

        const bootRes = await fetch(
          'https://cdn.apple-mapkit.com/ma/bootstrap?apiVersion=2&mkjsVersion=5.78.1&poi=1',
          {
            signal: AbortSignal.timeout(4500),
            headers: {
              Authorization: `Bearer ${token}`,
              Origin: 'https://duckduckgo.com',
              Referer: 'https://duckduckgo.com/',
              'User-Agent': AppleMapKitTileClient.USER_AGENT,
            },
          }
        );
        if (!bootRes.ok) {
          this.cooldownUntil = Date.now() + 60_000;
          return null;
        }
        const boot = (await bootRes.json()) as {
          tileSources?: Array<{
            tileSource?: string;
            domains?: string[];
            path?: string;
          }>;
        };
        const sat = boot.tileSources?.find((t) => t.tileSource === 'satellite');
        const domain = sat?.domains?.[0];
        const pathTemplate = sat?.path;
        if (!domain || !pathTemplate) {
          this.cooldownUntil = Date.now() + 60_000;
          return null;
        }

        this.session = { domain, pathTemplate, fetchedAt: Date.now() };
        return this.session;
      } catch {
        this.cooldownUntil = Date.now() + 60_000;
        return null;
      } finally {
        this.refreshing = null;
      }
    })();

    return this.refreshing;
  }

  private buildTileUrl(s: AppleSatelliteSession, z: number, x: number, y: number): string {
    const cleanPath = s.pathTemplate
      .replace(/\{\{?tileSizeIndex\}?\}/g, '2') // size=2 -> 512x512 HD Retina tiles
      .replace(/\{\{?resolution\}?\}/g, '1')
      .replace(/\{\{?z\}?\}/g, String(z))
      .replace(/\{\{?x\}?\}/g, String(x))
      .replace(/\{\{?y\}?\}/g, String(y));
    return `https://${s.domain}${cleanPath}`;
  }

  async fetchSatelliteTile(z: number, x: number, y: number): Promise<Buffer | null> {
    let sess = await this.refreshSession(false);
    if (!sess) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const url = this.buildTileUrl(sess, z, x, y);
        const res = await fetch(url, {
          signal: AbortSignal.timeout(4500),
          headers: { 'User-Agent': AppleMapKitTileClient.USER_AGENT },
        });
        if ((res.status === 401 || res.status === 403) && attempt === 0) {
          sess = await this.refreshSession(true);
          if (!sess) return null;
          continue;
        }
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        // Valid JPEG starts with FF D8
        if (buf.length < 300 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
        return buf;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export class LocalMediaServer {
  private readonly server: http.Server;
  private readonly token: string;
  private readonly tileInFlight = new Map<string, Promise<Buffer | null>>();
  private readonly appleMapKit = new AppleMapKitTileClient();
  private readonly cachedGridIds = new Set<string>();
  private readonly editedMediaIds = new Set<string>();
  private editedIndexLoaded = false;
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

  private ensureEditedIndexLoaded(): void {
    if (this.editedIndexLoaded) return;
    this.editedIndexLoaded = true;
    try {
      const editedRows = this.db
        .prepare('SELECT media_id FROM media_items WHERE edited_preview_path IS NOT NULL')
        .all() as Array<{ media_id: string }>;
      for (const r of editedRows) this.editedMediaIds.add(r.media_id);
    } catch {
      this.editedIndexLoaded = false;
    }
  }

  markEditedMedia(mediaId: string, edited: boolean): void {
    this.ensureEditedIndexLoaded();
    if (edited) this.editedMediaIds.add(mediaId);
    else this.editedMediaIds.delete(mediaId);
  }

  pickCachedCoverId(candidateIds: string[]): string | null {
    if (candidateIds.length === 0) return null;
    for (const id of candidateIds) {
      if (this.cachedGridIds.has(id) || this.editedMediaIds.has(id)) return id;
    }
    const paths = candidateIds.map((id) => this.thumbCache.getCachedPath(id, 'grid'));
    const rust = getRustNative();
    if (rust?.filterExistingFilesFast) {
      const exists = rust.filterExistingFilesFast(paths);
      const idx = exists.findIndex(Boolean);
      if (idx >= 0) {
        this.cachedGridIds.add(candidateIds[idx]);
        return candidateIds[idx];
      }
    } else {
      for (let i = 0; i < paths.length; i++) {
        if (fs.existsSync(paths[i])) {
          this.cachedGridIds.add(candidateIds[i]);
          return candidateIds[i];
        }
      }
    }
    return candidateIds[0] ?? null;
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

  getMediaUrl(
    mediaId: string,
    tier: 'grid' | 'preview' | 'original' = 'grid',
    opts?: { unedited?: boolean; version?: number | null }
  ): string {
    const extra = `${opts?.unedited ? '&unedited=1' : ''}${typeof opts?.version === 'number' ? `&v=${opts.version}` : ''}`;
    return `http://127.0.0.1:${this.port}/media/${encodeURIComponent(mediaId)}?tier=${tier}&token=${this.token}${extra}`;
  }

  getAssetUrl(relAssetPath: string): string {
    return `http://127.0.0.1:${this.port}/assets/${relAssetPath}?token=${this.token}`;
  }

  getFaceUrl(faceId: string): string {
    return `http://127.0.0.1:${this.port}/faces/${encodeURIComponent(faceId)}?token=${this.token}`;
  }

  getMapTileTemplate(layer: MapTileLayer): string {
    return `http://127.0.0.1:${this.port}/maptile/${layer}/{z}/{x}/{y}?token=${this.token}`;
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

      if (url.pathname.startsWith('/maptile/')) {
        await this.handleMapTileRequest(url.pathname, res);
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
      const uneditedParam = url.searchParams.get('unedited') === '1';

      if (tierParam === 'grid' || tierParam === 'preview') {
        try {
          this.ensureEditedIndexLoaded();
          if (
            tierParam === 'grid' &&
            !uneditedParam &&
            !this.editedMediaIds.has(mediaId) &&
            this.cachedGridIds.has(mediaId)
          ) {
            const fastPath = this.thumbCache.getCachedPath(mediaId, 'grid');
            if (fs.existsSync(fastPath)) {
              this.streamFile(req, res, fastPath, 'image/jpeg', 'private, max-age=86400');
              return;
            }
            this.cachedGridIds.delete(mediaId);
          }
          if (!uneditedParam) {
            const editRow = this.db
              .prepare('SELECT edited_preview_path FROM media_items WHERE media_id = ?')
              .get(mediaId) as { edited_preview_path: string | null } | undefined;
            if (editRow?.edited_preview_path && fs.existsSync(editRow.edited_preview_path)) {
              this.editedMediaIds.add(mediaId);
              this.streamFile(req, res, editRow.edited_preview_path, 'image/jpeg', 'private, no-cache');
              return;
            }
          }
          const thumbPath = await this.thumbCache.ensureThumbnail(mediaId, tierParam);
          if (tierParam === 'grid') this.cachedGridIds.add(mediaId);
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

        // Offline graceful fallback: serve cached 1600px preview or 384px grid thumb when original drive is disconnected
        if (!row.is_online || !row.last_mount_path) {
          const cachedPreview = this.thumbCache.getCachedPath(mediaId, 'preview');
          if (fs.existsSync(cachedPreview)) {
            this.streamFile(req, res, cachedPreview, 'image/jpeg', 'no-cache');
            return;
          }
          const cachedGrid = this.thumbCache.getCachedPath(mediaId, 'grid');
          if (fs.existsSync(cachedGrid)) {
            this.streamFile(req, res, cachedGrid, 'image/jpeg', 'no-cache');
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

  private writeTileAtomic(filePath: string, buf: Buffer): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, filePath);
  }

  private async fetchStreetTile(z: number, x: number, y: number): Promise<Buffer | null> {
    const urls = [
      `https://basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}@2x.png`,
      `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
    ];
    for (const url of urls) {
      try {
        const resp = await fetch(url, {
          signal: AbortSignal.timeout(4000),
          headers: {
            'User-Agent': 'FOTOSK/1.0 (+https://github.com/fotosk)',
          },
        });
        if (!resp.ok) continue;
        const arr = Buffer.from(await resp.arrayBuffer());
        // Valid PNG starts with 89 50 4E 47
        if (arr.length < 100 || arr[0] !== 0x89 || arr[1] !== 0x50 || arr[2] !== 0x4e || arr[3] !== 0x47) {
          continue;
        }
        return arr;
      } catch {
        // Try fallback provider
      }
    }
    return null;
  }

  private async handleMapTileRequest(pathname: string, res: http.ServerResponse): Promise<void> {
    const m = pathname.match(/^\/maptile\/(satellite|street)\/(\d+)\/(\d+)\/(\d+)$/);
    if (!m) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(TRANSPARENT_TILE_PNG);
      return;
    }

    const layer = m[1] as MapTileLayer;
    const z = Number(m[2]);
    const x = Number(m[3]);
    const y = Number(m[4]);
    const maxCoord = 1 << Math.min(21, z);
    if (z < 0 || z > 20 || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(TRANSPARENT_TILE_PNG);
      return;
    }

    if (layer === 'street') {
      const streetCache = path.join(this.appSupportDir, 'cache', 'maptiles-v5', 'street', String(z), String(x), `${y}.png`);
      if (fs.existsSync(streetCache)) {
        const buf = fs.readFileSync(streetCache);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=2592000',
        });
        res.end(buf);
        return;
      }

      if (process.env.FOTOSK_OFFLINE_ONLY === '1') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.end(TRANSPARENT_TILE_PNG);
        return;
      }

      const key = `street/${z}/${x}/${y}`;
      let pending = this.tileInFlight.get(key);
      if (!pending) {
        pending = (async () => {
          try {
            const buf = await this.fetchStreetTile(z, x, y);
            if (buf) {
              this.writeTileAtomic(streetCache, buf);
            }
            return buf;
          } catch {
            return null;
          } finally {
            this.tileInFlight.delete(key);
          }
        })();
        this.tileInFlight.set(key, pending);
      }

      const fetched = await pending;
      if (!fetched) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.end(TRANSPARENT_TILE_PNG);
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': fetched.length,
        'Cache-Control': 'public, max-age=2592000',
      });
      res.end(fetched);
      return;
    }

    const appleCache = path.join(this.appSupportDir, 'cache', 'maptiles-v5', 'apple_sat', String(z), String(x), `${y}.jpg`);
    if (fs.existsSync(appleCache)) {
      const buf = fs.readFileSync(appleCache);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=2592000',
      });
      res.end(buf);
      return;
    }

    const googleCache = path.join(this.appSupportDir, 'cache', 'maptiles-v5', 'google_sat_2x', String(z), String(x), `${y}.jpg`);
    if (process.env.FOTOSK_OFFLINE_ONLY === '1') {
      if (fs.existsSync(googleCache)) {
        const buf = fs.readFileSync(googleCache);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=604800',
        });
        res.end(buf);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(TRANSPARENT_TILE_PNG);
      return;
    }

    const key = `sat/${z}/${x}/${y}`;
    let pending = this.tileInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          // 1. Primary: Apple MapKit 512x512 HD Retina satellite imagery
          const appleBuf = await this.appleMapKit.fetchSatelliteTile(z, x, y);
          if (appleBuf) {
            this.writeTileAtomic(appleCache, appleBuf);
            return appleBuf;
          }

          // 2. Fallback: Cached Google @2x 512x512 or live Google @2x 512x512 fetch
          if (fs.existsSync(googleCache)) {
            return fs.readFileSync(googleCache);
          }
          const shard = (x + y) % 4;
          const googleUrl = `https://mt${shard}.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}&scale=2`;
          const resp = await fetch(googleUrl, {
            signal: AbortSignal.timeout(4000),
            headers: {
              'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            },
          });
          if (!resp.ok) return null;
          const arr = Buffer.from(await resp.arrayBuffer());
          if (arr.length < 300) return null;
          this.writeTileAtomic(googleCache, arr);
          return arr;
        } catch {
          return null;
        } finally {
          this.tileInFlight.delete(key);
        }
      })();
      this.tileInFlight.set(key, pending);
    }

    const fetched = await pending;
    if (!fetched) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(TRANSPARENT_TILE_PNG);
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': fetched.length,
      'Cache-Control': 'public, max-age=2592000',
    });
    res.end(fetched);
  }
}

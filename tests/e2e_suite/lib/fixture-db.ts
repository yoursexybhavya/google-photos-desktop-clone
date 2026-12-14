import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { upsertMediaEmbedding } from '../../../src/main/ai/vector-search';
import { openDatabases } from '../../../src/main/db/database';
import { rebuildFtsRow } from '../../../src/main/db/fts-sync';
import { computeS2Levels } from '../../../src/main/geo/s2-geometry';
import { markVolumeOffline } from '../../../src/main/indexer/fast-reconnect';

export interface IsolatedEnv {
  readonly rootDir: string;
  readonly appSupportDir: string;
  readonly chromiumUserDataDir: string;
  readonly sampleMediaDir: string;
  readonly updatesDir: string;
  cleanup: () => void;
}

export interface CreateIsolatedEnvOptions {
  prefix?: string;
  baseDir?: string;
  skipAssets?: boolean;
  skipModels?: boolean;
  skipGazetteer?: boolean;
}

export interface SyntheticSeedOptions {
  photos?: number;
  videos?: number;
  screenshots?: number;
  documents?: number;
  favorites?: number;
  archived?: number;
  trashed?: number;
  livePairs?: number;
  stacks?: number;
  geotagged?: number;
  includeAntimeridian?: boolean;
  includeEstimatedCandidates?: boolean;
  monthsSpread?: number;
  includeUndated?: boolean;
  offlineItems?: number;
  albums?: number;
  peopleClusters?: number;
  includeBlockedPerson?: boolean;
  aiAnnotated?: number;
  withRecentlyAddedSpread?: boolean;
  preCacheOnlineThumbs?: boolean;
  includeExifSample?: boolean;
  includeSouthAmericaCluster?: boolean;
  includeClassificationEdgeCases?: boolean;
  sharedTagCount?: number;
  includeGridOnlyOfflineItem?: boolean;
  includePeopleAuditEdges?: boolean;
  includeZeroFavorites?: boolean;
}

export interface SeededLibraryResult {
  appSupportDir: string;
  sampleMediaDir: string;
  mediaIds: string[];
  photoIds: string[];
  videoIds: string[];
  screenshotIds: string[];
  documentIds: string[];
  favoriteIds: string[];
  archivedIds: string[];
  trashedIds: string[];
  liveStillIds: string[];
  stackIds: string[];
  geotaggedIds: string[];
  antimeridianIds: string[];
  offlinePhotoId: string | null;
  offlineVideoId: string | null;
  offlineMediaIds: string[];
  albumIds: string[];
  emptyAlbumId: string | null;
  clusterIds: string[];
  blockedClusterId: string | null;
  faceIds: string[];
  aiMediaIds: string[];
  undatedId: string | null;
  recentlyAddedId: string | null;
  exifPhotoId: string | null;
  southAmericaIds: string[];
  archivedDocId: string | null;
  archivedScreenshotId: string | null;
  archivedFavoriteId: string | null;
  textileNonDocId: string | null;
  docTypeScreenshotId: string | null;
  noisyTagIds: string[];
  noisyTagCount: number;
  sharedTagName: string | null;
  sharedTagMediaIds: string[];
  gridOnlyOfflineId: string | null;
  trashedFacePhotoId: string | null;
  hiddenCompanionFacePhotoId: string | null;
  counts: {
    totalMediaItems: number;
    visibleLibraryItems: number;
    monthsCount: number;
    albums: number;
    peopleClusters: number;
    faces: number;
    aiAnnotations: number;
  };
}

export interface LiveSnapshotOptions {
  prefix?: string;
  baseDir?: string;
  markUnmountedVolumesOffline?: boolean;
}

export interface LiveSnapshotEnv extends IsolatedEnv {
  readonly realAppSupportDir: string;
  readonly mediaCount: number;
  readonly unmountedVolumesMarkedOffline: number;
}

const RUNTIME_MODEL_ENTRIES = [
  'w600k_r50.mlmodelc',
  'mobileclip_s2_vision.mlmodelc',
  'mobileclip_s2_text.mlmodelc',
  'tokenizer.json',
  'manifest.json',
];

function findExistingResourceSource(relPath: string): string | null {
  const candidates = [
    path.join(os.homedir(), 'Library', 'Application Support', 'GooglePhotosClone', relPath),
    path.join('/Applications/FOTOSK.app/Contents/Resources', relPath),
    path.resolve(process.cwd(), 'resources', relPath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function createIsolatedEnv(options: CreateIsolatedEnvOptions = {}): IsolatedEnv {
  const baseDir = options.baseDir ?? os.tmpdir();
  fs.mkdirSync(baseDir, { recursive: true });
  const rootDir = fs.mkdtempSync(path.join(baseDir, options.prefix ?? 'fotosk-e2e-'));
  const appSupportDir = path.join(rootDir, 'appSupport');
  const chromiumUserDataDir = path.join(rootDir, 'chromiumUserData');
  const sampleMediaDir = path.join(rootDir, 'sampleMedia');
  const updatesDir = path.join(appSupportDir, 'updates');

  fs.mkdirSync(appSupportDir, { recursive: true });
  fs.mkdirSync(chromiumUserDataDir, { recursive: true });
  fs.mkdirSync(sampleMediaDir, { recursive: true });
  fs.mkdirSync(updatesDir, { recursive: true });

  for (const sub of ['grid', 'preview', 'faces', 'fullview', 'transcode']) {
    fs.mkdirSync(path.join(appSupportDir, 'cache', sub), { recursive: true });
  }

  if (!options.skipGazetteer) {
    const gazSrc = findExistingResourceSource('gazetteer.sqlite');
    if (gazSrc) {
      fs.symlinkSync(gazSrc, path.join(appSupportDir, 'gazetteer.sqlite'));
    }
  }

  if (!options.skipAssets) {
    const assetsSrc = findExistingResourceSource('assets');
    if (assetsSrc) {
      fs.symlinkSync(assetsSrc, path.join(appSupportDir, 'assets'), 'dir');
    }
  }

  if (!options.skipModels) {
    const modelsDest = path.join(appSupportDir, 'models');
    fs.mkdirSync(modelsDest, { recursive: true });
    for (const entry of RUNTIME_MODEL_ENTRIES) {
      const src = findExistingResourceSource(path.join('models', entry));
      if (src) {
        const stat = fs.lstatSync(src);
        fs.symlinkSync(src, path.join(modelsDest, entry), stat.isDirectory() ? 'dir' : 'file');
      }
    }
  }

  return {
    rootDir,
    appSupportDir,
    chromiumUserDataDir,
    sampleMediaDir,
    updatesDir,
    cleanup() {
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

// --- Pure Node PNG + cached JPEG/MP4 sample generators ---

import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function generatePngBuffer(
  width: number,
  height: number,
  rgb: [number, number, number],
  variantSeed = 0
): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const pxOff = rowOff + 1 + x * 3;
      const band = ((x + y + variantSeed * 17) % 32) < 16 ? 25 : -20;
      const stripe = ((x * 3 + variantSeed * 7) % 23 === 0) ? 40 : 0;
      raw[pxOff] = Math.max(0, Math.min(255, rgb[0] + band + stripe));
      raw[pxOff + 1] = Math.max(0, Math.min(255, rgb[1] + ((y * 2 + variantSeed * 11) % 40) - 20));
      raw[pxOff + 2] = Math.max(0, Math.min(255, rgb[2] - band + ((x + variantSeed * 5) % 30)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const jpegCache = new Map<string, Buffer>();
const mp4Cache = new Map<string, Buffer>();

export function generateJpegBuffer(
  width = 160,
  height = 120,
  rgb: [number, number, number] = [56, 130, 210],
  variantSeed = 0
): Buffer {
  const key = `${width}x${height}:${rgb.join(',')}:${variantSeed}`;
  const cached = jpegCache.get(key);
  if (cached) return cached;

  const pngBuf = generatePngBuffer(width, height, rgb, variantSeed);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-jpg-gen-'));
  const pngPath = path.join(tmpDir, 'in.png');
  const jpgPath = path.join(tmpDir, 'out.jpg');

  try {
    fs.writeFileSync(pngPath, pngBuf);
    if (fs.existsSync('/usr/bin/sips')) {
      execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', pngPath, '--out', jpgPath], {
        stdio: 'ignore',
      });
    } else {
      execFileSync(
        'python3',
        [
          '-c',
          'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], "JPEG")',
          pngPath,
          jpgPath,
        ],
        { stdio: 'ignore' }
      );
    }
    const out = fs.readFileSync(jpgPath);
    jpegCache.set(key, out);
    return out;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function writeSamplePng(
  outPath: string,
  width = 160,
  height = 120,
  rgb: [number, number, number] = [42, 160, 120],
  variantSeed = 0
): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, generatePngBuffer(width, height, rgb, variantSeed));
}

export function writeSampleJpeg(
  outPath: string,
  width = 160,
  height = 120,
  rgb: [number, number, number] = [56, 130, 210],
  variantSeed = 0
): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, generateJpegBuffer(width, height, rgb, variantSeed));
}

function findFfmpeg(): string {
  const candidates = [
    '/Applications/FOTOSK.app/Contents/Resources/bin/ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`ffmpeg binary not found in: ${candidates.join(', ')}`);
  }
  return found;
}

export function generateMp4Buffer(
  durationSec = 1.0,
  width = 320,
  height = 240,
  colorHex = '0x2563eb'
): Buffer {
  const key = `${durationSec}:${width}x${height}:${colorHex}`;
  const cached = mp4Cache.get(key);
  if (cached) return cached;

  const ffmpeg = findFfmpeg();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-mp4-gen-'));
  const mp4Path = path.join(tmpDir, 'sample.mp4');
  try {
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `color=c=${colorHex}:s=${width}x${height}:d=${durationSec}:r=24`,
        '-f',
        'lavfi',
        '-i',
        `anullsrc=r=44100:cl=stereo:d=${durationSec}`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        mp4Path,
      ],
      { stdio: 'ignore' }
    );
    const buf = fs.readFileSync(mp4Path);
    mp4Cache.set(key, buf);
    return buf;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function writeSampleMp4(
  outPath: string,
  durationSec = 1.0,
  width = 320,
  height = 240,
  colorHex = '0x2563eb'
): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, generateMp4Buffer(durationSec, width, height, colorHex));
}

function makeNormalizedEmbedding(seedIndex: number): number[] {
  const vec = new Array<number>(512).fill(0);
  vec[seedIndex % 512] = 1.0;
  vec[(seedIndex * 7 + 13) % 512] = 0.35;
  vec[(seedIndex * 19 + 41) % 512] = 0.2;
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => v / norm);
}

function toFloat32Blob(vec: number[]): Buffer {
  return Buffer.from(new Float32Array(vec).buffer);
}

function writeCachedThumbs(appSupportDir: string, mediaId: string, jpegBuf: Buffer): void {
  const shard = mediaId.slice(0, 2).toLowerCase();
  const gridPath = path.join(appSupportDir, 'cache', 'grid', shard, `${mediaId}.jpg`);
  const previewPath = path.join(appSupportDir, 'cache', 'preview', shard, `${mediaId}.jpg`);
  fs.mkdirSync(path.dirname(gridPath), { recursive: true });
  fs.mkdirSync(path.dirname(previewPath), { recursive: true });
  fs.writeFileSync(gridPath, jpegBuf);
  fs.writeFileSync(previewPath, jpegBuf);
}

function writeCachedGridThumbOnly(appSupportDir: string, mediaId: string, jpegBuf: Buffer): void {
  const shard = mediaId.slice(0, 2).toLowerCase();
  const gridPath = path.join(appSupportDir, 'cache', 'grid', shard, `${mediaId}.jpg`);
  fs.mkdirSync(path.dirname(gridPath), { recursive: true });
  fs.writeFileSync(gridPath, jpegBuf);
}

function writeCachedFaceCrop(appSupportDir: string, faceId: string, jpegBuf: Buffer): void {
  const shard = faceId.slice(0, 2).toLowerCase();
  const facePath = path.join(appSupportDir, 'cache', 'faces', shard, `${faceId}.jpg`);
  fs.mkdirSync(path.dirname(facePath), { recursive: true });
  fs.writeFileSync(facePath, jpegBuf);
}

export interface GeoAnchor {
  lat: number;
  lon: number;
  country: string;
  region: string;
  city: string;
}

export const JODHPUR: GeoAnchor = { lat: 26.2956, lon: 73.0012, country: 'India', region: 'Rajasthan', city: 'Jodhpur' };
export const TOKYO: GeoAnchor = { lat: 35.6762, lon: 139.6503, country: 'Japan', region: 'Tokyo', city: 'Tokyo' };
export const SF: GeoAnchor = { lat: 37.7749, lon: -122.4194, country: 'United States', region: 'California', city: 'San Francisco' };
export const PARIS: GeoAnchor = { lat: 48.8566, lon: 2.3522, country: 'France', region: 'Ile-de-France', city: 'Paris' };
export const SYDNEY: GeoAnchor = { lat: -33.8688, lon: 151.2093, country: 'Australia', region: 'New South Wales', city: 'Sydney' };
export const SOUTH_AMERICA: GeoAnchor = { lat: -23.5505, lon: -46.6333, country: 'Brazil', region: 'São Paulo', city: 'São Paulo' };

export const GEO_ANCHORS: GeoAnchor[] = [JODHPUR, TOKYO, SF, PARIS, SYDNEY, SOUTH_AMERICA];

const DEFAULT_SAMPLE_EXIF_JSON = JSON.stringify({
  lensModel: 'iPhone 16 Pro back triple camera 6.765mm f/1.78',
  iso: 100,
  fNumber: 1.78,
  exposureTime: 0.004,
  focalLength: 24,
  flash: 16,
  colorSpace: 'Display P3',
});

export function seedSyntheticLibrary(
  appSupportDir: string,
  sampleMediaDir: string,
  options: SyntheticSeedOptions = {}
): SeededLibraryResult {
  const includeZeroFavorites = options.includeZeroFavorites ?? false;
  const cfg = {
    photos: options.photos ?? 12,
    videos: options.videos ?? 3,
    screenshots: options.screenshots ?? 3,
    documents: options.documents ?? 3,
    favorites: includeZeroFavorites ? 0 : (options.favorites ?? 3),
    archived: options.archived ?? 2,
    trashed: options.trashed ?? 2,
    livePairs: options.livePairs ?? 2,
    stacks: options.stacks ?? 2,
    geotagged: options.geotagged ?? 6,
    includeAntimeridian: options.includeAntimeridian ?? true,
    includeEstimatedCandidates: options.includeEstimatedCandidates ?? true,
    monthsSpread: options.monthsSpread ?? 156,
    includeUndated: options.includeUndated ?? true,
    offlineItems: options.offlineItems ?? 2,
    albums: options.albums ?? 2,
    peopleClusters: options.peopleClusters ?? 3,
    includeBlockedPerson: options.includeBlockedPerson ?? true,
    aiAnnotated: options.aiAnnotated ?? 4,
    withRecentlyAddedSpread: options.withRecentlyAddedSpread ?? true,
    preCacheOnlineThumbs: options.preCacheOnlineThumbs ?? false,
    includeExifSample: options.includeExifSample ?? true,
    includeSouthAmericaCluster: options.includeSouthAmericaCluster ?? true,
    includeClassificationEdgeCases: options.includeClassificationEdgeCases ?? true,
    sharedTagCount: options.sharedTagCount ?? 0,
    includeGridOnlyOfflineItem: options.includeGridOnlyOfflineItem ?? true,
    includePeopleAuditEdges: options.includePeopleAuditEdges ?? true,
    includeZeroFavorites,
  };

  fs.mkdirSync(sampleMediaDir, { recursive: true });
  const dbs = openDatabases(appSupportDir);
  const { libraryDb, vectorsDb } = dbs;

  const mediaIds: string[] = [];
  const photoIds: string[] = [];
  const videoIds: string[] = [];
  const screenshotIds: string[] = [];
  const documentIds: string[] = [];
  const favoriteIds: string[] = [];
  const archivedIds: string[] = [];
  const trashedIds: string[] = [];
  const liveStillIds: string[] = [];
  const stackIds: string[] = [];
  const geotaggedIds: string[] = [];
  const antimeridianIds: string[] = [];
  const offlineMediaIds: string[] = [];
  let offlinePhotoId: string | null = null;
  let offlineVideoId: string | null = null;
  const albumIds: string[] = [];
  let emptyAlbumId: string | null = null;
  const clusterIds: string[] = [];
  let blockedClusterId: string | null = null;
  const faceIds: string[] = [];
  const aiMediaIds: string[] = [];
  let undatedId: string | null = null;
  let recentlyAddedId: string | null = null;
  let exifPhotoId: string | null = null;
  const southAmericaIds: string[] = [];
  let archivedDocId: string | null = null;
  let archivedScreenshotId: string | null = null;
  let archivedFavoriteId: string | null = null;
  let textileNonDocId: string | null = null;
  let docTypeScreenshotId: string | null = null;
  const noisyTagIds: string[] = [];
  let sharedTagName: string | null = null;
  const sharedTagMediaIds: string[] = [];
  let gridOnlyOfflineId: string | null = null;
  let trashedFacePhotoId: string | null = null;
  let hiddenCompanionFacePhotoId: string | null = null;
  const edgeAiTargets: Array<{
    mediaId: string;
    ocrText: string | null;
    labels: string[];
    caption: string;
    docType: string | null;
    seed: number;
  }> = [];

  try {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const volOnlineId = 'vol-synth-online';
    const rootOnlineId = 'root-synth-online';
    const volOfflineId = 'vol-synth-offline';
    const rootOfflineId = 'root-synth-offline';

    libraryDb
      .prepare(
        `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
         VALUES (?, 'SynthLocal', 'apfs', 0, 0, ?, 10000000000, 1, ?)`
      )
      .run(volOnlineId, sampleMediaDir, now);
    libraryDb
      .prepare(
        `INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label, auto_scan, last_scan_at)
         VALUES (?, ?, '', 'SampleMedia', 1, ?)`
      )
      .run(rootOnlineId, volOnlineId, now);

    if (cfg.offlineItems > 0 || cfg.includeGridOnlyOfflineItem) {
      libraryDb
        .prepare(
          `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
           VALUES (?, 'DetachedUSB', 'ntfs', 1, 1, NULL, 5000000000, 0, ?)`
        )
        .run(volOfflineId, now - 86_400_000);
      libraryDb
        .prepare(
          `INSERT INTO watch_roots (root_id, volume_id, relative_root_path, label, auto_scan, last_scan_at)
           VALUES (?, ?, '', 'OfflineUSB', 1, ?)`
        )
        .run(rootOfflineId, volOfflineId, now - 86_400_000);
    }

    const insertMediaStmt = libraryDb.prepare(
      `INSERT INTO media_items (
        media_id, volume_id, root_id, relative_path, filename, extension, sniffed_mime,
        media_type, size_bytes, fs_mtime_ns, fs_birthtime_ns, partial_hash_xxh3, full_hash_sha256, phash_64,
        width, height, aspect_ratio, exif_orientation, duration_ms,
        capture_ts_utc, tz_offset_sec, date_source, date_confidence,
        gps_lat, gps_lon, gps_alt_m, geo_source, geo_confidence,
        place_country, place_region, place_city, s2_l4, s2_l8, s2_l12, s2_l15,
        camera_make, camera_model, exif_json, live_companion_id, stack_id,
        is_favorite, is_archived, is_trashed, is_screenshot, is_document, is_hidden_companion,
        presence_state, indexed_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, 1, ?,
        ?, ?, ?, ?,
        ?, ?, NULL, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, NULL, NULL,
        ?, ?, ?, ?, ?, ?,
        ?, ?
      )`
    );
    const insertRtreeStmt = libraryDb.prepare(
      'INSERT INTO media_rtree (rowid_ref, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)'
    );

    let seq = 0;
    const insertItem = (params: {
      mediaId: string;
      volumeId?: string;
      rootId?: string;
      relPath: string;
      filename: string;
      ext: string;
      mime: string;
      mediaType: 'photo' | 'video' | 'raw' | 'gif';
      sizeBytes: number;
      partialHash?: string;
      fullHash?: string;
      phash?: bigint;
      width: number;
      height: number;
      durationMs?: number | null;
      captureTsUtc: number | null;
      tzOffsetSec?: number | null;
      dateSource?: string;
      dateConfidence?: number;
      lat?: number | null;
      lon?: number | null;
      geoSource?: string | null;
      geoConfidence?: number | null;
      country?: string | null;
      region?: string | null;
      city?: string | null;
      isFavorite?: boolean;
      isArchived?: boolean;
      isTrashed?: boolean;
      isScreenshot?: boolean;
      isDocument?: boolean;
      isHiddenCompanion?: boolean;
      presenceState?: 'online' | 'drive_offline' | 'missing';
      indexedAt?: number;
      cameraMake?: string | null;
      cameraModel?: string | null;
      exifJson?: string | null;
    }): number => {
      seq += 1;
      const lat = params.lat ?? null;
      const lon = params.lon ?? null;
      const s2 = lat !== null && lon !== null ? computeS2Levels(lat, lon) : null;

      let diskMtimeNs = now * 1_000_000;
      let diskBirthtimeNs = now * 1_000_000;
      if ((params.presenceState ?? 'online') === 'online') {
        const candidateAbs = path.join(sampleMediaDir, params.relPath);
        if (fs.existsSync(candidateAbs)) {
          const st = fs.statSync(candidateAbs, { bigint: true });
          diskMtimeNs = Number(st.mtimeNs);
          diskBirthtimeNs = st.birthtimeNs > 0n ? Number(st.birthtimeNs) : diskMtimeNs;
        }
      }

      const res = insertMediaStmt.run(
        params.mediaId,
        params.volumeId ?? volOnlineId,
        params.rootId ?? rootOnlineId,
        params.relPath,
        params.filename,
        params.ext,
        params.mime,
        params.mediaType,
        params.sizeBytes,
        diskMtimeNs,
        diskBirthtimeNs,
        params.partialHash ?? `xxh3-${params.mediaId}`,
        params.fullHash ?? crypto.createHash('sha256').update(params.mediaId).digest('hex'),
        params.phash ?? BigInt(100000 + seq * 977),
        params.width,
        params.height,
        params.width / params.height,
        params.durationMs ?? null,
        params.captureTsUtc,
        params.tzOffsetSec ?? 0,
        params.dateSource ?? (params.captureTsUtc !== null ? 'exif_dto' : 'undated'),
        params.dateConfidence ?? (params.captureTsUtc !== null ? 1.0 : 0.0),
        lat,
        lon,
        params.geoSource ?? (lat !== null ? 'exif' : null),
        params.geoConfidence ?? (lat !== null ? 1.0 : null),
        params.country ?? null,
        params.region ?? null,
        params.city ?? null,
        s2?.s2L4 ?? null,
        s2?.s2L8 ?? null,
        s2?.s2L12 ?? null,
        s2?.s2L15 ?? null,
        params.cameraMake !== undefined ? params.cameraMake : 'Apple',
        params.cameraModel !== undefined ? params.cameraModel : 'iPhone 16 Pro',
        params.exifJson ?? null,
        params.isFavorite ? 1 : 0,
        params.isArchived ? 1 : 0,
        params.isTrashed ? 1 : 0,
        params.isScreenshot ? 1 : 0,
        params.isDocument ? 1 : 0,
        params.isHiddenCompanion ? 1 : 0,
        params.presenceState ?? 'online',
        params.indexedAt ?? now - seq * 60_000
      );

      const rowId = Number(res.lastInsertRowid);
      if (lat !== null && lon !== null) {
        insertRtreeStmt.run(rowId, lat, lat, lon, lon);
      }
      mediaIds.push(params.mediaId);
      return rowId;
    };

    // 1. Primary photos (some geotagged, some favorites, some archived, some trashed, 1 recentlyAdded with oldest capture date)
    const palette: Array<[number, number, number]> = [
      [48, 120, 210],
      [210, 95, 70],
      [65, 165, 110],
      [175, 95, 200],
      [220, 170, 55],
    ];

    const totalPhotos = Math.max(cfg.photos, cfg.geotagged);
    for (let i = 0; i < totalPhotos; i++) {
      const id = `synth-photo-${String(i + 1).padStart(3, '0')}`;
      const filename = `IMG_${1000 + i}.jpg`;
      const absPath = path.join(sampleMediaDir, 'photos', filename);
      const rgb = palette[i % palette.length];
      writeSampleJpeg(absPath, 160, 120, rgb, i + 1);
      const sizeBytes = fs.statSync(absPath).size;
      const jpgBuf = fs.readFileSync(absPath);
      if (cfg.preCacheOnlineThumbs) writeCachedThumbs(appSupportDir, id, jpgBuf);

      const isFav = i < cfg.favorites;
      const isRecentOverride = cfg.withRecentlyAddedSpread && i === totalPhotos - 1;
      const captureTs = isRecentOverride
        ? Date.UTC(2010, 0, 5, 10, 0, 0)
        : Date.UTC(2026, 5, Math.max(1, 28 - i), 14, 30, 0);
      const indexedAt = isRecentOverride ? now + 10_000_000 : now - i * 120_000;

      let geo: { lat: number; lon: number; country: string; region: string; city: string } | null = null;
      let isAntimeridian = false;
      if (i < cfg.geotagged) {
        if (cfg.includeAntimeridian && i === cfg.geotagged - 2) {
          geo = { lat: 17.7, lon: 179.9, country: 'Fiji', region: 'Northern', city: 'Taveuni East' };
          isAntimeridian = true;
        } else if (cfg.includeAntimeridian && i === cfg.geotagged - 1) {
          geo = { lat: 17.7, lon: -179.9, country: 'Fiji', region: 'Northern', city: 'Taveuni West' };
          isAntimeridian = true;
        } else {
          geo = GEO_ANCHORS[i % GEO_ANCHORS.length];
        }
      }

      const isExifSample = cfg.includeExifSample && i === 0;
      insertItem({
        mediaId: id,
        relPath: `photos/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes,
        width: 160,
        height: 120,
        captureTsUtc: captureTs,
        tzOffsetSec: 19800,
        lat: geo?.lat ?? null,
        lon: geo?.lon ?? null,
        country: geo?.country ?? null,
        region: geo?.region ?? null,
        city: geo?.city ?? null,
        isFavorite: isFav,
        indexedAt,
        exifJson: isExifSample ? DEFAULT_SAMPLE_EXIF_JSON : null,
      });

      photoIds.push(id);
      if (isExifSample) exifPhotoId = id;
      if (isFav) favoriteIds.push(id);
      if (geo) geotaggedIds.push(id);
      if (isAntimeridian) antimeridianIds.push(id);
      if (isRecentOverride) recentlyAddedId = id;
    }

    if (cfg.includeExifSample && !exifPhotoId) {
      const exifFallbackId = 'synth-exif-001';
      const filename = 'EXIF_001.jpg';
      const absPath = path.join(sampleMediaDir, 'photos', filename);
      writeSampleJpeg(absPath, 160, 120, palette[0], 99);
      insertItem({
        mediaId: exifFallbackId,
        relPath: `photos/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 160,
        height: 120,
        captureTsUtc: Date.UTC(2026, 5, 20, 14, 30, 0),
        tzOffsetSec: 19800,
        exifJson: DEFAULT_SAMPLE_EXIF_JSON,
      });
      photoIds.push(exifFallbackId);
      exifPhotoId = exifFallbackId;
    }

    // 2. Estimated-location candidate (non-GPS photo inside dated place folder + close to Jodhpur anchor timestamp)
    if (cfg.includeEstimatedCandidates) {
      const estId = 'synth-est-candidate-001';
      const filename = 'est_jodhpur.jpg';
      const relPath = '2025-02-10 - Jodhpur Gathering/est_jodhpur.jpg';
      const absPath = path.join(sampleMediaDir, relPath);
      writeSampleJpeg(absPath, 160, 120, [190, 120, 60], 91);
      insertItem({
        mediaId: estId,
        relPath,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 160,
        height: 120,
        captureTsUtc: Date.UTC(2025, 1, 10, 12, 0, 0),
        tzOffsetSec: 19800,
      });
      photoIds.push(estId);
    }

    // 2b. South America geo cluster (for R6 3D globe far-side occlusion tests)
    if (cfg.includeSouthAmericaCluster) {
      for (let i = 0; i < 2; i++) {
        const id = `synth-geo-sa-${String(i + 1).padStart(3, '0')}`;
        const filename = `SA_${String(i + 1).padStart(2, '0')}.jpg`;
        const relPath = `places/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [75, 155, 195], 120 + i);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 4, 22 + i, 15, 0, 0),
          tzOffsetSec: -10800,
          lat: SOUTH_AMERICA.lat + i * 0.0005,
          lon: SOUTH_AMERICA.lon + i * 0.0005,
          geoSource: 'exif',
          geoConfidence: 1.0,
          country: SOUTH_AMERICA.country,
          region: SOUTH_AMERICA.region,
          city: SOUTH_AMERICA.city,
        });
        photoIds.push(id);
        geotaggedIds.push(id);
        southAmericaIds.push(id);
      }
    }

    // 3. Videos
    for (let i = 0; i < cfg.videos; i++) {
      const id = `synth-video-${String(i + 1).padStart(3, '0')}`;
      const filename = `VID_${2000 + i}.mp4`;
      const absPath = path.join(sampleMediaDir, 'videos', filename);
      writeSampleMp4(absPath, 1.0, 320, 240, i % 2 === 0 ? '0x2563eb' : '0x16a34a');
      const sizeBytes = fs.statSync(absPath).size;
      insertItem({
        mediaId: id,
        relPath: `videos/${filename}`,
        filename,
        ext: '.mp4',
        mime: 'video/mp4',
        mediaType: 'video',
        sizeBytes,
        width: 320,
        height: 240,
        durationMs: 1000,
        captureTsUtc: Date.UTC(2026, 4, 20 - i, 18, 0, 0),
        dateSource: 'quicktime',
      });
      videoIds.push(id);
    }

    // 4. Screenshots (PNG)
    for (let i = 0; i < cfg.screenshots; i++) {
      const id = `synth-shot-${String(i + 1).padStart(3, '0')}`;
      const filename = `Screenshot_2026_05_${10 + i}.png`;
      const absPath = path.join(sampleMediaDir, 'screenshots', filename);
      writeSamplePng(absPath, 180, 120, [90, 100, 180], 300 + i);
      insertItem({
        mediaId: id,
        relPath: `screenshots/${filename}`,
        filename,
        ext: '.png',
        mime: 'image/png',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 180,
        height: 120,
        captureTsUtc: Date.UTC(2026, 4, 10 + i, 9, 15, 0),
        isScreenshot: true,
        cameraMake: null,
        cameraModel: null,
      });
      screenshotIds.push(id);
    }

    // 5. Documents / Receipts (JPEG)
    for (let i = 0; i < cfg.documents; i++) {
      const id = `synth-doc-${String(i + 1).padStart(3, '0')}`;
      const filename = `Receipt_${3000 + i}.jpg`;
      const absPath = path.join(sampleMediaDir, 'documents', filename);
      writeSampleJpeg(absPath, 140, 180, [230, 230, 215], 400 + i);
      insertItem({
        mediaId: id,
        relPath: `documents/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 140,
        height: 180,
        captureTsUtc: Date.UTC(2026, 3, 15 + i, 11, 0, 0),
        isDocument: true,
      });
      documentIds.push(id);
    }

    // 6. Archived items
    for (let i = 0; i < cfg.archived; i++) {
      const id = `synth-arch-${String(i + 1).padStart(3, '0')}`;
      const filename = `ARCH_${4000 + i}.jpg`;
      const absPath = path.join(sampleMediaDir, 'archive', filename);
      writeSampleJpeg(absPath, 160, 120, [110, 110, 130], 500 + i);
      insertItem({
        mediaId: id,
        relPath: `archive/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 160,
        height: 120,
        captureTsUtc: Date.UTC(2026, 2, 12 + i, 16, 0, 0),
        isArchived: true,
      });
      archivedIds.push(id);
    }

    // 7. Trashed items
    for (let i = 0; i < cfg.trashed; i++) {
      const id = `synth-trash-${String(i + 1).padStart(3, '0')}`;
      const filename = `TRASH_${5000 + i}.jpg`;
      const absPath = path.join(sampleMediaDir, 'trash', filename);
      writeSampleJpeg(absPath, 160, 120, [140, 70, 70], 600 + i);
      insertItem({
        mediaId: id,
        relPath: `trash/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 160,
        height: 120,
        captureTsUtc: Date.UTC(2026, 1, 8 + i, 16, 0, 0),
        isTrashed: true,
      });
      trashedIds.push(id);
    }

    // 8. Live Photo pairs (still + hidden MP4 companion)
    for (let i = 0; i < cfg.livePairs; i++) {
      const stillId = `synth-live-still-${String(i + 1).padStart(3, '0')}`;
      const clipId = `synth-live-clip-${String(i + 1).padStart(3, '0')}`;
      const stillName = `LIVE_${6000 + i}.jpg`;
      const clipName = `LIVE_${6000 + i}.mp4`;
      const stillAbs = path.join(sampleMediaDir, 'live', stillName);
      const clipAbs = path.join(sampleMediaDir, 'live', clipName);
      writeSampleJpeg(stillAbs, 160, 120, [80, 180, 200], 700 + i);
      writeSampleMp4(clipAbs, 1.0, 320, 240, '0x0ea5e9');
      const ts = Date.UTC(2026, 4, 2 + i, 10, 0, 0);

      insertItem({
        mediaId: clipId,
        relPath: `live/${clipName}`,
        filename: clipName,
        ext: '.mp4',
        mime: 'video/mp4',
        mediaType: 'video',
        sizeBytes: fs.statSync(clipAbs).size,
        width: 320,
        height: 240,
        durationMs: 1000,
        captureTsUtc: ts,
        dateSource: 'quicktime',
        isHiddenCompanion: true,
      });
      insertItem({
        mediaId: stillId,
        relPath: `live/${stillName}`,
        filename: stillName,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(stillAbs).size,
        width: 160,
        height: 120,
        captureTsUtc: ts,
      });
      libraryDb
        .prepare('UPDATE media_items SET live_companion_id = ? WHERE media_id = ?')
        .run(clipId, stillId);
      liveStillIds.push(stillId);
    }

    // 9. Stacks (respecting mutual FK order: media_items with NULL stack_id -> media_stacks -> UPDATE stack_id)
    for (let i = 0; i < cfg.stacks; i++) {
      const stackId = `synth-stack-${String(i + 1).padStart(3, '0')}`;
      const topId = `synth-stack-top-${String(i + 1).padStart(3, '0')}`;
      const secId = `synth-stack-sec-${String(i + 1).padStart(3, '0')}`;
      const isExactDup = i % 2 === 1;
      const topName = `STACK_${7000 + i}_A.jpg`;
      const secName = `STACK_${7000 + i}_B.jpg`;
      const topAbs = path.join(sampleMediaDir, 'stacks', topName);
      const secAbs = path.join(sampleMediaDir, 'stacks', secName);
      writeSampleJpeg(topAbs, 160, 120, [130, 175, 80], 800 + i);
      writeSampleJpeg(secAbs, 160, 120, [130, 175, 80], isExactDup ? 800 + i : 850 + i);

      const topBytes = fs.readFileSync(topAbs);
      const secBytes = fs.readFileSync(secAbs);
      const topSha = crypto.createHash('sha256').update(topBytes).digest('hex');
      const secSha = crypto.createHash('sha256').update(secBytes).digest('hex');
      const sharedPhash = BigInt(900000 + i);
      const ts = Date.UTC(2026, 3, 25 - i, 15, 0, 0);

      insertItem({
        mediaId: topId,
        relPath: `stacks/${topName}`,
        filename: topName,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: topBytes.length,
        partialHash: isExactDup ? `dup-${stackId}` : `stack-a-${stackId}`,
        fullHash: topSha,
        phash: sharedPhash,
        width: 160,
        height: 120,
        captureTsUtc: ts,
      });
      insertItem({
        mediaId: secId,
        relPath: `stacks/${secName}`,
        filename: secName,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: secBytes.length,
        partialHash: isExactDup ? `dup-${stackId}` : `stack-b-${stackId}`,
        fullHash: secSha,
        phash: isExactDup ? sharedPhash : sharedPhash + 1n,
        width: 160,
        height: 120,
        captureTsUtc: ts,
        isHiddenCompanion: true,
      });

      libraryDb
        .prepare(
          `INSERT INTO media_stacks (stack_id, stack_type, top_pick_media_id, created_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(stackId, isExactDup ? 'exact_dup' : 'edited_pair', topId, now);

      libraryDb
        .prepare('UPDATE media_items SET stack_id = ? WHERE media_id IN (?, ?)')
        .run(stackId, topId, secId);
      stackIds.push(stackId);
    }

    // 9b. Classification edge cases (archived+flagged, textile non-doc, doc_type='screenshot', noisy tags)
    if (cfg.includeClassificationEdgeCases) {
      {
        const id = 'synth-edge-arch-doc-001';
        const filename = 'ARCH_RECEIPT_001.jpg';
        const relPath = `archive/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 140, 180, [225, 220, 205], 1301);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 140,
          height: 180,
          captureTsUtc: Date.UTC(2026, 2, 10, 10, 0, 0),
          isArchived: true,
          isDocument: true,
        });
        archivedIds.push(id);
        archivedDocId = id;
        edgeAiTargets.push({
          mediaId: id,
          ocrText: 'ARCHIVED RECEIPT $19.99',
          labels: ['receipt', 'document'],
          caption: 'Archived paper receipt',
          docType: 'receipt',
          seed: 101,
        });
      }

      {
        const id = 'synth-edge-arch-shot-001';
        const filename = 'ARCH_SHOT_001.png';
        const relPath = `archive/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSamplePng(absPath, 180, 120, [85, 95, 175], 1302);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.png',
          mime: 'image/png',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 180,
          height: 120,
          captureTsUtc: Date.UTC(2026, 2, 11, 10, 0, 0),
          isArchived: true,
          isScreenshot: true,
          cameraMake: null,
          cameraModel: null,
        });
        archivedIds.push(id);
        archivedScreenshotId = id;
        edgeAiTargets.push({
          mediaId: id,
          ocrText: 'Archived App Screenshot',
          labels: ['screenshot', 'ui'],
          caption: 'Archived application screenshot',
          docType: 'screenshot',
          seed: 102,
        });
      }

      if (!cfg.includeZeroFavorites) {
        const id = 'synth-edge-arch-fav-001';
        const filename = 'ARCH_FAV_001.jpg';
        const relPath = `archive/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [175, 115, 95], 1303);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 2, 12, 10, 0, 0),
          isArchived: true,
          isFavorite: true,
        });
        archivedIds.push(id);
        archivedFavoriteId = id;
      }

      {
        const id = 'synth-edge-textile-001';
        const filename = 'OUTDOOR_TEXTILE_001.jpg';
        const relPath = `photos/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [195, 130, 80], 1304);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 5, 1, 13, 0, 0),
          isDocument: false,
          isScreenshot: false,
        });
        photoIds.push(id);
        textileNonDocId = id;
        edgeAiTargets.push({
          mediaId: id,
          ocrText: null,
          labels: ['textile', 'people', 'outdoor'],
          caption: 'People wearing colorful textile outdoors',
          docType: null,
          seed: 103,
        });
      }

      {
        const id = 'synth-edge-doctypeshot-001';
        const filename = 'capture_ui_001.png';
        const relPath = `edge/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSamplePng(absPath, 180, 120, [75, 115, 165], 1305);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.png',
          mime: 'image/png',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 180,
          height: 120,
          captureTsUtc: Date.UTC(2026, 5, 2, 13, 0, 0),
          isScreenshot: false,
          isDocument: false,
          cameraMake: null,
          cameraModel: null,
        });
        docTypeScreenshotId = id;
        edgeAiTargets.push({
          mediaId: id,
          ocrText: 'Window Panel Controls',
          labels: ['screenshot', 'ui'],
          caption: 'UI panel capture',
          docType: 'screenshot',
          seed: 104,
        });
      }

      for (let i = 0; i < 3; i++) {
        const id = `synth-edge-noisy-${String(i + 1).padStart(3, '0')}`;
        const filename = `NOISY_TAG_${String(i + 1).padStart(3, '0')}.jpg`;
        const relPath = `edge/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [130, 110, 95], 1310 + i);
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 5, 3 + i, 13, 0, 0),
          isDocument: false,
          isScreenshot: false,
        });
        photoIds.push(id);
        noisyTagIds.push(id);
        edgeAiTargets.push({
          mediaId: id,
          ocrText: null,
          labels: ['material', 'wood processed', 'structure'],
          caption: 'Architectural wood detail',
          docType: null,
          seed: 105 + i,
        });
      }
    }

    // 9c. Optional >40 shared-tag items (for Suggested Smart Album >40 cap verification)
    if (cfg.sharedTagCount > 0) {
      sharedTagName = 'heritage';
      for (let i = 0; i < cfg.sharedTagCount; i++) {
        const id = `synth-edge-shared-${String(i + 1).padStart(3, '0')}`;
        const filename = `SHARED_TAG_${String(i + 1).padStart(3, '0')}.jpg`;
        const relPath = `edge/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 120, 90, palette[i % palette.length], 1700 + (i % 5));
        insertItem({
          mediaId: id,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 120,
          height: 90,
          captureTsUtc: Date.UTC(2026, 4, 1 + (i % 28), 9, 0, 0),
        });
        photoIds.push(id);
        sharedTagMediaIds.push(id);
        edgeAiTargets.push({
          mediaId: id,
          ocrText: null,
          labels: [sharedTagName],
          caption: 'Heritage site photograph',
          docType: null,
          seed: 200 + (i % 10),
        });
      }
    }

    // 10. Months spread (>=150 months for DateScrubber testing)
    const existingMonths = new Set<string>();
    const existingMonthRows = libraryDb
      .prepare(
        `SELECT DISTINCT strftime('%Y-%m', (capture_ts_utc + COALESCE(tz_offset_sec, 0) * 1000) / 1000.0, 'unixepoch') AS ym
         FROM media_items WHERE capture_ts_utc IS NOT NULL AND is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0`
      )
      .all() as Array<{ ym: string }>;
    for (const r of existingMonthRows) {
      if (r.ym) existingMonths.add(r.ym);
    }

    if (cfg.monthsSpread > existingMonths.size) {
      let cursorYear = 2026;
      let cursorMonth = 5; // June (0-indexed)
      let added = 0;
      const needed = cfg.monthsSpread - existingMonths.size;
      let safety = 0;
      while (added < needed && safety < 500) {
        safety += 1;
        const ym = `${cursorYear}-${String(cursorMonth + 1).padStart(2, '0')}`;
        if (!existingMonths.has(ym)) {
          existingMonths.add(ym);
          added += 1;
          const id = `synth-month-${ym}`;
          const filename = `MONTH_${ym}.jpg`;
          const absPath = path.join(sampleMediaDir, 'months', filename);
          writeSampleJpeg(absPath, 120, 90, palette[added % palette.length], 1000 + (added % 8));
          insertItem({
            mediaId: id,
            relPath: `months/${filename}`,
            filename,
            ext: '.jpg',
            mime: 'image/jpeg',
            mediaType: 'photo',
            sizeBytes: fs.statSync(absPath).size,
            width: 120,
            height: 90,
            captureTsUtc: Date.UTC(cursorYear, cursorMonth, 15, 12, 0, 0),
          });
          photoIds.push(id);
        }
        cursorMonth -= 1;
        if (cursorMonth < 0) {
          cursorMonth = 11;
          cursorYear -= 1;
        }
      }
    }

    // 11. Undated item
    if (cfg.includeUndated) {
      const id = 'synth-undated-001';
      const filename = 'UNDATED_001.jpg';
      const absPath = path.join(sampleMediaDir, 'undated', filename);
      writeSampleJpeg(absPath, 160, 120, [120, 120, 120], 950);
      insertItem({
        mediaId: id,
        relPath: `undated/${filename}`,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: fs.statSync(absPath).size,
        width: 160,
        height: 120,
        captureTsUtc: null,
        dateSource: 'undated',
        dateConfidence: 0,
      });
      undatedId = id;
      photoIds.push(id);
    }

    // 12. Offline items (at least 1 photo + 1 video with pre-cached grid & preview JPEGs)
    for (let i = 0; i < cfg.offlineItems; i++) {
      const isVideo = i === 1 || (cfg.offlineItems > 1 && i % 2 === 1);
      const id = isVideo
        ? `synth-offline-video-${String(i + 1).padStart(2, '0')}`
        : `synth-offline-photo-${String(i + 1).padStart(2, '0')}`;
      const filename = isVideo ? `OFFLINE_VID_${i}.mp4` : `OFFLINE_IMG_${i}.jpg`;
      const jpgThumb = generateJpegBuffer(160, 120, isVideo ? [70, 90, 160] : [180, 110, 80], 1100 + i);
      writeCachedThumbs(appSupportDir, id, jpgThumb);

      insertItem({
        mediaId: id,
        volumeId: volOfflineId,
        rootId: rootOfflineId,
        relPath: filename,
        filename,
        ext: isVideo ? '.mp4' : '.jpg',
        mime: isVideo ? 'video/mp4' : 'image/jpeg',
        mediaType: isVideo ? 'video' : 'photo',
        sizeBytes: 128_000 + i * 1024,
        width: isVideo ? 320 : 160,
        height: isVideo ? 240 : 120,
        durationMs: isVideo ? 2400 : null,
        captureTsUtc: Date.UTC(2026, 4, 18 - i, 11, 0, 0),
        dateSource: isVideo ? 'quicktime' : 'exif_dto',
        presenceState: 'drive_offline',
      });

      offlineMediaIds.push(id);
      if (isVideo && !offlineVideoId) offlineVideoId = id;
      if (!isVideo && !offlinePhotoId) offlinePhotoId = id;
    }

    if (cfg.includeGridOnlyOfflineItem) {
      const id = 'synth-offline-gridonly-01';
      const filename = 'OFFLINE_GRIDONLY_01.jpg';
      const jpgThumb = generateJpegBuffer(160, 120, [145, 95, 175], 1250);
      writeCachedGridThumbOnly(appSupportDir, id, jpgThumb);

      insertItem({
        mediaId: id,
        volumeId: volOfflineId,
        rootId: rootOfflineId,
        relPath: filename,
        filename,
        ext: '.jpg',
        mime: 'image/jpeg',
        mediaType: 'photo',
        sizeBytes: 140_000,
        width: 160,
        height: 120,
        captureTsUtc: Date.UTC(2026, 4, 19, 11, 0, 0),
        dateSource: 'exif_dto',
        presenceState: 'drive_offline',
      });

      offlineMediaIds.push(id);
      gridOnlyOfflineId = id;
    }

    // 13. Albums (populated + empty)
    for (let i = 0; i < cfg.albums; i++) {
      const albumId = `synth-album-${String(i + 1).padStart(2, '0')}`;
      const isEmpty = i === cfg.albums - 1 && cfg.albums >= 2;
      const coverId = !isEmpty && photoIds.length > 0 ? photoIds[0] : null;
      libraryDb
        .prepare(
          `INSERT INTO albums (album_id, title, description, cover_media_id, sort_mode, is_smart, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'date_asc', 0, ?, ?)`
        )
        .run(
          albumId,
          isEmpty ? 'Empty Collection' : `Favorites & Trips ${i + 1}`,
          isEmpty ? 'Empty album for edge-case verification' : 'Seeded synthetic album',
          coverId,
          now - i * 1000,
          now - i * 1000
        );
      if (!isEmpty) {
        const itemsToLink = photoIds.slice(0, Math.min(4, photoIds.length));
        itemsToLink.forEach((mId, idx) => {
          libraryDb
            .prepare(
              `INSERT INTO album_items (album_id, media_id, sort_order, added_at)
               VALUES (?, ?, ?, ?)`
            )
            .run(albumId, mId, idx, now);
        });
      } else {
        emptyAlbumId = albumId;
      }
      albumIds.push(albumId);
    }

    // 14. People & Faces + cached face crops
    const clusterDefs: Array<{
      id: string;
      name: string | null;
      entityType: 'human' | 'pet';
      hideMode: 'none' | 'show_less' | 'blocked';
    }> = [];
    if (cfg.peopleClusters >= 1) {
      clusterDefs.push({ id: 'synth-cluster-alice', name: 'Alice', entityType: 'human', hideMode: 'none' });
    }
    if (cfg.peopleClusters >= 2) {
      clusterDefs.push({ id: 'synth-cluster-unnamed', name: null, entityType: 'human', hideMode: 'none' });
    }
    if (cfg.peopleClusters >= 3) {
      clusterDefs.push({ id: 'synth-cluster-buddy', name: 'Buddy', entityType: 'pet', hideMode: 'none' });
    }
    for (let i = 3; i < cfg.peopleClusters; i++) {
      clusterDefs.push({
        id: `synth-cluster-${i + 1}`,
        name: `Person ${i + 1}`,
        entityType: 'human',
        hideMode: 'none',
      });
    }
    if (cfg.includeBlockedPerson) {
      clusterDefs.push({
        id: 'synth-cluster-blocked',
        name: 'Hidden Contact',
        entityType: 'human',
        hideMode: 'blocked',
      });
    }

    clusterDefs.forEach((cDef, cIdx) => {
      const centroid = makeNormalizedEmbedding(cIdx + 1);
      const faceId = `synth-face-${String(cIdx + 1).padStart(3, '0')}`;
      const mediaTarget = photoIds[cIdx % Math.max(1, photoIds.length)] ?? mediaIds[0];
      const faceJpg = generateJpegBuffer(96, 96, palette[cIdx % palette.length], 1500 + cIdx);
      writeCachedFaceCrop(appSupportDir, faceId, faceJpg);

      libraryDb
        .prepare(
          `INSERT INTO person_clusters (cluster_id, name, cover_face_id, entity_type, hide_mode, centroid_blob, face_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(cDef.id, cDef.name, faceId, cDef.entityType, cDef.hideMode, toFloat32Blob(centroid), now);

      if (mediaTarget) {
        libraryDb
          .prepare(
            `INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, is_manual_override, created_at)
             VALUES (?, ?, ?, ?, 0.95, ?, 0, ?)`
          )
          .run(
            faceId,
            mediaTarget,
            cDef.id,
            JSON.stringify({ x: 0.25, y: 0.2, w: 0.3, h: 0.4 }),
            toFloat32Blob(centroid),
            now
          );
      }

      clusterIds.push(cDef.id);
      if (cDef.hideMode === 'blocked') blockedClusterId = cDef.id;
      faceIds.push(faceId);
    });

    // 14b. People audit edges (faces on a trashed item and a hidden-companion item)
    const targetClusterId = clusterIds.find((id) => id !== blockedClusterId) ?? null;
    if (cfg.includePeopleAuditEdges && targetClusterId) {
      const targetCentroid = makeNormalizedEmbedding(1);
      const insertEdgeFaceStmt = libraryDb.prepare(
        `INSERT INTO faces (face_id, media_id, cluster_id, bbox_norm_json, quality_score, embedding_blob, is_manual_override, created_at)
         VALUES (?, ?, ?, ?, 0.85, ?, 0, ?)`
      );

      {
        const mId = 'synth-edge-trashed-face-001';
        const filename = 'TRASHED_FACE_001.jpg';
        const relPath = `trash/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [150, 80, 80], 1401);
        insertItem({
          mediaId: mId,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 1, 15, 12, 0, 0),
          isTrashed: true,
        });
        trashedIds.push(mId);
        trashedFacePhotoId = mId;

        const faceId = 'synth-face-edge-trashed';
        const faceJpg = generateJpegBuffer(96, 96, palette[0], 1601);
        writeCachedFaceCrop(appSupportDir, faceId, faceJpg);
        insertEdgeFaceStmt.run(
          faceId,
          mId,
          targetClusterId,
          JSON.stringify({ x: 0.25, y: 0.2, w: 0.3, h: 0.4 }),
          toFloat32Blob(targetCentroid),
          now
        );
        faceIds.push(faceId);
      }

      {
        const mId = 'synth-edge-hidden-face-001';
        const filename = 'HIDDEN_FACE_001.jpg';
        const relPath = `live/${filename}`;
        const absPath = path.join(sampleMediaDir, relPath);
        writeSampleJpeg(absPath, 160, 120, [95, 135, 175], 1402);
        insertItem({
          mediaId: mId,
          relPath,
          filename,
          ext: '.jpg',
          mime: 'image/jpeg',
          mediaType: 'photo',
          sizeBytes: fs.statSync(absPath).size,
          width: 160,
          height: 120,
          captureTsUtc: Date.UTC(2026, 1, 16, 12, 0, 0),
          isHiddenCompanion: true,
        });
        hiddenCompanionFacePhotoId = mId;

        const faceId = 'synth-face-edge-hidden';
        const faceJpg = generateJpegBuffer(96, 96, palette[1], 1602);
        writeCachedFaceCrop(appSupportDir, faceId, faceJpg);
        insertEdgeFaceStmt.run(
          faceId,
          mId,
          targetClusterId,
          JSON.stringify({ x: 0.25, y: 0.2, w: 0.3, h: 0.4 }),
          toFloat32Blob(targetCentroid),
          now
        );
        faceIds.push(faceId);
      }
    }

    // 15. AI Annotations + vec_media embeddings (includes receipt, screenshot, shared labels >= 2 for Explore Smart Albums)
    const aiTargets: Array<{
      mediaId: string;
      ocrText: string | null;
      labels: string[];
      caption: string;
      docType: string | null;
      seed: number;
    }> = [];

    if (documentIds[0]) {
      aiTargets.push({
        mediaId: documentIds[0],
        ocrText: 'TOTAL DUE $42.50 COFFEE ROASTERS RECEIPT',
        labels: ['receipt', 'document', 'invoice'],
        caption: 'Coffee shop paper receipt showing total amount',
        docType: 'receipt',
        seed: 10,
      });
    }
    if (screenshotIds[0]) {
      aiTargets.push({
        mediaId: screenshotIds[0],
        ocrText: 'FOTOSK Settings Screenshot Terminal Log',
        labels: ['screenshot', 'interface', 'text'],
        caption: 'Desktop application screenshot',
        docType: 'screenshot',
        seed: 11,
      });
    }
    const remainingAiCount = Math.max(0, cfg.aiAnnotated - aiTargets.length);
    for (let i = 0; i < remainingAiCount; i++) {
      const mId = photoIds[i];
      if (!mId || aiTargets.some((t) => t.mediaId === mId) || edgeAiTargets.some((t) => t.mediaId === mId)) {
        continue;
      }
      aiTargets.push({
        mediaId: mId,
        ocrText: i === 0 ? 'Jodhpur Blue City Heritage Sign' : 'Sunset Promenade Walk',
        labels: ['travel', 'architecture', 'sunset'],
        caption: i === 0 ? 'Jodhpur sandstone architecture at sunset' : 'Golden hour city travel view',
        docType: null,
        seed: 20 + i,
      });
    }

    const rowIdLookupStmt = libraryDb.prepare('SELECT rowid FROM media_items WHERE media_id = ?');
    for (const target of [...aiTargets, ...edgeAiTargets]) {
      libraryDb
        .prepare(
          `INSERT INTO ai_annotations (media_id, provider_tier, ocr_text, labels_json, caption, doc_type, quality_score, updated_at)
           VALUES (?, 'tier_a_vision', ?, ?, ?, ?, 0.9, ?)`
        )
        .run(
          target.mediaId,
          target.ocrText,
          JSON.stringify(target.labels),
          target.caption,
          target.docType,
          now
        );

      const row = rowIdLookupStmt.get(target.mediaId) as { rowid: number } | undefined;
      if (row) {
        upsertMediaEmbedding(vectorsDb, row.rowid, makeNormalizedEmbedding(target.seed));
      }
      aiMediaIds.push(target.mediaId);
    }

    // 16. Rebuild FTS5 for ALL seeded media items so fts_media.rowid === media_items.rowid
    for (const mId of mediaIds) {
      rebuildFtsRow(libraryDb, mId);
    }

    const visibleCount = (
      libraryDb
        .prepare(
          'SELECT COUNT(*) AS c FROM media_items WHERE is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0'
        )
        .get() as { c: number }
    ).c;

    const monthsCount = (
      libraryDb
        .prepare(
          `SELECT COUNT(DISTINCT strftime('%Y-%m', (capture_ts_utc + COALESCE(tz_offset_sec, 0) * 1000) / 1000.0, 'unixepoch')) AS c
           FROM media_items WHERE capture_ts_utc IS NOT NULL AND is_trashed = 0 AND is_archived = 0 AND is_hidden_companion = 0`
        )
        .get() as { c: number }
    ).c;

    return {
      appSupportDir,
      sampleMediaDir,
      mediaIds,
      photoIds,
      videoIds,
      screenshotIds,
      documentIds,
      favoriteIds,
      archivedIds,
      trashedIds,
      liveStillIds,
      stackIds,
      geotaggedIds,
      antimeridianIds,
      offlinePhotoId,
      offlineVideoId,
      offlineMediaIds,
      albumIds,
      emptyAlbumId,
      clusterIds,
      blockedClusterId,
      faceIds,
      aiMediaIds,
      undatedId,
      recentlyAddedId,
      exifPhotoId,
      southAmericaIds,
      archivedDocId,
      archivedScreenshotId,
      archivedFavoriteId,
      textileNonDocId,
      docTypeScreenshotId,
      noisyTagIds,
      noisyTagCount: noisyTagIds.length,
      sharedTagName,
      sharedTagMediaIds,
      gridOnlyOfflineId,
      trashedFacePhotoId,
      hiddenCompanionFacePhotoId,
      counts: {
        totalMediaItems: mediaIds.length,
        visibleLibraryItems: visibleCount,
        monthsCount,
        albums: albumIds.length,
        peopleClusters: clusterIds.length,
        faces: faceIds.length,
        aiAnnotations: aiMediaIds.length,
      },
    };
  } finally {
    dbs.close();
  }
}

export async function createLiveSnapshotEnv(
  options: LiveSnapshotOptions = {}
): Promise<LiveSnapshotEnv> {
  const realAppSupportDir = path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'GooglePhotosClone'
  );
  const realLibPath = path.join(realAppSupportDir, 'library.sqlite');
  const realVecPath = path.join(realAppSupportDir, 'vectors.sqlite');
  const realCacheDir = path.join(realAppSupportDir, 'cache');

  if (!fs.existsSync(realLibPath)) {
    throw new Error(`Real indexed library.sqlite not found at ${realLibPath}`);
  }

  const env = createIsolatedEnv({
    prefix: options.prefix ?? 'fotosk-live-snap-',
    baseDir: options.baseDir,
  });

  try {
    const destLibPath = path.join(env.appSupportDir, 'library.sqlite');
    const srcLib = new Database(realLibPath, { readonly: true });
    try {
      await srcLib.backup(destLibPath);
    } finally {
      srcLib.close();
    }

    if (fs.existsSync(realVecPath)) {
      const destVecPath = path.join(env.appSupportDir, 'vectors.sqlite');
      const srcVec = new Database(realVecPath, { readonly: true });
      try {
        await srcVec.backup(destVecPath);
      } finally {
        srcVec.close();
      }
    }

    if (fs.existsSync(realCacheDir)) {
      fs.cpSync(realCacheDir, path.join(env.appSupportDir, 'cache'), { recursive: true });
    }

    const snapDb = new Database(destLibPath);
    let mediaCount = 0;
    let unmountedVolumesMarkedOffline = 0;
    try {
      mediaCount = (snapDb.prepare('SELECT COUNT(*) AS c FROM media_items').get() as { c: number }).c;
      if (options.markUnmountedVolumesOffline) {
        const volumes = snapDb
          .prepare('SELECT volume_id, last_mount_path FROM volumes WHERE is_online = 1')
          .all() as Array<{ volume_id: string; last_mount_path: string | null }>;
        for (const vol of volumes) {
          if (vol.last_mount_path && !fs.existsSync(vol.last_mount_path)) {
            markVolumeOffline(snapDb, vol.volume_id);
            unmountedVolumesMarkedOffline += 1;
          }
        }
      }
    } finally {
      snapDb.close();
    }

    return {
      ...env,
      realAppSupportDir,
      mediaCount,
      unmountedVolumesMarkedOffline,
    };
  } catch (err) {
    env.cleanup();
    throw err;
  }
}

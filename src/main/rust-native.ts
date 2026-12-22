import fs from 'node:fs';
import path from 'node:path';

export interface RustWalkedEntry {
  fullPath: string;
  relPath: string;
  filename: string;
  ext: string;
  mediaType: string;
  sizeBytes: number;
  mtimeNs: number;
  birthtimeNs: number;
}

export interface RustPartialHashEntry {
  path: string;
  partialHashXxh3: string;
}

export interface RustVectorScore {
  index: number;
  score: number;
}

export interface RustPhashItem {
  id: string;
  hashStr: string;
}

export interface RustPhashPair {
  aIdx: number;
  bIdx: number;
  distance: number;
}

export interface RustCopyVerifyResult {
  bytes: number;
  sha256: string;
}

export interface RustFaceInput {
  faceId: string;
  mediaId: string;
  clusterId?: string;
  qualityScore: number;
  bboxCx?: number;
  bboxCy?: number;
  isManualOverride: boolean;
  isPreserved: boolean;
  isNamed: boolean;
  embedding: Float32Array;
}

export interface RustFacePair {
  a: string;
  b: string;
}

export interface RustFaceClusterGroup {
  faceIds: string[];
  namedClusterId?: string | null;
}

export interface RustS2Levels {
  s2L4: string;
  s2L8: string;
  s2L12: string;
  s2L15: string;
}

export interface RustFusedRankEntry {
  rowid: number;
  rrf: number;
  hasFts: boolean;
  hasSemantic: boolean;
}

export interface FotoskNativeAddon {
  computeS2LevelsFast?(lat: number, lon: number): RustS2Levels;
  fuseHybridRanksFast?(ftsRowids: number[], semRowids: number[], limit: number): RustFusedRankEntry[];
  scanCachedThumbIdsFast?(rootDir: string): string[];
  filterExistingFilesFast?(paths: string[]): boolean[];
  xxh3TextHex(text: string): string;
  walkWatchRootFast(rootPath: string, volumeMountPath: string): RustWalkedEntry[];
  hashFilesPartialFast(paths: string[]): RustPartialHashEntry[];
  sniffMimeFast(path: string, extLower: string): string;
  searchTopKVectorsFast(query: Float32Array, packedMatrix: Buffer, topK: number): RustVectorScore[];
  findPhashPairsFast(items: RustPhashItem[], maxDist: number): RustPhashPair[];
  copyAndVerifySha256Fast(srcPath: string, dstPath: string): RustCopyVerifyResult;
  clusterLargeFacesFast(
    faces: RustFaceInput[],
    mustNotPairs: RustFacePair[],
    mustLinkPairs: RustFacePair[],
    threshold: number
  ): RustFaceClusterGroup[];
}

let cachedAddon: FotoskNativeAddon | null | undefined;

export function getRustNative(): FotoskNativeAddon | null {
  if (cachedAddon !== undefined) return cachedAddon;

  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.resolve(__dirname, '../../native/rust/fotosk_native.node'),
    path.resolve(__dirname, '../../../native/rust/fotosk_native.node'),
    path.resolve(process.cwd(), 'native/rust/fotosk_native.node'),
    ...(resBase ? [path.resolve(resBase, 'bin/fotosk_native.node')] : []),
  ];

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(candidate) as FotoskNativeAddon;
      if (mod && typeof mod.xxh3TextHex === 'function' && mod.xxh3TextHex('gphotos') === '05c0c141674ecf5e381268d1fb9099a7') {
        cachedAddon = mod;
        return cachedAddon;
      }
    } catch {
      // Try next candidate
    }
  }

  cachedAddon = null;
  return null;
}

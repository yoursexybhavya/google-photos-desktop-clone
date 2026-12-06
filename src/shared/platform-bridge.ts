export type VolumeEventType = 'mounted' | 'unmounted';

export interface VolumeEvent {
  type: VolumeEventType;
  volumeId: string;
  displayName: string;
  fsType: string;
  isExternal: boolean;
  isReadOnly: boolean;
  mountPath: string;
  totalBytes: number | null;
}

export interface ScanEntry {
  relativePath: string;
  filename: string;
  extension: string;
  sizeBytes: number;
  fsMtimeNs: number;
  fsBirthtimeNs: number | null;
  partialHashXxh3: string;
}

export type MediaType = 'photo' | 'video' | 'raw' | 'gif';

export interface MediaMetadata {
  mediaType: MediaType;
  sniffedMime: string;
  width: number;
  height: number;
  exifOrientation: number;
  durationMs: number | null;
  captureTsUtc: number | null;
  tzOffsetSec: number | null;
  dateSource: string;
  dateConfidence: number;
  gpsLat: number | null;
  gpsLon: number | null;
  gpsAltM: number | null;
  geoSource: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  exifJson: string | null;
  contentIdentifier: string | null;
}

export interface ThumbRequest {
  sourcePath: string;
  outputPath: string;
  maxEdgePx: number;
  quality: number;
  mediaType: MediaType;
  orientation: number;
}

export interface ThumbResult {
  outputPath: string;
  width: number;
  height: number;
  bytesWritten: number;
}

export interface VisionFaceResult {
  bboxNorm: { x: number; y: number; w: number; h: number };
  qualityScore: number;
  avatarPath: string;
  embedding: number[];
}

export interface VisionOcrResult {
  ocrText: string;
}

export interface VisionClassifyResult {
  labels: Array<{ label: string; confidence: number }>;
  isDocument: boolean;
  docType: string | null;
}

export interface EmbedResult {
  embedding: number[];
}

export interface TextEmbedRequest {
  text: string;
}

export interface TextEmbedResult {
  embedding: number[];
}

export type RpcErrorCode = 'not_implemented' | 'invalid_params' | 'method_not_found' | 'internal_error';

export interface RpcError {
  code: RpcErrorCode;
  message: string;
}

export interface RpcRequest<TParams = unknown> {
  id: string;
  method: string;
  params?: TParams;
}

export interface RpcResponse<TResult = unknown> {
  id: string;
  result?: TResult;
  error?: RpcError;
}

export interface PingResult {
  pong: boolean;
  xxh3Selfcheck: string;
}

export interface HelperVersionResult {
  name: string;
  version: string;
  swift?: string;
  platform: string;
  phase: number;
}

export interface PlatformBridge {
  ping(): Promise<PingResult>;
  version(): Promise<HelperVersionResult>;
  thumb(req: ThumbRequest): Promise<ThumbResult>;
  classify(sourcePath: string): Promise<VisionClassifyResult>;
  textEmbed(req: TextEmbedRequest): Promise<TextEmbedResult>;
  dispose(): Promise<void>;
}

export interface AppStatusSnapshot {
  platform: string;
  appSupportDir: string;
  libraryJournalMode: string;
  vectorsJournalMode: string;
  mediaCount: number;
  helperStatus: PingResult | { error: string };
}

export type NavSection = 'photos' | 'explore' | 'places' | 'people' | 'albums' | 'utilities' | 'drives';

export interface DesktopApi {
  pingHelper(): Promise<PingResult>;
  getAppStatus(): Promise<AppStatusSnapshot>;
}

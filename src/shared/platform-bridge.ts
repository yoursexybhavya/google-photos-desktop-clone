export type VolumeEventType = 'mounted' | 'unmounted';

export interface VolumeEvent {
  type: VolumeEventType;
  volumeId: string;
  displayName: string;
  fsType?: string;
  isExternal?: boolean;
  isReadOnly?: boolean;
  mountPath: string;
  totalBytes?: number | null;
}

export interface ResolveVolumeResult {
  volumeId: string;
  displayName: string;
  fsType: string;
  isExternal: boolean;
  isReadOnly: boolean;
  mountPath: string;
  totalBytes: number | null;
  volumeURLPath: string;
  relativeRootPath: string;
}

export interface HashFileResult {
  path: string;
  partialHashXxh3: string;
}

export interface RawDateFields {
  dateTimeOriginal?: string;
  offsetTimeOriginal?: string;
  dateTimeDigitized?: string;
  offsetTimeDigitized?: string;
  modifyDate?: string;
  quicktimeCreationDate?: string;
}

export type MediaType = 'photo' | 'video' | 'raw' | 'gif';

export interface ExtractedFileMetadata {
  path: string;
  partialHashXxh3: string;
  sniffedMime: string;
  mediaType: MediaType;
  width: number;
  height: number;
  exifOrientation: number;
  durationMs: number | null;
  rawDates: RawDateFields;
  gpsLat: number | null;
  gpsLon: number | null;
  gpsAltM: number | null;
  geoSource: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  exifJson: string | null;
  contentIdentifier: string | null;
}

export interface ScanSummary {
  rootId: string;
  volumeId: string;
  totalScanned: number;
  statMatched: number;
  movedMatched: number;
  newlyIndexed: number;
  markedMissing: number;
  elapsedMs: number;
}

export interface VolumeRecord {
  volumeId: string;
  displayName: string;
  fsType: string;
  isExternal: boolean;
  isReadOnly: boolean;
  lastMountPath: string | null;
  totalBytes: number | null;
  isOnline: boolean;
  lastSeenAt: number;
}

export interface WatchRootRecord {
  rootId: string;
  volumeId: string;
  relativeRootPath: string;
  label: string;
  autoScan: boolean;
  lastScanAt: number | null;
  mediaCount: number;
  offlineCount: number;
}

export interface DrivesSnapshot {
  volumes: VolumeRecord[];
  watchRoots: WatchRootRecord[];
}

export interface ThumbRequest {
  sourcePath: string;
  outputPath: string;
  maxEdgePx: number;
  quality: number;
  mediaType: MediaType;
  orientation: number;
  sniffedMime?: string;
}

export interface ThumbResult {
  outputPath: string;
  width: number;
  height: number;
  bytesWritten: number;
  phash64?: string;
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

export interface RpcResponse<TResult = unknown> {
  id?: string;
  event?: string;
  data?: unknown;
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
  resolveVolume(targetPath: string): Promise<ResolveVolumeResult>;
  listVolumes(): Promise<ResolveVolumeResult[]>;
  watchVolumes(onEvent: (event: VolumeEvent) => void): Promise<void>;
  hashFiles(paths: string[]): Promise<HashFileResult[]>;
  extractMetadataBatch(paths: string[]): Promise<ExtractedFileMetadata[]>;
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

export interface TimelineBucket {
  bucketKey: string; // 'YYYY-MM' or 'undated'
  label: string;
  count: number;
  startOffset: number;
}

export interface TimelineItemDescriptor {
  id: string;
  ts: number | null;
  tzOffsetSec: number | null;
  ar: number;
  mediaType: MediaType;
  stackId: string | null;
  stackCount: number;
  liveCompanionId: string | null;
  isFav: boolean;
  isOffline: boolean;
  durationMs: number | null;
  thumbUrl: string;
}

export interface StackMemberDetail {
  mediaId: string;
  filename: string;
  extension: string;
  mediaType: MediaType;
  isTopPick: boolean;
  previewUrl: string;
  originalUrl: string;
}

export interface ExifDetails {
  lensModel?: string;
  iso?: number;
  fNumber?: number;
  exposureTime?: number;
  focalLength?: number;
  flash?: number;
  colorSpace?: string;
  contentIdentifier?: string;
}

export interface MediaDetail {
  mediaId: string;
  filename: string;
  extension: string;
  sniffedMime: string;
  mediaType: MediaType;
  sizeBytes: number;
  width: number;
  height: number;
  durationMs: number | null;
  captureTsUtc: number | null;
  tzOffsetSec: number | null;
  dateSource: string;
  gpsLat: number | null;
  gpsLon: number | null;
  placeCity: string | null;
  placeRegion: string | null;
  placeCountry: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  exif: ExifDetails | null;
  isFavorite: boolean;
  isArchived: boolean;
  isTrashed: boolean;
  presenceState: 'online' | 'drive_offline' | 'missing';
  volumeName: string;
  relativePath: string;
  previewUrl: string;
  originalUrl: string;
  liveVideoUrl: string | null;
  stackMembers: StackMemberDetail[];
}

export interface DesktopApi {
  pingHelper(): Promise<PingResult>;
  getAppStatus(): Promise<AppStatusSnapshot>;
  getMediaUrl(mediaId: string, tier?: 'grid' | 'preview' | 'original'): Promise<string>;
  getTimelineBuckets(viewFilter?: 'library' | 'favorites' | 'archive' | 'trash'): Promise<TimelineBucket[]>;
  getTimelineRange(offset: number, limit: number, viewFilter?: 'library' | 'favorites' | 'archive' | 'trash'): Promise<TimelineItemDescriptor[]>;
  getMediaDetail(mediaId: string): Promise<MediaDetail | null>;
  setFavorite(mediaIds: string[], value: boolean): Promise<number>;
  setArchived(mediaIds: string[], value: boolean): Promise<number>;
  setTrashed(mediaIds: string[], value: boolean): Promise<number>;
  listDrives(): Promise<DrivesSnapshot>;
  pickFolder(): Promise<string | null>;
  addWatchRoot(folderPath: string): Promise<ScanSummary>;
  scanWatchRoot(rootId: string): Promise<ScanSummary>;
  removeWatchRoot(rootId: string): Promise<void>;
  onDrivesUpdated(cb: () => void): () => void;
}

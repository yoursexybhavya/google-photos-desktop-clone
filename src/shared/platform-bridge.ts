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
  freeBytes?: number | null;
}

export type DeviceEventType = 'added' | 'removed' | 'unlocked' | 'ready';

export interface DeviceEvent {
  type: DeviceEventType;
  deviceId: string;
  name: string;
  requiresUnlock?: boolean;
  itemCount?: number;
}

export interface RealtimeScanStatus {
  scanning: boolean;
  activeLabel: string | null;
  queuedCount: number;
  autoScanConnected: boolean;
  autoIndexNewDrives: boolean;
  lastScanSummary: ScanSummary | null;
  lastScannedAt: number | null;
  lastError: string | null;
}

export interface ResolveVolumeResult {
  volumeId: string;
  displayName: string;
  fsType: string;
  isExternal: boolean;
  isReadOnly: boolean;
  mountPath: string;
  totalBytes: number | null;
  freeBytes?: number | null;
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
  freeBytes?: number | null;
  indexedMediaBytes?: number;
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
  faceId: string;
  bboxNorm: { x: number; y: number; w: number; h: number };
  qualityScore: number;
  avatarPath: string;
  embedding: number[];
}

export interface DetectFacesRequest {
  sourcePath: string;
  modelPath: string;
  facesCacheDir: string;
  includePets?: boolean;
  sniffedMime?: string;
}

export interface DetectFacesResponse {
  faces: VisionFaceResult[];
  pets?: Array<{
    faceId: string;
    avatarPath: string;
    label: string;
    confidence: number;
    bboxNorm: { x: number; y: number; w: number; h: number };
  }>;
}

export interface PersonClusterRecord {
  clusterId: string;
  name: string | null;
  coverFaceId: string | null;
  coverFaceUrl: string | null;
  entityType: 'human' | 'pet';
  hideMode: 'none' | 'show_less' | 'blocked';
  faceCount: number;
}

export interface MergeCandidateRecord extends PersonClusterRecord {
  similarity: number;
}

export interface PersonFaceSample {
  faceId: string;
  mediaId: string;
  filename: string;
  qualityScore: number;
  faceUrl: string;
}

export type RenameClusterResult =
  | { status: 'renamed'; clusterId: string }
  | { status: 'merged'; clusterId: string }
  | { status: 'merge_required'; targetCluster: PersonClusterRecord };

export interface FaceScanStatus {
  running: boolean;
  totalOnlineEligible: number;
  scannedOnline: number;
  remainingOnline: number;
  unscannedOffline: number;
  facesTotal: number;
  clustersTotal: number;
  processedInRun: number;
  facesInRun: number;
  lastError: string | null;
}

export interface OfflineCacheStats {
  totalEligible: number;
  cachedGrid: number;
  facesCached: number;
  aiAnnotated: number;
  warming: boolean;
  warmProcessed: number;
  warmTotal: number;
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
  modelPath: string;
  tokenizerPath: string;
}

export interface TextEmbedResult {
  embedding: number[];
}

export interface SearchHit extends TimelineItemDescriptor {
  score: number;
  matchKind: 'fts' | 'semantic' | 'hybrid';
  snippet: string | null;
}

export interface DuplicateGroupRecord {
  stackId: string;
  stackType: string;
  topPickMediaId: string;
  members: Array<{
    mediaId: string;
    filename: string;
    sizeBytes: number;
    thumbUrl: string;
  }>;
}

export interface ContactSheetTileInput {
  index: number;
  path: string;
}

export interface ContactSheetComposeResult {
  outPath: string;
  width: number;
  height: number;
  tileCount: number;
}

export type TierBProviderId = 'codex' | 'claude' | 'antigravity' | 'ollama';
export type TierCProviderId = 'gemini' | 'openai' | 'anthropic';
export type FaceSensitivityMode = 'strict' | 'balanced' | 'inclusive';
export type AskPhotosProviderChoice = 'auto' | 'offline' | TierBProviderId | TierCProviderId;

export interface AiModelSettings {
  faceSensitivity: FaceSensitivityMode;
  selectedOllamaModel: string | null;
  selectedGeminiModel: string;
  selectedOpenaiModel: string;
  selectedAnthropicModel: string;
  defaultAskProvider: AskPhotosProviderChoice;
}

export interface TierAProgress {
  running: boolean;
  processed: number;
  total: number;
  embedded: number;
  ocrFound: number;
  done: boolean;
  cancelled?: boolean;
  error?: string | null;
}

export interface DedupeScanStatus {
  running: boolean;
  stage: string;
  processed: number;
  total: number;
  exactGroups: number;
  nearGroups: number;
  pngRejectedPairs: number;
  done: boolean;
  cancelled?: boolean;
  error?: string | null;
}

export interface CliProviderStatus {
  id: TierBProviderId;
  label: string;
  available: boolean;
  authenticated: boolean;
  detail: string;
  models?: string[];
  latencyMs: number;
}

export interface PaidApiStatus {
  id: TierCProviderId;
  label: string;
  hasKey: boolean;
  defaultModel: string;
}

export interface OfflineAiModelPreset {
  id: string;
  label: string;
  summary: string;
  downloadLabel: string;
  minRamGb: number;
  recommended: boolean;
  installed: boolean;
}

export interface OfflineAiStatus {
  platform: string;
  totalRamGb: number;
  isAppleSilicon: boolean;
  freeDiskGb: number;
  cpuLabel: string;
  engineInstalled: boolean;
  daemonRunning: boolean;
  binaryPath: string | null;
  recommendedModelId: string;
  installedModels: string[];
  models: OfflineAiModelPreset[];
}

export interface OfflineAiInstallProgress {
  stage: 'checking' | 'downloading-engine' | 'starting-engine' | 'pulling-model' | 'ready' | 'error';
  percent: number;
  model: string;
  message: string;
}

export interface AiProvidersSnapshot {
  tierA: {
    visionAvailable: boolean;
    mobileClipVisionReady: boolean;
    mobileClipTextReady: boolean;
    annotatedCount: number;
  };
  tierB: CliProviderStatus[];
  tierC: PaidApiStatus[];
  settings?: AiModelSettings;
  modelOptions?: {
    gemini: string[];
    openai: string[];
    anthropic: string[];
  };
}

export interface CostEstimate {
  provider: string;
  model: string;
  itemCount: number;
  sheetCount: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedUsd: number;
  requiresUserConfirmation: boolean;
}

export interface TierEnrichmentResult {
  ok: boolean;
  provider: string;
  processed: number;
  updated: number;
  suggestedAlbums: string[];
  authRequired?: boolean;
  error?: string;
}

export type ExploreCategoryKey = 'documents' | 'receipts' | 'screenshots' | 'videos' | 'places' | 'favorites';

export interface ExploreSummary {
  categories: Array<{
    key: ExploreCategoryKey;
    label: string;
    count: number;
    coverThumbUrl: string | null;
    query: string;
  }>;
  topTags: Array<{ tag: string; count: number }>;
  suggestedAlbums: Array<{ title: string; count: number; mediaIds: string[] }>;
}

export interface ExploreCategoryItemsResult {
  key: ExploreCategoryKey;
  label: string;
  totalCount: number;
  items: TimelineItemDescriptor[];
}

export interface CopyImageResult {
  ok: boolean;
  source: 'original' | 'cached_preview' | 'error';
  message?: string;
}

export interface DownloadItemResult {
  ok: boolean;
  canceled?: boolean;
  savedPath?: string;
  source?: 'original' | 'cached_preview';
  message?: string;
}

export interface RevealInFinderResult {
  ok: boolean;
  path?: string;
  message?: string;
}

export interface AskPhotosResult {
  question: string;
  answer: string;
  mode: 'offline_rag' | TierBProviderId | TierCProviderId;
  modelUsed?: string | null;
  fallbackNote?: string | null;
  citations: SearchHit[];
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
  watchDevices?(onEvent: (event: DeviceEvent) => void): Promise<void>;
  hashFiles(paths: string[]): Promise<HashFileResult[]>;
  extractMetadataBatch(paths: string[]): Promise<ExtractedFileMetadata[]>;
  thumb(req: ThumbRequest): Promise<ThumbResult>;
  detectFaces(req: DetectFacesRequest): Promise<DetectFacesResponse>;
  ocr(sourcePath: string, sniffedMime?: string): Promise<VisionOcrResult>;
  classify(sourcePath: string, sniffedMime?: string): Promise<VisionClassifyResult>;
  embedImage(sourcePath: string, modelPath: string, sniffedMime?: string): Promise<EmbedResult>;
  textEmbed(req: TextEmbedRequest): Promise<TextEmbedResult>;
  pixelsDiffer(pathA: string, pathB: string): Promise<boolean>;
  composeContactSheet(tiles: ContactSheetTileInput[], outPath: string): Promise<ContactSheetComposeResult>;
  listConnectedDevices?(): Promise<ConnectedDeviceRecord[]>;
  scanDeviceMedia?(deviceId: string): Promise<DeviceMediaRecord[]>;
  downloadDeviceItem?(req: { deviceId: string; itemId: string; destDir: string; destFilename: string }): Promise<{ savedPath: string; bytesWritten: number }>;
  dispose(): Promise<void>;
}

export interface AppStatusSnapshot {
  platform: string;
  appSupportDir: string;
  libraryJournalMode: string;
  vectorsJournalMode: string;
  mediaCount: number;
  volumesCount: number;
  onlineVolumesCount: number;
  resources: {
    gazetteerReady: boolean;
    basemapReady: boolean;
    arcFaceReady: boolean;
    mobileClipReady: boolean;
  };
  helperStatus: PingResult | { error: string };
  rustCoreReady?: boolean;
}

export interface UpdateStatus {
  currentVersion: string;
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready_to_install' | 'up_to_date' | 'error';
  latestVersion: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
  error: string | null;
}

  export type NavSection = 'photos' | 'explore' | 'places' | 'people' | 'albums' | 'utilities' | 'drives' | 'bugs' | 'support' | 'search';

export type TimelineFilter =
  | 'library'
  | 'favorites'
  | 'photos'
  | 'archive'
  | 'trash'
  | 'videos'
  | 'portrait'
  | 'raw'
  | 'screenshots'
  | 'documents'
  | 'captured_by_me'
  | 'recently_added'
  | 'recently_viewed'
  | 'recently_edited';

export type TimelineBrowseLevel = 'years' | 'months' | 'days' | 'all';
export type TimelineGridMode = 'ar' | 'square';

export interface TimelineLevelSummary {
  key: string;
  label: string;
  count: number;
  startOffset: number;
  firstMonthKey: string;
  coverThumbUrl: string | null;
}

export type AlbumSortMode = 'date_asc' | 'date_desc' | 'custom';

export interface AlbumRecord {
  albumId: string;
  title: string;
  description: string | null;
  coverMediaId: string | null;
  coverThumbUrl: string | null;
  sortMode: AlbumSortMode;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface SmartCollectionCounts {
  favorites: number;
  videos: number;
  portrait: number;
  raw: number;
  screenshots: number;
  documents: number;
  capturedByMe: number;
  recentlyAdded: number;
  recentlyViewed: number;
  recentlyEdited: number;
  archive: number;
  trash: number;
}

export interface ExportResult {
  destDir: string;
  exportedCount: number;
  apfsClonedCount: number;
  copiedCount: number;
  skippedOfflineCount: number;
  exportedPaths: string[];
}

export interface MapBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface PlaceCluster {
  cellId: string;
  lat: number;
  lon: number;
  count: number;
  coverMediaId: string;
  coverThumbUrl: string;
  hasEstimated: boolean;
}

export interface PlaceDirectoryEntry {
  country: string;
  region: string;
  city: string;
  count: number;
  lat: number;
  lon: number;
  coverThumbUrl: string;
}

export interface MapConfig {
  hasOfflineAssets: boolean;
  pmtilesUrl: string | null;
  glyphsUrl: string | null;
  satelliteTileUrl: string;
  streetTileUrl: string;
  attributionText: string;
  offlineOnly: boolean;
}

export interface LocationSearchHit {
  name: string;
  subtitle: string;
  lat: number;
  lon: number;
  source: 'coordinates' | 'library' | 'gazetteer';
  photoCount?: number;
}

export interface ExtractedLocationCandidate {
  lat: number;
  lon: number;
  altM: number | null;
  city: string | null;
  region: string | null;
  country: string | null;
  method: 'exif' | 'quicktime' | 'takeout_json' | 'ocr_text' | 'folder' | 'temporal';
  confidence: number;
  detail: string;
}

export interface ExtractLocationResult {
  found: boolean;
  candidate: ExtractedLocationCandidate | null;
}

export interface SetMediaLocationInput {
  lat: number;
  lon: number;
  placeLabel?: string;
  source?: 'manual' | 'extracted';
}

export interface MapCityLabel {
  geonameId: number;
  name: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
  population: number;
}

export interface PlacesTimelineItem extends TimelineItemDescriptor {
  lat: number | null;
  lon: number | null;
  geoSource: string | null;
}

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

export type MediaItemSummary = TimelineItemDescriptor;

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
  gpsAltM: number | null;
  geoSource: string | null;
  geoConfidence: number | null;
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
  title: string | null;
  caption: string | null;
  aiCaption: string | null;
  keywords: string[];
  dateOffsetSec: number;
  hasEdits?: boolean;
  editStateJson?: string | null;
  uneditedPreviewUrl?: string;
  lastEditedAt?: number | null;
}

export interface UpdateMediaMetadataInput {
  title?: string | null;
  caption?: string | null;
  keywords?: string[];
  dateOffsetSec?: number;
}

export type OrganizeTemplate = 'yyyy_mmm_yyyy' | 'yyyy_mm' | 'yyyy_mm_dd';
export type OrganizeMode = 'copy' | 'move';
export type OrganizeItemCategory = 'photo' | 'video' | 'screenshot' | 'document' | 'download';
export type OrganizePlanAction = 'copy' | 'move' | 'skip_duplicate';

export interface OrganizePlanEntry {
  srcPath: string;
  filename: string;
  byteSize: number;
  category: OrganizeItemCategory;
  resolvedIsoDate: string | null;
  targetRelPath: string;
  dstPath: string;
  action: OrganizePlanAction;
  renamedFromCollision: boolean;
  pairedWithSrcPath: string | null;
}

export interface OrganizeTreePreviewBucket {
  folderRelPath: string;
  count: number;
  bytes: number;
}

export interface OrganizePlanSummary {
  totalScanned: number;
  actionableCount: number;
  actionableBytes: number;
  skippedDuplicateCount: number;
  collisionRenamedCount: number;
  pairedGroupCount: number;
  byCategory: Record<OrganizeItemCategory, number>;
  previewBuckets: OrganizeTreePreviewBucket[];
}

export interface OrganizePlanResult {
  planId: string;
  sourceDir: string;
  targetRoot: string;
  mode: OrganizeMode;
  template: OrganizeTemplate;
  sourceWritable: boolean;
  targetWritable: boolean;
  readOnlyReason: string | null;
  entries: OrganizePlanEntry[];
  summary: OrganizePlanSummary;
}

export type OrganizePlanPreview = Omit<OrganizePlanResult, 'entries'>;

export interface OrganizeCopiedFileEntry {
  filename: string;
  srcPath: string;
  dstPath: string;
  bytes: number;
  sha256: string;
}

export interface OrganizeFailedFileEntry {
  filename: string;
  srcPath: string;
  dstPath?: string;
  error: string;
}

export interface OrganizeJobProgress {
  jobId: string;
  processed: number;
  total: number;
  copiedCount: number;
  skippedCount: number;
  failedCount: number;
  bytesDone: number;
  bytesTotal: number;
  currentFile: string;
  recentCopied: OrganizeCopiedFileEntry[];
  failures: OrganizeFailedFileEntry[];
  done: boolean;
  cancelled: boolean;
}

export interface OrganizeJobRecord {
  jobId: string;
  kind: 'drive_arrange' | 'phone_import';
  mode: OrganizeMode;
  sourceLabel: string;
  targetRoot: string;
  status: 'completed' | 'completed_with_errors' | 'cancelled' | 'failed' | 'undone';
  summary: OrganizePlanSummary;
  manifestPath: string;
  createdAt: number;
  undoneAt: number | null;
  copiedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  copiedFiles?: OrganizeCopiedFileEntry[];
  failedFiles?: OrganizeFailedFileEntry[];
}

export interface ConnectedDeviceRecord {
  deviceId: string;
  name: string;
  kind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
  transport: string;
  requiresUnlock: boolean;
  isRestricted: boolean;
  itemCount: number | null;
  mountPath: string | null;
  hint: string | null;
}

export interface DeviceMediaRecord {
  itemId: string;
  deviceId: string;
  filename: string;
  relPath: string | null;
  uti: string;
  category: OrganizeItemCategory;
  byteSize: number;
  creationDateIso: string | null;
}

export interface DeviceDiscoverySnapshot {
  devices: ConnectedDeviceRecord[];
  adbAvailable: boolean;
  adbHint: string | null;
}

export interface DesktopApi {
  readonly platform: NodeJS.Platform;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  isWindowFullscreen(): Promise<boolean>;
  onWindowFullscreenChange(cb: (isFullscreen: boolean) => void): () => void;
  onToggleSidebar?(cb: () => void): () => void;
  pingHelper(): Promise<PingResult>;
  getAppStatus(): Promise<AppStatusSnapshot>;
  getMediaUrl(mediaId: string, tier?: 'grid' | 'preview' | 'original'): Promise<string>;
  getTimelineBuckets(viewFilter?: TimelineFilter): Promise<TimelineBucket[]>;
  getTimelineLevelSummaries(level: 'years' | 'months', viewFilter?: TimelineFilter): Promise<TimelineLevelSummary[]>;
  getTimelineRange(offset: number, limit: number, viewFilter?: TimelineFilter): Promise<TimelineItemDescriptor[]>;
  getMediaDetail(mediaId: string): Promise<MediaDetail | null>;
  saveMediaEdit(mediaId: string, editStateJson: string, renderedDataUrl: string): Promise<MediaDetail | null>;
  revertMediaEdit(mediaId: string): Promise<MediaDetail | null>;
  updateMediaMetadata(mediaId: string, input: UpdateMediaMetadataInput): Promise<MediaDetail | null>;
  extractMediaLocation(mediaId: string): Promise<ExtractLocationResult>;
  setMediaLocation(mediaId: string, input: SetMediaLocationInput): Promise<MediaDetail | null>;
  clearMediaLocation(mediaId: string): Promise<MediaDetail | null>;
  copyMediaImage(mediaId: string): Promise<CopyImageResult>;
  downloadMediaItem(mediaId: string): Promise<DownloadItemResult>;
  revealInFinder(mediaId: string): Promise<RevealInFinderResult>;
  setFavorite(mediaIds: string[], value: boolean): Promise<number>;
  setArchived(mediaIds: string[], value: boolean): Promise<number>;
  setTrashed(mediaIds: string[], value: boolean): Promise<number>;
  listAlbums(): Promise<AlbumRecord[]>;
  createAlbum(title: string, description?: string, initialMediaIds?: string[]): Promise<string>;
  renameAlbum(albumId: string, title: string, description?: string): Promise<void>;
  deleteAlbum(albumId: string): Promise<void>;
  setAlbumCover(albumId: string, coverMediaId: string | null): Promise<void>;
  setAlbumSort(albumId: string, sortMode: AlbumSortMode): Promise<void>;
  addItemsToAlbum(albumId: string, mediaIds: string[]): Promise<number>;
  removeItemsFromAlbum(albumId: string, mediaIds: string[]): Promise<number>;
  getAlbumItems(albumId: string): Promise<TimelineItemDescriptor[]>;
  getSmartCollectionCounts(): Promise<SmartCollectionCounts>;
  pickExportDestination(): Promise<string | null>;
  exportAlbum(albumId: string, destDir: string): Promise<ExportResult>;
  exportMedia(mediaIds: string[], destDir: string): Promise<ExportResult>;
  getMapConfig(): Promise<MapConfig>;
  getMapCityLabels(bounds: MapBounds, zoom: number): Promise<MapCityLabel[]>;
  searchLocations(query: string, limit?: number): Promise<LocationSearchHit[]>;
  getPlaceClusters(bounds: MapBounds, zoom: number, includeEstimated: boolean): Promise<PlaceCluster[]>;
  getViewportPlacesItems(bounds: MapBounds, includeEstimated: boolean, limit?: number, offset?: number): Promise<PlacesTimelineItem[]>;
  getPlacesDirectory(includeEstimated: boolean): Promise<PlaceDirectoryEntry[]>;
  getCityItems(country: string, city: string, includeEstimated: boolean, region?: string): Promise<PlacesTimelineItem[]>;
  runEstimatedLocations(): Promise<{ temporalCount: number; folderCount: number }>;
  listPersonClusters(showPets?: boolean, includeHidden?: boolean): Promise<PersonClusterRecord[]>;
  getMergeCandidates(clusterId: string): Promise<MergeCandidateRecord[]>;
  reclusterFaces(): Promise<{ clustersCount: number; facesAssigned: number }>;
  getPersonMedia(clusterId: string): Promise<TimelineItemDescriptor[]>;
  getPersonFaces(clusterId: string): Promise<PersonFaceSample[]>;
  renamePersonCluster(clusterId: string, name: string, confirmMerge?: boolean): Promise<RenameClusterResult>;
  mergePersonClusters(sourceId: string, targetId: string): Promise<void>;
  mergePersonClustersBatch(sourceIds: string[], targetId: string): Promise<void>;
  splitFacesFromCluster(clusterId: string, faceIds: string[]): Promise<string | null>;
  setPersonHideMode(clusterId: string, hideMode: 'none' | 'show_less' | 'blocked'): Promise<void>;
  scanFaces(includePets?: boolean): Promise<{ processed: number; facesDetected: number; clustersCount: number }>;
  getFaceScanStatus(): Promise<FaceScanStatus>;
  startFaceScan(includePets?: boolean): Promise<FaceScanStatus>;
  stopFaceScan(): Promise<FaceScanStatus>;
  resetFaceScan(): Promise<FaceScanStatus>;
  onFaceScanProgress(cb: (status: FaceScanStatus) => void): () => void;
  getOfflineCacheStats(rootId?: string): Promise<OfflineCacheStats>;
  warmOfflineCache(rootId?: string): Promise<OfflineCacheStats>;
  stopOfflineCacheWarm(): Promise<void>;
  onOfflineCacheProgress(cb: (stats: OfflineCacheStats) => void): () => void;
  runTierAIndexing(): Promise<TierAProgress>;
  getTierAStatus(): Promise<TierAProgress>;
  stopTierAIndexing(): Promise<void>;
  stopAskPhotos(): Promise<void>;
  onTierAProgress(cb: (progress: TierAProgress) => void): () => void;
  searchMedia(query: string): Promise<SearchHit[]>;
  probeAiProviders(): Promise<AiProvidersSnapshot>;
  updateAiSettings(patch: Partial<AiModelSettings>): Promise<AiModelSettings>;
  setPaidApiKey(provider: TierCProviderId, apiKey: string): Promise<void>;
  deletePaidApiKey(provider: TierCProviderId): Promise<void>;
  estimateAiCost(provider: TierBProviderId | TierCProviderId, limit?: number, model?: string): Promise<CostEstimate>;
  runTierBEnrichment(provider: TierBProviderId, limit?: number, model?: string): Promise<TierEnrichmentResult>;
  runTierCEnrichment(provider: TierCProviderId, confirmed: boolean, limit?: number, model?: string): Promise<TierEnrichmentResult>;
  getExploreSummary(): Promise<ExploreSummary>;
  getExploreCategoryItems(
    categoryKey: ExploreCategoryKey,
    limit?: number,
    offset?: number
  ): Promise<ExploreCategoryItemsResult>;
  askPhotos(question: string, preferredProvider?: AskPhotosProviderChoice): Promise<AskPhotosResult>;
  getOfflineAiStatus(): Promise<OfflineAiStatus>;
  installOfflineAiModel(modelId?: string): Promise<{ ok: boolean; model: string; error?: string }>;
  onOfflineAiInstallProgress(cb: (progress: OfflineAiInstallProgress) => void): () => void;
  getOnboardingCompleted(): Promise<boolean>;
  setOnboardingCompleted(completed: boolean): Promise<boolean>;
  runDedupeScan(): Promise<DedupeScanStatus>;
  getDedupeScanStatus(): Promise<DedupeScanStatus>;
  stopDedupeScan(): Promise<DedupeScanStatus>;
  onDedupeScanProgress(cb: (status: DedupeScanStatus) => void): () => void;
  listDuplicateGroups(): Promise<DuplicateGroupRecord[]>;
  keepDuplicatePick(stackId: string, keeperId: string): Promise<void>;
  listDrives(): Promise<DrivesSnapshot>;
  getRealtimeScanStatus(): Promise<RealtimeScanStatus>;
  setRealtimeScanSettings(opts: { autoScanConnected?: boolean; autoIndexNewDrives?: boolean }): Promise<RealtimeScanStatus>;
  scanConnectedNow(): Promise<RealtimeScanStatus>;
  stopRealtimeScan(): Promise<RealtimeScanStatus>;
  onRealtimeScanStatus(cb: (status: RealtimeScanStatus) => void): () => void;
  pickFolder(): Promise<string | null>;
  addWatchRoot(folderPath: string): Promise<ScanSummary>;
  scanWatchRoot(rootId: string): Promise<ScanSummary>;
  removeWatchRoot(rootId: string): Promise<void>;
  onDrivesUpdated(cb: () => void): () => void;
  openPathInFinder(targetPath: string): Promise<{ ok: boolean; error?: string }>;
  pickItemsToCopy(): Promise<{ paths: string[]; totalBytes: number; fileCount: number } | null>;
  measureItemsToCopy(paths: string[]): Promise<{ paths: string[]; totalBytes: number; fileCount: number }>;
  copyItemsToDrive(opts: { sourcePaths: string[]; targetDir: string; targetLabel?: string }): Promise<OrganizeJobRecord>;
  listConnectedDevicesForImport(): Promise<DeviceDiscoverySnapshot>;
  planDriveArrange(opts: {
    sourceDir: string;
    targetRoot: string;
    mode: OrganizeMode;
    template: OrganizeTemplate;
    includeDownloadsAndDocs: boolean;
    separateScreenshots: boolean;
    skipDuplicates: boolean;
  }): Promise<OrganizePlanPreview>;
  executeDriveArrange(opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }): Promise<OrganizeJobRecord>;
  planDeviceImport(opts: {
    sourceKind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
    deviceId: string;
    sourcePath?: string;
    targetRoot: string;
    template: OrganizeTemplate;
    includeDownloadsAndDocs: boolean;
    separateScreenshots: boolean;
    skipDuplicates: boolean;
  }): Promise<OrganizePlanPreview>;
  executeDeviceImport(opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }): Promise<OrganizeJobRecord>;
  cancelOrganizeJob(): Promise<void>;
  listOrganizeJobs(): Promise<OrganizeJobRecord[]>;
  undoOrganizeJob(jobId: string): Promise<{ restoredCount: number; skippedMismatch: number }>;
  onOrganizeProgress(cb: (progress: OrganizeJobProgress) => void): () => void;
  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  installUpdate(): Promise<boolean>;
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void;
  listPublicBugs(query?: string, status?: string): Promise<BugListResponse>;
  validateBugEmail(email: string): Promise<BugEmailValidationResult>;
  requestBugOtp(email: string): Promise<{ ok: boolean; otpToken?: { expiresAt: number; sig: string }; reason?: string }>;
  verifyBugOtp(email: string, code: string, otpToken: { expiresAt: number; sig: string }): Promise<{ ok: boolean; verifiedEmailToken?: { emailHash: string; expiresAt: number; sig: string }; reason?: string }>;
  pickBugAttachments(): Promise<{ files: BugAttachmentSelection[]; error?: string }>;
  submitBugReport(input: BugSubmitRequest): Promise<BugSubmitResult>;
  getSupportConfig(): Promise<SupportConfig>;
  openExternalUrl(url: string): Promise<{ ok: boolean; reason?: string }>;
}

export interface SupportTier {
  id: string;
  label: string;
  coffees: number;
  approxUsd: number;
  approxInr: number;
}

export interface SupportConfig {
  creatorName: string;
  bmcSlug: string;
  bmcUrl: string;
  upiId: string | null;
  upiPayBase: string | null;
  tiers: SupportTier[];
}

export interface PublicBugItem {
  bugId: string;
  title: string;
  summary: string;
  category: string;
  severity: string;
  status: 'open' | 'investigating' | 'fixed';
  appVersion: string;
  platform: string;
  attachmentCount: number;
  createdAt: string;
}

export interface BugListResponse {
  bugs: PublicBugItem[];
  total: number;
  otpRequired: boolean;
  maxAttachments: number;
  maxTotalBytes: number;
  error?: string;
}

export interface BugEmailValidationResult {
  ok: boolean;
  canonicalEmail?: string | null;
  domain?: string | null;
  reason?: string | null;
  otpRequired?: boolean;
}

export interface BugAttachmentSelection {
  id: string;
  name: string;
  type: string;
  size: number;
  filePath?: string;
  base64Data?: string;
  previewDataUrl?: string;
}

export interface BugSubmitRequest {
  name: string;
  email: string;
  title: string;
  description: string;
  category: string;
  severity: string;
  includeDiagnostics: boolean;
  verifiedEmailToken?: { emailHash: string; expiresAt: number; sig: string } | null;
  attachments: BugAttachmentSelection[];
}

export interface BugSubmitResult {
  ok: boolean;
  bugId?: string;
  bug?: PublicBugItem;
  reason?: string;
}

import { contextBridge, ipcRenderer } from 'electron';
import type {
  AiModelSettings,
  AlbumSortMode,
  AskPhotosProviderChoice,
  BugSubmitRequest,
  DesktopApi,
  ExploreCategoryKey,
  FaceScanStatus,
  MapBounds,
  OfflineAiInstallProgress,
  OfflineCacheStats,
  OrganizeJobProgress,
  OrganizeMode,
  OrganizeTemplate,
  RealtimeScanStatus,
  SetMediaLocationInput,
  TierAProgress,
  TierBProviderId,
  TierCProviderId,
  TimelineFilter,
  UpdateMediaMetadataInput,
  UpdateStatus,
} from '../shared/platform-bridge';

const api: DesktopApi = {
  platform: process.platform,
  minimizeWindow: () => ipcRenderer.invoke('app:window-minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('app:window-toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('app:window-close'),
  isWindowFullscreen: () => ipcRenderer.invoke('app:is-fullscreen'),
  onWindowFullscreenChange: (cb: (isFullscreen: boolean) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, isFullscreen: boolean) => cb(isFullscreen);
    ipcRenderer.on('app:fullscreen-changed', listener);
    return () => {
      ipcRenderer.removeListener('app:fullscreen-changed', listener);
    };
  },
  onToggleSidebar: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('app:toggle-sidebar', listener);
    return () => {
      ipcRenderer.removeListener('app:toggle-sidebar', listener);
    };
  },
  pingHelper: () => ipcRenderer.invoke('app:ping-helper'),
  getAppStatus: () => ipcRenderer.invoke('app:get-status'),
  getMediaUrl: (mediaId: string, tier: 'grid' | 'preview' | 'original' = 'grid') =>
    ipcRenderer.invoke('media:get-url', mediaId, tier),
  getTimelineBuckets: (viewFilter: TimelineFilter = 'library') => ipcRenderer.invoke('timeline:get-buckets', viewFilter),
  getTimelineLevelSummaries: (level: 'years' | 'months', viewFilter: TimelineFilter = 'library') =>
    ipcRenderer.invoke('timeline:get-level-summaries', level, viewFilter),
  getTimelineRange: (offset: number, limit: number, viewFilter: TimelineFilter = 'library') =>
    ipcRenderer.invoke('timeline:get-range', offset, limit, viewFilter),
  getMediaDetail: (mediaId: string) => ipcRenderer.invoke('timeline:get-detail', mediaId),
  saveMediaEdit: (mediaId: string, editStateJson: string, renderedDataUrl: string) =>
    ipcRenderer.invoke('media:save-edit', mediaId, editStateJson, renderedDataUrl),
  revertMediaEdit: (mediaId: string) => ipcRenderer.invoke('media:revert-edit', mediaId),
  updateMediaMetadata: (mediaId: string, input: UpdateMediaMetadataInput) =>
    ipcRenderer.invoke('media:update-metadata', mediaId, input),
  extractMediaLocation: (mediaId: string) => ipcRenderer.invoke('media:extract-location', mediaId),
  setMediaLocation: (mediaId: string, input: SetMediaLocationInput) =>
    ipcRenderer.invoke('media:set-location', mediaId, input),
  clearMediaLocation: (mediaId: string) => ipcRenderer.invoke('media:clear-location', mediaId),
  copyMediaImage: (mediaId: string) => ipcRenderer.invoke('media:copy-image', mediaId),
  downloadMediaItem: (mediaId: string) => ipcRenderer.invoke('media:download-item', mediaId),
  revealInFinder: (mediaId: string) => ipcRenderer.invoke('media:reveal-in-finder', mediaId),
  setFavorite: (mediaIds: string[], value: boolean) => ipcRenderer.invoke('timeline:set-favorite', mediaIds, value),
  setArchived: (mediaIds: string[], value: boolean) => ipcRenderer.invoke('timeline:set-archived', mediaIds, value),
  setTrashed: (mediaIds: string[], value: boolean) => ipcRenderer.invoke('timeline:set-trashed', mediaIds, value),
  listAlbums: () => ipcRenderer.invoke('albums:list'),
  createAlbum: (title: string, description?: string, initialMediaIds?: string[]) =>
    ipcRenderer.invoke('albums:create', title, description, initialMediaIds),
  renameAlbum: (albumId: string, title: string, description?: string) =>
    ipcRenderer.invoke('albums:rename', albumId, title, description),
  deleteAlbum: (albumId: string) => ipcRenderer.invoke('albums:delete', albumId),
  setAlbumCover: (albumId: string, coverMediaId: string | null) =>
    ipcRenderer.invoke('albums:set-cover', albumId, coverMediaId),
  setAlbumSort: (albumId: string, sortMode: AlbumSortMode) => ipcRenderer.invoke('albums:set-sort', albumId, sortMode),
  addItemsToAlbum: (albumId: string, mediaIds: string[]) => ipcRenderer.invoke('albums:add-items', albumId, mediaIds),
  removeItemsFromAlbum: (albumId: string, mediaIds: string[]) =>
    ipcRenderer.invoke('albums:remove-items', albumId, mediaIds),
  getAlbumItems: (albumId: string) => ipcRenderer.invoke('albums:get-items', albumId),
  getSmartCollectionCounts: () => ipcRenderer.invoke('collections:get-counts'),
  pickExportDestination: () => ipcRenderer.invoke('export:pick-destination'),
  exportAlbum: (albumId: string, destDir: string) => ipcRenderer.invoke('export:album', albumId, destDir),
  exportMedia: (mediaIds: string[], destDir: string) => ipcRenderer.invoke('export:media', mediaIds, destDir),
  getMapConfig: () => ipcRenderer.invoke('places:get-map-config'),
  getMapCityLabels: (bounds: MapBounds, zoom: number) =>
    ipcRenderer.invoke('places:get-map-labels', bounds, zoom),
  searchLocations: (query: string, limit = 12) => ipcRenderer.invoke('places:search-locations', query, limit),
  getPlaceClusters: (bounds: MapBounds, zoom: number, includeEstimated: boolean) =>
    ipcRenderer.invoke('places:get-clusters', bounds, zoom, includeEstimated),
  getViewportPlacesItems: (bounds: MapBounds, includeEstimated: boolean, limit = 200, offset = 0) =>
    ipcRenderer.invoke('places:get-viewport-items', bounds, includeEstimated, limit, offset),
  getPlacesDirectory: (includeEstimated: boolean) => ipcRenderer.invoke('places:get-directory', includeEstimated),
  getCityItems: (country: string, city: string, includeEstimated: boolean, region?: string) =>
    ipcRenderer.invoke('places:get-city-items', country, city, includeEstimated, region),
  runEstimatedLocations: () => ipcRenderer.invoke('places:run-estimated'),
  listPersonClusters: (showPets = false, includeHidden = false) =>
    ipcRenderer.invoke('people:list-clusters', showPets, includeHidden),
  getMergeCandidates: (clusterId: string) => ipcRenderer.invoke('people:get-merge-candidates', clusterId),
  reclusterFaces: () => ipcRenderer.invoke('people:recluster'),
  getPersonMedia: (clusterId: string) => ipcRenderer.invoke('people:get-media', clusterId),
  getPersonFaces: (clusterId: string) => ipcRenderer.invoke('people:get-faces', clusterId),
  renamePersonCluster: (clusterId: string, name: string, confirmMerge = false) =>
    ipcRenderer.invoke('people:rename', clusterId, name, confirmMerge),
  mergePersonClusters: (sourceId: string, targetId: string) => ipcRenderer.invoke('people:merge', sourceId, targetId),
  mergePersonClustersBatch: (sourceIds: string[], targetId: string) =>
    ipcRenderer.invoke('people:merge-batch', sourceIds, targetId),
  splitFacesFromCluster: (clusterId: string, faceIds: string[]) =>
    ipcRenderer.invoke('people:split-faces', clusterId, faceIds),
  setPersonHideMode: (clusterId: string, hideMode: 'none' | 'show_less' | 'blocked') =>
    ipcRenderer.invoke('people:set-hide-mode', clusterId, hideMode),
  scanFaces: (includePets = false) => ipcRenderer.invoke('people:scan-unprocessed', includePets),
  getFaceScanStatus: () => ipcRenderer.invoke('people:get-scan-status'),
  startFaceScan: (includePets = false) => ipcRenderer.invoke('people:start-scan', includePets),
  stopFaceScan: () => ipcRenderer.invoke('people:stop-scan'),
  resetFaceScan: () => ipcRenderer.invoke('people:reset-scan'),
  onFaceScanProgress: (cb: (status: FaceScanStatus) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, status: FaceScanStatus) => cb(status);
    ipcRenderer.on('people:scan-progress', listener);
    return () => {
      ipcRenderer.removeListener('people:scan-progress', listener);
    };
  },
  getOfflineCacheStats: (rootId?: string) => ipcRenderer.invoke('drives:get-cache-stats', rootId),
  warmOfflineCache: (rootId?: string) => ipcRenderer.invoke('drives:warm-offline-cache', rootId),
  onOfflineCacheProgress: (cb: (stats: OfflineCacheStats) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, stats: OfflineCacheStats) => cb(stats);
    ipcRenderer.on('drives:cache-progress', listener);
    return () => {
      ipcRenderer.removeListener('drives:cache-progress', listener);
    };
  },
  runTierAIndexing: () => ipcRenderer.invoke('ai:index-tier-a'),
  stopTierAIndexing: () => ipcRenderer.invoke('ai:stop-tier-a'),
  onTierAProgress: (cb: (progress: TierAProgress) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, progress: TierAProgress) => cb(progress);
    ipcRenderer.on('ai:tier-a-progress', listener);
    return () => {
      ipcRenderer.removeListener('ai:tier-a-progress', listener);
    };
  },
  searchMedia: (query: string) => ipcRenderer.invoke('ai:search', query),
  probeAiProviders: () => ipcRenderer.invoke('ai:probe-providers'),
  updateAiSettings: (patch: Partial<AiModelSettings>) => ipcRenderer.invoke('ai:update-settings', patch),
  setPaidApiKey: (provider: TierCProviderId, apiKey: string) => ipcRenderer.invoke('ai:set-api-key', provider, apiKey),
  deletePaidApiKey: (provider: TierCProviderId) => ipcRenderer.invoke('ai:delete-api-key', provider),
  estimateAiCost: (provider: TierBProviderId | TierCProviderId, limit = 60, model?: string) =>
    ipcRenderer.invoke('ai:estimate-cost', provider, limit, model),
  runTierBEnrichment: (provider: TierBProviderId, limit = 30, model?: string) =>
    ipcRenderer.invoke('ai:run-tier-b', provider, limit, model),
  runTierCEnrichment: (provider: TierCProviderId, confirmed: boolean, limit = 30, model?: string) =>
    ipcRenderer.invoke('ai:run-tier-c', provider, confirmed, limit, model),
  getExploreSummary: () => ipcRenderer.invoke('ai:get-explore-summary'),
  getExploreCategoryItems: (categoryKey: ExploreCategoryKey, limit?: number, offset?: number) =>
    ipcRenderer.invoke('ai:get-category-items', categoryKey, limit, offset),
  askPhotos: (question: string, preferredProvider: AskPhotosProviderChoice = 'auto') =>
    ipcRenderer.invoke('ai:ask-photos', question, preferredProvider),
  getOfflineAiStatus: () => ipcRenderer.invoke('ai:offline-status'),
  installOfflineAiModel: (modelId?: string) => ipcRenderer.invoke('ai:install-offline-model', modelId),
  onOfflineAiInstallProgress: (cb: (progress: OfflineAiInstallProgress) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, progress: OfflineAiInstallProgress) => cb(progress);
    ipcRenderer.on('ai:offline-install-progress', listener);
    return () => {
      ipcRenderer.removeListener('ai:offline-install-progress', listener);
    };
  },
  getOnboardingCompleted: () => ipcRenderer.invoke('app:get-onboarding'),
  setOnboardingCompleted: (completed: boolean) => ipcRenderer.invoke('app:set-onboarding', completed),
  runDedupeScan: () => ipcRenderer.invoke('dupes:run-scan'),
  listDuplicateGroups: () => ipcRenderer.invoke('dupes:list-groups'),
  keepDuplicatePick: (stackId: string, keeperId: string) => ipcRenderer.invoke('dupes:keep-pick', stackId, keeperId),
  listDrives: () => ipcRenderer.invoke('drives:list'),
  getRealtimeScanStatus: () => ipcRenderer.invoke('drives:get-realtime-status'),
  setRealtimeScanSettings: (opts: { autoScanConnected?: boolean; autoIndexNewDrives?: boolean }) =>
    ipcRenderer.invoke('drives:set-realtime-settings', opts),
  scanConnectedNow: () => ipcRenderer.invoke('drives:scan-connected-now'),
  onRealtimeScanStatus: (cb: (status: RealtimeScanStatus) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, status: RealtimeScanStatus) => cb(status);
    ipcRenderer.on('drives:scan-status', listener);
    return () => {
      ipcRenderer.removeListener('drives:scan-status', listener);
    };
  },
  pickFolder: () => ipcRenderer.invoke('drives:pick-folder'),
  addWatchRoot: (folderPath: string) => ipcRenderer.invoke('drives:add-watch-root', folderPath),
  scanWatchRoot: (rootId: string) => ipcRenderer.invoke('drives:scan-root', rootId),
  removeWatchRoot: (rootId: string) => ipcRenderer.invoke('drives:remove-watch-root', rootId),
  onDrivesUpdated: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('drives:updated', listener);
    return () => {
      ipcRenderer.removeListener('drives:updated', listener);
    };
  },
  openPathInFinder: (targetPath: string) => ipcRenderer.invoke('drives:open-path', targetPath),
  pickItemsToCopy: () => ipcRenderer.invoke('organize:pick-copy-items'),
  measureItemsToCopy: (paths: string[]) => ipcRenderer.invoke('organize:measure-copy-items', paths),
  copyItemsToDrive: (opts: { sourcePaths: string[]; targetDir: string; targetLabel?: string }) =>
    ipcRenderer.invoke('organize:copy-items-to-drive', opts),
  listConnectedDevicesForImport: () => ipcRenderer.invoke('organize:list-devices'),
  planDriveArrange: (opts: {
    sourceDir: string;
    targetRoot: string;
    mode: OrganizeMode;
    template: OrganizeTemplate;
    includeDownloadsAndDocs: boolean;
    separateScreenshots: boolean;
    skipDuplicates: boolean;
  }) => ipcRenderer.invoke('organize:plan-drive', opts),
  executeDriveArrange: (opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }) =>
    ipcRenderer.invoke('organize:execute-drive', opts),
  planDeviceImport: (opts: {
    sourceKind: 'ios_usb' | 'android_adb' | 'mounted_volume' | 'folder';
    deviceId: string;
    sourcePath?: string;
    targetRoot: string;
    template: OrganizeTemplate;
    includeDownloadsAndDocs: boolean;
    separateScreenshots: boolean;
    skipDuplicates: boolean;
  }) => ipcRenderer.invoke('organize:plan-device-import', opts),
  executeDeviceImport: (opts: { planId: string; sourceLabel: string; autoIndexPhotos?: boolean }) =>
    ipcRenderer.invoke('organize:execute-device-import', opts),
  cancelOrganizeJob: () => ipcRenderer.invoke('organize:cancel-job'),
  listOrganizeJobs: () => ipcRenderer.invoke('organize:list-jobs'),
  undoOrganizeJob: (jobId: string) => ipcRenderer.invoke('organize:undo-job', jobId),
  onOrganizeProgress: (cb: (progress: OrganizeJobProgress) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, p: OrganizeJobProgress) => cb(p);
    ipcRenderer.on('organize:progress', listener);
    return () => {
      ipcRenderer.removeListener('organize:progress', listener);
    };
  },
  getUpdateStatus: () => ipcRenderer.invoke('app:get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('app:check-updates'),
  installUpdate: () => ipcRenderer.invoke('app:install-update'),
  onUpdateStatus: (cb: (status: UpdateStatus) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, status: UpdateStatus) => cb(status);
    ipcRenderer.on('app:update-status', listener);
    return () => {
      ipcRenderer.removeListener('app:update-status', listener);
    };
  },
  listPublicBugs: (query = '', status = 'all') => ipcRenderer.invoke('bugs:list', query, status),
  validateBugEmail: (email: string) => ipcRenderer.invoke('bugs:validate-email', email),
  requestBugOtp: (email: string) => ipcRenderer.invoke('bugs:request-otp', email),
  verifyBugOtp: (email: string, code: string, otpToken: { expiresAt: number; sig: string }) =>
    ipcRenderer.invoke('bugs:verify-otp', email, code, otpToken),
  pickBugAttachments: () => ipcRenderer.invoke('bugs:pick-attachments'),
  submitBugReport: (input: BugSubmitRequest) => ipcRenderer.invoke('bugs:submit', input),
  getSupportConfig: () => ipcRenderer.invoke('support:get-config'),
  openExternalUrl: (url: string) => ipcRenderer.invoke('app:open-external', url),
};

contextBridge.exposeInMainWorld('gphotos', api);

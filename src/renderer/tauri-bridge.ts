import type { DesktopApi } from '../shared/platform-bridge';

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (callback: (response: unknown) => void, once?: boolean) => number;
}

function getTauri(): TauriInternals | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ && typeof w.__TAURI_INTERNALS__.invoke === 'function'
    ? w.__TAURI_INTERNALS__
    : null;
}

function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const t = getTauri();
  if (!t) return Promise.reject(new Error(`Tauri runtime unavailable for ${cmd}`));
  return t.invoke<T>(cmd, args);
}

function tauriListen<T>(eventName: string, cb: (payload: T) => void): () => void {
  const t = getTauri();
  if (!t || typeof t.transformCallback !== 'function') {
    return () => undefined;
  }
  let active = true;
  let listenerId: number | null = null;
  const handlerId = t.transformCallback((ev) => {
    if (!active) return;
    const msg = ev as { payload?: T };
    cb((msg && 'payload' in msg ? msg.payload : ev) as T);
  }, false);

  void t
    .invoke<number>('plugin:event|listen', {
      event: eventName,
      target: { kind: 'Any' },
      handler: handlerId,
    })
    .then((id) => {
      if (!active) {
        void t.invoke('plugin:event|unlisten', { event: eventName, eventId: id }).catch(() => undefined);
      } else {
        listenerId = id;
      }
    })
    .catch(() => undefined);

  return () => {
    active = false;
    if (listenerId !== null) {
      void t.invoke('plugin:event|unlisten', { event: eventName, eventId: listenerId }).catch(() => undefined);
    }
  };
}

export function createTauriDesktopApi(): DesktopApi {
  const platform =
    typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
      ? 'darwin'
      : typeof navigator !== 'undefined' && /Win/i.test(navigator.platform)
        ? 'win32'
        : 'linux';

  return {
    platform,
    minimizeWindow: () => tauriInvoke('app_window_minimize'),
    toggleMaximizeWindow: () => tauriInvoke('app_window_toggle_maximize'),
    closeWindow: () => tauriInvoke('app_window_close'),
    isWindowFullscreen: () => tauriInvoke('app_is_fullscreen'),
    onWindowFullscreenChange: (cb) => tauriListen<boolean>('app:fullscreen-changed', cb),
    onToggleSidebar: (cb) => tauriListen<void>('app:toggle-sidebar', () => cb()),
    pingHelper: () => tauriInvoke('app_ping_helper'),
    getAppStatus: () => tauriInvoke('app_get_status'),
    getMediaUrl: (mediaId, tier = 'grid') => tauriInvoke('media_get_url', { mediaId, tier }),
    getTimelineBuckets: (viewFilter = 'library') => tauriInvoke('timeline_get_buckets', { viewFilter }),
    getTimelineLevelSummaries: (level, viewFilter = 'library') =>
      tauriInvoke('timeline_get_level_summaries', { level, viewFilter }),
    getTimelineRange: (offset, limit, viewFilter = 'library') =>
      tauriInvoke('timeline_get_range', { offset, limit, viewFilter }),
    getMediaDetail: (mediaId) => tauriInvoke('timeline_get_detail', { mediaId }),
    saveMediaEdit: (mediaId, editStateJson, renderedDataUrl) =>
      tauriInvoke('media_save_edit', { mediaId, editStateJson, renderedDataUrl }),
    revertMediaEdit: (mediaId) => tauriInvoke('media_revert_edit', { mediaId }),
    updateMediaMetadata: (mediaId, input) => tauriInvoke('media_update_metadata', { mediaId, input }),
    extractMediaLocation: (mediaId) => tauriInvoke('media_extract_location', { mediaId }),
    setMediaLocation: (mediaId, input) => tauriInvoke('media_set_location', { mediaId, input }),
    clearMediaLocation: (mediaId) => tauriInvoke('media_clear_location', { mediaId }),
    copyMediaImage: (mediaId) => tauriInvoke('media_copy_image', { mediaId }),
    downloadMediaItem: (mediaId) => tauriInvoke('media_download_item', { mediaId }),
    revealInFinder: (mediaId) => tauriInvoke('media_reveal_in_finder', { mediaId }),
    setFavorite: (mediaIds, value) => tauriInvoke('timeline_set_favorite', { mediaIds, value }),
    setArchived: (mediaIds, value) => tauriInvoke('timeline_set_archived', { mediaIds, value }),
    setTrashed: (mediaIds, value) => tauriInvoke('timeline_set_trashed', { mediaIds, value }),
    listAlbums: () => tauriInvoke('albums_list'),
    createAlbum: (title, description, initialMediaIds) =>
      tauriInvoke('albums_create', { title, description, initialMediaIds }),
    renameAlbum: (albumId, title, description) => tauriInvoke('albums_rename', { albumId, title, description }),
    deleteAlbum: (albumId) => tauriInvoke('albums_delete', { albumId }),
    setAlbumCover: (albumId, coverMediaId) => tauriInvoke('albums_set_cover', { albumId, coverMediaId }),
    setAlbumSort: (albumId, sortMode) => tauriInvoke('albums_set_sort', { albumId, sortMode }),
    addItemsToAlbum: (albumId, mediaIds) => tauriInvoke('albums_add_items', { albumId, mediaIds }),
    removeItemsFromAlbum: (albumId, mediaIds) => tauriInvoke('albums_remove_items', { albumId, mediaIds }),
    getAlbumItems: (albumId) => tauriInvoke('albums_get_items', { albumId }),
    getSmartCollectionCounts: () => tauriInvoke('collections_get_counts'),
    pickExportDestination: () => tauriInvoke('export_pick_destination'),
    exportAlbum: (albumId, destDir) => tauriInvoke('export_album', { albumId, destDir }),
    exportMedia: (mediaIds, destDir) => tauriInvoke('export_media', { mediaIds, destDir }),
    getMapConfig: () => tauriInvoke('places_get_map_config'),
    getMapCityLabels: (bounds, zoom) => tauriInvoke('places_get_map_labels', { bounds, zoom }),
    searchLocations: (query, limit = 12) => tauriInvoke('places_search_locations', { query, limit }),
    getPlaceClusters: (bounds, zoom, includeEstimated) =>
      tauriInvoke('places_get_clusters', { bounds, zoom, includeEstimated }),
    getViewportPlacesItems: (bounds, includeEstimated, limit = 200, offset = 0) =>
      tauriInvoke('places_get_viewport_items', { bounds, includeEstimated, limit, offset }),
    getPlacesDirectory: (includeEstimated) => tauriInvoke('places_get_directory', { includeEstimated }),
    getCityItems: (country, city, includeEstimated, region) =>
      tauriInvoke('places_get_city_items', { country, city, includeEstimated, region }),
    runEstimatedLocations: () => tauriInvoke('places_run_estimated'),
    listPersonClusters: (showPets = false, includeHidden = false) =>
      tauriInvoke('people_list_clusters', { showPets, includeHidden }),
    getMergeCandidates: (clusterId) => tauriInvoke('people_get_merge_candidates', { clusterId }),
    reclusterFaces: () => tauriInvoke('people_recluster'),
    getPersonMedia: (clusterId) => tauriInvoke('people_get_media', { clusterId }),
    getPersonFaces: (clusterId) => tauriInvoke('people_get_faces', { clusterId }),
    renamePersonCluster: (clusterId, name, confirmMerge = false) =>
      tauriInvoke('people_rename', { clusterId, name, confirmMerge }),
    mergePersonClusters: (sourceId, targetId) => tauriInvoke('people_merge', { sourceId, targetId }),
    mergePersonClustersBatch: (sourceIds, targetId) =>
      tauriInvoke('people_merge_batch', { sourceIds, targetId }),
    splitFacesFromCluster: (clusterId, faceIds) => tauriInvoke('people_split_faces', { clusterId, faceIds }),
    setPersonHideMode: (clusterId, hideMode) => tauriInvoke('people_set_hide_mode', { clusterId, hideMode }),
    scanFaces: (includePets = false) => tauriInvoke('people_scan_unprocessed', { includePets }),
    getFaceScanStatus: () => tauriInvoke('people_get_scan_status'),
    startFaceScan: (includePets = false) => tauriInvoke('people_start_scan', { includePets }),
    stopFaceScan: () => tauriInvoke('people_stop_scan'),
    resetFaceScan: () => tauriInvoke('people_reset_scan'),
    onFaceScanProgress: (cb) => tauriListen('people:scan-progress', cb),
    getOfflineCacheStats: (rootId) => tauriInvoke('drives_get_cache_stats', { rootId }),
    warmOfflineCache: (rootId) => tauriInvoke('drives_warm_offline_cache', { rootId }),
    stopOfflineCacheWarm: () => tauriInvoke('drives_stop_offline_cache'),
    onOfflineCacheProgress: (cb) => tauriListen('drives:cache-progress', cb),
    runTierAIndexing: () => tauriInvoke('ai_index_tier_a'),
    getTierAStatus: () => tauriInvoke('ai_get_tier_a_status'),
    stopTierAIndexing: () => tauriInvoke('ai_stop_tier_a'),
    stopAskPhotos: () => tauriInvoke('ai_stop_ask_photos'),
    onTierAProgress: (cb) => tauriListen('ai:tier-a-progress', cb),
    searchMedia: (query) => tauriInvoke('ai_search', { query }),
    probeAiProviders: () => tauriInvoke('ai_probe_providers'),
    updateAiSettings: (patch) => tauriInvoke('ai_update_settings', { patch }),
    setPaidApiKey: (provider, apiKey) => tauriInvoke('ai_set_api_key', { provider, apiKey }),
    deletePaidApiKey: (provider) => tauriInvoke('ai_delete_api_key', { provider }),
    estimateAiCost: (provider, limit = 60, model) => tauriInvoke('ai_estimate_cost', { provider, limit, model }),
    runTierBEnrichment: (provider, limit = 30, model) =>
      tauriInvoke('ai_run_tier_b', { provider, limit, model }),
    runTierCEnrichment: (provider, confirmed, limit = 30, model) =>
      tauriInvoke('ai_run_tier_c', { provider, confirmed, limit, model }),
    getExploreSummary: () => tauriInvoke('ai_get_explore_summary'),
    getExploreCategoryItems: (categoryKey, limit = 200, offset = 0) =>
      tauriInvoke('ai_get_category_items', { categoryKey, limit, offset }),
    askPhotos: (question, preferredProvider = 'auto') =>
      tauriInvoke('ai_ask_photos', { question, preferredProvider }),
    getOfflineAiStatus: () => tauriInvoke('ai_offline_status'),
    installOfflineAiModel: (modelId) => tauriInvoke('ai_install_offline_model', { modelId }),
    onOfflineAiInstallProgress: (cb) => tauriListen('ai:offline-install-progress', cb),
    getOnboardingCompleted: () => tauriInvoke('app_get_onboarding'),
    setOnboardingCompleted: (completed) => tauriInvoke('app_set_onboarding', { completed }),
    runDedupeScan: () => tauriInvoke('dupes_run_scan'),
    getDedupeScanStatus: () => tauriInvoke('dupes_get_scan_status'),
    stopDedupeScan: () => tauriInvoke('dupes_stop_scan'),
    onDedupeScanProgress: (cb) => tauriListen('dupes:scan-progress', cb),
    listDuplicateGroups: () => tauriInvoke('dupes_list_groups'),
    keepDuplicatePick: (stackId, keeperId) => tauriInvoke('dupes_keep_pick', { stackId, keeperId }),
    listDrives: () => tauriInvoke('drives_list'),
    getRealtimeScanStatus: () => tauriInvoke('drives_get_realtime_status'),
    setRealtimeScanSettings: (opts) => tauriInvoke('drives_set_realtime_settings', { opts }),
    scanConnectedNow: () => tauriInvoke('drives_scan_connected_now'),
    stopRealtimeScan: () => tauriInvoke('drives_stop_scan'),
    onRealtimeScanStatus: (cb) => tauriListen('drives:scan-status', cb),
    pickFolder: () => tauriInvoke('drives_pick_folder'),
    addWatchRoot: (folderPath) => tauriInvoke('drives_add_watch_root', { folderPath }),
    scanWatchRoot: (rootId) => tauriInvoke('drives_scan_root', { rootId }),
    removeWatchRoot: (rootId) => tauriInvoke('drives_remove_watch_root', { rootId }),
    onDrivesUpdated: (cb) => tauriListen<void>('drives:updated', () => cb()),
    openPathInFinder: (targetPath) => tauriInvoke('drives_open_path', { targetPath }),
    pickItemsToCopy: () => tauriInvoke('organize_pick_copy_items'),
    measureItemsToCopy: (paths) => tauriInvoke('organize_measure_copy_items', { paths }),
    copyItemsToDrive: (opts) => tauriInvoke('organize_copy_items_to_drive', { opts }),
    listConnectedDevicesForImport: () => tauriInvoke('organize_list_devices'),
    planDriveArrange: (opts) => tauriInvoke('organize_plan_drive', { opts }),
    executeDriveArrange: (opts) => tauriInvoke('organize_execute_drive', { opts }),
    planDeviceImport: (opts) => tauriInvoke('organize_plan_device_import', { opts }),
    executeDeviceImport: (opts) => tauriInvoke('organize_execute_device_import', { opts }),
    cancelOrganizeJob: () => tauriInvoke('organize_cancel_job'),
    listOrganizeJobs: () => tauriInvoke('organize_list_jobs'),
    undoOrganizeJob: (jobId) => tauriInvoke('organize_undo_job', { jobId }),
    onOrganizeProgress: (cb) => tauriListen('organize:progress', cb),
    getUpdateStatus: () => tauriInvoke('app_get_update_status'),
    checkForUpdates: () => tauriInvoke('app_check_updates'),
    installUpdate: () => tauriInvoke('app_install_update'),
    onUpdateStatus: (cb) => tauriListen('app:update-status', cb),
    listPublicBugs: (query = '', status = 'all') => tauriInvoke('bugs_list', { query, status }),
    validateBugEmail: (email) => tauriInvoke('bugs_validate_email', { email }),
    requestBugOtp: (email) => tauriInvoke('bugs_request_otp', { email }),
    verifyBugOtp: (email, code, otpToken) => tauriInvoke('bugs_verify_otp', { email, code, otpToken }),
    pickBugAttachments: () => tauriInvoke('bugs_pick_attachments'),
    submitBugReport: (input) => tauriInvoke('bugs_submit', { input }),
    getSupportConfig: () => tauriInvoke('support_get_config'),
    openExternalUrl: (url) => tauriInvoke('app_open_external_url', { url }),
  };
}

export function installTauriBridge(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { gphotos?: DesktopApi };
  if (!w.gphotos && getTauri()) {
    w.gphotos = createTauriDesktopApi();
  }
}

installTauriBridge();

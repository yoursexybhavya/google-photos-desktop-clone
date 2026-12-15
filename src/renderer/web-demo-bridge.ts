import type {
  AlbumRecord,
  AlbumSortMode,
  DesktopApi,
  ExploreCategoryItemsResult,
  ExploreCategoryKey,
  MapBounds,
  MediaDetail,
  OrganizeJobRecord,
  OrganizePlanPreview,
  PersonClusterRecord,
  PlacesTimelineItem,
  SearchHit,
  SmartCollectionCounts,
  TimelineBucket,
  TimelineFilter,
  TimelineItemDescriptor,
  TimelineLevelSummary,
  UpdateStatus,
} from '../shared/platform-bridge';
import { parseStructuredSearchQuery } from '../shared/search-query';

interface DemoItem extends MediaDetail {
  stackId: string | null;
  labels: string[];
  ocrText: string | null;
  docType: string | null;
  isScreenshot: boolean;
  isDocument: boolean;
  indexedAt: number;
}

function makeSceneSvg(title: string, c1: string, c2: string, accent: string, w = 800, h = 600): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <circle cx="${Math.round(w * 0.72)}" cy="${Math.round(h * 0.28)}" r="${Math.round(Math.min(w, h) * 0.14)}" fill="${accent}" opacity="0.88"/>
  <path d="M0 ${Math.round(h * 0.74)} L${Math.round(w * 0.34)} ${Math.round(h * 0.44)} L${Math.round(w * 0.62)} ${Math.round(h * 0.66)} L${Math.round(w * 0.84)} ${Math.round(h * 0.48)} L${w} ${Math.round(h * 0.7)} L${w} ${h} L0 ${h} Z" fill="rgba(10,16,28,0.45)"/>
  <text x="${Math.round(w * 0.06)}" y="${Math.round(h * 0.9)}" fill="rgba(255,255,255,0.85)" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="24" font-weight="600">${title}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function inBounds(lat: number | null, lon: number | null, b: MapBounds): boolean {
  if (lat === null || lon === null) return false;
  const latOk = lat >= b.minLat && lat <= b.maxLat;
  const lonOk = b.minLon <= b.maxLon ? lon >= b.minLon && lon <= b.maxLon : lon >= b.minLon || lon <= b.maxLon;
  return latOk && lonOk;
}

function toTimelineDescriptor(it: DemoItem): TimelineItemDescriptor {
  return {
    id: it.mediaId,
    ts: it.captureTsUtc,
    tzOffsetSec: it.tzOffsetSec,
    ar: it.width && it.height ? it.width / it.height : 4 / 3,
    mediaType: it.mediaType,
    stackId: it.stackId,
    stackCount: it.stackMembers.length > 1 ? it.stackMembers.length : 1,
    liveCompanionId: null,
    isFav: it.isFavorite,
    isOffline: it.presenceState !== 'online',
    durationMs: it.durationMs,
    thumbUrl: it.previewUrl,
  };
}

function filterItems(items: DemoItem[], filter: TimelineFilter): DemoItem[] {
  switch (filter) {
    case 'favorites':
      return items.filter((m) => !m.isTrashed && !m.isArchived && m.isFavorite);
    case 'photos':
      return items.filter((m) => !m.isTrashed && !m.isArchived && m.mediaType !== 'video');
    case 'videos':
      return items.filter((m) => !m.isTrashed && !m.isArchived && m.mediaType === 'video');
    case 'screenshots':
      return items.filter((m) => !m.isTrashed && !m.isArchived && m.isScreenshot);
    case 'documents':
      return items.filter((m) => !m.isTrashed && !m.isArchived && m.isDocument);
    case 'archive':
      return items.filter((m) => !m.isTrashed && m.isArchived);
    case 'trash':
      return items.filter((m) => m.isTrashed);
    case 'recently_added':
    default:
      return items.filter((m) => !m.isTrashed && !m.isArchived);
  }
}

function bucketKeyFor(ts: number | null): { key: string; label: string } {
  if (!ts) return { key: 'undated', label: 'Undated' };
  const d = new Date(ts);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  return { key, label: `${months[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
}

export function installWebDemoBridge(): void {
  if (typeof window === 'undefined' || window.gphotos) return;

  const baseItems: Array<{
    id: string;
    filename: string;
    ts: number;
    w: number;
    h: number;
    c1: string;
    c2: string;
    accent: string;
    city: string | null;
    region: string | null;
    country: string | null;
    lat: number | null;
    lon: number | null;
    fav?: boolean;
    mediaType?: 'photo' | 'video';
    durationMs?: number | null;
    labels: string[];
    caption: string;
    ocrText?: string | null;
    docType?: string | null;
    isScreenshot?: boolean;
    isDocument?: boolean;
  }> = [
    {
      id: 'demo-jodhpur',
      filename: 'IMG_4821.HEIC',
      ts: Date.UTC(2026, 9, 18, 16, 40),
      w: 1200,
      h: 900,
      c1: '#1d4ed8',
      c2: '#0f172a',
      accent: '#f59e0b',
      city: 'Jodhpur',
      region: 'Rajasthan',
      country: 'India',
      lat: 26.2956,
      lon: 73.0012,
      fav: true,
      labels: ['architecture', 'fort', 'sunset', 'travel'],
      caption: 'Mehrangarh Fort sandstone ramparts at golden hour',
    },
    {
      id: 'demo-kyoto',
      filename: 'DSC_2104.JPG',
      ts: Date.UTC(2026, 9, 6, 9, 15),
      w: 900,
      h: 1200,
      c1: '#991b1b',
      c2: '#1f2937',
      accent: '#fbbf24',
      city: 'Kyoto',
      region: 'Kyoto',
      country: 'Japan',
      lat: 35.0116,
      lon: 135.7681,
      fav: true,
      labels: ['temple', 'travel', 'autumn'],
      caption: 'Vermilion torii path in morning mist',
    },
    {
      id: 'demo-zermatt',
      filename: 'IMG_3902.HEIC',
      ts: Date.UTC(2026, 7, 22, 14, 10),
      w: 1400,
      h: 900,
      c1: '#0369a1',
      c2: '#1e293b',
      accent: '#e0f2fe',
      city: 'Zermatt',
      region: 'Valais',
      country: 'Switzerland',
      lat: 46.0207,
      lon: 7.7491,
      labels: ['mountain', 'alpine', 'travel'],
      caption: 'Alpine ridge overlook above Zermatt valley',
    },
    {
      id: 'demo-saopaulo',
      filename: 'IMG_3310.JPG',
      ts: Date.UTC(2026, 5, 11, 18, 5),
      w: 1200,
      h: 900,
      c1: '#065f46',
      c2: '#0f172a',
      accent: '#34d399',
      city: 'São Paulo',
      region: 'São Paulo',
      country: 'Brazil',
      lat: -23.5505,
      lon: -46.6333,
      labels: ['cityscape', 'skyline', 'travel'],
      caption: 'Evening skyline over Paulista Avenue',
    },
    {
      id: 'demo-jaipur-video',
      filename: 'MVI_1044.MP4',
      ts: Date.UTC(2026, 4, 19, 11, 30),
      w: 1280,
      h: 720,
      c1: '#7c2d12',
      c2: '#1e1b4b',
      accent: '#fb923c',
      city: 'Jaipur',
      region: 'Rajasthan',
      country: 'India',
      lat: 26.9124,
      lon: 75.7873,
      mediaType: 'video',
      durationMs: 14000,
      labels: ['heritage', 'courtyard', 'travel'],
      caption: 'Hawa Mahal courtyard walk clip',
    },
    {
      id: 'demo-receipt',
      filename: 'Cafe_Receipt_091.jpg',
      ts: Date.UTC(2025, 10, 4, 10, 20),
      w: 800,
      h: 1100,
      c1: '#334155',
      c2: '#0f172a',
      accent: '#94a3b8',
      city: 'Mumbai',
      region: 'Maharashtra',
      country: 'India',
      lat: 19.076,
      lon: 72.8777,
      labels: ['receipt', 'invoice'],
      caption: 'Coffee Roasters receipt scan',
      ocrText: 'TOTAL DUE $18.40 BLUE TOKAI COFFEE ROASTERS RECEIPT',
      docType: 'receipt',
      isDocument: true,
    },
    {
      id: 'demo-screenshot',
      filename: 'Screenshot_2025_08_12.png',
      ts: Date.UTC(2025, 7, 12, 20, 0),
      w: 1280,
      h: 800,
      c1: '#1e293b',
      c2: '#090d16',
      accent: '#38bdf8',
      city: null,
      region: null,
      country: null,
      lat: null,
      lon: null,
      labels: ['screenshot', 'interface'],
      caption: 'FOTOSK Desktop release build dashboard',
      ocrText: 'FOTOSK v0.1.1 Build Ready SHA256 Verified',
      docType: 'screenshot',
      isScreenshot: true,
    },
    {
      id: 'demo-udaipur',
      filename: 'IMG_0714.JPG',
      ts: Date.UTC(2024, 11, 27, 17, 45),
      w: 1200,
      h: 900,
      c1: '#4338ca',
      c2: '#111827',
      accent: '#f472b6',
      city: 'Udaipur',
      region: 'Rajasthan',
      country: 'India',
      lat: 24.5854,
      lon: 73.7125,
      fav: true,
      labels: ['lake', 'sunset', 'heritage'],
      caption: 'Lake Pichola sunset reflections',
    },
  ];

  const items: DemoItem[] = baseItems.map((b, idx) => {
    const imgUrl = makeSceneSvg(b.filename, b.c1, b.c2, b.accent, b.w, b.h);
    const ext = b.filename.split('.').pop()?.toLowerCase() ?? 'jpg';
    return {
      mediaId: b.id,
      filename: b.filename,
      extension: ext,
      sniffedMime: b.mediaType === 'video' ? 'video/mp4' : ext === 'png' ? 'image/png' : 'image/jpeg',
      relativePath: `WebDemo/${b.filename}`,
      volumeName: 'FOTOSK Web Showcase',
      presenceState: 'online',
      mediaType: b.mediaType ?? 'photo',
      width: b.w,
      height: b.h,
      sizeBytes: 2_400_000 + idx * 180_000,
      durationMs: b.durationMs ?? null,
      captureTsUtc: b.ts,
      tzOffsetSec: 19800,
      dateSource: 'exif_dto',
      title: null,
      caption: b.caption,
      keywords: [...b.labels],
      dateOffsetSec: 0,
      gpsLat: b.lat,
      gpsLon: b.lon,
      gpsAltM: null,
      geoSource: b.lat !== null ? 'exif' : null,
      geoConfidence: b.lat !== null ? 1 : null,
      placeCity: b.city,
      placeRegion: b.region,
      placeCountry: b.country,
      cameraMake: b.isScreenshot ? null : 'Apple',
      cameraModel: b.isScreenshot ? null : 'iPhone 16 Pro',
      exif: b.isScreenshot
        ? null
        : {
            lensModel: 'iPhone 16 Pro back triple camera 6.765mm f/1.78',
            fNumber: 1.78,
            exposureTime: 0.004,
            iso: 100,
            focalLength: 24,
            colorSpace: 'Display P3',
          },
      isFavorite: Boolean(b.fav),
      isArchived: false,
      isTrashed: false,
      aiCaption: b.caption,
      ocrText: b.ocrText ?? null,
      stackId: null,
      liveVideoUrl: null,
      previewUrl: imgUrl,
      originalUrl: imgUrl,
      stackMembers: [],
      labels: b.labels,
      docType: b.docType ?? null,
      isScreenshot: Boolean(b.isScreenshot),
      isDocument: Boolean(b.isDocument),
      indexedAt: b.ts,
    };
  });

  const clusters: Array<PersonClusterRecord & { mediaIds: string[] }> = [
    {
      clusterId: 'demo-alice',
      name: 'Alice',
      entityType: 'human',
      coverFaceId: 'face-alice',
      coverFaceUrl: makeSceneSvg('Alice', '#4f46e5', '#1e1b4b', '#c7d2fe', 240, 240),
      faceCount: 3,
      hideMode: 'none',
      mediaIds: ['demo-jodhpur', 'demo-kyoto', 'demo-udaipur'],
    },
    {
      clusterId: 'demo-dev',
      name: 'Dev',
      entityType: 'human',
      coverFaceId: 'face-dev',
      coverFaceUrl: makeSceneSvg('Dev', '#0f766e', '#042f2e', '#99f6e4', 240, 240),
      faceCount: 2,
      hideMode: 'none',
      mediaIds: ['demo-zermatt', 'demo-saopaulo'],
    },
    {
      clusterId: 'demo-buddy',
      name: 'Buddy',
      entityType: 'pet',
      coverFaceId: 'face-buddy',
      coverFaceUrl: makeSceneSvg('Buddy', '#b45309', '#451a03', '#fde68a', 240, 240),
      faceCount: 1,
      hideMode: 'none',
      mediaIds: ['demo-jaipur-video'],
    },
  ];

  const albums: Array<AlbumRecord & { mediaIds: string[] }> = [
    {
      albumId: 'demo-album-travel',
      title: 'World Travel Highlights',
      description: 'Curated web showcase album',
      coverMediaId: 'demo-jodhpur',
      coverThumbUrl: items[0].previewUrl,
      sortMode: 'date_desc',
      itemCount: 4,
      createdAt: Date.now() - 86_400_000,
      updatedAt: Date.now(),
      mediaIds: ['demo-jodhpur', 'demo-kyoto', 'demo-zermatt', 'demo-saopaulo'],
    },
  ];

  let updateStatus: UpdateStatus = {
    currentVersion: '0.1.1',
    state: 'up_to_date',
    latestVersion: '0.1.1',
    releaseNotes: 'FOTOSK v0.1.1 desktop builds are published on GitHub Releases.',
    downloadUrl: 'https://github.com/yoursexybhavya/google-photos-desktop-clone/releases/latest',
    error: null,
  };

  const listeners = new Set<() => void>();
  const notifyDrives = () => listeners.forEach((cb) => cb());

  const byId = (id: string) => items.find((i) => i.mediaId === id) ?? null;

  const getFilteredSorted = (filter: TimelineFilter = 'library') =>
    filterItems(items, filter).sort((a, b) => (b.captureTsUtc ?? 0) - (a.captureTsUtc ?? 0));

  const api: DesktopApi = {
    platform: 'darwin',
    isWindowFullscreen: async () => false,
    onWindowFullscreenChange: () => () => undefined,
    pingHelper: async () => ({ pong: true, xxh3Selfcheck: 'web-showcase-demo' }),
    getAppStatus: async () => ({
      platform: 'web (Vercel Demo Showcase)',
      appSupportDir: 'Browser Memory (Install FOTOSK macOS App for Local Disk)',
      libraryJournalMode: 'wal',
      vectorsJournalMode: 'wal',
      mediaCount: items.filter((i) => !i.isTrashed && !i.isArchived).length,
      volumesCount: 1,
      onlineVolumesCount: 1,
      resources: { gazetteerReady: true, basemapReady: true, arcFaceReady: true, mobileClipReady: true },
      helperStatus: { pong: true, xxh3Selfcheck: 'web-showcase-demo' },
    }),
    getMediaUrl: async (mediaId) => byId(mediaId)?.previewUrl ?? '',
    getTimelineBuckets: async (viewFilter = 'library') => {
      const sorted = getFilteredSorted(viewFilter);
      const buckets: TimelineBucket[] = [];
      let offset = 0;
      for (const item of sorted) {
        const { key, label } = bucketKeyFor(item.captureTsUtc);
        const existing = buckets.find((b) => b.bucketKey === key);
        if (existing) existing.count += 1;
        else buckets.push({ bucketKey: key, label, count: 1, startOffset: offset });
        offset += 1;
      }
      return buckets;
    },
    getTimelineLevelSummaries: async (level, viewFilter = 'library') => {
      const sorted = getFilteredSorted(viewFilter);
      const map = new Map<string, TimelineLevelSummary>();
      sorted.forEach((it, idx) => {
        const b = bucketKeyFor(it.captureTsUtc);
        const key = level === 'years' ? b.key.slice(0, 4) : b.key;
        const label = level === 'years' ? key : b.label;
        const cur = map.get(key);
        if (cur) cur.count += 1;
        else {
          map.set(key, {
            key,
            label,
            count: 1,
            startOffset: idx,
            firstMonthKey: b.key,
            coverThumbUrl: it.previewUrl,
          });
        }
      });
      return Array.from(map.values());
    },
    getTimelineRange: async (offset, limit, viewFilter = 'library') =>
      getFilteredSorted(viewFilter).slice(offset, offset + limit).map(toTimelineDescriptor),
    getMediaDetail: async (mediaId) => byId(mediaId),
    updateMediaMetadata: async (mediaId, input) => {
      const target = byId(mediaId);
      if (!target) return null;
      if (input.title !== undefined) target.title = input.title;
      if (input.caption !== undefined) target.caption = input.caption;
      if (input.keywords !== undefined) target.keywords = input.keywords;
      if (input.dateOffsetSec !== undefined) {
        const delta = input.dateOffsetSec - target.dateOffsetSec;
        target.dateOffsetSec = input.dateOffsetSec;
        if (target.captureTsUtc !== null) target.captureTsUtc += delta * 1000;
      }
      notifyDrives();
      return { ...target };
    },
    extractMediaLocation: async () => ({ found: false, candidate: null }),
    setMediaLocation: async (mediaId, input) => {
      const target = byId(mediaId);
      if (!target) return null;
      target.gpsLat = input.lat;
      target.gpsLon = input.lon;
      target.geoSource = input.source ?? 'manual';
      if (input.placeLabel) target.placeCity = input.placeLabel;
      notifyDrives();
      return { ...target };
    },
    clearMediaLocation: async (mediaId) => {
      const target = byId(mediaId);
      if (!target) return null;
      target.gpsLat = null;
      target.gpsLon = null;
      target.placeCity = null;
      target.placeRegion = null;
      target.placeCountry = null;
      notifyDrives();
      return { ...target };
    },
    copyMediaImage: async () => ({ ok: true, source: 'cached_preview' }),
    downloadMediaItem: async () => ({ ok: false, message: 'Download the macOS desktop app to export originals.' }),
    revealInFinder: async () => ({ ok: false, message: 'Reveal in Finder is available in the macOS desktop app.' }),
    setFavorite: async (mediaIds, value) => {
      let c = 0;
      for (const id of mediaIds) {
        const m = byId(id);
        if (m) {
          m.isFavorite = value;
          c++;
        }
      }
      notifyDrives();
      return c;
    },
    setArchived: async (mediaIds, value) => {
      let c = 0;
      for (const id of mediaIds) {
        const m = byId(id);
        if (m) {
          m.isArchived = value;
          c++;
        }
      }
      notifyDrives();
      return c;
    },
    setTrashed: async (mediaIds, value) => {
      let c = 0;
      for (const id of mediaIds) {
        const m = byId(id);
        if (m) {
          m.isTrashed = value;
          c++;
        }
      }
      notifyDrives();
      return c;
    },
    listAlbums: async () =>
      albums.map((a) => ({
        albumId: a.albumId,
        title: a.title,
        description: a.description,
        coverMediaId: a.coverMediaId,
        coverThumbUrl: a.coverMediaId ? byId(a.coverMediaId)?.previewUrl ?? a.coverThumbUrl : a.coverThumbUrl,
        sortMode: a.sortMode,
        itemCount: a.mediaIds.length,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      })),
    createAlbum: async (title, description, initialMediaIds = []) => {
      const id = `demo-album-${Date.now()}`;
      albums.unshift({
        albumId: id,
        title: title.trim() || 'Untitled Album',
        description: description ?? null,
        coverMediaId: initialMediaIds[0] ?? null,
        coverThumbUrl: initialMediaIds[0] ? byId(initialMediaIds[0])?.previewUrl ?? null : null,
        sortMode: 'date_asc',
        itemCount: initialMediaIds.length,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        mediaIds: [...initialMediaIds],
      });
      return id;
    },
    renameAlbum: async (albumId, title) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (a && title.trim()) a.title = title.trim();
    },
    deleteAlbum: async (albumId) => {
      const idx = albums.findIndex((x) => x.albumId === albumId);
      if (idx >= 0) albums.splice(idx, 1);
    },
    setAlbumCover: async (albumId, coverMediaId) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (a) a.coverMediaId = coverMediaId;
    },
    setAlbumSort: async (albumId, sortMode: AlbumSortMode) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (a) a.sortMode = sortMode;
    },
    addItemsToAlbum: async (albumId, mediaIds) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (!a) return 0;
      let added = 0;
      for (const id of mediaIds) {
        if (!a.mediaIds.includes(id)) {
          a.mediaIds.push(id);
          added++;
        }
      }
      return added;
    },
    removeItemsFromAlbum: async (albumId, mediaIds) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (!a) return 0;
      const before = a.mediaIds.length;
      a.mediaIds = a.mediaIds.filter((id) => !mediaIds.includes(id));
      return before - a.mediaIds.length;
    },
    getAlbumItems: async (albumId) => {
      const a = albums.find((x) => x.albumId === albumId);
      if (!a) return [];
      return a.mediaIds.map((id) => byId(id)).filter((x): x is DemoItem => Boolean(x)).map(toTimelineDescriptor);
    },
    getSmartCollectionCounts: async (): Promise<SmartCollectionCounts> => ({
      favorites: filterItems(items, 'favorites').length,
      videos: filterItems(items, 'videos').length,
      screenshots: filterItems(items, 'screenshots').length,
      documents: filterItems(items, 'documents').length,
      recentlyAdded: filterItems(items, 'library').length,
      archive: filterItems(items, 'archive').length,
      trash: filterItems(items, 'trash').length,
    }),
    pickExportDestination: async () => null,
    exportAlbum: async (_albumId, destDir) => ({ destDir, exportedCount: 0, apfsClonedCount: 0, copiedCount: 0, skippedOfflineCount: 0, exportedPaths: [] }),
    exportMedia: async (_mediaIds, destDir) => ({ destDir, exportedCount: 0, apfsClonedCount: 0, copiedCount: 0, skippedOfflineCount: 0, exportedPaths: [] }),
    getMapConfig: async () => ({
      pmtilesUrl: null,
      satelliteTileUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      streetTileUrl: 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
      glyphsUrl: null,
      attributionText: 'FOTOSK Web Preview · World Imagery & Carto Voyager',
      hasOfflineAssets: false,
      offlineOnly: false,
    }),
    getMapCityLabels: async () =>
      items
        .filter((i) => i.placeCity && i.gpsLat !== null && i.gpsLon !== null)
        .map((i, idx) => ({
          geonameId: 1000 + idx,
          name: i.placeCity!,
          region: i.placeRegion ?? '',
          country: i.placeCountry ?? '',
          lat: i.gpsLat!,
          lon: i.gpsLon!,
          population: 1000000,
        })),
    searchLocations: async (query, limit = 8) => {
      const q = query.trim().toLowerCase();
      return items
        .filter((i) => i.placeCity && i.placeCity.toLowerCase().includes(q))
        .slice(0, limit)
        .map((i) => ({
          name: i.placeCity!,
          subtitle: [i.placeRegion, i.placeCountry].filter(Boolean).join(', '),
          lat: i.gpsLat!,
          lon: i.gpsLon!,
          source: 'library' as const,
        }));
    },
    getPlaceClusters: async (bounds) =>
      items
        .filter((i) => !i.isTrashed && !i.isArchived && inBounds(i.gpsLat, i.gpsLon, bounds))
        .map((i) => ({
          cellId: i.mediaId,
          lat: i.gpsLat!,
          lon: i.gpsLon!,
          count: 1,
          coverMediaId: i.mediaId,
          coverThumbUrl: i.previewUrl,
          hasEstimated: false,
        })),
    getViewportPlacesItems: async (bounds, _inc, limit = 120): Promise<PlacesTimelineItem[]> =>
      items
        .filter((i) => !i.isTrashed && !i.isArchived && inBounds(i.gpsLat, i.gpsLon, bounds))
        .slice(0, limit)
        .map((i) => ({ ...toTimelineDescriptor(i), lat: i.gpsLat!, lon: i.gpsLon!, geoSource: i.geoSource })),
    getPlacesDirectory: async () =>
      items
        .filter((i) => !i.isTrashed && !i.isArchived && i.placeCity && i.gpsLat !== null && i.gpsLon !== null)
        .map((i) => ({
          country: i.placeCountry ?? '',
          region: i.placeRegion ?? '',
          city: i.placeCity!,
          count: 1,
          lat: i.gpsLat!,
          lon: i.gpsLon!,
          coverThumbUrl: i.previewUrl,
        })),
    getCityItems: async (_country, city) =>
      items
        .filter((i) => i.placeCity === city && i.gpsLat !== null && i.gpsLon !== null)
        .map((i) => ({ ...toTimelineDescriptor(i), lat: i.gpsLat!, lon: i.gpsLon!, geoSource: i.geoSource })),
    runEstimatedLocations: async () => ({ temporalCount: 0, folderCount: 0 }),
    listPersonClusters: async (showPets = false, includeHidden = false) =>
      clusters.filter((c) => (showPets || c.entityType === 'human') && (includeHidden || c.hideMode !== 'blocked')),
    getMergeCandidates: async (clusterId) =>
      clusters.filter((c) => c.clusterId !== clusterId).map((c) => ({ ...c, similarity: 0.72 })),
    reclusterFaces: async () => ({ clustersCount: clusters.length, facesAssigned: 6 }),
    getPersonMedia: async (clusterId) => {
      const c = clusters.find((x) => x.clusterId === clusterId);
      if (!c) return [];
      return c.mediaIds.map((id) => byId(id)).filter((x): x is DemoItem => Boolean(x)).map(toTimelineDescriptor);
    },
    getPersonFaces: async (clusterId) => {
      const c = clusters.find((x) => x.clusterId === clusterId);
      if (!c) return [];
      return c.mediaIds.map((id) => ({
        faceId: `face-${id}`,
        mediaId: id,
        filename: byId(id)?.filename ?? `${id}.jpg`,
        qualityScore: 0.94,
        faceUrl: c.coverFaceUrl ?? '',
      }));
    },
    renamePersonCluster: async (clusterId, name) => {
      const c = clusters.find((x) => x.clusterId === clusterId);
      if (c) c.name = name.trim();
      return { status: 'renamed', clusterId };
    },
    mergePersonClusters: async (sourceId, targetId) => {
      const s = clusters.find((x) => x.clusterId === sourceId);
      const t = clusters.find((x) => x.clusterId === targetId);
      if (s && t) {
        t.mediaIds = Array.from(new Set([...t.mediaIds, ...s.mediaIds]));
        t.faceCount = t.mediaIds.length;
        const idx = clusters.indexOf(s);
        if (idx >= 0) clusters.splice(idx, 1);
      }
    },
    mergePersonClustersBatch: async (sourceIds, targetId) => {
      for (const sid of sourceIds) {
        if (sid !== targetId) await api.mergePersonClusters(sid, targetId);
      }
    },
    splitFacesFromCluster: async () => null,
    setPersonHideMode: async (clusterId, hideMode) => {
      const c = clusters.find((x) => x.clusterId === clusterId);
      if (c) c.hideMode = hideMode;
    },
    scanFaces: async () => ({ processed: 6, facesDetected: 6, clustersCount: clusters.length }),
    getFaceScanStatus: async () => ({
      running: false,
      totalOnlineEligible: items.length,
      scannedOnline: items.length,
      remainingOnline: 0,
      unscannedOffline: 0,
      facesTotal: 6,
      clustersTotal: clusters.length,
      processedInRun: items.length,
      facesInRun: 6,
      lastError: null,
    }),
    startFaceScan: async () => api.getFaceScanStatus(),
    stopFaceScan: async () => api.getFaceScanStatus(),
    resetFaceScan: async () => api.getFaceScanStatus(),
    onFaceScanProgress: () => () => undefined,
    getOfflineCacheStats: async () => ({
      totalEligible: items.length,
      cachedGrid: items.length,
      facesCached: 6,
      aiAnnotated: items.length,
      warming: false,
      warmProcessed: items.length,
      warmTotal: items.length,
    }),
    warmOfflineCache: async () => api.getOfflineCacheStats(),
    onOfflineCacheProgress: () => () => undefined,
    runTierAIndexing: async () => ({ processed: items.length, embedded: items.length, ocrFound: 2 }),
    searchMedia: async (query): Promise<SearchHit[]> => {
      const parsed = parseStructuredSearchQuery(query);
      const q = parsed.freeText.toLowerCase();
      return items
        .filter((it) => {
          if (it.isTrashed) return false;
          if (parsed.persons.length > 0) {
            const matchesPerson = parsed.persons.every((pn) =>
              clusters.some((c) => (c.name ?? '').toLowerCase().includes(pn.toLowerCase()) && c.mediaIds.includes(it.mediaId))
            );
            if (!matchesPerson) return false;
          }
          if (parsed.places.length > 0) {
            const locText = `${it.placeCity ?? ''} ${it.placeRegion ?? ''} ${it.placeCountry ?? ''}`.toLowerCase();
            if (!parsed.places.every((pl) => locText.includes(pl.toLowerCase()))) return false;
          }
          if (parsed.types.length > 0) {
            const ok = parsed.types.some(
              (t) =>
                (t === 'video' && it.mediaType === 'video') ||
                (t === 'photo' && it.mediaType !== 'video') ||
                (t === 'screenshot' && it.isScreenshot) ||
                (t === 'receipt' && it.docType === 'receipt')
            );
            if (!ok) return false;
          }
          if (parsed.years.length > 0) {
            const yr = it.captureTsUtc ? new Date(it.captureTsUtc).getUTCFullYear() : null;
            if (!yr || !parsed.years.includes(yr)) return false;
          }
          if (!q) return parsed.hasStructuredFilters;
          const hay = [
            it.filename,
            it.title ?? '',
            it.caption ?? '',
            it.aiCaption ?? '',
            it.ocrText ?? '',
            it.placeCity ?? '',
            it.placeCountry ?? '',
            ...it.labels,
            ...it.keywords,
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
        .map((it) => ({
          ...toTimelineDescriptor(it),
          score: 0.9,
          matchKind: 'fts' as const,
          snippet: it.caption ?? it.title ?? it.aiCaption,
        }));
    },
    probeAiProviders: async () => ({
      tierA: { visionAvailable: false, mobileClipVisionReady: true, mobileClipTextReady: true, annotatedCount: items.length },
      tierB: [],
      tierC: [],
    }),
    setPaidApiKey: async () => undefined,
    deletePaidApiKey: async () => undefined,
    estimateAiCost: async (provider, itemCount) => ({
      provider,
      model: 'gemini-2.5-flash',
      itemCount: itemCount ?? 0,
      sheetCount: 1,
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
      estimatedUsd: 0,
      requiresUserConfirmation: false,
    }),
    runTierBEnrichment: async () => ({ ok: true, provider: 'ollama', processed: 0, updated: 0, suggestedAlbums: [] }),
    runTierCEnrichment: async () => ({ ok: true, provider: 'gemini', processed: 0, updated: 0, suggestedAlbums: [] }),
    getExploreSummary: async () => {
      const catDefs: Array<{ key: ExploreCategoryKey; label: string; filter: TimelineFilter; query: string }> = [
        { key: 'documents', label: 'Documents & Text', filter: 'documents', query: 'receipt' },
        { key: 'receipts', label: 'Receipts & Invoices', filter: 'documents', query: 'receipt' },
        { key: 'screenshots', label: 'Screenshots', filter: 'screenshots', query: 'screenshot' },
        { key: 'videos', label: 'Videos', filter: 'videos', query: 'type:video' },
        { key: 'places', label: 'Mapped Places', filter: 'library', query: 'travel' },
        { key: 'favorites', label: 'Favorites', filter: 'favorites', query: 'favorite' },
      ];
      return {
        categories: catDefs.map((c) => {
          const list = c.key === 'places' ? items.filter((i) => i.gpsLat !== null) : filterItems(items, c.filter);
          return {
            key: c.key,
            label: c.label,
            count: list.length,
            coverThumbUrl: list[0]?.previewUrl ?? null,
            query: c.query,
          };
        }),
        topTags: [
          { tag: 'travel', count: 5 },
          { tag: 'sunset', count: 2 },
          { tag: 'heritage', count: 2 },
        ],
        suggestedAlbums: [{ title: 'Travel', count: 5, mediaIds: ['demo-jodhpur', 'demo-kyoto', 'demo-zermatt', 'demo-saopaulo', 'demo-jaipur-video'] }],
      };
    },
    getExploreCategoryItems: async (categoryKey): Promise<ExploreCategoryItemsResult> => {
      const list =
        categoryKey === 'places'
          ? items.filter((i) => !i.isTrashed && !i.isArchived && i.gpsLat !== null)
          : categoryKey === 'receipts'
            ? items.filter((i) => i.docType === 'receipt')
            : filterItems(items, categoryKey === 'documents' ? 'documents' : categoryKey === 'screenshots' ? 'screenshots' : categoryKey === 'videos' ? 'videos' : 'favorites');
      return {
        key: categoryKey,
        label: categoryKey.charAt(0).toUpperCase() + categoryKey.slice(1),
        totalCount: list.length,
        items: list.map(toTimelineDescriptor),
      };
    },
    askPhotos: async (question) => {
      const citations = await api.searchMedia(question);
      return {
        question,
        mode: 'offline_rag',
        answer:
          citations.length > 0
            ? `Found ${citations.length} matching photo(s) locally for "${question}".`
            : `No local photos matched "${question}" in this web demo.`,
        citations,
      };
    },
    runDedupeScan: async () => ({ exactGroups: 0, nearGroups: 0, pngRejectedPairs: 0 }),
    listDuplicateGroups: async () => [],
    keepDuplicatePick: async () => undefined,
    listDrives: async () => ({
      volumes: [
        { volumeId: 'demo-vol', displayName: 'FOTOSK Web Showcase', fsType: 'apfs', isExternal: false, isReadOnly: true, lastMountPath: '/WebShowcase', totalBytes: 128e9, isOnline: true, lastSeenAt: Date.now() },
      ],
      watchRoots: [
        { rootId: 'demo-root', volumeId: 'demo-vol', relativeRootPath: 'WebDemo', label: 'Web Showcase (8 curated items)', autoScan: true, lastScanAt: Date.now(), mediaCount: items.length, offlineCount: 0 },
      ],
    }),
    pickFolder: async () => null,
    addWatchRoot: async () => {
      throw new Error('Adding local folders requires the FOTOSK macOS desktop app.');
    },
    scanWatchRoot: async () => ({ rootId: 'demo-root', volumeId: 'demo-vol', totalScanned: items.length, statMatched: items.length, movedMatched: 0, newlyIndexed: 0, markedMissing: 0, elapsedMs: 12 }),
    removeWatchRoot: async () => undefined,
    onDrivesUpdated: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    listConnectedDevicesForImport: async () => ({ devices: [], adbAvailable: false, adbHint: 'Desktop app required for USB device discovery.' }),
    planDriveArrange: async () => ({} as OrganizePlanPreview),
    executeDriveArrange: async () => ({} as OrganizeJobRecord),
    planDeviceImport: async () => ({} as OrganizePlanPreview),
    executeDeviceImport: async () => ({} as OrganizeJobRecord),
    cancelOrganizeJob: async () => undefined,
    listOrganizeJobs: async () => [],
    undoOrganizeJob: async () => ({ restoredCount: 0, skippedMismatch: 0 }),
    onOrganizeProgress: () => () => undefined,
    getUpdateStatus: async () => updateStatus,
    checkForUpdates: async () => {
      updateStatus = { ...updateStatus, state: 'up_to_date', latestVersion: '0.1.1' };
      return updateStatus;
    },
    installUpdate: async () => false,
    onUpdateStatus: () => () => undefined,
  };

  window.gphotos = api;
}

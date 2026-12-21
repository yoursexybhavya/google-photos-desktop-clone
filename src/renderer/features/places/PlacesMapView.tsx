import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibreWorkerSource from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';
import {
  addProtocol,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type {
  LocationSearchHit,
  MapBounds,
  MapConfig,
  PlaceCluster,
  PlaceDirectoryEntry,
  PlacesTimelineItem,
} from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';
import { isPointVisibleOnGlobe } from './globe-visibility';

export interface MapJumpTarget {
  lat: number;
  lon: number;
  zoom?: number;
  mediaId?: string;
  nonce: number;
}

interface PlacesMapViewProps {
  onBack?: () => void;
  focusTarget?: MapJumpTarget | null;
  onJumpToMap?: (target: { lat: number; lon: number; zoom?: number; mediaId?: string }) => void;
}

let mapBootstrapped = false;
function ensureMapLibreReady(): void {
  if (mapBootstrapped) return;
  const workerBlob = new Blob([maplibreWorkerSource], { type: 'text/javascript' });
  setWorkerUrl(URL.createObjectURL(workerBlob));
  const protocol = new Protocol();
  addProtocol('pmtiles', protocol.tile);
  mapBootstrapped = true;
}

const WORLD_BOUNDS: MapBounds = { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 };

interface StarPoint {
  cx: number;
  cy: number;
  r: number;
  o: number;
}

const STARFIELD: StarPoint[] = Array.from({ length: 140 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
  const s2 = Math.sin(i * 78.233 + 1.9191) * 29432.1357;
  const s3 = Math.sin(i * 39.425 + 7.77) * 19191.42;
  return {
    cx: Number(((s1 - Math.floor(s1)) * 100).toFixed(2)),
    cy: Number(((s2 - Math.floor(s2)) * 100).toFixed(2)),
    r: Number((0.45 + (s3 - Math.floor(s3)) * 0.95).toFixed(2)),
    o: Number((0.28 + (s3 - Math.floor(s3)) * 0.62).toFixed(2)),
  };
});

function buildAppleSatelliteGlobeStyle(mapConfig: MapConfig): StyleSpecification {
  const sources: StyleSpecification['sources'] = {
    apple_satellite: {
      type: 'raster',
      tiles: [mapConfig.satelliteTileUrl],
      tileSize: 256, // Receives 512x512 Retina JPEG tiles for sharp 2x DPR clarity
      minzoom: 0,
      maxzoom: 19,
    },
  };

  if (mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl) {
    sources.naturalearth = {
      type: 'vector',
      url: `pmtiles://${mapConfig.pmtilesUrl}`,
    };
  }

  const layers: StyleSpecification['layers'] = [];

  if (mapConfig.offlineOnly) {
    layers.push({ id: 'offline-ocean', type: 'background', paint: { 'background-color': '#0b1e34' } });
  }

  if (sources.naturalearth) {
    layers.push(
      {
        id: 'countries-fill',
        type: 'fill',
        source: 'naturalearth',
        'source-layer': 'countries',
        paint: { 'fill-color': '#183042', 'fill-opacity': mapConfig.offlineOnly ? 1 : 0.01 },
      },
      {
        id: 'countries-border',
        type: 'line',
        source: 'naturalearth',
        'source-layer': 'countries',
        paint: {
          'line-color': '#497396',
          'line-opacity': mapConfig.offlineOnly ? 0.9 : 0.0,
          'line-width': 1,
        },
      }
    );
  }

  layers.push({
    id: 'apple-satellite-layer',
    type: 'raster',
    source: 'apple_satellite',
    paint: {
      'raster-opacity': 1,
      'raster-fade-duration': 180,
      'raster-resampling': 'linear',
    },
  });

  return {
    version: 8,
    projection: { type: 'globe' },
    sky: {
      'sky-color': 'rgba(0, 0, 0, 0)',
      'horizon-color': '#5ea3ff',
      'fog-color': '#0b1e3b',
      'sky-horizon-blend': 0.55,
      'horizon-fog-blend': 0.65,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.96, 4.5, 0.68, 6.5, 0],
    },
    ...(mapConfig.glyphsUrl ? { glyphs: mapConfig.glyphsUrl } : {}),
    sources,
    layers,
  };
}

function buildVectorMapStyle(mapConfig: MapConfig): StyleSpecification {
  const sources: StyleSpecification['sources'] = {};
  if (mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl) {
    sources.naturalearth = {
      type: 'vector',
      url: `pmtiles://${mapConfig.pmtilesUrl}`,
    };
  }
  if (mapConfig.streetTileUrl) {
    sources.street_raster = {
      type: 'raster',
      tiles: [mapConfig.streetTileUrl],
      tileSize: 256,
      minzoom: 0,
      maxzoom: 19,
    };
  }

  const layers: StyleSpecification['layers'] = [
    { id: 'vector-bg', type: 'background', paint: { 'background-color': '#d8e7f4' } },
  ];

  if (sources.naturalearth) {
    layers.push(
      {
        id: 'countries-fill',
        type: 'fill',
        source: 'naturalearth',
        'source-layer': 'countries',
        paint: { 'fill-color': '#eef2f6' },
      },
      {
        id: 'countries-border',
        type: 'line',
        source: 'naturalearth',
        'source-layer': 'countries',
        paint: { 'line-color': '#9ab0c4', 'line-width': 1 },
      }
    );
  }

  if (sources.street_raster) {
    layers.push({
      id: 'street-raster-layer',
      type: 'raster',
      source: 'street_raster',
      paint: { 'raster-opacity': 1, 'raster-fade-duration': 180 },
    });
  }

  return {
    version: 8,
    projection: { type: 'mercator' },
    ...(mapConfig.glyphsUrl ? { glyphs: mapConfig.glyphsUrl } : {}),
    sources,
    layers,
  };
}

type PlacesViewMode = 'map' | 'satellite' | 'grid';

interface DeclusteredPin {
  lat: number;
  lon: number;
  count: number;
  coverMediaId: string;
  coverThumbUrl: string;
}

function declusterForScreen(
  map: MapLibreMap,
  raw: PlaceCluster[],
  isGlobe: boolean,
  minDistancePx = 62
): DeclusteredPin[] {
  if (raw.length === 0) return [];
  const center = map.getCenter();
  const zoom = map.getZoom();
  const visible = isGlobe
    ? raw.filter((c) => isPointVisibleOnGlobe(center.lat, center.lng, zoom, c.lat, c.lon))
    : raw;
  if (visible.length === 0) return [];

  const sorted = [...visible].sort((a, b) => b.count - a.count);
  const placed: Array<DeclusteredPin & { px: number; py: number }> = [];

  for (const c of sorted) {
    const pt = map.project([c.lon, c.lat]);
    let parent: (DeclusteredPin & { px: number; py: number }) | null = null;
    for (const existing of placed) {
      const dx = pt.x - existing.px;
      const dy = pt.y - existing.py;
      if (dx * dx + dy * dy < minDistancePx * minDistancePx) {
        parent = existing;
        break;
      }
    }
    if (parent) {
      parent.count += c.count;
    } else {
      placed.push({
        lat: c.lat,
        lon: c.lon,
        count: c.count,
        coverMediaId: c.coverMediaId,
        coverThumbUrl: c.coverThumbUrl,
        px: pt.x,
        py: pt.y,
      });
    }
    if (placed.length >= 48) break;
  }

  return placed;
}

export function PlacesMapView({ onBack, focusTarget, onJumpToMap }: PlacesMapViewProps): React.ReactElement {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const clustersRef = useRef<PlaceCluster[]>([]);
  const moveRafRef = useRef<number | null>(null);
  const didInitialFitRef = useRef(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const [viewMode, setViewMode] = useState<PlacesViewMode>('satellite');
  const viewModeRef = useRef<PlacesViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const appliedMapStyleRef = useRef<'map' | 'satellite'>('satellite');

  const [mapConfig, setMapConfig] = useState<MapConfig | null>(null);
  const [clusters, setClusters] = useState<PlaceCluster[]>([]);
  const [bearingDeg, setBearingDeg] = useState(0);
  const [zoomLevel, setZoomLevel] = useState(2.3);
  const [showLegal, setShowLegal] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchResults, setSearchResults] = useState<LocationSearchHit[]>([]);

  const [byPlaceOpen, setByPlaceOpen] = useState(false);
  const [placeSort, setPlaceSort] = useState<'name' | 'count'>('name');
  const [placeFilter, setPlaceFilter] = useState('');
  const [placeDirectory, setPlaceDirectory] = useState<PlaceDirectoryEntry[]>([]);
  const [selectedPlace, setSelectedPlace] = useState<PlaceDirectoryEntry | null>(null);
  const [selectedPlaceItems, setSelectedPlaceItems] = useState<PlacesTimelineItem[]>([]);
  const [placeRenderCap, setPlaceRenderCap] = useState(120);
  const [loadingPlaceItems, setLoadingPlaceItems] = useState(false);
  const byPlaceOpenRef = useRef(byPlaceOpen);
  byPlaceOpenRef.current = byPlaceOpen;
  const placeDirLenRef = useRef(placeDirectory.length);
  placeDirLenRef.current = placeDirectory.length;

  const [lightboxState, setLightboxState] = useState<{ items: PlacesTimelineItem[]; activeId: string } | null>(null);

  useEffect(() => {
    void window.gphotos?.getMapConfig().then(setMapConfig);
  }, []);

  const refreshDirectory = useCallback(async () => {
    if (!window.gphotos) return;
    try {
      const list = await window.gphotos.getPlacesDirectory(false);
      setPlaceDirectory(list);
    } catch {
      // ignore directory errors cleanly
    }
  }, []);

  useEffect(() => {
    if ((byPlaceOpen || viewMode === 'grid') && placeDirectory.length === 0) {
      void refreshDirectory();
    }
  }, [byPlaceOpen, viewMode, placeDirectory.length, refreshDirectory]);

  const sortedPlaces = useMemo(() => {
    const q = placeFilter.trim().toLowerCase();
    const filtered = q
      ? placeDirectory.filter(
          (p) =>
            p.city.toLowerCase().includes(q) ||
            p.region.toLowerCase().includes(q) ||
            p.country.toLowerCase().includes(q)
        )
      : placeDirectory;
    return [...filtered].sort((a, b) => {
      if (placeSort === 'name') {
        const cmp = a.city.localeCompare(b.city, undefined, { sensitivity: 'base' });
        if (cmp !== 0) return cmp;
        return a.country.localeCompare(b.country, undefined, { sensitivity: 'base' });
      }
      if (b.count !== a.count) return b.count - a.count;
      return a.city.localeCompare(b.city, undefined, { sensitivity: 'base' });
    });
  }, [placeDirectory, placeFilter, placeSort]);

  const handleOpenPlaceEntry = async (entry: PlaceDirectoryEntry) => {
    setSelectedPlace(entry);
    setPlaceRenderCap(120);
    setLoadingPlaceItems(true);
    if (viewModeRef.current !== 'grid' && Number.isFinite(entry.lat) && Number.isFinite(entry.lon)) {
      mapRef.current?.flyTo({ center: [entry.lon, entry.lat], zoom: 12.2, duration: 900 });
    }
    try {
      if (window.gphotos) {
        const list = await window.gphotos.getCityItems(entry.country, entry.city, false, entry.region);
        setSelectedPlaceItems(list);
      }
    } finally {
      setLoadingPlaceItems(false);
    }
  };

  const refreshClusters = useCallback(async () => {
    const map = mapRef.current;
    if (!map || !window.gphotos) return;
    const z = map.getZoom();
    setZoomLevel(z);
    // At low globe zooms (<4.5), MapLibre's viewport bounds cover the full visible hemisphere safely via WORLD_BOUNDS
    const b = map.getBounds();
    const bounds: MapBounds =
      z < 4.5
        ? WORLD_BOUNDS
        : {
            minLat: Math.max(-85, b.getSouth()),
            maxLat: Math.min(85, b.getNorth()),
            minLon: Math.max(-180, b.getWest()),
            maxLon: Math.min(180, b.getEast()),
          };
    const cls = await window.gphotos.getPlaceClusters(bounds, z, false);
    setClusters(cls);
  }, []);

  // Refresh pins live whenever library metadata or manual location coordinates mutate
  useEffect(() => {
    return window.gphotos?.onDrivesUpdated(() => {
      void refreshClusters();
      if (placeDirLenRef.current > 0 || byPlaceOpenRef.current || viewModeRef.current === 'grid') {
        void refreshDirectory();
      }
    });
  }, [refreshClusters, refreshDirectory]);

  const syncMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;

    const pins = declusterForScreen(map, clustersRef.current, viewModeRef.current === 'satellite', 62);
    for (const m of markersRef.current) m.remove();

    markersRef.current = pins.map((pin) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('data-testid', 'map-cluster-marker');
      el.className = 'map-cluster-marker';
      el.title = `${pin.count.toLocaleString()} photo${pin.count === 1 ? '' : 's'} · ${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)}`;

      const countBadge =
        pin.count > 1 ? `<span class="cluster-count tnum">${pin.count.toLocaleString()}</span>` : '';
      el.innerHTML = `<span class="mcm-card"><img src="${pin.coverThumbUrl}" alt="" />${countBadge}</span>`;

      el.onclick = () => {
        if (el.classList.contains('maplibregl-marker-covered') || el.classList.contains('is-backside-culled')) return;
        if (viewModeRef.current === 'satellite') {
          const center = map.getCenter();
          if (!isPointVisibleOnGlobe(center.lat, center.lng, map.getZoom(), pin.lat, pin.lon)) return;
        }

        const z = map.getZoom();
        if (pin.count > 1 && z < 17.5) {
          map.easeTo({ center: [pin.lon, pin.lat], zoom: Math.min(19.2, z + 3.2), duration: 500 });
          return;
        }
        if (!window.gphotos) return;
        const pad = z >= 17 ? 0.002 : 0.03;
        void window.gphotos
          .getViewportPlacesItems(
            {
              minLat: pin.lat - pad,
              maxLat: pin.lat + pad,
              minLon: pin.lon - pad,
              maxLon: pin.lon + pad,
            },
            false,
            120,
            0
          )
          .then((items) => {
            const list = items.length > 0 ? items : [];
            const activeId = list.some((i) => i.id === pin.coverMediaId) ? pin.coverMediaId : (list[0]?.id ?? pin.coverMediaId);
            setLightboxState({ items: list, activeId });
          });
      };

      return new Marker({ element: el, anchor: 'bottom', opacityWhenCovered: 0 })
        .setLngLat([pin.lon, pin.lat])
        .addTo(map);
    });
  }, []);

  const updateHorizonVisibility = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (viewModeRef.current !== 'satellite') {
      for (const marker of markersRef.current) {
        marker.getElement().classList.remove('is-backside-culled');
      }
      return;
    }
    const center = map.getCenter();
    const zoom = map.getZoom();
    for (const marker of markersRef.current) {
      const ll = marker.getLngLat();
      const visible = isPointVisibleOnGlobe(center.lat, center.lng, zoom, ll.lat, ll.lng);
      marker.getElement().classList.toggle('is-backside-culled', !visible);
    }
  }, []);

  // Initialize MapLibre 3D Globe + Apple Satellite map
  useEffect(() => {
    if (!mapContainerRef.current || !mapConfig) return;
    ensureMapLibreReady();

    const initialMode: 'map' | 'satellite' = viewModeRef.current === 'map' ? 'map' : 'satellite';
    appliedMapStyleRef.current = initialMode;

    const initialCenter: [number, number] = focusTarget
      ? [focusTarget.lon, focusTarget.lat]
      : [73.0, 26.25];
    const initialZoom = focusTarget?.zoom ?? 2.35;

    const map = new MapLibreMap({
      container: mapContainerRef.current,
      style: initialMode === 'map' ? buildVectorMapStyle(mapConfig) : buildAppleSatelliteGlobeStyle(mapConfig),
      center: initialCenter,
      zoom: initialZoom,
      minZoom: 1.2,
      maxZoom: 20.5,
      attributionControl: false,
      canvasContextAttributes: { alpha: true, antialias: true },
    });
    mapRef.current = map;

    const syncInitial = async () => {
      if (!didInitialFitRef.current && !focusTarget && window.gphotos) {
        const globalCls = await window.gphotos.getPlaceClusters(WORLD_BOUNDS, 2, false);
        didInitialFitRef.current = true;
        if (globalCls.length > 0 && mapRef.current === map) {
          // Center globe nicely over the user's primary cluster hemisphere while preserving iconic 3D globe framing
          const top = [...globalCls].sort((a, b) => b.count - a.count)[0];
          map.jumpTo({ center: [top.lon, top.lat], zoom: 2.35 });
        }
      }
      await refreshClusters();
    };

    const scheduleHorizonRaf = () => {
      if (moveRafRef.current !== null) return;
      moveRafRef.current = requestAnimationFrame(() => {
        moveRafRef.current = null;
        updateHorizonVisibility();
      });
    };

    const onMoveEnd = () => {
      updateHorizonVisibility();
      void refreshClusters();
    };
    const onRotate = () => {
      setBearingDeg(map.getBearing());
    };
    const onZoom = () => {
      setZoomLevel(map.getZoom());
    };

    void syncInitial();
    map.on('load', syncInitial);
    map.on('move', scheduleHorizonRaf);
    map.on('moveend', onMoveEnd);
    map.on('rotate', onRotate);
    map.on('zoom', onZoom);

    return () => {
      if (moveRafRef.current !== null) {
        cancelAnimationFrame(moveRafRef.current);
        moveRafRef.current = null;
      }
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [mapConfig, refreshClusters, updateHorizonVisibility]);

  // Switch Map <-> Satellite without destroying the WebGL instance
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapConfig || viewMode === 'grid') return;
    if (appliedMapStyleRef.current !== viewMode) {
      appliedMapStyleRef.current = viewMode;
      const center = map.getCenter();
      const zoom = map.getZoom();
      const bearing = map.getBearing();
      const pitch = map.getPitch();
      map.setStyle(viewMode === 'satellite' ? buildAppleSatelliteGlobeStyle(mapConfig) : buildVectorMapStyle(mapConfig));
      map.once('style.load', () => {
        if (mapRef.current !== map) return;
        if (appliedMapStyleRef.current !== viewModeRef.current) return;
        map.jumpTo({ center, zoom, bearing, pitch });
        updateHorizonVisibility();
        syncMarkers();
      });
    }
    requestAnimationFrame(() => {
      if (mapRef.current === map) map.resize();
    });
  }, [viewMode, mapConfig, updateHorizonVisibility, syncMarkers]);

  // Fly smoothly to explicit focus target requested from Photo InfoPanel ("Open on Map")
  useEffect(() => {
    if (!focusTarget || !mapRef.current) return;
    didInitialFitRef.current = true;
    if (viewModeRef.current === 'grid') {
      setViewMode('satellite');
    }
    mapRef.current.flyTo({
      center: [focusTarget.lon, focusTarget.lat],
      zoom: focusTarget.zoom ?? 17,
      duration: 900,
    });
  }, [focusTarget]);

  // Sync declustered Apple-style thumbnail callout markers whenever cluster data refreshes
  useEffect(() => {
    clustersRef.current = clusters;
    syncMarkers();
  }, [clusters, syncMarkers]);

  // Live location & coordinate search
  useEffect(() => {
    if (!searchOpen || !window.gphotos) return;
    let cancelled = false;
    void window.gphotos.searchLocations(searchQuery, 10).then((hits) => {
      if (!cancelled) setSearchResults(hits);
    });
    return () => {
      cancelled = true;
    };
  }, [searchQuery, searchOpen]);

  // Dismiss search popover & legal popover on outside click
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const handleSelectHit = (hit: LocationSearchHit) => {
    setSearchQuery(hit.name);
    setSearchOpen(false);
    const targetZoom = hit.source === 'coordinates' ? 17 : hit.source === 'library' ? 12 : 10;
    mapRef.current?.flyTo({ center: [hit.lon, hit.lat], zoom: targetZoom, duration: 950 });
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchResults.length > 0) {
      handleSelectHit(searchResults[0]);
    }
  };

  const handleBackClick = () => {
    if (viewMode === 'grid' && selectedPlace) {
      setSelectedPlace(null);
      setSelectedPlaceItems([]);
      return;
    }
    const map = mapRef.current;
    if (viewMode !== 'grid' && map && map.getZoom() > 4.2) {
      map.easeTo({ zoom: 2.35, bearing: 0, pitch: 0, duration: 600 });
    } else {
      onBack?.();
    }
  };

  const showStars = viewMode === 'satellite' && zoomLevel < 5.5;

  const renderSelectedPlace = (isGrid: boolean) =>
    selectedPlace && (
      <>
        <div className={isGrid ? 'places-grid-header' : 'abp-head'}>
          <button
            type="button"
            className={isGrid ? 'places-grid-back' : 'abp-back'}
            onClick={() => {
              setSelectedPlace(null);
              setSelectedPlaceItems([]);
            }}
          >
            <Icon name="chevronLeft" size={14} />
            All Places
          </button>
          <div className={isGrid ? 'places-grid-meta' : 'abp-place-meta'}>
            <strong>{selectedPlace.city}</strong>
            <small>
              {[selectedPlace.region, selectedPlace.country].filter(Boolean).join(', ')} ·{' '}
              {selectedPlace.count.toLocaleString()}
            </small>
          </div>
        </div>
        <div className={isGrid ? 'places-grid-photos' : 'abp-photos-grid'}>
          {loadingPlaceItems ? (
            <div className={isGrid ? 'empty-state' : 'abp-empty'}>Loading photos…</div>
          ) : selectedPlaceItems.length === 0 ? (
            <div className={isGrid ? 'empty-state' : 'abp-empty'}>No photos found for this place.</div>
          ) : (
            <>
              {selectedPlaceItems.slice(0, placeRenderCap).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={isGrid ? 'places-grid-tile' : 'abp-photo-tile'}
                  onClick={() => setLightboxState({ items: selectedPlaceItems, activeId: item.id })}
                >
                  <img src={item.thumbUrl} loading="lazy" alt="" />
                  {item.mediaType === 'video' && <span className="abp-video-badge">▶</span>}
                </button>
              ))}
              {selectedPlaceItems.length > placeRenderCap && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ gridColumn: '1 / -1', justifySelf: 'center', margin: '8px 0 4px' }}
                  onClick={() => setPlaceRenderCap((c) => c + 120)}
                >
                  Show {Math.min(120, selectedPlaceItems.length - placeRenderCap)} more (
                  {(selectedPlaceItems.length - placeRenderCap).toLocaleString()} remaining)
                </button>
              )}
            </>
          )}
        </div>
      </>
    );

  return (
    <div data-testid="places-view" className="places-view apple-maps-fullbleed">
      {/* Space starfield backdrop visible around the spherical 3D Earth at low zoom */}
      <svg
        className={`globe-starfield${showStars ? ' is-visible' : ''}`}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden
      >
        {STARFIELD.map((s, idx) => (
          <circle key={idx} cx={s.cx} cy={s.cy} r={s.r * 0.14} fill="#ffffff" opacity={s.o} />
        ))}
      </svg>

      {/* Full-bleed MapLibre 3D Globe + HD Apple/Google Satellite canvas */}
      <div
        ref={mapContainerRef}
        data-testid="places-map-container"
        className={`map-shell-full${viewMode === 'grid' ? ' is-hidden' : ''}`}
      />

      {/* 1. Top-Left Floating Glass Back (<) + Mode Switcher + By Place */}
      <button
        type="button"
        data-testid="map-back-btn"
        className="apple-glass-btn apple-back-btn"
        title={viewMode !== 'grid' && zoomLevel > 4.2 ? 'Zoom out to Globe' : 'Back to Photos'}
        onClick={handleBackClick}
        aria-label="Back"
      >
        <Icon name="chevronLeft" size={16} />
      </button>

      <div className="places-mode-pill" data-testid="places-mode-switcher" role="tablist" aria-label="Places view mode">
        <button
          type="button"
          role="tab"
          data-testid="places-mode-map"
          aria-selected={viewMode === 'map'}
          className={viewMode === 'map' ? 'is-active' : ''}
          onClick={() => setViewMode('map')}
        >
          Map
        </button>
        <button
          type="button"
          role="tab"
          data-testid="places-mode-satellite"
          aria-selected={viewMode === 'satellite'}
          className={viewMode === 'satellite' ? 'is-active' : ''}
          onClick={() => setViewMode('satellite')}
        >
          Satellite
        </button>
        <button
          type="button"
          role="tab"
          data-testid="places-mode-grid"
          aria-selected={viewMode === 'grid'}
          className={viewMode === 'grid' ? 'is-active' : ''}
          onClick={() => setViewMode('grid')}
        >
          Grid
        </button>
      </div>

      {viewMode !== 'grid' && (
        <>
          <button
            type="button"
            data-testid="map-by-place-btn"
            className={`apple-glass-pill apple-by-place-btn${byPlaceOpen ? ' is-open' : ''}`}
            onClick={() => setByPlaceOpen((v) => !v)}
            title="Sort & browse photos by place name"
          >
            <Icon name="places" size={14} />
            <span>By Place</span>
          </button>

          {byPlaceOpen && (
            <aside className="apple-by-place-drawer" data-testid="places-by-name-drawer" aria-label="Photos by Place Name">
              {selectedPlace ? (
                renderSelectedPlace(false)
              ) : (
                <>
                  <div className="abp-controls">
                    <input
                      type="search"
                      data-testid="by-place-filter"
                      value={placeFilter}
                      onChange={(e) => setPlaceFilter(e.target.value)}
                      placeholder="Filter place names…"
                      className="abp-filter"
                    />
                    <div className="abp-sort-tabs">
                      <button
                        type="button"
                        data-testid="by-place-sort-name"
                        className={placeSort === 'name' ? 'is-active' : ''}
                        onClick={() => setPlaceSort('name')}
                      >
                        Name A–Z
                      </button>
                      <button
                        type="button"
                        data-testid="by-place-sort-count"
                        className={placeSort === 'count' ? 'is-active' : ''}
                        onClick={() => setPlaceSort('count')}
                      >
                        Most Photos
                      </button>
                    </div>
                  </div>
                  <div className="abp-list">
                    {sortedPlaces.length === 0 ? (
                      <div className="abp-empty">No geotagged places match.</div>
                    ) : (
                      sortedPlaces.map((p, idx) => (
                        <button
                          key={`${p.country}-${p.region}-${p.city}-${idx}`}
                          type="button"
                          data-testid="by-place-row"
                          className="abp-row"
                          onClick={() => void handleOpenPlaceEntry(p)}
                        >
                          <img className="abp-thumb" src={p.coverThumbUrl} loading="lazy" alt="" />
                          <div className="abp-row-text">
                            <strong>{p.city}</strong>
                            <small>{[p.region, p.country].filter(Boolean).join(', ')}</small>
                          </div>
                          <span className="abp-count tnum">{p.count.toLocaleString()}</span>
                        </button>
                      ))
                    )}
                  </div>
                </>
              )}
            </aside>
          )}

          {/* 2. Top-Right Floating Glass Search */}
          <div ref={searchWrapRef} className="apple-search-anchor">
            <form onSubmit={handleSearchSubmit} className="apple-glass-pill apple-search-pill">
              <Icon name="search" size={14} />
              <input
                type="search"
                data-testid="map-search-input"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder="Search"
                aria-label="Search places or coordinates"
              />
            </form>

            {searchOpen && searchResults.length > 0 && (
              <div className="apple-search-popover" data-testid="map-search-results">
                {searchResults.map((hit, i) => (
                  <button
                    key={`${hit.source}-${hit.name}-${i}`}
                    type="button"
                    className="apple-search-row"
                    onClick={() => handleSelectHit(hit)}
                  >
                    <span className="asr-ic">
                      <Icon name={hit.source === 'coordinates' ? 'pin' : 'places'} size={14} />
                    </span>
                    <span className="asr-text">
                      <strong>{hit.name}</strong>
                      <small>{hit.subtitle}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 3 & 4. Bottom-Right Horizontal Pair: Compass (N) + Zoom Capsule (+/-) */}
          <div className="apple-bottomright-controls">
            <button
              type="button"
              data-testid="map-compass-btn"
              className="apple-glass-btn apple-compass-btn"
              title="Reset North"
              onClick={() => mapRef.current?.easeTo({ bearing: 0, pitch: 0, duration: 350 })}
              aria-label="Compass reset north"
            >
              <span
                className="compass-needle"
                style={{ transform: `rotate(${-bearingDeg}deg)` }}
              >
                N
              </span>
            </button>

            <div className="apple-glass-pill apple-zoom-capsule" role="group" aria-label="Map zoom">
              <button
                type="button"
                data-testid="map-zoom-in"
                title="Zoom in"
                onClick={() => mapRef.current?.zoomIn({ duration: 240 })}
                aria-label="Zoom in"
              >
                +
              </button>
              <span className="zoom-sep" aria-hidden />
              <button
                type="button"
                data-testid="map-zoom-out"
                title="Zoom out"
                onClick={() => mapRef.current?.zoomOut({ duration: 240 })}
                aria-label="Zoom out"
              >
                −
              </button>
            </div>
          </div>

          {/* 5. Bottom-Left Underlined Legal link + compact attribution popover */}
          <div className="apple-legal-anchor">
            <button
              type="button"
              data-testid="map-legal-btn"
              className="apple-legal-link"
              onClick={() => setShowLegal((v) => !v)}
            >
              Legal
            </button>
            {showLegal && mapConfig && (
              <div className="apple-legal-popover" role="dialog" aria-label="Map Legal Attribution">
                {mapConfig.attributionText}
              </div>
            )}
          </div>
        </>
      )}

      {viewMode === 'grid' && (
        <div className="places-grid-view" data-testid="places-grid-view">
          <div className="places-grid-header">
            <input
              type="search"
              data-testid="places-grid-filter"
              value={placeFilter}
              onChange={(e) => setPlaceFilter(e.target.value)}
              placeholder="Filter place names…"
              className="places-grid-filter"
            />
            <div className="places-grid-sort">
              <button
                type="button"
                className={placeSort === 'name' ? 'is-active' : ''}
                onClick={() => setPlaceSort('name')}
              >
                Name A–Z
              </button>
              <button
                type="button"
                className={placeSort === 'count' ? 'is-active' : ''}
                onClick={() => setPlaceSort('count')}
              >
                Most Photos
              </button>
            </div>
            <span className="places-grid-summary tnum">
              {sortedPlaces.length.toLocaleString()} {sortedPlaces.length === 1 ? 'place' : 'places'} ·{' '}
              {sortedPlaces.reduce((sum, p) => sum + p.count, 0).toLocaleString()} photos
            </span>
          </div>

          {selectedPlace ? (
            <div className="places-grid-drawer">
              {renderSelectedPlace(true)}
            </div>
          ) : (
            <div className="places-grid-cards">
              {sortedPlaces.length === 0 ? (
                <div className="empty-state">No geotagged places match.</div>
              ) : (
                sortedPlaces.map((p, idx) => (
                  <button
                    key={`${p.country}-${p.region}-${p.city}-${idx}`}
                    type="button"
                    className="places-grid-card"
                    onClick={() => void handleOpenPlaceEntry(p)}
                  >
                    <div className="places-grid-card-thumb">
                      <img src={p.coverThumbUrl} loading="lazy" alt="" />
                      <span className="places-grid-count tnum">{p.count.toLocaleString()}</span>
                    </div>
                    <div className="places-grid-card-meta">
                      <strong>{p.city}</strong>
                      <small>{[p.region, p.country].filter(Boolean).join(', ')}</small>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {lightboxState && (
        <LightboxModal
          mediaId={lightboxState.activeId}
          onClose={() => setLightboxState(null)}
          onNavigate={(delta) => {
            const idx = lightboxState.items.findIndex((i) => i.id === lightboxState.activeId);
            const next = idx >= 0 ? lightboxState.items[idx + delta] : undefined;
            if (next) setLightboxState((prev) => (prev ? { ...prev, activeId: next.id } : null));
          }}
          onMutated={() => {
            void refreshClusters();
            void refreshDirectory();
            if (selectedPlace) void handleOpenPlaceEntry(selectedPlace);
          }}
          onOpenOnMap={(target) => {
            setLightboxState(null);
            onJumpToMap?.(target);
          }}
        />
      )}
    </div>
  );
}

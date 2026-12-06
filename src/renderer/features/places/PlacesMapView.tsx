import React, { useCallback, useEffect, useRef, useState } from 'react';
import { addProtocol, GeoJSONSource, Map as MapLibreMap, Marker, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type { MapBounds, MapConfig, PlaceCluster, PlacesTimelineItem } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { PlacesDirectoryView } from './PlacesDirectoryView';

let pmtilesRegistered = false;
function ensurePmtilesProtocol(): void {
  if (pmtilesRegistered) return;
  const protocol = new Protocol();
  addProtocol('pmtiles', protocol.tile);
  pmtilesRegistered = true;
}

const WORLD_BOUNDS: MapBounds = { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 };

export function PlacesMapView(): React.ReactElement {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);

  const [mode, setMode] = useState<'map' | 'directory'>('map');
  const [includeEstimated, setIncludeEstimated] = useState(false);
  const [mapConfig, setMapConfig] = useState<MapConfig | null>(null);
  const [clusters, setClusters] = useState<PlaceCluster[]>([]);
  const [stripItems, setStripItems] = useState<PlacesTimelineItem[]>([]);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [estimating, setEstimating] = useState(false);

  const refreshViewport = useCallback(async (bounds: MapBounds, zoom: number, est: boolean) => {
    if (!window.gphotos) return;
    const [cls, items] = await Promise.all([
      window.gphotos.getPlaceClusters(bounds, zoom, est),
      window.gphotos.getViewportPlacesItems(bounds, est, 120, 0),
    ]);
    setClusters(cls);
    setStripItems(items);
  }, []);

  useEffect(() => {
    void window.gphotos?.getMapConfig().then(setMapConfig);
  }, []);

  // Initialize MapLibre GL map
  useEffect(() => {
    if (mode !== 'map' || !mapContainerRef.current || !mapConfig) return;
    ensurePmtilesProtocol();

    const style: StyleSpecification =
      mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl && mapConfig.glyphsUrl
        ? {
            version: 8,
            glyphs: mapConfig.glyphsUrl,
            sources: {
              naturalearth: {
                type: 'vector',
                url: `pmtiles://${mapConfig.pmtilesUrl}`,
              },
              photos_heat: {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] },
              },
            },
            layers: [
              { id: 'bg', type: 'background', paint: { 'background-color': '#0f172a' } },
              {
                id: 'countries-fill',
                type: 'fill',
                source: 'naturalearth',
                'source-layer': 'countries',
                paint: { 'fill-color': '#1e293b', 'fill-outline-color': '#334155' },
              },
              {
                id: 'countries-labels',
                type: 'symbol',
                source: 'naturalearth',
                'source-layer': 'countries',
                minzoom: 2,
                layout: {
                  'text-field': ['get', 'name'],
                  'text-font': ['Open Sans Semibold'],
                  'text-size': 11,
                },
                paint: { 'text-color': '#94a3b8', 'text-halo-color': '#0f172a', 'text-halo-width': 1 },
              },
              {
                id: 'photos-heatmap',
                type: 'heatmap',
                source: 'photos_heat',
                maxzoom: 12,
                paint: {
                  'heatmap-weight': ['interpolate', ['linear'], ['get', 'count'], 1, 0.3, 50, 1],
                  'heatmap-intensity': 1.2,
                  'heatmap-radius': 24,
                  'heatmap-opacity': 0.72,
                },
              },
            ],
          }
        : {
            version: 8,
            sources: {
              photos_heat: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
            },
            layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0f172a' } }],
          };

    const map = new MapLibreMap({
      container: mapContainerRef.current,
      style,
      center: [73.0, 26.25],
      zoom: 2.2,
      attributionControl: false,
    });
    mapRef.current = map;

    const syncMap = () => {
      const b = map.getBounds();
      void refreshViewport(
        { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() },
        map.getZoom(),
        includeEstimated
      );
    };

    syncMap();
    map.on('load', syncMap);
    map.on('moveend', syncMap);

    return () => {
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [mode, mapConfig, includeEstimated, refreshViewport]);

  // Sync GeoJSON heatmap & thumbnail cluster markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const heatSrc = map.getSource('photos_heat') as GeoJSONSource | undefined;
    if (heatSrc) {
      heatSrc.setData({
        type: 'FeatureCollection',
        features: clusters.map((c) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: { count: c.count },
        })),
      });
    }

    for (const m of markersRef.current) m.remove();
    markersRef.current = clusters.slice(0, 60).map((c) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('data-testid', 'map-cluster-marker');
      el.style.cssText =
        'width:44px;height:44px;border-radius:10px;border:2px solid #fff;overflow:hidden;position:relative;cursor:pointer;padding:0;box-shadow:0 3px 10px rgba(0,0,0,0.45);background:#1e293b;';
      el.innerHTML = `<img src="${c.coverThumbUrl}" style="width:100%;height:100%;object-fit:cover;display:block;" /><span style="position:absolute;bottom:2px;right:2px;background:rgba(15,23,42,0.88);color:#fff;font-size:10px;font-weight:700;padding:1px 4px;border-radius:99px;">${c.count}</span>`;
      el.onclick = () => {
        if (c.count === 1) {
          setLightboxId(c.coverMediaId);
        } else {
          map.easeTo({ center: [c.lon, c.lat], zoom: Math.min(15, map.getZoom() + 3) });
        }
      };
      return new Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map);
    });
  }, [clusters]);

  const handleToggleEstimated = async (checked: boolean) => {
    setIncludeEstimated(checked);
    if (checked && window.gphotos) {
      setEstimating(true);
      try {
        await window.gphotos.runEstimatedLocations();
      } finally {
        setEstimating(false);
      }
    }
    const map = mapRef.current;
    if (map) {
      const b = map.getBounds();
      await refreshViewport(
        { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() },
        map.getZoom(),
        checked
      );
    } else {
      await refreshViewport(WORLD_BOUNDS, 2, checked);
    }
  };

  return (
    <div data-testid="places-view" style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            onClick={() => setMode('map')}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: mode === 'map' ? 'var(--accent-tint)' : 'var(--surface)',
              color: 'var(--ink)',
              fontWeight: mode === 'map' ? 600 : 400,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            Interactive Map
          </button>
          <button
            type="button"
            data-testid="places-directory-tab"
            onClick={() => setMode('directory')}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: mode === 'directory' ? 'var(--accent-tint)' : 'var(--surface)',
              color: 'var(--ink)',
              fontWeight: mode === 'directory' ? 600 : 400,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            Places Directory
          </button>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="estimated-locations-toggle"
            checked={includeEstimated}
            disabled={estimating}
            onChange={(e) => void handleToggleEstimated(e.target.checked)}
          />
          <span>{estimating ? 'Estimating...' : 'Include Estimated Locations'}</span>
        </label>
      </div>

      {mode === 'directory' ? (
        <PlacesDirectoryView includeEstimated={includeEstimated} />
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            ref={mapContainerRef}
            data-testid="places-map-container"
            style={{ flex: 1, minHeight: 340, borderRadius: 12, overflow: 'hidden', border: '1px solid var(--border)' }}
          />

          <div
            data-testid="places-viewport-strip"
            style={{
              height: 112,
              display: 'flex',
              gap: 6,
              overflowX: 'auto',
              padding: '6px 0',
              alignItems: 'center',
            }}
          >
            {stripItems.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                No geotagged items in current map viewport. Pan/zoom out or enable Estimated Locations.
              </div>
            ) : (
              stripItems.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setLightboxId(item.id)}
                  style={{
                    position: 'relative',
                    height: 96,
                    width: Math.max(64, Math.min(160, Math.round(96 * item.ar))),
                    flexShrink: 0,
                    borderRadius: 6,
                    overflow: 'hidden',
                    cursor: 'pointer',
                    background: 'var(--surface)',
                  }}
                >
                  <img src={item.thumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  {item.geoSource?.startsWith('estimated_') && (
                    <span
                      data-testid="estimated-badge"
                      style={{
                        position: 'absolute',
                        bottom: 4,
                        left: 4,
                        padding: '1px 5px',
                        borderRadius: 99,
                        background: 'rgba(12,12,15,0.85)',
                        color: '#fbbf24',
                        fontSize: 9,
                      }}
                    >
                      Estimated
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {lightboxId && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = stripItems.findIndex((i) => i.id === lightboxId);
            if (idx >= 0 && stripItems[idx + delta]) setLightboxId(stripItems[idx + delta].id);
          }}
          onMutated={() => undefined}
        />
      )}
    </div>
  );
}

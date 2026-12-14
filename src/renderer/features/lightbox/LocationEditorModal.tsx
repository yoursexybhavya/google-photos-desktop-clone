import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import maplibreWorkerSource from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';
import {
  addProtocol,
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import type {
  ExtractedLocationCandidate,
  LocationSearchHit,
  MapConfig,
  MediaDetail,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

let pickerBootstrapped = false;
function ensurePickerMapReady(): void {
  if (pickerBootstrapped) return;
  const workerBlob = new Blob([maplibreWorkerSource], { type: 'text/javascript' });
  setWorkerUrl(URL.createObjectURL(workerBlob));
  try {
    const protocol = new Protocol();
    addProtocol('pmtiles', protocol.tile);
  } catch {
    // pmtiles already registered by PlacesMapView
  }
  pickerBootstrapped = true;
}

function parseCoordinatePair(raw: string): { lat: number; lon: number } | null {
  const s = raw.trim();
  if (!s) return null;
  const dms = s.match(
    /(\d{1,3})\s*[°d]\s*(\d{1,2}(?:\.\d+)?)\s*(?:'|′|m)?\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|″|s)?)?\s*([NS])[\s,;]+(\d{1,3})\s*[°d]\s*(\d{1,2}(?:\.\d+)?)\s*(?:'|′|m)?\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|″|s)?)?\s*([EW])/i
  );
  if (dms) {
    const lat = (Number(dms[1]) + Number(dms[2]) / 60 + Number(dms[3] ?? 0) / 3600) * (dms[4].toUpperCase() === 'S' ? -1 : 1);
    const lon = (Number(dms[5]) + Number(dms[6]) / 60 + Number(dms[7] ?? 0) / 3600) * (dms[8].toUpperCase() === 'W' ? -1 : 1);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon };
    }
  }
  const m = s.match(/([+-]?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d+)?)/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    return { lat, lon };
  }
  return null;
}

interface LocationEditorModalProps {
  mediaId: string;
  filename: string;
  initialLat: number | null;
  initialLon: number | null;
  initialPlace: string | null;
  onClose: () => void;
  onSaved: (updated: MediaDetail) => void;
}

export function LocationEditorModal({
  mediaId,
  filename,
  initialLat,
  initialLon,
  initialPlace,
  onClose,
  onSaved,
}: LocationEditorModalProps): React.ReactElement {
  const pickerMapEl = useRef<HTMLDivElement>(null);
  const pickerMapRef = useRef<MapLibreMap | null>(null);
  const pinMarkerRef = useRef<Marker | null>(null);

  const [mapConfig, setMapConfig] = useState<MapConfig | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [hits, setHits] = useState<LocationSearchHit[]>([]);
  const [latText, setLatText] = useState(initialLat !== null ? initialLat.toFixed(6) : '');
  const [lonText, setLonText] = useState(initialLon !== null ? initialLon.toFixed(6) : '');
  const [placeLabel, setPlaceLabel] = useState(initialPlace ?? '');
  const [extracted, setExtracted] = useState<ExtractedLocationCandidate | null>(null);
  const [extractMsg, setExtractMsg] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveSource, setSaveSource] = useState<'manual' | 'extracted'>('manual');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    void window.gphotos?.getMapConfig().then(setMapConfig);
  }, []);

  useEffect(() => {
    const q = searchInput.trim();
    if (!q || !window.gphotos) {
      setHits([]);
      return;
    }
    let cancelled = false;
    void window.gphotos.searchLocations(q, 8).then((res) => {
      if (!cancelled) setHits(res);
    });
    return () => {
      cancelled = true;
    };
  }, [searchInput]);

  const setCoordinates = (lat: number, lon: number, label?: string | null, src: 'manual' | 'extracted' = 'manual') => {
    setLatText(lat.toFixed(6));
    setLonText(lon.toFixed(6));
    if (label !== undefined) setPlaceLabel(label ?? '');
    setSaveSource(src);
    setError(null);
    pickerMapRef.current?.easeTo({ center: [lon, lat], zoom: Math.max(pickerMapRef.current.getZoom(), 14), duration: 400 });
  };

  // Initialize interactive Apple HD Satellite click-to-drop-pin picker map
  useEffect(() => {
    if (!pickerMapEl.current || !mapConfig) return;
    ensurePickerMapReady();

    const style: StyleSpecification = {
      version: 8,
      sources: {
        apple_satellite: {
          type: 'raster',
          tiles: [mapConfig.satelliteTileUrl],
          tileSize: 256,
          maxzoom: 19,
        },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#0b1e34' } },
        { id: 'sat', type: 'raster', source: 'apple_satellite' },
      ],
    };

    const startLat = initialLat ?? 26.5;
    const startLon = initialLon ?? 74.5;
    const map = new MapLibreMap({
      container: pickerMapEl.current,
      style,
      center: [startLon, startLat],
      zoom: initialLat !== null ? 15 : 4,
      maxZoom: 20,
      attributionControl: false,
    });
    pickerMapRef.current = map;

    map.on('click', (ev) => {
      const { lat, lng } = ev.lngLat;
      setLatText(lat.toFixed(6));
      setLonText(lng.toFixed(6));
      setSaveSource('manual');
      setError(null);
    });

    return () => {
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      map.remove();
      pickerMapRef.current = null;
    };
  }, [mapConfig]);

  // Keep pin marker synced with numeric lat/lon fields
  useEffect(() => {
    const map = pickerMapRef.current;
    if (!map) return;
    const lat = Number(latText);
    const lon = Number(lonText);
    if (!latText.trim() || !lonText.trim() || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      pinMarkerRef.current?.remove();
      pinMarkerRef.current = null;
      return;
    }

    if (!pinMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'loc-drop-pin';
      pinMarkerRef.current = new Marker({ element: el, draggable: true, anchor: 'bottom' })
        .setLngLat([lon, lat])
        .addTo(map);
      pinMarkerRef.current.on('dragend', () => {
        const pos = pinMarkerRef.current?.getLngLat();
        if (pos) {
          setLatText(pos.lat.toFixed(6));
          setLonText(pos.lng.toFixed(6));
          setSaveSource('manual');
        }
      });
    } else {
      pinMarkerRef.current.setLngLat([lon, lat]);
    }
  }, [latText, lonText, mapConfig]);

  const handleExtract = async () => {
    if (!window.gphotos) return;
    setExtracting(true);
    setExtractMsg(null);
    setError(null);
    try {
      const res = await window.gphotos.extractMediaLocation(mediaId);
      if (res.found && res.candidate) {
        setExtracted(res.candidate);
        setCoordinates(res.candidate.lat, res.candidate.lon, res.candidate.city ?? '', 'extracted');
        setExtractMsg(`${res.candidate.detail}`);
      } else {
        setExtracted(null);
        setExtractMsg('No embedded EXIF GPS, text clue, or nearby timestamped photo found. Enter coordinates or click the map below.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extract location.');
    } finally {
      setExtracting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos) return;
    let lat = Number(latText);
    let lon = Number(lonText);
    if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && searchInput.trim()) {
      const parsed = parseCoordinatePair(searchInput);
      if (parsed) {
        lat = parsed.lat;
        lon = parsed.lon;
      }
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      setError('Enter valid coordinates: Latitude [-90..90], Longitude [-180..180].');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await window.gphotos.setMediaLocation(mediaId, {
        lat,
        lon,
        placeLabel: placeLabel.trim() || undefined,
        source: saveSource,
      });
      if (updated) onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save coordinates.');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (!window.gphotos) return;
    setSaving(true);
    try {
      const updated = await window.gphotos.clearMediaLocation(mediaId);
      if (updated) onSaved(updated);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="loc-modal-backdrop" onClick={onClose}>
      <div
        className="loc-editor-modal"
        role="dialog"
        aria-label="Edit Location & Coordinates"
        data-testid="location-editor-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="loc-modal-head">
          <div>
            <h3>Edit Location</h3>
            <div className="muted" style={{ fontSize: 12 }}>{filename}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="loc-modal-extract-btn"
              disabled={extracting}
              onClick={() => void handleExtract()}
              className="btn btn-sm btn-accent-ghost"
            >
              <Icon name="scan" size={14} />
              {extracting ? 'Extracting…' : 'Extract from Photo'}
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close">
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="loc-modal-body">
          <div className="loc-search-wrap">
            <input
              type="text"
              data-testid="loc-search-input"
              value={searchInput}
              onChange={(e) => {
                const v = e.target.value;
                setSearchInput(v);
                const parsed = parseCoordinatePair(v);
                if (parsed) setCoordinates(parsed.lat, parsed.lon, undefined, 'manual');
              }}
              placeholder="Search city or paste coordinates (e.g. 27.50003, 75.17293 or 26°14'20&quot;N 73°01'27&quot;E)"
              className="input"
            />
            {hits.length > 0 && (
              <div className="loc-hits-list">
                {hits.map((h, i) => (
                  <button
                    key={`${h.name}-${i}`}
                    type="button"
                    className="loc-hit-item"
                    onClick={() => {
                      setCoordinates(h.lat, h.lon, h.source === 'coordinates' ? '' : h.name, 'manual');
                      setHits([]);
                    }}
                  >
                    <strong>{h.name}</strong>
                    <span className="muted">{h.subtitle}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {extractMsg && (
            <div className={`note ${extracted ? 'good' : ''}`}>
              {extractMsg}
            </div>
          )}
          {error && <div className="note error">{error}</div>}

          <div className="loc-coords-grid">
            <label>
              <span>Latitude</span>
              <input
                type="text"
                data-testid="loc-lat-input"
                value={latText}
                onChange={(e) => {
                  setLatText(e.target.value);
                  setSaveSource('manual');
                }}
                placeholder="27.500030"
                className="input tnum"
              />
            </label>
            <label>
              <span>Longitude</span>
              <input
                type="text"
                data-testid="loc-lon-input"
                value={lonText}
                onChange={(e) => {
                  setLonText(e.target.value);
                  setSaveSource('manual');
                }}
                placeholder="75.172930"
                className="input tnum"
              />
            </label>
            <label>
              <span>Place label (optional)</span>
              <input
                type="text"
                data-testid="loc-place-input"
                value={placeLabel}
                onChange={(e) => setPlaceLabel(e.target.value)}
                placeholder="Auto from coordinates"
                className="input"
              />
            </label>
          </div>

          <div className="loc-picker-wrap">
            <div ref={pickerMapEl} className="loc-picker-map" />
            <div className="loc-picker-hint">Click anywhere on satellite map or drag the pin to set exact spot</div>
          </div>

          <div className="loc-modal-foot">
            <div>
              {initialLat !== null && initialLon !== null && (
                <button
                  type="button"
                  data-testid="loc-clear-btn"
                  disabled={saving}
                  onClick={() => void handleClear()}
                  className="btn btn-sm btn-danger"
                >
                  Remove Location
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                data-testid="location-editor-cancel"
                className="btn btn-sm btn-ghost"
                onClick={onClose}
              >
                Cancel
              </button>
              <button type="submit" data-testid="loc-save-btn" disabled={saving} className="btn btn-sm btn-primary">
                {saving ? 'Saving…' : 'Save Location'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

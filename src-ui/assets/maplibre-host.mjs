import * as maplibre from './maplibre-gl.mjs';

const instances = new Map();
let nextId = 1;
let protocolRegistered = false;

function ensureProtocol() {
  if (protocolRegistered) return;
  protocolRegistered = true;
  try {
    if (typeof maplibre.setWorkerUrl === 'function') {
      maplibre.setWorkerUrl('./assets/maplibre-gl-worker.mjs');
    }
  } catch {
    // fallback to bundled worker
  }
  try {
    if (window.pmtiles && window.pmtiles.Protocol) {
      const protocol = new window.pmtiles.Protocol();
      maplibre.addProtocol('pmtiles', protocol.tile);
    }
  } catch {
    // already registered
  }
}

function latLonToUnitVec(latDeg, lonDeg) {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

export function isPointVisibleOnGlobe(centerLat, centerLon, zoom, pointLat, pointLon) {
  const [cx, cy, cz] = latLonToUnitVec(centerLat, centerLon);
  const [px, py, pz] = latLonToUnitVec(pointLat, pointLon);
  const dot = cx * px + cy * py + cz * pz;
  const minDot = zoom >= 4.2 ? -0.15 : zoom >= 3.0 ? 0.08 : 0.16;
  return dot > minDot;
}

export function buildAppleSatelliteGlobeStyle(mapConfig) {
  const satTiles = mapConfig.satelliteTileUrl
    ? [mapConfig.satelliteTileUrl]
    : ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'];
  const sources = {
    apple_satellite: {
      type: 'raster',
      tiles: satTiles,
      tileSize: 256,
      minzoom: 0,
      maxzoom: mapConfig.satelliteMaxZoom || 19,
    },
  };
  const layers = [{ id: 'space-bg', type: 'background', paint: { 'background-color': '#02060d' } }];
  if (mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl) {
    sources.naturalearth = { type: 'vector', url: `pmtiles://${mapConfig.pmtilesUrl}` };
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
        paint: { 'line-color': '#497396', 'line-opacity': mapConfig.offlineOnly ? 0.9 : 0.0, 'line-width': 1 },
      }
    );
  }
  layers.push({
    id: 'apple-satellite-layer',
    type: 'raster',
    source: 'apple_satellite',
    paint: { 'raster-opacity': 1, 'raster-fade-duration': 180, 'raster-resampling': 'linear' },
  });
  const style = {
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
    sources,
    layers,
  };
  if (mapConfig.glyphsUrl) style.glyphs = mapConfig.glyphsUrl;
  return style;
}

export function buildVectorMapStyle(mapConfig) {
  const sources = {};
  if (mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl) {
    sources.naturalearth = { type: 'vector', url: `pmtiles://${mapConfig.pmtilesUrl}` };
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
  const layers = [{ id: 'vector-bg', type: 'background', paint: { 'background-color': '#d8e7f4' } }];
  if (sources.naturalearth) {
    layers.push(
      { id: 'countries-fill', type: 'fill', source: 'naturalearth', 'source-layer': 'countries', paint: { 'fill-color': '#eef2f6' } },
      { id: 'countries-border', type: 'line', source: 'naturalearth', 'source-layer': 'countries', paint: { 'line-color': '#9ab0c4', 'line-width': 1 } }
    );
  }
  if (sources.street_raster) {
    layers.push({ id: 'street-raster-layer', type: 'raster', source: 'street_raster', paint: { 'raster-opacity': 1, 'raster-fade-duration': 180 } });
  }
  const style = { version: 8, projection: { type: 'mercator' }, sources, layers };
  if (mapConfig.glyphsUrl) style.glyphs = mapConfig.glyphsUrl;
  return style;
}

function getBoundsObj(map) {
  const b = map.getBounds();
  const c = map.getCenter();
  return {
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    centerLat: c.lat,
    centerLon: c.lng,
    minLat: Math.max(-85, b.getSouth()),
    maxLat: Math.min(85, b.getNorth()),
    minLon: Math.max(-180, b.getWest()),
    maxLon: Math.min(180, b.getEast()),
  };
}

function decluster(map, raw, isGlobe, minDistPx = 62) {
  if (!raw || !raw.length) return [];
  const center = map.getCenter();
  const zoom = map.getZoom();
  const visible = isGlobe
    ? raw.filter((c) => isPointVisibleOnGlobe(center.lat, center.lng, zoom, c.lat, c.lon))
    : raw;
  const sorted = [...visible].sort((a, b) => b.count - a.count);
  const placed = [];
  for (const c of sorted) {
    const pt = map.project([c.lon, c.lat]);
    let parent = null;
    for (const ex of placed) {
      const dx = pt.x - ex.px;
      const dy = pt.y - ex.py;
      if (dx * dx + dy * dy < minDistPx * minDistPx) {
        parent = ex;
        break;
      }
    }
    if (parent) {
      parent.count += c.count;
    } else {
      placed.push({ ...c, px: pt.x, py: pt.y });
    }
    if (placed.length >= 48) break;
  }
  return placed;
}

const host = {
  initPlacesMap(container, mapConfigJson, centerLon, centerLat, zoom, onLoad, onMoveEnd, onRotate, onZoom) {
    ensureProtocol();
    const mapConfig = JSON.parse(mapConfigJson);
    const id = nextId++;
    const map = new maplibre.Map({
      container,
      style: buildAppleSatelliteGlobeStyle(mapConfig),
      center: [centerLon, centerLat],
      zoom,
      minZoom: 1.2,
      maxZoom: 20.5,
      attributionControl: false,
      canvasContextAttributes: { alpha: true, antialias: true },
    });
    const inst = { map, markers: [], mode: 'satellite', moveRaf: null };
    instances.set(id, inst);

    const updateHorizon = () => {
      if (inst.mode !== 'satellite') {
        for (const m of inst.markers) m.getElement().classList.remove('is-backside-culled');
        return;
      }
      const c = map.getCenter();
      const z = map.getZoom();
      for (const m of inst.markers) {
        const ll = m.getLngLat();
        m.getElement().classList.toggle('is-backside-culled', !isPointVisibleOnGlobe(c.lat, c.lng, z, ll.lat, ll.lng));
      }
    };

    const scheduleRaf = () => {
      if (inst.moveRaf !== null) return;
      inst.moveRaf = requestAnimationFrame(() => {
        inst.moveRaf = null;
        updateHorizon();
      });
    };

    map.on('error', (e) => {
      if (e && e.error) console.error('[PlacesMap]', e.error.message || e.error);
    });
    map.on('load', () => onLoad?.(JSON.stringify(getBoundsObj(map))));
    map.on('move', scheduleRaf);
    map.on('moveend', () => {
      updateHorizon();
      onMoveEnd?.(JSON.stringify(getBoundsObj(map)));
    });
    map.on('rotate', () => onRotate?.(map.getBearing()));
    map.on('zoom', () => onZoom?.(map.getZoom()));
    return id;
  },

  setPlacesMode(id, mode, mapConfigJson, clustersJson, onPinClick) {
    const inst = instances.get(id);
    if (!inst) return;
    const mapConfig = JSON.parse(mapConfigJson);
    if (inst.mode !== mode && (mode === 'map' || mode === 'satellite')) {
      inst.mode = mode;
      const c = mapConfig ? inst.map.getCenter() : null;
      const center = inst.map.getCenter();
      const zoom = inst.map.getZoom();
      const bearing = inst.map.getBearing();
      const pitch = inst.map.getPitch();
      inst.map.setStyle(mode === 'satellite' ? buildAppleSatelliteGlobeStyle(mapConfig) : buildVectorMapStyle(mapConfig));
      inst.map.once('style.load', () => {
        if (!instances.has(id)) return;
        inst.map.jumpTo({ center, zoom, bearing, pitch });
        host.syncPlacesMarkers(id, clustersJson, onPinClick);
      });
    }
    requestAnimationFrame(() => {
      if (instances.has(id)) inst.map.resize();
    });
  },

  syncPlacesMarkers(id, clustersJson, onPinClick) {
    const inst = instances.get(id);
    if (!inst) return;
    const raw = JSON.parse(clustersJson || '[]');
    const pins = decluster(inst.map, raw, inst.mode === 'satellite', 62);
    for (const m of inst.markers) m.remove();
    inst.markers = pins.map((pin) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.setAttribute('data-testid', 'map-cluster-marker');
      el.className = 'map-cluster-marker';
      el.title = `${pin.count.toLocaleString()} photo${pin.count === 1 ? '' : 's'} · ${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)}`;
      const badge = pin.count > 1 ? `<span class="cluster-count tnum">${pin.count.toLocaleString()}</span>` : '';
      const card = document.createElement('span');
      card.className = 'mcm-card';
      const img = document.createElement('img');
      img.src = pin.coverThumbUrl || '';
      img.alt = '';
      img.onerror = () => {
        img.style.display = 'none';
        card.classList.add('is-no-thumb');
      };
      card.appendChild(img);
      if (badge) card.insertAdjacentHTML('beforeend', badge);
      el.appendChild(card);

      el.onclick = () => {
        if (el.classList.contains('maplibregl-marker-covered') || el.classList.contains('is-backside-culled')) return;
        if (inst.mode === 'satellite') {
          const c = inst.map.getCenter();
          if (!isPointVisibleOnGlobe(c.lat, c.lng, inst.map.getZoom(), pin.lat, pin.lon)) return;
        }
        const z = inst.map.getZoom();
        if (pin.count > 1 && z < 17.5) {
          inst.map.easeTo({ center: [pin.lon, pin.lat], zoom: Math.min(19.2, z + 3.2), duration: 500 });
          return;
        }
        onPinClick?.(JSON.stringify({ lat: pin.lat, lon: pin.lon, zoom: z, coverMediaId: pin.coverMediaId }));
      };

      return new maplibre.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: 0 })
        .setLngLat([pin.lon, pin.lat])
        .addTo(inst.map);
    });
  },

  getViewportState(id) {
    const inst = instances.get(id);
    if (!inst) return '{}';
    return JSON.stringify(getBoundsObj(inst.map));
  },

  flyTo(id, lon, lat, zoom, duration) {
    instances.get(id)?.map.flyTo({ center: [lon, lat], zoom, duration: duration ?? 900 });
  },

  jumpTo(id, lon, lat, zoom) {
    instances.get(id)?.map.jumpTo({ center: [lon, lat], zoom });
  },

  easeTo(id, zoom, bearing, pitch, duration) {
    instances.get(id)?.map.easeTo({ zoom, bearing, pitch, duration: duration ?? 500 });
  },

  zoomIn(id) {
    instances.get(id)?.map.zoomIn({ duration: 240 });
  },

  zoomOut(id) {
    instances.get(id)?.map.zoomOut({ duration: 240 });
  },

  initPickerMap(container, mapConfigJson, lat, lon, hasInit, onPick) {
    ensureProtocol();
    const mapConfig = JSON.parse(mapConfigJson);
    const id = nextId++;
    const satTiles = mapConfig.satelliteTileUrl
      ? [mapConfig.satelliteTileUrl]
      : ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'];
    const sources = {
      apple_satellite: { type: 'raster', tiles: satTiles, tileSize: 256, maxzoom: mapConfig.satelliteMaxZoom || 19 },
    };
    const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b141c' } }];
    if (mapConfig.hasOfflineAssets && mapConfig.pmtilesUrl) {
      sources.naturalearth = { type: 'vector', url: `pmtiles://${mapConfig.pmtilesUrl}` };
      layers.push(
        {
          id: 'countries-fill',
          type: 'fill',
          source: 'naturalearth',
          'source-layer': 'countries',
          paint: { 'fill-color': '#183042', 'fill-opacity': mapConfig.offlineOnly ? 1 : 0.25 },
        },
        {
          id: 'countries-border',
          type: 'line',
          source: 'naturalearth',
          'source-layer': 'countries',
          paint: { 'line-color': '#497396', 'line-opacity': mapConfig.offlineOnly ? 0.9 : 0.35, 'line-width': 1 },
        }
      );
    }
    layers.push({ id: 'sat', type: 'raster', source: 'apple_satellite' });

    const map = new maplibre.Map({
      container,
      style: { version: 8, sources, layers },
      center: [lon, lat],
      zoom: hasInit ? 14 : 4,
      maxZoom: 20,
      attributionControl: false,
    });
    const inst = { map, pin: null, markers: [], moveRaf: null, mode: 'picker', onPick };
    instances.set(id, inst);
    map.on('load', () => {
      try { map.resize(); } catch {}
    });
    setTimeout(() => {
      try { map.resize(); } catch {}
    }, 80);
    map.on('click', (ev) => onPick?.(ev.lngLat.lat, ev.lngLat.lng));
    if (hasInit) host.setPickerPin(id, lat, lon, true, false);
    return id;
  },

  setPickerPin(id, lat, lon, valid, panTo = false) {
    const inst = instances.get(id);
    if (!inst) return;
    if (!valid || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      inst.pin?.remove();
      inst.pin = null;
      return;
    }
    if (!inst.pin) {
      const wrap = document.createElement('div');
      wrap.className = 'loc-drop-pin-wrap';
      const halo = document.createElement('div');
      halo.className = 'loc-drop-pin-halo';
      const tip = document.createElement('div');
      tip.className = 'loc-drop-pin';
      wrap.appendChild(halo);
      wrap.appendChild(tip);
      inst.pin = new maplibre.Marker({ element: wrap, draggable: true, anchor: 'bottom' })
        .setLngLat([lon, lat])
        .addTo(inst.map);
      inst.pin.on('dragend', () => {
        const pos = inst.pin?.getLngLat();
        if (pos) inst.onPick?.(pos.lat, pos.lng);
      });
    } else {
      inst.pin.setLngLat([lon, lat]);
    }
    if (panTo) {
      try {
        inst.map.easeTo({ center: [lon, lat], zoom: Math.max(inst.map.getZoom(), 14), duration: 320 });
      } catch {}
    }
  },

  destroy(id) {
    const inst = instances.get(id);
    if (!inst) return;
    if (inst.moveRaf !== null) cancelAnimationFrame(inst.moveRaf);
    inst.pin?.remove();
    for (const m of inst.markers) m.remove();
    inst.map.remove();
    instances.delete(id);
  },
};

window.__FOTOSK_MAP__ = host;

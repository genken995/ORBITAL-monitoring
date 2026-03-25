'use strict';

import { STORE, DOM } from './dom.js';

// ── Leaflet threat map ──────────────────────────────────────────────────────

const TILES = {
  dark: {
    label: '🌑 Dark',
    url:  'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '© <a href="https://carto.com">CARTO</a> © <a href="https://openstreetmap.org">OSM</a>',
    subdomains: 'abcd', maxNativeZoom: 19, maxZoom: 22,
  },
  satellite: {
    label: '🛰 Satellite',
    url:  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '© <a href="https://www.esri.com">Esri</a>, Maxar, Earthstar Geographics',
    maxNativeZoom: 19, maxZoom: 22,
  },
  hybrid: {
    label: '🌍 Hybride',
    url:    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    labels: 'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png',
    attr:   '© Esri, Maxar © <a href="https://carto.com">CARTO</a>',
    maxNativeZoom: 19, maxZoom: 22,
  },
  osm: {
    label: '🗺 OSM',
    url:  'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    subdomains: 'abc', maxNativeZoom: 19, maxZoom: 22,
  },
  terrain: {
    label: '⛰ Terrain',
    url:  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attr: '© <a href="https://www.esri.com">Esri</a>, HERE, DeLorme',
    maxNativeZoom: 19, maxZoom: 22,
  },
};

const LS_STYLE_KEY = 'orbital_map_style';
let _currentStyle     = localStorage.getItem(LS_STYLE_KEY) || 'dark';
let _baseTileLayer    = null;
let _labelTileLayer   = null;

function _makeTile(styleKey) {
  const cfg = TILES[styleKey] || TILES.dark;
  return L.tileLayer(cfg.url, {
    attribution:    cfg.attr,
    subdomains:     cfg.subdomains || 'abc',
    maxNativeZoom:  cfg.maxNativeZoom,
    maxZoom:        cfg.maxZoom,
    tileSize: 256,
  });
}

const map = L.map('threat-map', {
  center: [46.9480, 7.4474],
  zoom: 4,
  zoomControl: false,
  attributionControl: true,
  preferCanvas: true,
});

_baseTileLayer = _makeTile(_currentStyle);
_baseTileLayer.addTo(map);
if (TILES[_currentStyle]?.labels) {
  _labelTileLayer = L.tileLayer(TILES[_currentStyle].labels, {
    attribution: '', subdomains: 'abcd', maxNativeZoom: 19, maxZoom: 22, opacity: 0.9,
  });
  _labelTileLayer.addTo(map);
}

const satLayer     = L.layerGroup().addTo(map);
const ringLayer    = L.layerGroup().addTo(map);
const labelLayer   = L.layerGroup().addTo(map);
const launchLayer  = L.layerGroup();
const gpsjamLayer  = L.layerGroup();

let OBS = { lat: 46.9480, lon: 7.4474 };

const obsMarker = L.circleMarker([OBS.lat, OBS.lon], {
  radius: 8, color: '#3c82f6', weight: 2, fillColor: '#3c82f6', fillOpacity: 0.9,
}).bindTooltip('📍 Observateur — Berne', { direction: 'top' }).addTo(ringLayer);

const RING_DEFS = [
  { elev: 10, km: 2000, color: 'rgba(60,130,246,.12)',
    info: 'Élév. ≥10° — Horizon (~20 min de passage, qualité limitée)' },
  { elev: 30, km: 1200, color: 'rgba(60,130,246,.18)',
    info: 'Élév. ≥30° — Bonne visibilité (~10 min, imagerie possible)' },
  { elev: 60, km:  600, color: 'rgba(60,130,246,.28)',
    info: 'Élév. ≥60° — Quasi-zénith (~3 min, haute résolution)' },
];

const rings = RING_DEFS.map(d => {
  const ring = L.circle([OBS.lat, OBS.lon], {
    radius: d.km * 1000,
    color: d.color.replace(/,[^,]+\)/, ',.6)'),
    weight: 1, fill: true, fillColor: d.color, fillOpacity: 1,
    interactive: true,
  }).bindTooltip(
    `<b>Élévation ≥${d.elev}°</b><br>${d.info}<br><span style="color:#94a3b8">Rayon sol ~${d.km} km</span>`,
    { direction: 'top', className: 'ring-tooltip', sticky: false }
  ).addTo(ringLayer);
  return ring;
});

RING_DEFS.forEach(d => {
  const northLat = OBS.lat + (d.km / 111.32);
  L.marker([northLat, OBS.lon], {
    icon: L.divIcon({
      html: `<div class="ring-label">${d.elev}°</div>`,
      className: '',
      iconAnchor: [14, 8],
    }),
    interactive: false,
    zIndexOffset: -100,
  }).addTo(ringLayer);
});

const satMarkers = new Map();
const satLabels  = new Map();

// ── Smooth interpolation between SSE position updates ───────────────────────
// Between two truth-position snapshots we run a rAF loop that linearly
// interpolates each marker from its previous rendered position to the new
// target. Antimeridian wrapping is handled on the longitude delta.
const _interp = {
  prev:     new Map(),   // satnum → { lat, lon }  (position at start of interval)
  curr:     new Map(),   // satnum → { lat, lon }  (target from latest SSE snapshot)
  ts:       0,           // ms timestamp when curr was last set
  interval: 1000,        // estimated ms between SSE ticks (auto-measured)
  rafId:    null,
};

function _interpTick() {
  if (_interp.curr.size === 0) { _interp.rafId = null; return; }
  const t = Math.min((Date.now() - _interp.ts) / _interp.interval, 1.0);

  for (const [satnum, curr] of _interp.curr) {
    const marker = satMarkers.get(satnum);
    if (!marker) continue;
    const prev = _interp.prev.get(satnum);
    if (!prev) continue;

    // Antimeridian-safe longitude interpolation
    let dLon = curr.lon - prev.lon;
    if (dLon >  180) dLon -= 360;
    if (dLon < -180) dLon += 360;

    const lat = prev.lat + (curr.lat - prev.lat) * t;
    const lon = prev.lon + dLon * t;
    marker.setLatLng([lat, lon]);
    satLabels.get(satnum)?.setLatLng([lat, lon]);
  }
  _interp.rafId = requestAnimationFrame(_interpTick);
}

function _startInterpLoop() {
  if (!_interp.rafId) _interp.rafId = requestAnimationFrame(_interpTick);
}

const trackLayer    = L.layerGroup().addTo(map);
const satTracks     = new Map();
const TRACK_TTL     = 5 * 60 * 1000;
const LS_TRACKS_KEY = 'orbital_map_tracks';
let _showTracks = localStorage.getItem(LS_TRACKS_KEY) === 'true';

const _trackQueue = new Set();
let   _trackTimer = null;

function _queueTrack(sat) {
  const ex = satTracks.get(sat.satnum);
  if (ex && Date.now() - ex.fetchedAt < TRACK_TTL) return;
  _trackQueue.add(String(sat.satnum));
  if (!_trackTimer) _trackTimer = setTimeout(_flushTrackQueue, 300);
}

async function _flushTrackQueue() {
  _trackTimer = null;
  if (!_trackQueue.size) return;
  const satnums = Array.from(_trackQueue);
  _trackQueue.clear();

  try {
    const resp = await fetch('/api/groundtracks', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ satnums }),
    });
    if (!resp.ok) return;
    const result = await resp.json();

    for (const [satnum, data] of Object.entries(result)) {
      if (!data?.points?.length) continue;
      const m = satMarkers.get(satnum);
      if (!m?._satData) continue;
      _drawTrack(satnum, m._satData, data.points, data.past);
    }
  } catch (e) {
    console.warn('[map] Batch track fetch failed:', e.message);
  }
}

function _splitAntimeridian(points) {
  const segs = [[]];
  for (let i = 0; i < points.length; i++) {
    segs[segs.length - 1].push(points[i]);
    if (i < points.length - 1 && Math.abs(points[i + 1][1] - points[i][1]) > 180) {
      segs.push([]);
    }
  }
  return segs.filter(s => s.length > 1);
}

function _drawTrack(satnum, sat, points, past) {
  const ex = satTracks.get(satnum);
  if (ex) ex.lines.forEach(l => trackLayer.removeLayer(l));

  const style = getSatStyle(sat);
  const lines = [];

  // Future track — dashed, normal opacity
  const futureOpts = { color: style.color, weight: 1.5, opacity: 0.55, dashArray: '7 5', interactive: false };
  for (const seg of _splitAntimeridian(points || [])) {
    const l = L.polyline(seg, futureOpts);
    lines.push(l);
    if (_showTracks) trackLayer.addLayer(l);
  }

  // Past track — dotted, dimmer
  if (past?.length > 1) {
    const pastOpts = { color: style.color, weight: 1, opacity: 0.30, dashArray: '2 8', interactive: false };
    for (const seg of _splitAntimeridian(past)) {
      const l = L.polyline(seg, pastOpts);
      lines.push(l);
      if (_showTracks) trackLayer.addLayer(l);
    }
  }

  satTracks.set(satnum, { lines, fetchedAt: Date.now() });
}

function _removeTrack(satnum) {
  const ex = satTracks.get(satnum);
  if (ex) { ex.lines.forEach(l => trackLayer.removeLayer(l)); satTracks.delete(satnum); }
}

const LS_GREY_KEY = 'orbital_map_show_grey';
let _showGrey = localStorage.getItem(LS_GREY_KEY) === 'true';

const DANGEROUS = new Set(['OPT', 'SAR', 'RECON', 'ELINT', 'SIGINT']);

const SENSOR_STYLE = {
  OPT:    { color: '#4f8ff8', badge: '🔭', baseR: 4 },
  SAR:    { color: '#c084fc', badge: '📡', baseR: 5 },
  RECON:  { color: '#fb8a30', badge: '🕵', baseR: 5 },
  ELINT:  { color: '#f05353', badge: '📻', baseR: 5 },
  SIGINT: { color: '#f0bb0e', badge: '📶', baseR: 4 },
};
const GRAY_STYLE = { color: '#000000', badge: '', baseR: 3 };

function getSatStyle(sat) {
  return SENSOR_STYLE[sat.sensorType] || GRAY_STYLE;
}

map.on('zoomend', () => {
  const z = map.getZoom();
  const scale = z <= 2 ? 0.4 : z <= 4 ? 0.7 : 1.0;
  satMarkers.forEach(m => {
    m.setRadius(Math.max(1, Math.round((m._baseR || 2) * scale)));
  });
  const showLabels = z >= 5;
  satLabels.forEach(lbl => {
    const el = lbl.getElement();
    if (el) el.style.opacity = showLabels ? '1' : '0';
  });
});

function buildTooltip(sat) {
  const style = getSatStyle(sat);
  const uc    = sat.userClass ? ` · ${sat.userClass}` : '';
  const det   = sat.ucsDetailed ? `<br><span style="color:#94a3b8;font-size:10px">${sat.ucsDetailed}</span>` : '';
  return [
    `<b style="color:${style.color}">${style.badge} ${sat.name}</b>`,
    `Élév: ${sat.elevationDeg}°  Az: ${sat.azimuthDeg}°`,
    `Alt: ${sat.altKm} km  Dist: ${sat.groundDistKm} km`,
    `NORAD: ${sat.satnum}  Type: <b style="color:${style.color}">${sat.sensorType || '?'}</b>${uc}`,
    `Score: ${sat.threatScore}  Bande: <b>${sat.threatBand}</b>${det}`,
  ].join('<br>');
}

function upsertSat(sat) {
  const isDangerous = DANGEROUS.has(sat.sensorType);

  if (!isDangerous && !_showGrey) {
    if (satMarkers.has(sat.satnum)) {
      satLayer.removeLayer(satMarkers.get(sat.satnum));
      satMarkers.delete(sat.satnum);
      if (satLabels.has(sat.satnum)) { labelLayer.removeLayer(satLabels.get(sat.satnum)); satLabels.delete(sat.satnum); }
      _removeTrack(sat.satnum);
    }
    return;
  }

  const style   = getSatStyle(sat);
  const opacity = isDangerous ? 0.90 : 0.35;
  const color   = style.color;

  if (satMarkers.has(sat.satnum)) {
    const m = satMarkers.get(sat.satnum);
    m._satData = sat;
    // Position is updated by the interpolation rAF loop — do NOT call setLatLng here
    if (sat.sensorType !== m._sensorType) {
      m.setStyle({ color, fillColor: color, fillOpacity: opacity });
      m._sensorType = sat.sensorType;
    }
    if (m.isTooltipOpen()) m.getTooltip()?.setContent(buildTooltip(sat));
  } else {
    const z      = map.getZoom();
    const scale  = z <= 2 ? 0.4 : z <= 4 ? 0.7 : 1.0;
    const radius = Math.max(1, Math.round(style.baseR * scale));
    const m = L.circleMarker([sat.lat, sat.lon], {
      radius,
      color, weight: isDangerous ? 1.5 : 0.5,
      fillColor: color, fillOpacity: opacity,
    }).bindTooltip(buildTooltip(sat), { direction: 'top', className: 'wmap-tooltip' })
      .on('click', () => { if (window.UI?.openDetail) window.UI.openDetail(m._satData); })
      .addTo(satLayer);
    m._baseR       = style.baseR;
    m._isDangerous = isDangerous;
    m._sensorType  = sat.sensorType;
    m._satData     = sat;
    satMarkers.set(sat.satnum, m);

    if (isDangerous) {
      const lbl = L.marker([sat.lat, sat.lon], {
        icon: L.divIcon({
          html: `<div class="sat-name-label" style="border-color:${style.color};color:${style.color}">${style.badge} ${sat.name}</div>`,
          className: '', iconAnchor: [-6, 6],
        }),
        interactive: false, zIndexOffset: 200,
      }).addTo(labelLayer);
      if (z < 5) { const el = lbl.getElement(); if (el) el.style.opacity = '0'; }
      satLabels.set(sat.satnum, lbl);
    }
  }

  if (_showTracks) _queueTrack(sat);
}

function removeStale(activeSet) {
  satMarkers.forEach((m, k) => {
    if (!activeSet.has(k)) {
      satLayer.removeLayer(m);
      satMarkers.delete(k);
      if (satLabels.has(k)) { labelLayer.removeLayer(satLabels.get(k)); satLabels.delete(k); }
      _removeTrack(k);
      _interp.prev.delete(k);
      _interp.curr.delete(k);
    }
  });
}

function _esc(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function formatCountdownHtml(net) {
  if (!net) return '—';
  const diff = new Date(net).getTime() - Date.now();
  const abs  = Math.abs(diff);
  const sign = diff < 0 ? 'T+' : 'T-';
  const h    = Math.floor(abs / 3_600_000);
  const m    = Math.floor((abs % 3_600_000) / 60_000);
  const d    = Math.floor(abs / 86_400_000);
  if (abs < 86_400_000) return `${sign}${h}h${String(m).padStart(2,'0')}`;
  return `${sign}${d}j ${h%24}h`;
}

function orbitAzimuthLabel(orbitName) {
  const o = (orbitName||'').toUpperCase();
  if (o.includes('SSO') || o.includes('POLAR') || o.includes('SUN')) return '↕ polaire';
  if (o.includes('GTO') || o.includes('GEO'))    return '↗ équatorial';
  if (o.includes('ISS') || o.includes('LEO'))    return '↗ 51.6°';
  return '';
}

// Public API — exported at module top level and set on window for legacy compat
export const MAP_API = {
  update(allSats, filteredSats) {
    if (!STORE.mapLayers.sats) return;
    const vis = filteredSats || allSats;
    const now = Date.now();

    // Measure SSE interval for interpolation timing
    if (_interp.ts > 0) {
      _interp.interval = Math.max(200, Math.min(6000, now - _interp.ts));
    }

    // Snapshot current rendered positions as "previous" before updating
    _interp.prev.clear();
    for (const [satnum, marker] of satMarkers) {
      const ll = marker.getLatLng();
      _interp.prev.set(satnum, { lat: ll.lat, lon: ll.lng });
    }
    _interp.ts = now;
    _interp.curr.clear();

    const activeSet = new Set();
    vis.forEach(sat => {
      upsertSat(sat);
      _interp.curr.set(sat.satnum, { lat: sat.lat, lon: sat.lon });
      activeSet.add(sat.satnum);
    });
    removeStale(activeSet);
    _startInterpLoop();

    const dom = DOM.mapStatusbar;
    if (dom) {
      const nCrit   = vis.filter(s => s.threatBand === 'CRITICAL').length;
      const danger  = vis.filter(s => DANGEROUS.has(s.sensorType));
      const counts  = ['OPT','SAR','ELINT','SIGINT','RECON']
        .map(t => { const n = danger.filter(s=>s.sensorType===t).length; return n ? `${n} ${t}` : ''; })
        .filter(Boolean).join(' · ');
      dom.textContent = `${vis.length} sats${filteredSats && filteredSats.length < allSats.length ? ` / ${allSats.length}` : ''} · ${nCrit} CRITICAL${counts ? ' · ' + counts : ''}`;
    }
  },

  setObserver(lat, lon, name) {
    OBS = { lat, lon };
    obsMarker.setLatLng([lat, lon]);
    obsMarker.bindTooltip(`📍 Observateur — ${name || ''}`, { direction: 'top' });
    rings.forEach(r => r.setLatLng([lat, lon]));
    map.eachLayer(l => {
      if (l.options?.icon?.options?.html?.includes('ring-label')) {
        map.removeLayer(l);
      }
    });
    RING_DEFS.forEach(d => {
      const northLat = lat + (d.km / 111.32);
      L.marker([northLat, lon], {
        icon: L.divIcon({
          html: `<div class="ring-label">${d.elev}°</div>`,
          className: '',
          iconAnchor: [14, 8],
        }),
        interactive: false,
        zIndexOffset: -100,
      }).addTo(ringLayer);
    });
    map.setView([lat, lon], 4);
  },

  setLayerVisible(name, vis) {
    const lg = name === 'sats' ? satLayer : name === 'launches' ? launchLayer
             : name === 'gpsjam' ? gpsjamLayer : ringLayer;
    if (vis) map.addLayer(lg); else map.removeLayer(lg);
  },

  getGPSJamLayer()  { return gpsjamLayer; },
  setGPSJamLayerVisible(vis) {
    if (vis && !map.hasLayer(gpsjamLayer)) map.addLayer(gpsjamLayer);
    else if (!vis && map.hasLayer(gpsjamLayer)) map.removeLayer(gpsjamLayer);
  },

  showLaunchCorridor(launch) {
    launchLayer.clearLayers();
    if (!launch?.ll) return;
    const { lat, lon } = launch.ll;

    L.circleMarker([lat, lon], {
      radius: 7, color: '#f97316', weight: 2, fillColor: '#f97316', fillOpacity: 0.9,
    }).bindPopup(
      `<b>🚀 ${_esc(launch.name)}</b><br>` +
      `${_esc(launch.vehicle)}<br>${_esc(launch.location)}<br>` +
      `<span style="color:#f97316">${formatCountdownHtml(launch.net)}</span>`
    ).addTo(launchLayer);

    L.circle([lat, lon], {
      radius: 500_000, color: 'rgba(249,115,22,.6)', weight: 1,
      fill: true, fillColor: 'rgba(249,115,22,.07)', fillOpacity: 1,
      dashArray: '4 6', interactive: false,
    }).addTo(launchLayer);

    if (launch.orbit) {
      L.marker([lat, lon], {
        icon: L.divIcon({
          html: `<div class="launch-orbit-label">${_esc(launch.orbit)} ${orbitAzimuthLabel(launch.orbit)}</div>`,
          className: '', iconAnchor: [0, -16],
        }),
        interactive: false,
      }).addTo(launchLayer);
    }

    if (!map.hasLayer(launchLayer)) map.addLayer(launchLayer);
    map.setView([lat, lon], 4);
  },

  clearLaunchCorridors() { launchLayer.clearLayers(); },
  getMap() { return map; },
  invalidateSize() { try { map.invalidateSize(); } catch (_) {} },

  getShowGrey() { return _showGrey; },
  setShowGrey(v) {
    _showGrey = !!v;
    localStorage.setItem(LS_GREY_KEY, String(_showGrey));
    if (!_showGrey) {
      satMarkers.forEach((m, k) => {
        if (!m._isDangerous) {
          satLayer.removeLayer(m);
          satMarkers.delete(k);
          _removeTrack(k);
        }
      });
    }
  },

  getShowTracks() { return _showTracks; },
  setShowTracks(v) {
    _showTracks = !!v;
    localStorage.setItem(LS_TRACKS_KEY, String(_showTracks));
    if (_showTracks) {
      satTracks.forEach(({ lines }) => lines.forEach(l => trackLayer.addLayer(l)));
      satMarkers.forEach(m => { if (m._satData) _queueTrack(m._satData); });
    } else {
      satTracks.forEach(({ lines }) => lines.forEach(l => trackLayer.removeLayer(l)));
    }
  },

  changeStyle(styleKey) {
    if (!TILES[styleKey]) return;
    _currentStyle = styleKey;
    localStorage.setItem(LS_STYLE_KEY, styleKey);

    if (_baseTileLayer)  { map.removeLayer(_baseTileLayer);  _baseTileLayer  = null; }
    if (_labelTileLayer) { map.removeLayer(_labelTileLayer); _labelTileLayer = null; }

    _baseTileLayer = _makeTile(styleKey);
    _baseTileLayer.addTo(map);
    _baseTileLayer.bringToBack();

    if (TILES[styleKey].labels) {
      _labelTileLayer = L.tileLayer(TILES[styleKey].labels, {
        attribution: '', subdomains: 'abcd',
        maxNativeZoom: 19, maxZoom: 22, opacity: 0.9,
      });
      _labelTileLayer.addTo(map);
      _labelTileLayer.bringToBack();
      _baseTileLayer.bringToBack();
    }

    document.querySelectorAll('[data-map-style]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mapStyle === styleKey);
    });
  },

  getTiles() { return TILES; },
  getCurrentStyle() { return _currentStyle; },
};

fetch('/api/config').then(r => r.json()).then(cfg => {
  if (cfg?.observer) MAP_API.setObserver(cfg.observer.lat, cfg.observer.lon, cfg.observer.name);
}).catch(() => {});

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-map-style]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mapStyle === _currentStyle);
  });
  document.getElementById('btn-layer-tracks')?.classList.toggle('active', _showTracks);
});

// Also set on window for any legacy code that uses window.MAP_API directly
window.MAP_API = MAP_API;

console.log('[map] Leaflet map ready');

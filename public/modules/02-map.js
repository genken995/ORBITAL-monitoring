'use strict';

// ── Leaflet threat map ──────────────────────────────────────────────────────
(function () {
  // ── Tile provider catalogue (no API key required) ──────────────────────────
  // Identical to the World Map panel in orbital-elements explorer.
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

  // Apply initial tile style
  _baseTileLayer = _makeTile(_currentStyle);
  _baseTileLayer.addTo(map);
  if (TILES[_currentStyle]?.labels) {
    _labelTileLayer = L.tileLayer(TILES[_currentStyle].labels, {
      attribution: '', subdomains: 'abcd', maxNativeZoom: 19, maxZoom: 22, opacity: 0.9,
    });
    _labelTileLayer.addTo(map);
  }

  // Layer groups
  const satLayer     = L.layerGroup().addTo(map);
  const ringLayer    = L.layerGroup().addTo(map);
  const labelLayer   = L.layerGroup().addTo(map);  // satellite name labels
  const launchLayer  = L.layerGroup();
  const gpsjamLayer  = L.layerGroup();              // GPS jamming hex cells (off by default)

  // Observer position (updated from config)
  let OBS = { lat: 46.9480, lon: 7.4474 };

  // Observer marker
  const obsMarker = L.circleMarker([OBS.lat, OBS.lon], {
    radius: 8, color: '#3c82f6', weight: 2, fillColor: '#3c82f6', fillOpacity: 0.9,
  }).bindTooltip('📍 Observateur — Berne', { direction: 'top' }).addTo(ringLayer);

  // ── Elevation rings ────────────────────────────────────────────────────────
  // Each ring shows the ground footprint at a given minimum elevation angle
  // for a satellite at ~500km altitude (typical LEO).
  // Inside the 60° ring: satellite is nearly overhead (passes last ~3 min)
  // Inside the 30° ring: good visibility window (~10 min passes)
  // Inside the 10° ring: horizon visibility (~20 min passes, low quality)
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

  // Ring edge labels (permanent, north side of each ring)
  RING_DEFS.forEach(d => {
    const northLat = OBS.lat + (d.km / 111.32);  // rough km→deg conversion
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

  // Satellite markers (keyed by satnum)
  const satMarkers = new Map();
  const satLabels  = new Map();  // permanent name labels for dangerous sats

  // ── Ground track layer ─────────────────────────────────────────────────────
  // trackLayer is ALWAYS on the map (adding/removing layers resets canvas).
  // Visibility is controlled by adding/removing polylines inside the layer.
  const trackLayer    = L.layerGroup().addTo(map);
  const satTracks     = new Map();   // satnum → { lines: L.Polyline[], fetchedAt: ms }
  const TRACK_TTL     = 5 * 60 * 1000;
  const LS_TRACKS_KEY = 'orbital_map_tracks';
  let _showTracks = localStorage.getItem(LS_TRACKS_KEY) === 'true';

  // Batch fetch queue — collect satnums, debounce 300 ms, fire ONE POST request
  const _trackQueue = new Set();
  let   _trackTimer = null;

  function _queueTrack(sat) {
    const ex = satTracks.get(sat.satnum);
    if (ex && Date.now() - ex.fetchedAt < TRACK_TTL) return; // still fresh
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
      const result = await resp.json();  // { satnum: { points:[[lat,lon],...] } }

      for (const [satnum, data] of Object.entries(result)) {
        if (!data?.points?.length) continue;
        const m = satMarkers.get(satnum);
        if (!m?._satData) continue;
        _drawTrack(satnum, m._satData, data.points);
      }
    } catch (e) {
      console.warn('[map] Batch track fetch failed:', e.message);
    }
  }

  function _drawTrack(satnum, sat, points) {
    // Remove old polylines for this sat directly from trackLayer
    const ex = satTracks.get(satnum);
    if (ex) ex.lines.forEach(l => trackLayer.removeLayer(l));

    const style    = getSatStyle(sat);
    const polyOpts = { color: style.color, weight: 1.5, opacity: 0.55, dashArray: '7 5', interactive: false };
    const lines    = [];

    // Split at antimeridian (lon jump > 180°) into separate polylines
    let seg = [points[0]];
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i][1] - points[i - 1][1]) > 180) {
        if (seg.length > 1) { const l = L.polyline(seg, polyOpts); lines.push(l); if (_showTracks) trackLayer.addLayer(l); }
        seg = [points[i]];
      } else {
        seg.push(points[i]);
      }
    }
    if (seg.length > 1) { const l = L.polyline(seg, polyOpts); lines.push(l); if (_showTracks) trackLayer.addLayer(l); }

    satTracks.set(satnum, { lines, fetchedAt: Date.now() });
  }

  function _removeTrack(satnum) {
    const ex = satTracks.get(satnum);
    if (ex) { ex.lines.forEach(l => trackLayer.removeLayer(l)); satTracks.delete(satnum); }
  }

  // ── Threat-level filter ────────────────────────────────────────────────────
  const THREAT_ORDER = { CRITICAL: 4, HIGH: 3, ELEVATED: 2, LOW: 1, ROUTINE: 0 };
  const LS_THREAT_FILTER_KEY = 'orbital_map_threat_filter';
  let _threatFilter = localStorage.getItem(LS_THREAT_FILTER_KEY) || 'ALL';

  function _passesThreatFilter(sat) {
    if (_threatFilter === 'ALL') return true;
    const satLevel = THREAT_ORDER[sat.threatBand] ?? 0;
    return satLevel >= (THREAT_ORDER[_threatFilter] ?? 0);
  }

  // ── Grey dot visibility (persisted) ───────────────────────────────────────
  // Default false: only colored (ISR) satellites rendered on map at startup.
  const LS_GREY_KEY = 'orbital_map_show_grey';
  let _showGrey = localStorage.getItem(LS_GREY_KEY) === 'true';

  // ── Sensor type visual config ──────────────────────────────────────────────
  // Dangerous types (ISR / intelligence-gathering) get a name label.
  // Marker color is driven by threat level; badge icon comes from sensor type.
  const DANGEROUS = new Set(['OPT', 'SAR', 'RECON', 'ELINT', 'SIGINT']);

  const SENSOR_BADGE = {
    OPT: '🔭', SAR: '📡', RECON: '🕵', ELINT: '📻', SIGINT: '📶',
  };

  // Threat-level driven marker colors (5-tier system)
  const THREAT_STYLE = {
    CRITICAL: { color: '#f05353', baseR: 6 },
    HIGH:     { color: '#fb6b3c', baseR: 5 },
    ELEVATED: { color: '#fb8a30', baseR: 5 },
    LOW:      { color: '#eab308', baseR: 4 },
    ROUTINE:  { color: '#64748b', baseR: 3 },
    // Legacy band compatibility
    WATCH:    { color: '#fb8a30', baseR: 5 },
  };
  function getSatStyle(sat) {
    const ts    = THREAT_STYLE[sat.threatBand || sat.threatLevel] || THREAT_STYLE.ROUTINE;
    const badge = SENSOR_BADGE[sat.sensorType] || '';
    return { color: ts.color, badge, baseR: ts.baseR };
  }

  // Adjust marker sizes on zoom, show/hide labels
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
    const level = sat.threatBand || sat.threatLevel || 'ROUTINE';
    const bd    = sat.threatBreakdown;
    const bdStr = bd
      ? ` · Cap ${bd.capability.weighted} Org ${bd.origin.weighted} Geo ${bd.geometry.weighted} Beh ${bd.behavior.weighted}`
      : '';
    return [
      `<b style="color:${style.color}">${style.badge} ${sat.name}</b>  Élév ${sat.elevationDeg}°  Alt ${sat.altKm} km`,
      `<b style="color:${style.color}">${level}</b> <b>${sat.threatScore}/100</b><span style="color:#64748b;font-size:10px">${bdStr}</span>`,
    ].join('<br>');
  }

  // ── Right-click context menu ─────────────────────────────────────────────
  let _ctxMenu = null;
  function _removeCtxMenu() {
    if (_ctxMenu) { _ctxMenu.remove(); _ctxMenu = null; }
  }
  document.addEventListener('click', _removeCtxMenu);
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('#sat-ctx-menu')) _removeCtxMenu(); });

  function _showCtxMenu(sat, x, y) {
    _removeCtxMenu();
    const color = getSatStyle(sat).color;
    const div = document.createElement('div');
    div.id = 'sat-ctx-menu';
    div.style.cssText = `position:fixed;left:${x}px;top:${y}px;z-index:9999;background:#1e293b;border:1px solid #334155;border-radius:6px;padding:4px 0;min-width:180px;box-shadow:0 4px 16px rgba(0,0,0,.5);font-size:12px;`;
    const header = `<div style="padding:4px 12px 6px;color:${color};font-weight:600;border-bottom:1px solid #334155;margin-bottom:4px">${esc(sat.name)}</div>`;
    const items = [
      { icon: '🔍', label: 'Détails',          action: () => UI.openDetail?.(sat) },
      { icon: '🌐', label: '3D Orbital',        action: () => UI.open3D?.(String(sat.satnum)) },
      { icon: '📊', label: 'Plots Studio',      action: () => window.PLOTS_STUDIO?.open(String(sat.satnum), sat.name) },
      { icon: '📋', label: 'Copier NORAD',      action: () => navigator.clipboard?.writeText(String(sat.satnum)).catch(()=>{}) },
      { sep: true },
      { icon: '🔀', label: 'Manœuvres',         action: () => { UI.openDetail?.(sat); } },
    ];
    const rows = items.map(it => {
      if (it.sep) return `<div style="border-top:1px solid #334155;margin:4px 0"></div>`;
      return `<div class="sat-ctx-item" style="padding:5px 12px;cursor:pointer;display:flex;gap:8px;align-items:center;color:#e2e8f0" onmouseenter="this.style.background='#334155'" onmouseleave="this.style.background=''">${it.icon} ${it.label}</div>`;
    }).join('');
    div.innerHTML = header + rows;
    document.body.appendChild(div);
    _ctxMenu = div;

    // Bind click handlers (after append, to access live DOM)
    const actionItems = items.filter(it => !it.sep);
    div.querySelectorAll('.sat-ctx-item').forEach((el, i) => {
      el.addEventListener('click', () => { _removeCtxMenu(); actionItems[i].action(); });
    });

    // Reposition if off-screen
    const rect = div.getBoundingClientRect();
    if (rect.right > window.innerWidth)  div.style.left = `${x - rect.width}px`;
    if (rect.bottom > window.innerHeight) div.style.top = `${y - rect.height}px`;
  }

  function upsertSat(sat) {
    const isDangerous = DANGEROUS.has(sat.sensorType);

    // Threat filter: skip/remove satellites below the active threshold
    if (!_passesThreatFilter(sat)) {
      if (satMarkers.has(sat.satnum)) {
        satLayer.removeLayer(satMarkers.get(sat.satnum));
        satMarkers.delete(sat.satnum);
        if (satLabels.has(sat.satnum)) { labelLayer.removeLayer(satLabels.get(sat.satnum)); satLabels.delete(sat.satnum); }
        _removeTrack(sat.satnum);
      }
      return;
    }

    // Grey dots hidden: skip creation, remove if previously shown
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
      // ── Update existing marker (optimised: avoid redundant DOM ops) ─────
      const m = satMarkers.get(sat.satnum);
      m._satData = sat;                          // keep reference fresh for click handler
      m.setLatLng([sat.lat, sat.lon]);
      // Repaint if threat band or sensor type changed (color/pulse change)
      if (sat.sensorType !== m._sensorType || sat.threatBand !== m._threatBand) {
        m.setStyle({ color, fillColor: color, fillOpacity: opacity });
        m._sensorType = sat.sensorType;
        m._threatBand = sat.threatBand;
        const el = m.getElement();
        if (el) {
          el.classList.toggle('pulse-critical', sat.threatBand === 'CRITICAL');
        }
      }
      // Update tooltip only when it's actually open (avoids DOM work every 1s)
      if (m.isTooltipOpen()) m.getTooltip()?.setContent(buildTooltip(sat));
      // Update label position
      if (satLabels.has(sat.satnum)) {
        satLabels.get(sat.satnum).setLatLng([sat.lat, sat.lon]);
      }
    } else {
      // ── Create new marker ────────────────────────────────────────────────
      const z      = map.getZoom();
      
      const scale  = z <= 2 ? 0.4 : z <= 4 ? 0.7 : 1.0;
      const radius = Math.max(1, Math.round(style.baseR * scale));
      const m = L.circleMarker([sat.lat, sat.lon], {
        radius,
        color, weight: isDangerous ? 1.5 : 0.5,
        fillColor: color, fillOpacity: opacity,
      }).bindTooltip(buildTooltip(sat), { direction: 'top', className: 'wmap-tooltip' })
        .on('click', () => { if (window.UI?.openDetail) UI.openDetail(m._satData); })
        .on('contextmenu', (e) => { L.DomEvent.stopPropagation(e); _showCtxMenu(m._satData, e.originalEvent.clientX, e.originalEvent.clientY); })
        .addTo(satLayer);
      m._baseR       = style.baseR;
      m._isDangerous = isDangerous;
      m._sensorType  = sat.sensorType;
      m._threatBand  = sat.threatBand;
      m._satData     = sat;
      if (sat.threatBand === 'CRITICAL') {
        const el = m.getElement();
        if (el) el.classList.add('pulse-critical');
      }
      satMarkers.set(sat.satnum, m);

      // Name label only for dangerous types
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

    // Queue track fetch if enabled (batched, debounced — never called per-tick directly)
    if (_showTracks) _queueTrack(sat);
  }

  function removeStale(activeSet) {
    satMarkers.forEach((m, k) => {
      if (!activeSet.has(k)) {
        satLayer.removeLayer(m);
        satMarkers.delete(k);
        if (satLabels.has(k)) { labelLayer.removeLayer(satLabels.get(k)); satLabels.delete(k); }
        _removeTrack(k);
      }
    });
  }

  // Public API
  window.MAP_API = {
    // allSats      = full overhead list (for status bar totals)
    // filteredSats = sats to actually show on map (others are removed)
    update(allSats, filteredSats) {
      if (!STORE.mapLayers.sats) return;
      const vis = filteredSats || allSats;

      const activeSet = new Set();
      vis.forEach(sat => { upsertSat(sat); activeSet.add(sat.satnum); });
      removeStale(activeSet);

      const dom = DOM.mapStatusbar;
      if (dom) {
        const nCrit   = vis.filter(s => s.threatBand === 'CRITICAL').length;
        const nHigh   = vis.filter(s => s.threatBand === 'HIGH').length;
        const danger  = vis.filter(s => DANGEROUS.has(s.sensorType));
        const counts  = ['OPT','SAR','ELINT','SIGINT','RECON']
          .map(t => { const n = danger.filter(s=>s.sensorType===t).length; return n ? `${n} ${t}` : ''; })
          .filter(Boolean).join(' · ');
        const threatStr = [nCrit ? `${nCrit} CRITICAL` : '', nHigh ? `${nHigh} HIGH` : ''].filter(Boolean).join(' · ') || '0 CRITICAL';
        dom.textContent = `${vis.length} sats${filteredSats && filteredSats.length < allSats.length ? ` / ${allSats.length}` : ''} · ${threatStr}${counts ? ' · ' + counts : ''}`;
      }
    },

    setObserver(lat, lon, name) {
      OBS = { lat, lon };
      obsMarker.setLatLng([lat, lon]);
      obsMarker.bindTooltip(`📍 Observateur — ${name || ''}`, { direction: 'top' });
      rings.forEach(r => r.setLatLng([lat, lon]));
      // Update ring edge label positions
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
        `<b>🚀 ${esc(launch.name)}</b><br>` +
        `${esc(launch.vehicle)}<br>${esc(launch.location)}<br>` +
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
            html: `<div class="launch-orbit-label">${esc(launch.orbit)} ${orbitAzimuthLabel(launch.orbit)}</div>`,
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

    // ── Grey dot toggle ──────────────────────────────────────────────────────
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
      // When enabling grey, next overhead push adds them back
    },

    // ── Ground track toggle ──────────────────────────────────────────────────
    getShowTracks() { return _showTracks; },
    setShowTracks(v) {
      _showTracks = !!v;
      localStorage.setItem(LS_TRACKS_KEY, String(_showTracks));
      if (_showTracks) {
        // Show already-cached tracks immediately
        satTracks.forEach(({ lines }) => lines.forEach(l => trackLayer.addLayer(l)));
        // Queue fetch for all visible satellites (only stale/missing ones will fire)
        satMarkers.forEach(m => { if (m._satData) _queueTrack(m._satData); });
      } else {
        // Hide tracks: remove polylines from layer but keep cache for instant re-show
        satTracks.forEach(({ lines }) => lines.forEach(l => trackLayer.removeLayer(l)));
      }
    },

    changeStyle(styleKey) {
      if (!TILES[styleKey]) return;
      _currentStyle = styleKey;
      localStorage.setItem(LS_STYLE_KEY, styleKey);

      // Remove existing base + label layers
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

      // Sync button active states
      document.querySelectorAll('[data-map-style]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mapStyle === styleKey);
      });
    },

    getTiles() { return TILES; },
    getCurrentStyle() { return _currentStyle; },

    // ── Threat-level filter ────────────────────────────────────────────────
    getThreatFilter() { return _threatFilter; },
    setThreatFilter(level) {
      _threatFilter = level;
      localStorage.setItem(LS_THREAT_FILTER_KEY, level);
      // Update button active states
      ['ALL','ELEVATED','HIGH','CRITICAL'].forEach(l => {
        document.getElementById(`btn-threat-${l === 'ALL' ? 'all' : l.toLowerCase()}`)
          ?.classList.toggle('active', l === level);
      });
      // Force full re-render of current overhead data (remove filtered-out markers)
      satMarkers.forEach((m, k) => {
        if (m._satData && !_passesThreatFilter(m._satData)) {
          satLayer.removeLayer(m); satMarkers.delete(k);
          if (satLabels.has(k)) { labelLayer.removeLayer(satLabels.get(k)); satLabels.delete(k); }
          _removeTrack(k);
        }
      });
    },
  };

  function esc(s) {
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

  // Load observer config from backend
  fetch('/api/config').then(r => r.json()).then(cfg => {
    if (cfg?.observer) MAP_API.setObserver(cfg.observer.lat, cfg.observer.lon, cfg.observer.name);
  }).catch(() => {});

  // Sync style + tracks + threat filter button states to persisted values on load
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-map-style]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mapStyle === _currentStyle);
    });
    document.getElementById('btn-layer-tracks')?.classList.toggle('active', _showTracks);
    // Restore threat filter button active state
    ['ALL','ELEVATED','HIGH','CRITICAL'].forEach(l => {
      document.getElementById(`btn-threat-${l === 'ALL' ? 'all' : l.toLowerCase()}`)
        ?.classList.toggle('active', l === _threatFilter);
    });
  });

  console.log('[02-map] Leaflet map ready');
})();

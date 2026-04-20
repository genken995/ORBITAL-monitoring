/* ============================================================
   20-plots-studio.js — Orbital Plots Studio
   ORBITAL · Vanilla JS (IIFE)

   Features:
   - Altitude evolution plot (apogee/mean/perigee vs time)
   - GEO longitude drift plot (subsatellite longitude vs time)
   - Custom plot builder (any TLE parameter vs time)
   - Preset library with user-created plots
   - Zoom (mouse wheel) + pan (drag) on all plots
   - Save figure to server (ORBITAL/saved_plots/)
   - Load & browse saved plots from sidebar

   Dependencies: none — fetches /api/tle-history/:norad
   ============================================================ */
(function () {
  'use strict';

  const R_EARTH = 6378.137;
  const MU = 398600.4418;
  const J2000_MS = 946728000000;         // 2000-01-01T12:00:00Z in ms
  const GMST_J2000_DEG = 280.46061837;   // GMST at J2000 (degrees)
  const EARTH_ROT_DEG = 360.98564736;    // Earth rotation per solar day (degrees)
  const C = {
    bg: '#0a0e1a', surface: '#0f1629', surface2: '#151d33',
    border: 'rgba(255,255,255,0.06)', border2: 'rgba(255,255,255,0.10)',
    text: '#e2e8f0', text2: '#94a3b8', dim: '#475569', muted: '#334155',
    blue: '#4f8ff8', green: '#22d464', orange: '#fb8a30', red: '#f05353',
    yellow: '#eab308', cyan: '#06b6d4', purple: '#a78bfa', pink: '#f472b6',
  };

  function _gmstDeg(epochMs) {
    return ((GMST_J2000_DEG + EARTH_ROT_DEG * (epochMs - J2000_MS) / 86400000) % 360 + 360) % 360;
  }

  /* ── Derived orbital parameters from TLE history entry ── */
  function deriveParams(pt) {
    const sma = pt.sma || (pt.meanMotion ? Math.pow(MU / Math.pow(pt.meanMotion * 2 * Math.PI / 86400, 2), 1/3) : null);
    const ecc = pt.ecc || 0;
    const inc = pt.inc || 0;
    const raan = pt.raan || 0;
    const argp = pt.argp || 0;
    const mm = pt.meanMotion || (sma ? Math.sqrt(MU / (sma * sma * sma)) * 86400 / (2 * Math.PI) : null);
    const period = mm ? 1440 / mm : null;
    const apogee = sma ? sma * (1 + ecc) - R_EARTH : null;
    const perigee = sma ? sma * (1 - ecc) - R_EARTH : null;
    const meanAlt = sma ? sma - R_EARTH : null;
    const gmst = _gmstDeg(pt.epochMs);
    let geoLon = pt.meanAnomaly != null
      ? (((raan + argp + pt.meanAnomaly - gmst) % 360) + 360) % 360
      : (pt.geoLon || null);
    if (geoLon !== null && geoLon > 180) geoLon -= 360;
    const threatScore = _computeHistoricalThreat({ meanAlt });
    return { ...pt, sma, ecc, inc, raan, argp, mm, period, apogee, perigee, meanAlt, geoLon, threatScore };
  }

  /* ── Plot parameter definitions ── */
  const PARAMS = {
    apogee:   { label: 'Apogee (km)',         color: C.red,    fn: p => p.apogee,   unit: 'km' },
    perigee:  { label: 'Perigee (km)',         color: C.green,  fn: p => p.perigee,  unit: 'km' },
    meanAlt:  { label: 'Mean Altitude (km)',   color: C.blue,   fn: p => p.meanAlt,  unit: 'km' },
    sma:      { label: 'Semi-major Axis (km)', color: C.cyan,   fn: p => p.sma,      unit: 'km' },
    ecc:      { label: 'Eccentricity',         color: C.orange, fn: p => p.ecc,      unit: '' },
    inc:      { label: 'Inclination (°)',      color: C.purple, fn: p => p.inc,      unit: '°' },
    raan:     { label: 'RAAN (°)',             color: C.yellow, fn: p => p.raan,     unit: '°' },
    argp:     { label: 'Arg of Perigee (°)',   color: C.pink,   fn: p => p.argp,     unit: '°' },
    mm:       { label: 'Mean Motion (rev/d)',  color: C.text2,  fn: p => p.mm,       unit: 'rev/d' },
    period:   { label: 'Period (min)',         color: C.cyan,   fn: p => p.period,   unit: 'min' },
    geoLon:      { label: 'GEO Longitude (°E)',   color: C.blue,   fn: p => p.geoLon ?? p.meanLon, unit: '°E' },
    threatScore: { label: 'Threat Score (0–100)', color: C.red,    fn: p => p.threatScore,         unit: '' },
  };

  /* ── Preset plot configurations ── */
  const PRESETS = [
    { id: 'altitude',  name: 'Altitude Evolution',  series: ['apogee','meanAlt','perigee'], fill: 'meanAlt', desc: 'Apogee, mean altitude, and perigee over time' },
    { id: 'geo-lon',   name: 'GEO Longitude Drift', series: ['geoLon'], desc: 'Subsatellite longitude for GEO satellites' },
    { id: 'inc-time',  name: 'Inclination vs Time', series: ['inc'], desc: 'Orbital inclination evolution' },
    { id: 'ecc-time',  name: 'Eccentricity vs Time', series: ['ecc'], desc: 'Orbital eccentricity evolution' },
    { id: 'raan-time', name: 'RAAN vs Time',        series: ['raan'], desc: 'Right Ascension of Ascending Node' },
    { id: 'sma-time',  name: 'Semi-major Axis',     series: ['sma'], desc: 'Semi-major axis evolution (maneuver detection)' },
    { id: 'period',    name: 'Orbital Period',       series: ['period'], desc: 'Orbital period in minutes' },
    { id: 'threat',    name: 'Threat Score vs Time', series: ['threatScore'], fill: 'threatScore', desc: 'Historical threat score (cap+org+geo, behavior=0)' },
  ];

  /* ── Satellite metadata (for threat score computation) ── */
  let _satMeta = null; // { sensorType, country, userClass, ucsPurpose, name, _threatCap, _threatOrg }

  // Simplified inline threat score — capability+origin are static (from _satMeta),
  // geometry uses altitude only (no observer elevation available in history),
  // behavior is always 0 (no historical maneuver data).
  function _computeHistoricalThreat(pt) {
    if (!_satMeta) return null;
    const sCap = _satMeta._threatCap ?? _inferCap(_satMeta);
    const sOrg = _satMeta._threatOrg ?? _inferOrg(_satMeta);
    const alt = pt.meanAlt;
    let sGeo = 0;
    if (alt != null) {
      if      (alt <= 300)  sGeo = 40;
      else if (alt <= 500)  sGeo = 35;
      else if (alt <= 700)  sGeo = 30;
      else if (alt <= 1000) sGeo = 20;
      else                  sGeo = 5;
    }
    const raw = 0.35 * sCap + 0.30 * sOrg + 0.20 * sGeo;
    return Math.round(raw);
  }

  // Fallback capability inference from sensorType string (if pre-computed value unavailable)
  function _inferCap(meta) {
    const t = (meta.sensorType || '').toUpperCase();
    const table = { IMINT:95, RECON:95, 'EO-HR':90, SIGINT:90, ELINT:85, SAR:85,
                    RADAR:80, OPT:75, TIR:60, SWIR:55, MSI:50, COM:15, NAV:10, METEO:5 };
    return table[t] ?? 30;
  }

  // Fallback origin inference from country string (if pre-computed value unavailable)
  function _inferOrg(meta) {
    const c = (meta.country || '').toUpperCase();
    const table = { RUS:90, CIS:90, PRC:85, CHN:85, PRK:70, IRN:55, ISR:45,
                    IND:30, USA:25, PAK:20, UK:10, GBR:10, FR:10, FRA:10,
                    TUR:25, JPN:15, KOR:15, CHE:0, DEU:5, GER:5, ITA:5 };
    return table[c] ?? 20;
  }

  /* ── State ── */
  let _overlay = null;
  let _canvas = null;
  let _ctx2d = null;
  let _points = [];
  let _satname = '';
  let _norad = '';
  let _activeSeries = ['apogee','meanAlt','perigee'];
  let _fillSeries = 'meanAlt';
  let _hoverIdx = -1;
  let _raf = null;
  let _needRedraw = true;
  let _userPresets = [];
  let _activePreset = 'altitude';

  /* ── Zoom / pan state ── */
  // null = auto-fit from data; non-null = user-defined view
  let _view = { tMin: null, tMax: null, yMin: null, yMax: null };
  let _dragging = false;
  let _dragStartX = 0;
  let _dragStartY = 0;
  let _dragStartTMin = 0;
  let _dragStartTMax = 0;
  let _dragStartYMin = 0;
  let _dragStartYMax = 0;

  /* ── Saved plots ── */
  let _savedPlots = [];
  let _saveModal  = null;

  /* ── Multi-panel ── */
  let _panels         = [];  // panel state objects (up to 4)
  let _activePanelIdx = 0;   // which panel is current
  let _panelCount     = 1;   // layout: 1 | 2 | 4

  /* ── Load user presets from localStorage ── */
  try { _userPresets = JSON.parse(localStorage.getItem('orbital_plot_presets') || '[]'); } catch { _userPresets = []; }
  function saveUserPresets() {
    try { localStorage.setItem('orbital_plot_presets', JSON.stringify(_userPresets)); } catch {}
  }

  /* ── Canvas helpers ── */
  function getPad() { return { l: 75, r: 30, t: 52, b: 52 }; }

  function niceTicks(min, max, n) {
    if (min === max) { min -= 1; max += 1; }
    const range = max - min;
    const rough = range / Math.max(n, 1);
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const candidates = [1, 2, 2.5, 5, 10];
    let step = mag;
    for (const c of candidates) { if (c * mag >= rough) { step = c * mag; break; } }
    const ticks = [];
    let v = Math.ceil(min / step) * step;
    while (v <= max + step * 0.001) { ticks.push(+v.toPrecision(10)); v += step; }
    return ticks;
  }

  function timeTicks(tMin, tMax, n) {
    const span = tMax - tMin;
    const intervals = [86400000, 2*86400000, 7*86400000, 14*86400000, 30*86400000, 60*86400000, 90*86400000, 180*86400000, 365*86400000];
    let step = intervals[0];
    for (const iv of intervals) { if (span / iv <= n * 1.5) { step = iv; break; } }
    const ticks = [];
    let t = Math.ceil(tMin / step) * step;
    while (t <= tMax) { ticks.push(t); t += step; }
    return { ticks, step };
  }

  function fmtDate(ms, step) {
    const d = new Date(ms);
    if (step >= 365 * 86400000) return d.getUTCFullYear().toString();
    if (step >= 30 * 86400000) return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`;
    return `${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
  }

  /* ── Compute auto Y range from currently visible points ── */
  function computeAutoYRange(tMin, tMax) {
    let yMin = Infinity, yMax = -Infinity;
    for (const pt of _points) {
      if (pt.epochMs < tMin || pt.epochMs > tMax) continue;
      for (const key of _activeSeries) {
        const def = PARAMS[key];
        if (!def) continue;
        const v = def.fn(pt);
        if (v != null && isFinite(v)) { yMin = Math.min(yMin, v); yMax = Math.max(yMax, v); }
      }
    }
    if (yMin === Infinity) return null;
    const pad = (yMax - yMin) * 0.05 || 1;
    return { yMin: yMin - pad, yMax: yMax + pad };
  }

  /* ── Check if user has manually zoomed ── */
  function isZoomed() {
    return _view.tMin !== null || _view.tMax !== null || _view.yMin !== null || _view.yMax !== null;
  }

  /* ── Simplified world land polygons [longitude°, latitude°] ── */
  const _WORLD_LAND = [
    // North America
    [[-168,72],[-140,73],[-126,50],[-124,49],[-120,36],[-115,22],[-85,11],[-77,8],
     [-60,5],[-52,4],[-52,10],[-60,20],[-65,43],[-60,47],[-66,44],[-70,40],[-75,34],
     [-80,25],[-90,29],[-97,26],[-105,19],[-118,22],[-118,34],[-122,38],[-124,49],
     [-128,50],[-132,55],[-140,59],[-155,58],[-162,60],[-168,67]],
    // Greenland
    [[-73,77],[-65,76],[-52,70],[-44,65],[-48,61],[-54,64],[-64,67],[-72,76]],
    // South America
    [[-75,11],[-62,12],[-60,5],[-50,0],[-35,-5],[-35,-10],[-38,-20],
     [-44,-23],[-48,-28],[-52,-32],[-58,-34],[-62,-38],[-66,-42],[-68,-52],
     [-74,-52],[-72,-45],[-75,-38],[-70,-25],[-70,-15],[-76,-4],[-80,2],[-78,8]],
    // Europe (south + west coast)
    [[-10,36],[0,38],[8,44],[15,46],[20,47],[25,46],[32,47],[38,37],[30,36],
     [22,38],[15,38],[8,43],[2,43],[-5,36]],
    // Scandinavia
    [[5,58],[12,56],[16,56],[18,60],[25,65],[28,71],[20,71],[15,67],[8,63]],
    // UK + Ireland
    [[-6,50],[0,52],[0,58],[-6,59],[-7,55]],
    // Africa
    [[-18,15],[-15,5],[-5,5],[10,5],[20,0],[30,-10],[36,-18],[40,-20],
     [35,-26],[28,-35],[18,-34],[15,-28],[10,-14],[8,-5],[0,8],[-5,10],[-16,12]],
    // Madagascar
    [[44,-12],[50,-14],[50,-24],[44,-25],[44,-18]],
    // Arabia + Middle East
    [[32,30],[36,22],[38,16],[42,10],[52,14],[60,22],[56,24],[52,24],
     [50,25],[44,22],[38,18],[34,12]],
    // Indian Subcontinent
    [[62,22],[68,24],[72,22],[76,8],[78,8],[80,14],[86,20],[90,22],[90,20],
     [88,28],[82,28],[76,32],[72,28],[66,26]],
    // SE Asia (mainland + major islands)
    [[90,28],[100,22],[108,22],[110,18],[108,12],[100,5],[100,2],[104,-4],
     [108,-8],[116,-8],[120,-10],[125,-8],[128,2],[122,5],[118,5],[115,20],[110,22]],
    // East Asia (China + Korea)
    [[100,42],[108,48],[120,50],[128,50],[135,50],[140,48],[135,42],[130,32],
     [122,32],[118,24],[115,22],[108,22],[108,30],[100,42]],
    // Russia (Siberia + western Russia)
    [[30,50],[30,60],[30,70],[45,70],[60,68],[80,72],[100,72],[120,72],
     [140,70],[148,68],[148,58],[140,52],[128,50],[120,50],[108,52],[100,52],
     [90,54],[80,54],[70,55],[62,52],[50,50],[42,54],[36,48],[30,50]],
    // Australia
    [[114,-22],[118,-18],[122,-18],[130,-12],[136,-12],[138,-14],[142,-18],
     [148,-20],[152,-24],[153,-28],[150,-36],[148,-38],[144,-38],[138,-34],
     [134,-28],[130,-18],[124,-20],[120,-22]],
    // Japan
    [[130,31],[132,33],[135,34],[138,36],[141,38],[141,44],[140,45],[136,44],[132,34]],
  ];

  /* ── Main draw function ── */
  function draw() {
    if (_activePreset === 'geo-lon') { _drawGeoLon(); return; }
    if (!_canvas || !_ctx2d || !_points.length) return;
    const W = _canvas.clientWidth, H = _canvas.clientHeight;
    const ctx = _ctx2d;
    const pad = getPad();
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);

    // Determine X range
    const dataTMin = _points[0].epochMs;
    const dataTMax = _points[_points.length - 1].epochMs;
    const tMin = _view.tMin !== null ? _view.tMin : dataTMin;
    const tMax = _view.tMax !== null ? _view.tMax : dataTMax;
    const tSpan = tMax - tMin || 1;

    // Filter points in view (with some margin for line clipping)
    const visiblePts = _points.filter(p => p.epochMs >= tMin - tSpan * 0.02 && p.epochMs <= tMax + tSpan * 0.02);

    // Compute Y range across all active series for visible range
    let yMin = Infinity, yMax = -Infinity;
    const seriesData = _activeSeries.map(key => {
      const def = PARAMS[key];
      if (!def) return null;
      const vals = visiblePts.map(p => def.fn(p)).filter(v => v != null && isFinite(v));
      if (vals.length) {
        yMin = Math.min(yMin, ...vals);
        yMax = Math.max(yMax, ...vals);
      }
      return { key, def, vals: _points.map(p => def.fn(p)) };
    }).filter(Boolean);

    if (yMin === Infinity) {
      ctx.fillStyle = C.dim;
      ctx.font = '13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('No data for selected parameters', W/2, H/2);
      return;
    }

    const yPad = (yMax - yMin) * 0.05 || 1;
    if (_view.yMin !== null) { yMin = _view.yMin; } else { yMin -= yPad; }
    if (_view.yMax !== null) { yMax = _view.yMax; } else { yMax += yPad; }

    const xOf = (t) => pad.l + (t - tMin) / tSpan * pw;
    const yOf = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * ph;

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Grid Y
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    const yTicks = niceTicks(yMin, yMax, 6);
    for (const v of yTicks) {
      const y = yOf(v);
      if (y < pad.t || y > H - pad.b) continue;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
    }

    // Grid X
    const { ticks: xTicks, step: xStep } = timeTicks(tMin, tMax, 8);
    for (const t of xTicks) {
      const x = xOf(t);
      if (x < pad.l || x > W - pad.r) continue;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, H - pad.b); ctx.stroke();
    }

    // Threat level band annotations (only for threat preset)
    if (_activePreset === 'threat') {
      const BANDS = [
        { y: 80, label: 'CRITICAL', color: '#f05353' },
        { y: 60, label: 'HIGH',     color: '#fb6b3c' },
        { y: 40, label: 'ELEVATED', color: '#fb8a30' },
        { y: 20, label: 'LOW',      color: '#eab308' },
      ];
      ctx.save();
      ctx.setLineDash([4, 6]);
      ctx.lineWidth = 1;
      ctx.font = '9px monospace';
      for (const b of BANDS) {
        if (b.y < yMin || b.y > yMax) continue;
        const yPx = yOf(b.y);
        ctx.strokeStyle = b.color + '66';
        ctx.beginPath(); ctx.moveTo(pad.l, yPx); ctx.lineTo(W - pad.r, yPx); ctx.stroke();
        ctx.fillStyle = b.color + 'bb';
        ctx.textAlign = 'right';
        ctx.fillText(b.label, W - pad.r - 4, yPx - 3);
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Draw series
    for (const s of seriesData) {
      ctx.strokeStyle = s.def.color;
      ctx.lineWidth = s.key === _fillSeries ? 2 : 1.5;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < _points.length; i++) {
        const v = s.vals[i];
        if (v == null || !isFinite(v)) { started = false; continue; }
        const x = xOf(_points[i].epochMs), y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Fill under fill series
      if (s.key === _fillSeries && _points.length > 0) {
        const lastX = xOf(_points[_points.length-1].epochMs);
        const firstX = xOf(_points[0].epochMs);
        ctx.fillStyle = s.def.color + '10';
        ctx.lineTo(lastX, yOf(yMin));
        ctx.lineTo(firstX, yOf(yMin));
        ctx.closePath();
        ctx.fill();
      }

      // Points if few enough in view
      if (visiblePts.length <= 100) {
        for (let i = 0; i < _points.length; i++) {
          const v = s.vals[i];
          if (v == null || !isFinite(v) || i === _hoverIdx) continue;
          const x = xOf(_points[i].epochMs);
          if (x < pad.l - 5 || x > W - pad.r + 5) continue;
          ctx.fillStyle = s.def.color;
          ctx.beginPath();
          ctx.arc(x, yOf(v), 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore(); // End clip

    // Y axis labels (outside clip)
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = C.dim;
    for (const v of yTicks) {
      const y = yOf(v);
      if (y < pad.t || y > H - pad.b) continue;
      ctx.fillText(v.toFixed(v % 1 === 0 ? 0 : 2), pad.l - 8, y + 3);
    }

    // X axis labels
    ctx.textAlign = 'center';
    for (const t of xTicks) {
      const x = xOf(t);
      if (x < pad.l || x > W - pad.r) continue;
      ctx.fillText(fmtDate(t, xStep), x, H - pad.b + 16);
    }

    // Axes
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, H - pad.b); ctx.lineTo(W - pad.r, H - pad.b);
    ctx.stroke();

    // Hover crosshair
    if (_hoverIdx >= 0 && _hoverIdx < _points.length && !_dragging) {
      const pt = _points[_hoverIdx];
      const x = xOf(pt.epochMs);
      if (x >= pad.l && x <= W - pad.r) {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(255,255,255,0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, H - pad.b); ctx.stroke();
        ctx.setLineDash([]);

        ctx.save();
        ctx.beginPath(); ctx.rect(pad.l, pad.t, pw, ph); ctx.clip();
        for (const s of seriesData) {
          const v = s.vals[_hoverIdx];
          if (v == null || !isFinite(v)) continue;
          const y = yOf(v);
          ctx.fillStyle = C.bg;
          ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = s.def.color;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.restore();

        // Tooltip
        const lines = [new Date(pt.epochMs).toISOString().slice(0,10)];
        for (const s of seriesData) {
          const v = s.vals[_hoverIdx];
          if (v != null && isFinite(v)) lines.push(`${s.def.label}: ${v.toFixed(3)} ${s.def.unit}`);
        }
        const tx = x + 14, ty = pad.t + 10;
        const lh = 16, tw = 240, th = lines.length * lh + 10;
        const actualTx = tx + tw > W - 10 ? x - tw - 14 : tx;
        ctx.fillStyle = C.surface + 'ee';
        ctx.strokeStyle = C.border2;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(actualTx, ty, tw, th, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.text;
        ctx.font = '11px monospace';
        ctx.textAlign = 'left';
        lines.forEach((l, i) => ctx.fillText(l, actualTx + 8, ty + 15 + i * lh));
      }
    }

    // Legend (top-left in plot)
    ctx.textAlign = 'left';
    ctx.font = '11px monospace';
    let lx = pad.l + 8;
    for (const s of seriesData) {
      ctx.strokeStyle = s.def.color;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(lx, 20); ctx.lineTo(lx + 20, 20); ctx.stroke();
      ctx.fillStyle = C.text2;
      ctx.fillText(s.def.label, lx + 26, 24);
      lx += ctx.measureText(s.def.label).width + 46;
    }

    // Current values (top-right)
    if (_points.length) {
      ctx.textAlign = 'right';
      ctx.font = '11px monospace';
      let vy = 16;
      for (const s of seriesData) {
        const v = s.vals[_points.length - 1];
        if (v == null) continue;
        ctx.fillStyle = s.def.color;
        ctx.fillText(`${v.toFixed(2)} ${s.def.unit}`, W - pad.r - 4, vy);
        vy += 14;
      }
    }

    // Zoom hint (bottom-right, subtle)
    if (isZoomed()) {
      ctx.textAlign = 'right';
      ctx.font = '9px monospace';
      ctx.fillStyle = C.dim;
      ctx.fillText('double-clic: reset zoom', W - pad.r - 2, H - pad.b + 30);
    }
  }

  /* ── GEO Longitude Drift special draw ── */
  function _drawGeoLon() {
    if (!_canvas || !_ctx2d || !_points.length) return;
    const W = _canvas.clientWidth, H = _canvas.clientHeight;
    const ctx = _ctx2d;
    const pad = getPad(); // { l:75, r:30, t:52, b:52 }
    const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;

    // Filter points with valid geoLon
    const validPts = _points.filter(p => p.geoLon != null && isFinite(p.geoLon));

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);

    if (!validPts.length) {
      ctx.fillStyle = C.dim;
      ctx.font = '13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Données de longitude GEO non disponibles', W / 2, H / 2);
      ctx.fillStyle = C.muted;
      ctx.font = '11px monospace';
      ctx.fillText('Vérifiez que meanAnomaly est présent dans l\'historique TLE', W / 2, H / 2 + 20);
      return;
    }

    // Longitude range: X axis
    const lonMin = _view.yMin !== null ? _view.yMin : -180;
    const lonMax = _view.yMax !== null ? _view.yMax : 180;
    const lonSpan = lonMax - lonMin || 1;

    // Time range: Y axis (newest at top)
    const dataTMin = validPts[0].epochMs;
    const dataTMax = validPts[validPts.length - 1].epochMs;
    const tMin = _view.tMin !== null ? _view.tMin : dataTMin;
    const tMax = _view.tMax !== null ? _view.tMax : dataTMax;
    const tSpan = tMax - tMin || 1;

    const xOf  = lon => pad.l + (lon - lonMin) / lonSpan * pw;
    const yOf  = t   => pad.t + (1 - (t - tMin) / tSpan) * ph;  // newest = top
    const mapX = lon => pad.l + (lon - lonMin) / lonSpan * pw;   // same
    const mapY = lat => pad.t + (1 - (lat + 90) / 180) * ph;     // equirectangular

    // Ocean background
    ctx.fillStyle = '#0c1e30';
    ctx.fillRect(pad.l, pad.t, pw, ph);

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Land polygons
    ctx.fillStyle = 'rgba(28,58,38,0.75)';
    ctx.strokeStyle = 'rgba(45,90,55,0.5)';
    ctx.lineWidth = 0.6;
    for (const poly of _WORLD_LAND) {
      ctx.beginPath();
      for (let i = 0; i < poly.length; i++) {
        const [lon, lat] = poly[i];
        const x = mapX(lon), y = mapY(lat);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Longitude grid lines (every 30°)
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    for (let lon = Math.ceil(lonMin / 30) * 30; lon <= lonMax; lon += 30) {
      const x = xOf(lon);
      ctx.strokeStyle = lon === 0 ? 'rgba(255,255,200,0.18)' : 'rgba(255,255,255,0.05)';
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph); ctx.stroke();
    }

    // Equator (dashed)
    const eqY = mapY(0);
    if (eqY > pad.t && eqY < pad.t + ph) {
      ctx.strokeStyle = 'rgba(80,200,130,0.22)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(pad.l, eqY); ctx.lineTo(pad.l + pw, eqY); ctx.stroke();
      ctx.setLineDash([]);
    }

    // Time grid lines (Y axis)
    const { ticks: yTicks, step: yStep } = timeTicks(tMin, tMax, 7);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (const t of yTicks) {
      const y = yOf(t);
      if (y < pad.t || y > pad.t + ph) continue;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
    }

    // Satellite track line
    ctx.strokeStyle = C.blue;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false, prevLon = null;
    for (const pt of validPts) {
      if (pt.epochMs < tMin || pt.epochMs > tMax) { started = false; prevLon = null; continue; }
      const lon = pt.geoLon, x = xOf(lon), y = yOf(pt.epochMs);
      if (prevLon !== null && Math.abs(lon - prevLon) > 90) started = false;
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      prevLon = lon;
    }
    ctx.stroke();

    // Dots
    const inViewPts = validPts.filter(p => p.epochMs >= tMin && p.epochMs <= tMax);
    if (inViewPts.length <= 200) {
      ctx.fillStyle = C.blue;
      for (const pt of inViewPts) {
        ctx.beginPath();
        ctx.arc(xOf(pt.geoLon), yOf(pt.epochMs), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Hover highlight
    if (_hoverIdx >= 0 && _hoverIdx < _points.length && !_dragging) {
      const pt = _points[_hoverIdx];
      if (pt.geoLon != null && pt.epochMs >= tMin && pt.epochMs <= tMax) {
        const x = xOf(pt.geoLon), y = yOf(pt.epochMs);
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + pw, y); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ph); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = C.bg;
        ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = C.blue; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
        const lon = pt.geoLon;
        const lonStr = lon >= 0 ? `${lon.toFixed(3)}°E` : `${(-lon).toFixed(3)}°W`;
        const lines = [new Date(pt.epochMs).toISOString().slice(0, 10), `Longitude: ${lonStr}`];
        const lh = 16, tw = 200, th = lines.length * lh + 10;
        const tx = x + 12 + tw > pad.l + pw ? x - tw - 12 : x + 12;
        const ty = Math.max(pad.t + 4, Math.min(y - 10, pad.t + ph - th - 4));
        ctx.fillStyle = C.surface + 'ee'; ctx.strokeStyle = C.border2; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(tx, ty, tw, th, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.text; ctx.font = '11px monospace'; ctx.textAlign = 'left';
        lines.forEach((l, i) => ctx.fillText(l, tx + 8, ty + 15 + i * lh));
      }
    }

    ctx.restore(); // end clip

    // Y axis labels (time)
    ctx.fillStyle = C.dim;
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    for (const t of yTicks) {
      const y = yOf(t);
      if (y < pad.t - 2 || y > pad.t + ph + 2) continue;
      ctx.fillText(fmtDate(t, yStep), pad.l - 6, y + 3);
    }

    // X axis labels (longitude)
    ctx.textAlign = 'center';
    const lonTicks = niceTicks(lonMin, lonMax, Math.max(4, Math.floor(pw / 70)));
    for (const lon of lonTicks) {
      const x = xOf(lon);
      if (x < pad.l - 2 || x > pad.l + pw + 2) continue;
      const lbl = lon === 0 ? '0°' : lon > 0 ? `${lon}°E` : `${-lon}°W`;
      ctx.fillText(lbl, x, pad.t + ph + 16);
    }

    // Axes
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ph); ctx.lineTo(pad.l + pw, pad.t + ph);
    ctx.stroke();

    // Title
    ctx.fillStyle = C.text2;
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('GEO Longitude Drift  —  ' + (_satname || _norad), W / 2, pad.t - 10);

    // Legend
    ctx.fillStyle = C.blue;
    ctx.beginPath(); ctx.arc(pad.l + 10, pad.t - 30, 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = C.text2; ctx.font = '10px monospace'; ctx.textAlign = 'left';
    ctx.fillText('Longitude sous-satellite', pad.l + 18, pad.t - 26);

    // Zoom hint
    if (isZoomed()) {
      ctx.textAlign = 'right';
      ctx.font = '9px monospace';
      ctx.fillStyle = C.dim;
      ctx.fillText('double-clic: reset zoom', W - pad.r - 2, H - pad.b + 30);
    }
  }

  /* ── Satellite autocomplete search widget ── */
  // Replaces the simple NORAD input with a search-by-name-or-NORAD dropdown.
  // The `h` helper and `loadSat` are passed in from build() scope.
  function _buildSatSearch(h, loadSat) {
    const wrapper = document.createElement('div');
    wrapper.style.cssText = `position:relative;display:flex;align-items:center;gap:6px;`;

    const input = h('input', { id: 'plots-norad-input', placeholder: 'Satellite name or NORAD…', style: {
      width: '220px', padding: '4px 10px', background: C.surface, border: `1px solid ${C.border2}`,
      borderRadius: '4px', color: C.text, fontSize: '12px', fontFamily: 'inherit',
    }});

    const dropdown = document.createElement('div');
    dropdown.style.cssText = `position:absolute;top:calc(100% + 4px);left:0;width:320px;max-height:240px;
      overflow:auto;background:${C.surface};border:1px solid ${C.border2};
      border-radius:4px;display:none;z-index:100;box-shadow:0 8px 24px rgba(0,0,0,0.5);`;

    let _timer = null;
    input.addEventListener('input', () => {
      clearTimeout(_timer);
      const q = input.value.trim();
      if (q.length < 2) { dropdown.style.display = 'none'; return; }
      _timer = setTimeout(async () => {
        try {
          const results = await fetch(`/api/tles/search?q=${encodeURIComponent(q)}&limit=15`)
            .then(r => r.json());
          dropdown.innerHTML = '';
          if (!results.length) { dropdown.style.display = 'none'; return; }
          results.forEach(sat => {
            const row = document.createElement('div');
            row.style.cssText = `padding:7px 12px;cursor:pointer;font-size:11px;color:${C.text2};
              border-bottom:1px solid ${C.border};display:flex;justify-content:space-between;align-items:center;`;
            row.innerHTML = `<span style="color:${C.text};font-weight:600">${sat.name}</span>
              <span style="color:${C.dim};font-size:10px">#${sat.satnum}</span>`;
            row.addEventListener('mouseenter', () => row.style.background = C.surface2);
            row.addEventListener('mouseleave', () => row.style.background = 'transparent');
            row.addEventListener('mousedown', (e) => {
              e.preventDefault(); // prevent input blur before click fires
              input.value = sat.name;
              dropdown.style.display = 'none';
              loadSat(sat.satnum, sat.name);
            });
            dropdown.appendChild(row);
          });
          dropdown.style.display = 'block';
        } catch (_) {}
      }, 200);
    });

    // Also allow direct NORAD entry + Enter key
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = input.value.trim();
        if (/^\d+$/.test(val)) { dropdown.style.display = 'none'; loadSat(val); }
      }
      if (e.key === 'Escape') { dropdown.style.display = 'none'; }
    });

    // Close on outside click
    document.addEventListener('click', (e) => {
      if (!wrapper.contains(e.target)) dropdown.style.display = 'none';
    });

    wrapper.appendChild(input);
    wrapper.appendChild(dropdown);
    return wrapper;
  }

  /* ── Panel state helpers ── */

  // Save current module vars → panel object (call before switching away)
  function _saveActiveToPanel(p) {
    p.points       = _points;
    p.satname      = _satname;
    p.norad        = _norad;
    p.satMeta      = _satMeta;
    p.activeSeries = _activeSeries;
    p.fillSeries   = _fillSeries;
    p.activePreset = _activePreset;
    p.view         = _view;
    p.hoverIdx     = _hoverIdx;
  }

  // Load panel state → module vars (call after switching to new panel)
  function _loadFromPanel(p) {
    _canvas       = p.canvas;
    _ctx2d        = p.ctx;
    _points       = p.points;
    _satname      = p.satname;
    _norad        = p.norad;
    _satMeta      = p.satMeta;
    _activeSeries = p.activeSeries;
    _fillSeries   = p.fillSeries;
    _activePreset = p.activePreset;
    _view         = p.view;
    _hoverIdx     = -1;
    _dragging     = false;
  }

  function _switchToPanel(idx) {
    if (idx === _activePanelIdx || idx >= _panels.length) return;
    _saveActiveToPanel(_panels[_activePanelIdx]);
    _activePanelIdx = idx;
    _loadFromPanel(_panels[idx]);
    _needRedraw = true;
    _panels[idx].needRedraw = true;
    _updatePanelFocus();
  }

  function _updatePanelFocus() {
    _panels.forEach((p, i) => {
      if (!p.el) return;
      p.el.style.outline = i === _activePanelIdx
        ? `2px solid ${C.blue}` : `1px solid ${C.border}`;
      if (p.indicator) p.indicator.style.background = i === _activePanelIdx ? C.blue : C.muted;
    });
    const ap = _panels[_activePanelIdx];
    const label = document.getElementById('plots-sat-label');
    if (label && ap) label.textContent = ap.norad ? `— ${ap.satname || ap.norad} (#${ap.norad})` : '';
    updateZoomButton();
  }

  function _syncActivePanelUI() {
    const ap = _panels[_activePanelIdx];
    if (!ap) return;
    if (ap.miniSat) ap.miniSat.value = _satname || _norad || '';
    const label = document.getElementById('plots-sat-label');
    if (label) label.textContent = _norad ? `— ${_satname} (#${_norad})` : '';
  }

  function _setLayout(n) {
    if (_panelCount === n) return;
    _saveActiveToPanel(_panels[_activePanelIdx]);
    _panelCount = n;
    const grid = document.getElementById('plots-canvas-grid');
    if (!grid) return;
    grid.style.gridTemplateColumns = n >= 2 ? '1fr 1fr' : '1fr';
    grid.style.gridTemplateRows    = n >= 4 ? '1fr 1fr' : '1fr';
    _panels.forEach((p, i) => {
      if (p.el) p.el.style.display = i < n ? 'flex' : 'none';
    });
    if (_activePanelIdx >= n) {
      _activePanelIdx = 0;
      _loadFromPanel(_panels[0]);
    }
    _updatePanelFocus();
    _updateLayoutButtons(n);
    _panels.forEach((p, i) => { if (i < n) p.needRedraw = true; });
    _needRedraw = true;
  }

  function _updateLayoutButtons(n) {
    [1, 2, 4].forEach(k => {
      const btn = document.getElementById(`plots-layout-${k}`);
      if (!btn) return;
      const active = k === n;
      btn.style.background   = active ? C.blue + '33' : C.surface;
      btn.style.borderColor  = active ? C.blue + '88' : C.border;
      btn.style.color        = active ? C.blue : C.dim;
    });
  }

  /* ── Build overlay ── */
  function build() {
    if (_overlay) return;
    const h = (tag, attrs, ...ch) => {
      const el = document.createElement(tag);
      if (attrs) Object.entries(attrs).forEach(([k, v]) => {
        if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'className') el.className = v;
        else el.setAttribute(k, v);
      });
      ch.flat(9).forEach(c => { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
      return el;
    };

    _overlay = h('div', { id: 'plots-studio-overlay', style: {
      position: 'fixed', inset: 0, zIndex: 960, background: 'rgba(0,0,0,0.8)',
      backdropFilter: 'blur(6px)', display: 'none',
      fontFamily: "'JetBrains Mono','SF Mono','Fira Code',monospace", fontSize: '12px', color: C.text
    }});

    const panel = h('div', { style: {
      maxWidth: '1500px', width: '96vw', height: '92vh', margin: '4vh auto',
      background: C.bg, border: `1px solid ${C.border2}`, borderRadius: '8px',
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      boxShadow: '0 32px 64px rgba(0,0,0,0.6)'
    }});

    /* Header */
    const header = h('div', { style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '10px 20px', borderBottom: `1px solid ${C.border}`, flexShrink: 0
    }},
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
        h('span', { style: { fontSize: '14px', fontWeight: 700, color: C.blue, letterSpacing: '2px' } }, 'ORBITAL'),
        h('span', { style: { fontSize: '13px', fontWeight: 700, letterSpacing: '1px' } }, 'PLOTS STUDIO'),
        h('span', { id: 'plots-sat-label', style: { color: C.text2, fontSize: '12px' } }),
      ),
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        _buildSatSearch(h, loadSat),
        h('div', { style: { width: '1px', height: '18px', background: C.border, margin: '0 2px' } }),
        ...[1, 2, 4].map(n => h('button', {
          id: `plots-layout-${n}`, title: `${n} panneau${n > 1 ? 'x' : ''}`,
          onClick: () => _setLayout(n),
          style: {
            padding: '3px 8px', background: n === 1 ? C.blue + '33' : C.surface,
            border: `1px solid ${n === 1 ? C.blue + '88' : C.border}`,
            borderRadius: '4px', color: n === 1 ? C.blue : C.dim,
            fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
          }
        }, n === 1 ? '▪' : n === 2 ? '▪▪' : '⊞')),
        h('div', { style: { width: '1px', height: '18px', background: C.border, margin: '0 2px' } }),
        h('button', { id: 'plots-reset-zoom-btn', onClick: resetZoom, style: {
          padding: '4px 10px', background: C.yellow + '22', border: `1px solid ${C.yellow}44`,
          borderRadius: '4px', color: C.yellow, fontSize: '11px', fontWeight: 600,
          cursor: 'pointer', fontFamily: 'inherit', display: 'none'
        }}, '⊘ Reset Zoom'),
        h('button', { id: 'plots-save-btn', onClick: openSaveModal, style: {
          padding: '4px 10px', background: C.green + '22', border: `1px solid ${C.green}44`,
          borderRadius: '4px', color: C.green, fontSize: '11px', fontWeight: 600,
          cursor: 'pointer', fontFamily: 'inherit'
        }}, '💾 Save'),
        h('button', { onClick: close, style: {
          background: 'none', border: 'none', color: C.dim, fontSize: '18px', cursor: 'pointer', padding: '4px 8px'
        }}, '✕'),
      )
    );

    /* Body = sidebar + canvas */
    const body = h('div', { style: { flex: 1, display: 'flex', overflow: 'hidden' } });

    /* Sidebar */
    const sidebar = h('div', { id: 'plots-sidebar', style: {
      width: '240px', flexShrink: 0, borderRight: `1px solid ${C.border}`,
      overflow: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: '4px'
    }});

    const secLabel = (text) => h('div', { style: {
      fontSize: '9px', fontWeight: 700, color: C.dim, letterSpacing: '1.2px',
      textTransform: 'uppercase', padding: '8px 0 4px', borderBottom: `1px solid ${C.border}`
    }}, text);

    sidebar.appendChild(secLabel('PRESETS'));
    PRESETS.forEach(p => {
      sidebar.appendChild(h('button', {
        'data-preset': p.id,
        onClick: () => applyPreset(p),
        style: {
          display: 'block', width: '100%', padding: '8px 10px', background: C.surface,
          border: `1px solid ${C.border}`, borderRadius: '4px', cursor: 'pointer',
          textAlign: 'left', color: C.text2, fontSize: '11px', fontFamily: 'inherit',
          transition: 'all 0.15s', marginBottom: '2px'
        }
      },
        h('div', { style: { fontWeight: 600, fontSize: '12px', color: C.text } }, p.name),
        h('div', { style: { fontSize: '10px', color: C.dim, marginTop: '2px' } }, p.desc),
      ));
    });

    sidebar.appendChild(secLabel('USER PLOTS'));
    sidebar.appendChild(h('div', { id: 'plots-user-list' }));

    sidebar.appendChild(secLabel('CREATE CUSTOM PLOT'));
    const builder = h('div', { id: 'plots-builder', style: { padding: '4px 0' } });

    Object.entries(PARAMS).forEach(([key, def]) => {
      const row = h('label', { style: {
        display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 0',
        cursor: 'pointer', fontSize: '11px', color: C.text2
      }},
        h('input', { type: 'checkbox', 'data-param': key, style: { accentColor: def.color } }),
        h('span', { style: { width: '10px', height: '10px', borderRadius: '2px', background: def.color, flexShrink: 0 } }),
        def.label,
      );
      builder.appendChild(row);
    });

    builder.appendChild(h('div', { style: { marginTop: '8px', display: 'flex', gap: '4px' } },
      h('input', { id: 'plots-custom-name', placeholder: 'Plot name', style: {
        flex: 1, padding: '4px 8px', background: C.surface, border: `1px solid ${C.border2}`,
        borderRadius: '4px', color: C.text, fontSize: '11px', fontFamily: 'inherit'
      }}),
      h('button', { onClick: saveCustomPlot, style: {
        padding: '4px 10px', background: C.green + '33', border: `1px solid ${C.green}44`,
        borderRadius: '4px', color: C.green, fontSize: '11px', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit'
      }}, 'Save'),
    ));
    builder.appendChild(h('button', { onClick: applyCustom, style: {
      marginTop: '4px', width: '100%', padding: '6px', background: C.blue, border: 'none',
      borderRadius: '4px', color: '#fff', fontSize: '11px', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit'
    }}, '▶ Plot Selected'));

    sidebar.appendChild(builder);

    /* Saved plots section */
    sidebar.appendChild(secLabel('SAVED PLOTS'));
    sidebar.appendChild(h('div', { id: 'plots-saved-list' }));
    sidebar.appendChild(h('button', { onClick: loadSavedPlots, style: {
      marginTop: '4px', width: '100%', padding: '5px', background: C.surface,
      border: `1px solid ${C.border}`, borderRadius: '4px', color: C.dim,
      fontSize: '10px', cursor: 'pointer', fontFamily: 'inherit'
    }}, '↻ Refresh'));

    /* ── Multi-panel canvas grid ── */
    const canvasGrid = h('div', { id: 'plots-canvas-grid', style: {
      flex: 1, display: 'grid', overflow: 'hidden',
      gridTemplateColumns: '1fr', gridTemplateRows: '1fr',
    }});

    // Pre-build 4 panel cells; show 1, 2, or 4 depending on layout
    for (let pi = 0; pi < 4; pi++) {
      /* Mini-header: indicator dot + satellite search + preset selector */
      const indicator = h('div', { style: {
        width: '6px', height: '6px', borderRadius: '50%', flexShrink: 0,
        background: pi === 0 ? C.blue : C.muted, marginRight: '2px',
      }});

      const miniSat = h('input', {
        placeholder: 'Satellite / NORAD…',
        style: {
          flex: 1, background: 'none', border: 'none', outline: 'none',
          color: C.text2, fontSize: '10px', fontFamily: 'inherit',
          padding: '0 4px', minWidth: 0, cursor: 'text',
        }
      });

      const presetSel = h('select', { style: {
        background: C.surface, border: `1px solid ${C.border}`, color: C.text2,
        fontSize: '10px', fontFamily: 'inherit', padding: '1px 2px',
        cursor: 'pointer', maxWidth: '130px', borderRadius: '3px', outline: 'none',
      }});
      PRESETS.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id; opt.textContent = p.name;
        presetSel.appendChild(opt);
      });

      const cellHeader = h('div', { style: {
        display: 'flex', alignItems: 'center', gap: '4px', padding: '0 6px',
        height: '24px', background: C.surface, borderBottom: `1px solid ${C.border}`,
        flexShrink: 0, overflow: 'hidden',
      }}, indicator, miniSat, presetSel);

      /* Canvas container (fills remaining height in the cell) */
      const canvasContainer = h('div', { style: {
        flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0,
      }});
      const cellCanvas = h('canvas', { style: {
        width: '100%', height: '100%', display: 'block', cursor: 'crosshair',
      }});
      canvasContainer.appendChild(cellCanvas);

      /* Status placeholder for panel 0 */
      if (pi === 0) {
        canvasContainer.appendChild(h('div', { id: 'plots-status', style: {
          position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
          color: C.dim, fontSize: '13px', textAlign: 'center',
          pointerEvents: 'none', lineHeight: '1.8', userSelect: 'none',
        }}, 'Enter a satellite name or NORAD,\nor select a preset from the sidebar'));
        canvasContainer.appendChild(h('div', { id: 'plots-zoom-hint', style: {
          position: 'absolute', bottom: '8px', right: '8px', color: C.muted,
          fontSize: '9px', pointerEvents: 'none', letterSpacing: '0.5px',
        }}, '🖱 wheel: zoom X  · Ctrl+wheel: zoom Y  · drag: pan  · dblclick: reset'));
      }

      /* Cell container */
      const cell = h('div', { style: {
        display: pi === 0 ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden',
        outline: pi === 0 ? `2px solid ${C.blue}` : `1px solid ${C.border}`,
        position: 'relative',
      }}, cellHeader, canvasContainer);

      /* Panel state object */
      const panelState = {
        idx: pi, el: cell, canvas: cellCanvas, ctx: cellCanvas.getContext('2d'),
        indicator, miniSat, presetSel, needRedraw: true,
        points: [], satname: '', norad: '', satMeta: null,
        activeSeries: ['apogee','meanAlt','perigee'], fillSeries: 'meanAlt',
        activePreset: 'altitude',
        view: { tMin: null, tMax: null, yMin: null, yMax: null },
        hoverIdx: -1,
      };
      _panels.push(panelState);

      /* Activate on mousedown (before drag) */
      cell.addEventListener('mousedown', () => { if (pi !== _activePanelIdx) _switchToPanel(pi); });

      /* Mini satellite search */
      let _miniTimer = null;
      miniSat.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        clearTimeout(_miniTimer);
        const q = miniSat.value.trim();
        if (!q) return;
        if (pi !== _activePanelIdx) _switchToPanel(pi);
        if (/^\d+$/.test(q)) { loadSat(q); return; }
        fetch(`/api/tles/search?q=${encodeURIComponent(q)}&limit=1`)
          .then(r => r.json())
          .then(res => { if (res.length) loadSat(res[0].satnum, res[0].name); })
          .catch(() => {});
      });

      /* Preset selector */
      presetSel.addEventListener('change', () => {
        if (pi !== _activePanelIdx) _switchToPanel(pi);
        const p = PRESETS.find(p => p.id === presetSel.value);
        if (p) applyPreset(p);
      });

      /* Pointer events — only process if this is the active panel */
      cellCanvas.addEventListener('pointermove', e => {
        if (pi === _activePanelIdx) onPointerMove(e);
      });
      cellCanvas.addEventListener('pointerdown', e => {
        if (pi !== _activePanelIdx) _switchToPanel(pi);
        onPointerDown(e);
      });
      cellCanvas.addEventListener('pointerup', onPointerUp);
      cellCanvas.addEventListener('pointercancel', onPointerUp);
      cellCanvas.addEventListener('mouseleave', () => {
        if (pi === _activePanelIdx && !_dragging) { _hoverIdx = -1; _needRedraw = true; }
      });
      cellCanvas.addEventListener('wheel', e => {
        if (pi !== _activePanelIdx) _switchToPanel(pi);
        onWheel(e);
      }, { passive: false });
      cellCanvas.addEventListener('dblclick', () => {
        if (pi !== _activePanelIdx) _switchToPanel(pi);
        resetZoom();
      });

      /* Per-canvas resize observer */
      const ro = new ResizeObserver(() => {
        const dpr = window.devicePixelRatio || 1;
        const cw = cellCanvas.clientWidth, ch = cellCanvas.clientHeight;
        if (!cw || !ch) return;
        cellCanvas.width  = cw * dpr;
        cellCanvas.height = ch * dpr;
        panelState.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (pi === _activePanelIdx) _needRedraw = true;
        else panelState.needRedraw = true;
      });
      ro.observe(canvasContainer);

      canvasGrid.appendChild(cell);
    }

    /* Point module vars at panel 0 (active by default) */
    _loadFromPanel(_panels[0]);

    body.append(sidebar, canvasGrid);
    panel.append(header, body);
    _overlay.appendChild(panel);
    document.body.appendChild(_overlay);

    _overlay.addEventListener('click', e => { if (e.target === _overlay) close(); });

    /* Save modal */
    _saveModal = h('div', { id: 'plots-save-modal', style: {
      position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
      background: C.surface, border: `1px solid ${C.border2}`, borderRadius: '8px',
      padding: '20px', width: '320px', zIndex: 10, display: 'none',
      boxShadow: '0 8px 32px rgba(0,0,0,0.5)'
    }},
      h('div', { style: { fontSize: '13px', fontWeight: 700, marginBottom: '12px', color: C.text } }, '💾 Save Figure'),
      h('div', { style: { fontSize: '11px', color: C.text2, marginBottom: '6px' } }, 'Filename (sans extension) :'),
      h('input', { id: 'plots-save-name', style: {
        width: '100%', padding: '6px 10px', background: C.bg, border: `1px solid ${C.border2}`,
        borderRadius: '4px', color: C.text, fontSize: '12px', fontFamily: 'inherit', marginBottom: '12px'
      }}),
      h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
        h('button', { onClick: () => { _saveModal.style.display = 'none'; }, style: {
          padding: '5px 14px', background: 'none', border: `1px solid ${C.border2}`,
          borderRadius: '4px', color: C.text2, fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit'
        }}, 'Annuler'),
        h('button', { onClick: confirmSave, style: {
          padding: '5px 14px', background: C.green, border: 'none',
          borderRadius: '4px', color: '#000', fontSize: '11px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit'
        }}, 'Enregistrer'),
      )
    );
    panel.appendChild(_saveModal);

    /* Image viewer overlay */
    panel.appendChild(h('div', { id: 'plots-img-viewer', style: {
      position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 11,
      display: 'none', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px'
    }},
      h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } },
        h('span', { id: 'plots-img-viewer-name', style: { color: C.text2, fontSize: '12px' } }),
        h('button', { onClick: () => { document.getElementById('plots-img-viewer').style.display = 'none'; }, style: {
          background: 'none', border: `1px solid ${C.border2}`, borderRadius: '4px',
          color: C.text2, fontSize: '11px', cursor: 'pointer', padding: '3px 10px', fontFamily: 'inherit'
        }}, '✕ Fermer'),
      ),
      h('img', { id: 'plots-img-viewer-img', style: {
        maxWidth: '90%', maxHeight: '80vh', borderRadius: '6px',
        border: `1px solid ${C.border2}`, objectFit: 'contain'
      }}),
    ));

    renderUserPresets();
    loadSavedPlots();
  }

  /* ── Mouse / pointer event handlers ── */
  function onPointerDown(e) {
    if (e.button !== 0) return;
    _dragging = true;
    _canvas.setPointerCapture(e.pointerId);
    _canvas.style.cursor = 'grabbing';
    const pad = getPad();
    const pw = _canvas.clientWidth - pad.l - pad.r;
    const ph = _canvas.clientHeight - pad.t - pad.b;
    _dragStartX = e.clientX;
    _dragStartY = e.clientY;
    const tMin = _view.tMin !== null ? _view.tMin : (_points.length ? _points[0].epochMs : 0);
    const tMax = _view.tMax !== null ? _view.tMax : (_points.length ? _points[_points.length-1].epochMs : 1);
    _dragStartTMin = tMin;
    _dragStartTMax = tMax;
    if (_activePreset === 'geo-lon') {
      _dragStartYMin = _view.yMin !== null ? _view.yMin : -180;
      _dragStartYMax = _view.yMax !== null ? _view.yMax : 180;
    } else {
      _dragStartYMin = _view.yMin;
      _dragStartYMax = _view.yMax;
    }
  }

  function onPointerMove(e) {
    if (_dragging) {
      const pad = getPad();
      const W = _canvas.clientWidth, H = _canvas.clientHeight;
      const pw = W - pad.l - pad.r;
      const ph = H - pad.t - pad.b;
      const dx = e.clientX - _dragStartX;
      const dy = e.clientY - _dragStartY;

      if (_activePreset === 'geo-lon') {
        // GEO mode: dx → pan longitude (X), dy → pan time (Y, newest-at-top so reversed)
        const lonSpan = _dragStartYMax - _dragStartYMin;
        _view.yMin = _dragStartYMin - (dx / pw) * lonSpan;
        _view.yMax = _dragStartYMax - (dx / pw) * lonSpan;
        const tSpan2 = _dragStartTMax - _dragStartTMin;
        _view.tMin = _dragStartTMin + (dy / ph) * tSpan2;
        _view.tMax = _dragStartTMax + (dy / ph) * tSpan2;
      } else {
        const tSpan = _dragStartTMax - _dragStartTMin;
        const dt = -(dx / pw) * tSpan;
        _view.tMin = _dragStartTMin + dt;
        _view.tMax = _dragStartTMax + dt;
        if (_dragStartYMin !== null && _dragStartYMax !== null) {
          const ySpan = _dragStartYMax - _dragStartYMin;
          const dy2 = (dy / ph) * ySpan;
          _view.yMin = _dragStartYMin + dy2;
          _view.yMax = _dragStartYMax + dy2;
        }
      }

      _hoverIdx = -1;
      _needRedraw = true;
      updateZoomButton();
    } else {
      // hover
      if (!_points.length) return;
      const rect = _canvas.getBoundingClientRect();
      const pad = getPad();

      if (_activePreset === 'geo-lon') {
        // GEO mode: hover by time proximity along Y axis (newest at top)
        const my = e.clientY - rect.top;
        const ph = rect.height - pad.t - pad.b;
        const tMin = _view.tMin !== null ? _view.tMin : _points[0].epochMs;
        const tMax = _view.tMax !== null ? _view.tMax : _points[_points.length - 1].epochMs;
        const tSpan = tMax - tMin || 1;
        const fy = Math.max(0, Math.min(1, (my - pad.t) / ph));
        const mouseT = tMax - fy * tSpan;  // fy=0 (top) = tMax (newest)
        let bestIdx = 0, bestDist = Infinity;
        for (let i = 0; i < _points.length; i++) {
          const d = Math.abs(_points[i].epochMs - mouseT);
          if (d < bestDist) { bestDist = d; bestIdx = i; }
        }
        if (_hoverIdx !== bestIdx) { _hoverIdx = bestIdx; _needRedraw = true; }
        return;
      }

      const mx = e.clientX - rect.left;
      const pw = rect.width - pad.l - pad.r;
      const tMin = _view.tMin !== null ? _view.tMin : _points[0].epochMs;
      const tMax = _view.tMax !== null ? _view.tMax : _points[_points.length-1].epochMs;
      const tSpan = tMax - tMin || 1;
      const mouseT = tMin + ((mx - pad.l) / pw) * tSpan;

      let bestIdx = 0, bestDist = Infinity;
      for (let i = 0; i < _points.length; i++) {
        const d = Math.abs(_points[i].epochMs - mouseT);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      if (_hoverIdx !== bestIdx) { _hoverIdx = bestIdx; _needRedraw = true; }
    }
  }

  function onPointerUp(e) {
    if (_dragging) {
      _dragging = false;
      _canvas.style.cursor = 'crosshair';
      _hoverIdx = -1;
      _needRedraw = true;
    }
  }

  function onWheel(e) {
    e.preventDefault();
    if (!_points.length) return;
    const rect = _canvas.getBoundingClientRect();
    const pad = getPad();
    const pw = rect.width - pad.l - pad.r;
    const ph = rect.height - pad.t - pad.b;
    const ZOOM_FACTOR = e.deltaY > 0 ? 1.18 : 1 / 1.18;

    if (_activePreset === 'geo-lon') {
      if (e.ctrlKey || e.shiftKey) {
        // Zoom time (Y axis, newest at top)
        const my = e.clientY - rect.top;
        const fy = Math.max(0, Math.min(1, (my - pad.t) / ph));
        const tMin0 = _view.tMin !== null ? _view.tMin : _points[0].epochMs;
        const tMax0 = _view.tMax !== null ? _view.tMax : _points[_points.length - 1].epochMs;
        const tSpan = tMax0 - tMin0;
        const mouseT = tMax0 - fy * tSpan;     // fy=0 (top) = tMax
        const newSpan = tSpan * ZOOM_FACTOR;
        const frac = (tMax0 - mouseT) / tSpan;
        _view.tMax = mouseT + frac * newSpan;
        _view.tMin = _view.tMax - newSpan;
      } else {
        // Zoom longitude (X axis)
        const mx = e.clientX - rect.left;
        const fx = Math.max(0, Math.min(1, (mx - pad.l) / pw));
        const lonMin0 = _view.yMin !== null ? _view.yMin : -180;
        const lonMax0 = _view.yMax !== null ? _view.yMax : 180;
        const lonSpan = lonMax0 - lonMin0;
        const mouseLon = lonMin0 + fx * lonSpan;
        const newSpan = lonSpan * ZOOM_FACTOR;
        _view.yMin = mouseLon - fx * newSpan;
        _view.yMax = mouseLon + (1 - fx) * newSpan;
      }
      _hoverIdx = -1; _needRedraw = true; updateZoomButton();
      return;
    }

    if (e.ctrlKey || e.shiftKey) {
      // Y axis zoom around mouse position
      const my = e.clientY - rect.top;
      const fy = (my - pad.t) / ph;  // 0=top, 1=bottom

      // Determine current Y range
      let yMinData = Infinity, yMaxData = -Infinity;
      for (const key of _activeSeries) {
        const def = PARAMS[key];
        if (!def) continue;
        for (const pt of _points) {
          const v = def.fn(pt);
          if (v != null && isFinite(v)) { yMinData = Math.min(yMinData, v); yMaxData = Math.max(yMaxData, v); }
        }
      }
      if (yMinData === Infinity) return;
      const autoYPad = (yMaxData - yMinData) * 0.05 || 1;
      const curYMin = _view.yMin !== null ? _view.yMin : yMinData - autoYPad;
      const curYMax = _view.yMax !== null ? _view.yMax : yMaxData + autoYPad;

      const ySpan = curYMax - curYMin;
      // Mouse Y in data space (note: y=0 is top, higher y = lower value)
      const mouseY = curYMax - fy * ySpan;
      const newSpan = ySpan * ZOOM_FACTOR;
      _view.yMin = mouseY - (1 - fy) * newSpan;
      _view.yMax = mouseY + fy * newSpan;
    } else {
      // X axis zoom around mouse position
      const mx = e.clientX - rect.left;
      const fx = Math.max(0, Math.min(1, (mx - pad.l) / pw));

      const tMin = _view.tMin !== null ? _view.tMin : _points[0].epochMs;
      const tMax = _view.tMax !== null ? _view.tMax : _points[_points.length - 1].epochMs;
      const tSpan = tMax - tMin;
      const mouseT = tMin + fx * tSpan;
      const newSpan = tSpan * ZOOM_FACTOR;

      _view.tMin = mouseT - fx * newSpan;
      _view.tMax = mouseT + (1 - fx) * newSpan;
    }

    _hoverIdx = -1;
    _needRedraw = true;
    updateZoomButton();
  }

  function resetZoom() {
    _view = { tMin: null, tMax: null, yMin: null, yMax: null };
    _needRedraw = true;
    updateZoomButton();
  }

  function updateZoomButton() {
    const btn = document.getElementById('plots-reset-zoom-btn');
    if (btn) btn.style.display = isZoomed() ? 'block' : 'none';
  }

  /* ── Save figure ── */
  function openSaveModal() {
    if (!_points.length) return;
    if (!_saveModal) return;
    // Build default name: {satname}-DD-MM-YYYY
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    const safeName = (_satname || _norad).replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
    const defaultName = `${safeName}-${dd}-${mm}-${yyyy}`;
    const inp = document.getElementById('plots-save-name');
    if (inp) inp.value = defaultName;
    _saveModal.style.display = 'block';
    setTimeout(() => { if (inp) { inp.select(); } }, 50);
  }

  async function confirmSave() {
    const inp = document.getElementById('plots-save-name');
    const name = (inp?.value || '').trim();
    if (!name) return;
    _saveModal.style.display = 'none';

    // Render full canvas to PNG without hover highlight
    const savedIdx = _hoverIdx;
    _hoverIdx = -1;
    draw();

    // Convert canvas to binary PNG blob (no base64 overhead)
    const blob = await new Promise(resolve => _canvas.toBlob(resolve, 'image/png'));

    try {
      const params = new URLSearchParams({ name, norad: _norad, satname: _satname, preset: _activePreset || '' });
      const res = await fetch(`/api/plots/save?${params}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob,
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || 'Save failed');
      _hoverIdx = savedIdx;
      _needRedraw = true;
      loadSavedPlots();
      // Brief visual feedback
      const btn = document.getElementById('plots-save-btn');
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = '✓ Saved!';
        btn.style.background = C.green + '44';
        setTimeout(() => { btn.textContent = orig; btn.style.background = C.green + '22'; }, 1800);
      }
    } catch (err) {
      _hoverIdx = savedIdx;
      _needRedraw = true;
      alert(`Erreur lors de la sauvegarde : ${err.message}`);
    }
  }

  /* ── Saved plots management ── */
  async function loadSavedPlots() {
    const el = document.getElementById('plots-saved-list');
    if (!el) return;
    try {
      const res = await fetch('/api/plots/saved');
      const json = await res.json();
      _savedPlots = json.plots || [];
      renderSavedPlots();
    } catch {
      el.style.cssText = `color:${C.dim};font-size:10px;padding:4px 0;`;
      el.textContent = 'Impossible de charger';
    }
  }

  function renderSavedPlots() {
    const el = document.getElementById('plots-saved-list');
    if (!el) return;
    el.textContent = '';
    if (!_savedPlots.length) {
      el.style.cssText = `color:${C.dim};font-size:10px;padding:4px 0;`;
      el.textContent = 'Aucune figure sauvegardée';
      return;
    }
    el.style.cssText = '';
    _savedPlots.forEach(p => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 0;gap:4px;';

      const btn = document.createElement('button');
      btn.style.cssText = `background:none;border:none;color:${C.text2};font-size:10px;cursor:pointer;font-family:inherit;text-align:left;flex:1;padding:3px 4px;border-radius:3px;line-height:1.4;min-width:0;overflow:hidden;`;
      btn.title = p.name;
      const nameEl = document.createElement('div');
      nameEl.textContent = p.name;
      nameEl.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      const metaEl = document.createElement('div');
      metaEl.textContent = p.date || '';
      metaEl.style.cssText = `color:${C.dim};font-size:9px;`;
      btn.appendChild(nameEl);
      btn.appendChild(metaEl);
      btn.addEventListener('click', () => viewSavedPlot(p));
      btn.addEventListener('mouseenter', () => btn.style.background = C.surface2);
      btn.addEventListener('mouseleave', () => btn.style.background = 'none');

      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Supprimer';
      del.style.cssText = `background:none;border:none;color:${C.dim};font-size:10px;cursor:pointer;padding:2px 4px;flex-shrink:0;`;
      del.addEventListener('click', () => deleteSavedPlot(p.filename));

      row.append(btn, del);
      el.appendChild(row);
    });
  }

  function viewSavedPlot(p) {
    const viewer = document.getElementById('plots-img-viewer');
    const img = document.getElementById('plots-img-viewer-img');
    const nameEl = document.getElementById('plots-img-viewer-name');
    if (!viewer || !img) return;
    img.src = `/api/plots/saved/${encodeURIComponent(p.filename)}`;
    if (nameEl) nameEl.textContent = p.name;
    viewer.style.display = 'flex';
  }

  async function deleteSavedPlot(filename) {
    if (!confirm(`Supprimer "${filename}" ?`)) return;
    try {
      const res = await fetch(`/api/plots/saved/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || 'Delete failed');
      loadSavedPlots();
    } catch (err) {
      alert(`Erreur : ${err.message}`);
    }
  }

  /* ── Preset management ── */
  function applyPreset(p) {
    _activePreset = p.id;
    _activeSeries = [...p.series];
    _fillSeries = p.fill || null;
    highlightActivePreset(p.id);
    uncheckAll();
    p.series.forEach(key => {
      const cb = document.querySelector(`#plots-builder input[data-param="${key}"]`);
      if (cb) cb.checked = true;
    });
    // Sync active panel's preset selector
    const ap = _panels[_activePanelIdx];
    if (ap && ap.presetSel) ap.presetSel.value = p.id;
    _needRedraw = true;
  }

  function applyCustom() {
    const checked = [...document.querySelectorAll('#plots-builder input[type=checkbox]:checked')].map(cb => cb.dataset.param);
    if (!checked.length) return;
    _activeSeries = checked;
    _fillSeries = checked.length === 1 ? checked[0] : null;
    _activePreset = null;
    highlightActivePreset(null);
    _needRedraw = true;
  }

  function saveCustomPlot() {
    const name = document.getElementById('plots-custom-name')?.value.trim();
    const checked = [...document.querySelectorAll('#plots-builder input[type=checkbox]:checked')].map(cb => cb.dataset.param);
    if (!name || !checked.length) return;
    _userPresets.push({ id: 'user_' + Date.now(), name, series: checked, fill: checked.length === 1 ? checked[0] : null });
    saveUserPresets();
    renderUserPresets();
    const inp = document.getElementById('plots-custom-name');
    if (inp) inp.value = '';
  }

  function renderUserPresets() {
    const el = document.getElementById('plots-user-list');
    if (!el) return;
    el.textContent = '';
    if (!_userPresets.length) {
      el.style.cssText = `color:${C.dim};font-size:10px;padding:4px 0;`;
      el.textContent = 'No custom plots yet';
      return;
    }
    el.style.cssText = '';
    _userPresets.forEach((p, idx) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:2px 0;';
      const btn = document.createElement('button');
      btn.textContent = p.name;
      btn.style.cssText = `background:none;border:none;color:${C.text2};font-size:11px;cursor:pointer;font-family:inherit;text-align:left;flex:1;padding:4px 6px;border-radius:3px;`;
      btn.addEventListener('click', () => applyPreset(p));
      btn.addEventListener('mouseenter', () => btn.style.background = C.surface2);
      btn.addEventListener('mouseleave', () => btn.style.background = 'none');
      const del = document.createElement('button');
      del.textContent = '✕';
      del.style.cssText = `background:none;border:none;color:${C.dim};font-size:10px;cursor:pointer;padding:2px 4px;`;
      del.addEventListener('click', () => { _userPresets.splice(idx, 1); saveUserPresets(); renderUserPresets(); });
      row.append(btn, del);
      el.appendChild(row);
    });
  }

  function highlightActivePreset(id) {
    document.querySelectorAll('#plots-sidebar button[data-preset]').forEach(btn => {
      const active = btn.dataset.preset === id;
      btn.style.borderColor = active ? C.blue : C.border;
      btn.style.background  = active ? C.blue + '15' : C.surface;
    });
  }

  function uncheckAll() {
    document.querySelectorAll('#plots-builder input[type=checkbox]').forEach(cb => cb.checked = false);
  }

  /* ── Data loading ── */
  async function loadSat(norad, name) {
    _norad   = String(norad);
    _satname = name || _norad;
    _satMeta = null;
    _syncActivePanelUI();  // update mini-header + sat label
    const status = document.getElementById('plots-status');
    if (status) { status.textContent = 'Loading TLE history…'; status.style.color = C.dim; }

    // Fetch satellite metadata for threat score computation (non-blocking)
    fetch(`/api/tles/${norad}`).then(r => r.ok ? r.json() : null).then(d => {
      if (d) { _satMeta = d; _points = _points.map(deriveParams); _needRedraw = true; }
    }).catch(() => {});

    try {
      const res = await fetch(`/api/tle-history/${norad}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const hist = Array.isArray(data) ? data : (data.history || []);

      // Server is building the compiled cache asynchronously — retry in 2.5s
      if (data.building) {
        if (status) {
          status.textContent = `Construction de l'historique compilé…\n(sera prêt dans quelques secondes)`;
          status.style.color = C.yellow;
        }
        setTimeout(() => { if (_norad === String(norad)) loadSat(norad, name); }, 2500);
        return;
      }

      if (hist.length < 2) {
        if (status) {
          status.textContent = `Historique insuffisant — ${hist.length} point(s).\nL'historique se constitue à chaque mise à jour TLE.`;
          status.style.color = C.dim;
        }
        _points = [];
        _needRedraw = true;
        return;
      }
      _points = hist.map(deriveParams).sort((a, b) => a.epochMs - b.epochMs);
      if (status) { status.textContent = ''; status.style.color = C.dim; }
      _needRedraw = true;

      // Auto-detect GEO
      const last = _points[_points.length - 1];
      if (last.period && last.period > 1400 && last.period < 1500) {
        applyPreset(PRESETS.find(p => p.id === 'geo-lon'));
      }
    } catch (err) {
      if (status) { status.textContent = `Erreur : ${err.message}`; status.style.color = C.red; }
      _points = [];
      _needRedraw = true;
    }
  }

  /* ── RAF loop ── */
  function startLoop() {
    function loop() {
      _raf = requestAnimationFrame(loop);

      // Draw active panel (module vars already point to it)
      if (_needRedraw && _canvas && _canvas.clientWidth) {
        _needRedraw = false;
        draw();
      }

      // Draw inactive panels (swap state temporarily)
      for (let i = 0; i < _panels.length; i++) {
        if (i === _activePanelIdx) continue;
        const p = _panels[i];
        if (!p.needRedraw || !p.canvas.clientWidth) continue;
        p.needRedraw = false;
        // Snapshot active panel module vars
        const snap = {
          canvas: _canvas, ctx: _ctx2d, points: _points,
          satname: _satname, norad: _norad, satMeta: _satMeta,
          activeSeries: _activeSeries, fillSeries: _fillSeries,
          activePreset: _activePreset, view: _view,
          hoverIdx: _hoverIdx, dragging: _dragging,
        };
        // Load inactive panel into module vars for draw
        _canvas       = p.canvas; _ctx2d = p.ctx; _points = p.points;
        _satname      = p.satname; _norad = p.norad; _satMeta = p.satMeta;
        _activeSeries = p.activeSeries; _fillSeries = p.fillSeries;
        _activePreset = p.activePreset; _view = p.view;
        _hoverIdx     = -1; _dragging = false;
        draw();
        // Restore active panel
        _canvas       = snap.canvas; _ctx2d = snap.ctx; _points = snap.points;
        _satname      = snap.satname; _norad = snap.norad; _satMeta = snap.satMeta;
        _activeSeries = snap.activeSeries; _fillSeries = snap.fillSeries;
        _activePreset = snap.activePreset; _view = snap.view;
        _hoverIdx     = snap.hoverIdx; _dragging = snap.dragging;
      }
    }
    _raf = requestAnimationFrame(loop);
  }
  function stopLoop() { if (_raf) { cancelAnimationFrame(_raf); _raf = null; } }

  /* ── Public API ── */
  function open(norad, name) {
    build();
    _overlay.style.display = 'block';
    document.body.style.overflow = 'hidden';

    // Reset zoom when opening a new satellite
    // Reset zoom on active panel when opening a new satellite
    if (norad && norad !== _norad) {
      _view = { tMin: null, tMax: null, yMin: null, yMax: null };
      if (_panels[_activePanelIdx]) _panels[_activePanelIdx].view = _view;
      updateZoomButton();
    }

    // Trigger initial resize for all visible panels
    setTimeout(() => {
      _panels.forEach((p, i) => {
        if (i >= _panelCount) return;
        const dpr = window.devicePixelRatio || 1;
        const cw = p.canvas.clientWidth, ch = p.canvas.clientHeight;
        if (!cw || !ch) return;
        p.canvas.width  = cw * dpr;
        p.canvas.height = ch * dpr;
        p.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (i === _activePanelIdx) { _canvas = p.canvas; _ctx2d = p.ctx; _needRedraw = true; }
        else p.needRedraw = true;
      });
    }, 50);

    startLoop();
    applyPreset(PRESETS[0]);
    _updateLayoutButtons(_panelCount);

    if (norad) {
      const inp = document.getElementById('plots-norad-input');
      if (inp) inp.value = name || norad;
      loadSat(norad, name);
    }
  }

  function close() {
    if (_overlay) _overlay.style.display = 'none';
    document.body.style.overflow = '';
    stopLoop();
  }

  /* Inject styles */
  if (!document.getElementById('plots-studio-styles')) {
    const s = document.createElement('style');
    s.id = 'plots-studio-styles';
    s.textContent = `
      #plots-studio-overlay * { box-sizing: border-box; }
      #plots-studio-overlay ::-webkit-scrollbar { width: 5px; }
      #plots-studio-overlay ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.08); border-radius: 3px; }
      #plots-studio-overlay input[type=checkbox] { width: 14px; height: 14px; cursor: pointer; }
      #plots-img-viewer { position: absolute; inset: 0; }
    `;
    document.head.appendChild(s);
  }

  window.PLOTS_STUDIO = { open, close };
  window.UI = window.UI || {};
  window.UI.openPlotsStudio = open;

  console.log('[20-plots-studio] Plots Studio ready (zoom/pan + save/load)');
})();

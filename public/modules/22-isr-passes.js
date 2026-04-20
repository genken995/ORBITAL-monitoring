/* ============================================================
   22-isr-passes.js — ISR Satellite Pass Counter
   ORBITAL · Vanilla JS (IIFE)

   Computes how many ISR satellites (IMINT OPT/RAD, ELINT, SIGINT)
   pass over a given location within a date/time window.

   Features:
   - Curated catalog of publicly-tracked ISR-capable satellites
   - SGP4 propagation via satellite.js (loaded lazily, Keplerian fallback)
   - TLE fetch: checks /api/tles/:norad first, then CelesTrak
   - Pre-fills observer position from /api/config
   - Results table sorted by AOS, colorised by max elevation
   ============================================================ */
(function () {
  'use strict';

  /* ── satellite.js (SGP4) — lazy load ── */
  let _sgp4Ready = false;
  (function () {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/satellite.js@4.1.4/dist/satellite.min.js';
    s.onload = () => { _sgp4Ready = true; };
    document.head.appendChild(s);
  })();

  /* ── Math helpers (self-contained — no external deps) ── */
  const MU = 398600.4418;
  const R_E = 6378.137;
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;

  function solveKepler(M, e, tol = 1e-8) {
    let E = M;
    for (let i = 0; i < 50; i++) {
      const dE = (M - E + e * Math.sin(E)) / (1 - e * Math.cos(E));
      E += dE;
      if (Math.abs(dE) < tol) break;
    }
    return E;
  }

  function trueAnomaly(E, e) {
    return 2 * Math.atan2(
      Math.sqrt(1 + e) * Math.sin(E / 2),
      Math.sqrt(1 - e) * Math.cos(E / 2)
    );
  }

  function gmstRad(unixMs) {
    const JD = unixMs / 86400000.0 + 2440587.5;
    const D  = JD - 2451545.0;
    return (((280.46061837 + 360.98564736629 * D) % 360) + 360) % 360 * D2R;
  }

  /* Parse TLE lines → Keplerian elements (used as fallback) */
  function parseTLEtoKep(l1, l2, name) {
    try {
      const e_str  = l2.substring(26, 33).trim();
      const e      = parseFloat('0.' + e_str);
      const i_deg  = parseFloat(l2.substring(8,  16).trim());
      const raan   = parseFloat(l2.substring(17, 25).trim());
      const argp   = parseFloat(l2.substring(34, 42).trim());
      const M0_deg = parseFloat(l2.substring(43, 51).trim());
      const n_rev  = parseFloat(l2.substring(52, 63).trim());
      if (isNaN(e)||isNaN(i_deg)||isNaN(n_rev)||n_rev<=0||e>=1||e<0) return null;
      const n_rad  = n_rev * 2 * Math.PI / 86400;
      const a      = Math.cbrt(MU / (n_rad * n_rad));
      if (a < 6200 || a > 800000) return null;
      const epochYY   = parseInt(l1.substring(18, 20).trim());
      const epochDays = parseFloat(l1.substring(20, 32).trim());
      const yr4       = epochYY < 57 ? 2000 + epochYY : 1900 + epochYY;
      const epochMs   = Date.UTC(yr4, 0, 1) + (epochDays - 1) * 86400000;
      const T         = 2 * Math.PI / n_rad;
      return { name, a, e, i: i_deg, raan, argp, M0: M0_deg * D2R, T, epochMs };
    } catch (_) { return null; }
  }

  /* Compute elevation (degrees) at a given UTC timestamp for one satellite */
  function elevDeg(satEntry, tMs, obsLat_r, obsLon_r) {
    if (satEntry.satrec && _sgp4Ready && window.satellite) {
      const d    = new Date(tMs);
      const pv   = satellite.propagate(satEntry.satrec, d);
      if (!pv || !pv.position) return null;
      const gst  = satellite.gstime(d);
      const ecf  = satellite.eciToEcf(pv.position, gst);
      const gd   = { longitude: obsLon_r, latitude: obsLat_r, height: 0 };
      const lk   = satellite.ecfToLookAngles(gd, ecf);
      return lk.elevation * R2D;
    }
    const kep = satEntry.kep;
    if (!kep) return null;
    const dt   = (tMs - kep.epochMs) / 1000;
    const M    = ((kep.M0 + (dt / kep.T) * 2 * Math.PI) % (2*Math.PI) + 2*Math.PI) % (2*Math.PI);
    const E    = solveKepler(M, kep.e);
    const nu   = trueAnomaly(E, kep.e);
    const r    = kep.a * (1 - kep.e*kep.e) / (1 + kep.e*Math.cos(nu));
    const ci   = Math.cos(kep.i*D2R), si = Math.sin(kep.i*D2R);
    const cO   = Math.cos(kep.raan*D2R), sO = Math.sin(kep.raan*D2R);
    const cw   = Math.cos(kep.argp*D2R), sw = Math.sin(kep.argp*D2R);
    const cnu  = Math.cos(nu), snu = Math.sin(nu);
    const xECI = r*((cO*cw-sO*sw*ci)*cnu+(-cO*sw-sO*cw*ci)*snu);
    const yECI = r*((sO*cw+cO*sw*ci)*cnu+(-sO*sw+cO*cw*ci)*snu);
    const zECI = r*(si*sw*cnu+si*cw*snu);
    const th   = gmstRad(tMs);
    const ct   = Math.cos(th), st = Math.sin(th);
    const xF   =  xECI*ct+yECI*st;
    const yF   = -xECI*st+yECI*ct;
    const zF   =  zECI;
    const clat = Math.cos(obsLat_r), slat = Math.sin(obsLat_r);
    const clon = Math.cos(obsLon_r), slon = Math.sin(obsLon_r);
    const rx   = xF - R_E*clat*clon;
    const ry   = yF - R_E*clat*slon;
    const rz   = zF - R_E*slat;
    const dot  = rx*clat*clon + ry*clat*slon + rz*slat;
    const rmag = Math.sqrt(rx*rx+ry*ry+rz*rz);
    if (rmag < 1) return null;
    return Math.asin(Math.max(-1, Math.min(1, dot/rmag))) * R2D;
  }

  /* Scan window for passes — returns [{aosMs, losMs, maxElev}] */
  function computePasses(satEntry, startMs, endMs, minElev, obsLat_r, obsLon_r) {
    const STEP  = 30000; // 30-second primary scan
    const passes = [];
    let inPass  = false, aosMs = 0, maxElev = -180;

    const refine = (t0, t1, wantAbove) => {
      for (let k = 0; k < 6; k++) {
        const tm = (t0 + t1) / 2;
        const em = elevDeg(satEntry, tm, obsLat_r, obsLon_r);
        if (em === null) break;
        if ((em >= minElev) === wantAbove) t1 = tm; else t0 = tm;
      }
      return wantAbove ? t1 : t0;
    };

    for (let tMs = startMs; tMs <= endMs + STEP; tMs += STEP) {
      const elev = elevDeg(satEntry, tMs, obsLat_r, obsLon_r);
      if (elev === null) continue;
      if (!inPass && elev >= minElev) {
        aosMs   = refine(Math.max(startMs, tMs - STEP), tMs, true);
        maxElev = elev;
        inPass  = true;
      } else if (inPass && elev >= minElev) {
        if (elev > maxElev) maxElev = elev;
      } else if (inPass && elev < minElev) {
        const losMs = refine(tMs - STEP, tMs, false);
        if (losMs > startMs) passes.push({ aosMs, losMs, maxElev });
        inPass = false; maxElev = -180;
      }
    }
    if (inPass) passes.push({ aosMs, losMs: endMs, maxElev });
    return passes;
  }

  /* ── ISR type definitions ── */
  const ISR_TYPES = {
    opt: { label: 'IMINT OPT', short: 'OPT', color: '#22d464', bg: 'rgba(34,212,100,.12)'  },
    rad: { label: 'IMINT RAD', short: 'RAD', color: '#4f8ff8', bg: 'rgba(79,143,248,.12)'  },
    eli: { label: 'ELINT',     short: 'ELI', color: '#fb8a30', bg: 'rgba(251,138,48,.12)'  },
    sig: { label: 'SIGINT',    short: 'SIG', color: '#c084fc', bg: 'rgba(192,132,252,.12)' },
    rec: { label: 'RECON',     short: 'REC', color: '#f0bb0e', bg: 'rgba(240,187,14,.12)'  },
  };

  /* UCS sensorType → ISR type key */
  const UCS_TO_ISR = { OPT: 'opt', SAR: 'rad', ELINT: 'eli', SIGINT: 'sig', RECON: 'rec' };

  /* Session cache for UCS catalog (refreshes on page reload) */
  let _ucsCatalogCache = null;

  async function _fetchUCSEntries(types) {
    if (!_ucsCatalogCache) {
      try {
        const r = await fetch('/api/ucs/catalog');
        if (r.ok) {
          const d = await r.json();
          _ucsCatalogCache = d.entries || [];
        }
      } catch (_) {}
      if (!_ucsCatalogCache) _ucsCatalogCache = [];
    }
    const out = [];
    for (const e of _ucsCatalogCache) {
      if (!e.norad) continue;
      const itype = UCS_TO_ISR[e.sensorType];
      if (!itype || !types.includes(itype)) continue;
      out.push({ name: e.name || `NORAD ${e.norad}`, norad: String(e.norad).padStart(5, '0'), type: itype });
    }
    return out;
  }

  /* Baseline hardcoded catalog — supplemented at runtime by UCS catalog */
  const ISR_CATALOG = {
    opt: [
      { name: 'WorldView-1',     norad: '32060' },
      { name: 'WorldView-2',     norad: '36516' },
      { name: 'WorldView-3',     norad: '40115' },
      { name: 'GeoEye-1',       norad: '33331' },
      { name: 'Pléiades 1A',    norad: '38012' },
      { name: 'Pléiades 1B',    norad: '39019' },
      { name: 'Pléiades Neo 3', norad: '47948' },
      { name: 'Pléiades Neo 4', norad: '47967' },
      { name: 'SPOT-6',         norad: '38755' },
      { name: 'SPOT-7',         norad: '40053' },
      { name: 'Kompsat-3',      norad: '39265' },
      { name: 'Kompsat-3A',     norad: '40555' },
      { name: 'EROS-B',         norad: '28390' },
    ],
    rad: [
      { name: 'Sentinel-1A',       norad: '39634' },
      { name: 'TerraSAR-X',       norad: '31698' },
      { name: 'TanDEM-X',         norad: '36605' },
      { name: 'RADARSAT-2',       norad: '32382' },
      { name: 'RADARSAT-C1',      norad: '44372' },
      { name: 'RADARSAT-C2',      norad: '44373' },
      { name: 'RADARSAT-C3',      norad: '44374' },
      { name: 'COSMO-SkyMed 1',   norad: '32376' },
      { name: 'COSMO-SkyMed 2',   norad: '33412' },
      { name: 'COSMO-SkyMed 3',   norad: '37216' },
      { name: 'COSMO-SkyMed 4',   norad: '38337' },
      { name: 'COSMO-SkyMed SG1', norad: '45596' },
      { name: 'COSMO-SkyMed SG2', norad: '48254' },
    ],
    eli: [
      // ELINT — exemples publiquement suivis (actifs classifiés exclus)
      { name: 'CERES 1 (FR)',  norad: '49258' },
      { name: 'CERES 2 (FR)',  norad: '49259' },
      { name: 'CERES 3 (FR)',  norad: '49260' },
      { name: 'NOSS 3-4 A',   norad: '32578' },
      { name: 'NOSS 3-4 B',   norad: '32579' },
      { name: 'NOSS 3-5 A',   norad: '38758' },
      { name: 'NOSS 3-5 B',   norad: '38759' },
      { name: 'NOSS 3-6 A',   norad: '41581' },
      { name: 'NOSS 3-6 B',   norad: '41582' },
    ],
    sig: [
      // SIGINT — exemples publiquement suivis (actifs classifiés exclus)
      { name: 'Mentor-4 (GEO)', norad: '36376' },
      { name: 'Mentor-5 (GEO)', norad: '39258' },
      { name: 'Mentor-6 (GEO)', norad: '40104' },
      { name: 'TRUMPET FO-1',   norad: '31401' },
      { name: 'TRUMPET FO-2',   norad: '32378' },
      { name: 'TRUMPET FO-3',   norad: '33415' },
    ],
    rec: [
      // RECON — principalement fourni par le catalogue UCS
    ],
  };

  /* ── TLE cache & fetch ── */
  const _tleCache = new Map(); // norad → {l1,l2} | null
  let   _running  = false;

  async function getTLE(norad) {
    const key = String(norad).padStart(5, '0');
    if (_tleCache.has(key)) return _tleCache.get(key);

    // 1) Try the app's own TLE API
    try {
      const r = await fetch(`/api/tles/${key}`);
      if (r.ok) {
        const d = await r.json();
        if (d?.line1 && d?.line2) {
          const result = { l1: d.line1, l2: d.line2 };
          _tleCache.set(key, result);
          return result;
        }
      }
    } catch (_) {}

    // 2) CelesTrak direct + corsproxy fallback
    const base = `https://celestrak.org/satcat/tle.php?CATNR=${key}&FORMAT=TLE`;
    const urls = [base, `https://corsproxy.io/?url=${encodeURIComponent(base)}`];
    for (const url of urls) {
      try {
        const ctrl = new AbortController();
        const tid  = setTimeout(() => ctrl.abort(), 8000);
        const resp = await fetch(url, { signal: ctrl.signal });
        clearTimeout(tid);
        if (!resp.ok) continue;
        const text  = await resp.text();
        const lines = text.trim().split('\n').map(l => l.trim()).filter(Boolean);
        let l1 = '', l2 = '';
        for (const ln of lines) {
          if (ln.startsWith('1 ') && ln.length >= 69) l1 = ln;
          if (ln.startsWith('2 ') && ln.length >= 69) l2 = ln;
        }
        if (l1 && l2) {
          const result = { l1, l2 };
          _tleCache.set(key, result);
          return result;
        }
      } catch (_) {}
    }

    _tleCache.set(key, null);
    return null;
  }

  /* ── UI helpers ── */
  const pad = n => String(n).padStart(2, '0');
  const fmtDt  = ms => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const fmtT   = ms => { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
  const fmtDur = s  => { const m = Math.floor(s/60); return m > 0 ? `${m}m${pad(s%60)}s` : `${s}s`; };

  /* ── DOM build ── */
  let _overlay = null;

  function build() {
    if (_overlay) return;

    // Inject module-specific styles
    if (!document.getElementById('isr-passes-styles')) {
      const sty = document.createElement('style');
      sty.id = 'isr-passes-styles';
      sty.textContent = `
        #isr-passes-modal .modal-box { width: 800px; max-width: 96vw; max-height: 92vh; overflow: hidden; display: flex; flex-direction: column; }
        #isr-passes-modal .modal-body { flex: 1; overflow: hidden; display: flex; flex-direction: column; gap: 14px; padding: 18px 20px; }
        .isr-form-grid { display: grid; grid-template-columns: auto 1fr auto 1fr; align-items: center; gap: 8px 12px; }
        .isr-form-grid label { color: var(--text-dim); font-size: var(--fs-sm); white-space: nowrap; }
        .isr-form-grid input {
          background: var(--bg2); border: 1px solid var(--border2); border-radius: var(--r-sm);
          color: var(--text-bright); font-family: var(--mono); font-size: var(--fs-sm);
          padding: 4px 8px; outline: none; width: 100%;
        }
        .isr-form-grid input:focus { border-color: var(--blue); }
        .isr-types-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .isr-types-row label { font-size: var(--fs-xs); color: var(--text-dim); }
        .isr-type-pill {
          display: flex; align-items: center; gap: 5px; padding: 4px 10px;
          border-radius: var(--r-md); border: 1px solid var(--border2);
          cursor: pointer; font-size: var(--fs-xs); font-family: var(--mono);
          color: var(--text-dim); transition: all var(--t-fast); user-select: none;
        }
        .isr-type-pill input { display: none; }
        .isr-type-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
        .isr-type-pill.active { color: var(--text-bright); }
        .isr-run-row { display: flex; align-items: center; gap: 12px; }
        #isr-run-btn {
          padding: 5px 18px; background: var(--blue-mid); border: 1px solid var(--blue-glow);
          border-radius: var(--r-sm); color: var(--blue); font-family: var(--mono);
          font-size: var(--fs-sm); font-weight: 700; cursor: pointer; transition: all var(--t-fast);
        }
        #isr-run-btn:hover:not(:disabled) { background: rgba(79,143,248,.30); }
        #isr-run-btn:disabled { opacity: .45; cursor: wait; }
        #isr-status-line { font-size: var(--fs-sm); color: var(--text-dim); }
        #isr-status-line.running { color: var(--blue); }
        .isr-summary { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .isr-sum-badge {
          display: flex; align-items: center; gap: 5px; padding: 3px 10px;
          border-radius: var(--r-sm); border: 1px solid; font-size: var(--fs-xs);
          font-family: var(--mono); font-weight: 700;
        }
        .isr-sum-total { margin-left: auto; font-size: var(--fs-xs); color: var(--text-dim); }
        #isr-note { font-size: var(--fs-xs); color: var(--text-muted); font-style: italic; }
        #isr-results-wrap { flex: 1; overflow-y: auto; min-height: 0; }
        #isr-table { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: var(--fs-sm); }
        #isr-table th {
          position: sticky; top: 0; background: var(--bg2); text-align: left;
          padding: 5px 10px; color: var(--text-dim); font-size: var(--fs-xs);
          text-transform: uppercase; letter-spacing: .05em;
          border-bottom: 1px solid var(--border2); font-weight: 600;
        }
        #isr-table td { padding: 4px 10px; color: var(--text); border-bottom: 1px solid var(--border); }
        #isr-table tr:hover td { background: var(--bg3); }
        .isr-tag {
          padding: 1px 6px; border-radius: var(--r-xs); font-size: var(--fs-xs);
          font-weight: 700; border: 1px solid; font-family: var(--mono);
        }
      `;
      document.head.appendChild(sty);
    }

    _overlay = document.createElement('div');
    _overlay.id = 'isr-passes-modal';
    _overlay.className = 'modal hidden';
    _overlay.addEventListener('click', e => { if (e.target === _overlay) close(); });

    _overlay.innerHTML = `
      <div class="modal-box">
        <div class="modal-header">
          <div class="modal-header-title">
            <span class="modal-header-icon">📡</span>
            Analyse des passages ISR
          </div>
          <button class="modal-close-btn" id="isr-close-btn" aria-label="Fermer">✕</button>
        </div>
        <div class="modal-body">

          <div class="isr-form-grid">
            <label>Latitude °N</label>
            <input type="number" id="isr-lat" step="0.001" min="-90" max="90" value="48.853">
            <label>Longitude °E</label>
            <input type="number" id="isr-lon" step="0.001" min="-180" max="180" value="2.349">

            <label>Début UTC</label>
            <input type="datetime-local" id="isr-start" style="grid-column: span 3">
          </div>

          <div class="isr-form-grid">
            <label>Fenêtre</label>
            <input type="number" id="isr-hours" min="1" max="48" value="24" style="max-width:80px">
            <label>h &nbsp;&nbsp; Élév. min.</label>
            <input type="number" id="isr-elev" min="0" max="89" value="5" style="max-width:70px">
            <span style="color:var(--text-dim);font-size:var(--fs-xs)">°</span>
          </div>

          <div class="isr-types-row">
            <label>Types :</label>
            <label class="isr-type-pill active" id="isr-pill-opt">
              <input type="checkbox" id="isr-chk-opt" checked onchange="ISR_PASSES._toggle('opt')">
              <span class="isr-type-dot" style="background:#22d464"></span>IMINT OPT
            </label>
            <label class="isr-type-pill" id="isr-pill-rad">
              <input type="checkbox" id="isr-chk-rad" onchange="ISR_PASSES._toggle('rad')">
              <span class="isr-type-dot" style="background:#4f8ff8"></span>IMINT RAD
            </label>
            <label class="isr-type-pill" id="isr-pill-eli">
              <input type="checkbox" id="isr-chk-eli" onchange="ISR_PASSES._toggle('eli')">
              <span class="isr-type-dot" style="background:#fb8a30"></span>ELINT
            </label>
            <label class="isr-type-pill" id="isr-pill-sig">
              <input type="checkbox" id="isr-chk-sig" onchange="ISR_PASSES._toggle('sig')">
              <span class="isr-type-dot" style="background:#c084fc"></span>SIGINT
            </label>
            <label class="isr-type-pill" id="isr-pill-rec">
              <input type="checkbox" id="isr-chk-rec" onchange="ISR_PASSES._toggle('rec')">
              <span class="isr-type-dot" style="background:#f0bb0e"></span>RECON
            </label>
          </div>

          <div class="isr-run-row">
            <button id="isr-run-btn" onclick="ISR_PASSES._run()">▶ Calculer</button>
            <span id="isr-status-line">Configurez les paramètres et lancez le calcul.</span>
          </div>

          <div id="isr-summary" style="display:none" class="isr-summary"></div>
          <p id="isr-note" style="display:none">⚠ Sources : catalogue UCS + catalogue de référence. Actifs classifiés non inclus.</p>

          <div id="isr-results-wrap" style="display:none">
            <table id="isr-table">
              <thead><tr>
                <th>#</th><th>Satellite</th><th>Type</th>
                <th>AOS (UTC)</th><th>LOS</th><th>Durée</th><th>Élév. max</th>
              </tr></thead>
              <tbody id="isr-tbody"></tbody>
            </table>
          </div>

        </div>
      </div>`;

    document.body.appendChild(_overlay);
    document.getElementById('isr-close-btn').addEventListener('click', close);
  }

  /* ── Public API ── */
  function open() {
    build();

    // Pre-fill observer position from /api/config
    fetch('/api/config').then(r => r.json()).then(cfg => {
      if (cfg?.observer) {
        const latEl = document.getElementById('isr-lat');
        const lonEl = document.getElementById('isr-lon');
        if (latEl && cfg.observer.lat != null) latEl.value = cfg.observer.lat;
        if (lonEl && cfg.observer.lon != null) lonEl.value = cfg.observer.lon;
      }
    }).catch(() => {});

    // Pre-fill start time (now UTC)
    const now = new Date();
    const startEl = document.getElementById('isr-start');
    if (startEl) {
      startEl.value = `${now.getUTCFullYear()}-${pad(now.getUTCMonth()+1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`;
    }

    _overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function close() {
    if (_overlay) _overlay.classList.add('hidden');
    document.body.style.overflow = '';
  }

  function _toggle(type) {
    const chk  = document.getElementById(`isr-chk-${type}`);
    const pill = document.getElementById(`isr-pill-${type}`);
    if (chk && pill) pill.classList.toggle('active', chk.checked);
  }

  async function _run() {
    if (_running) return;
    _running = true;

    const btn  = document.getElementById('isr-run-btn');
    const stat = document.getElementById('isr-status-line');
    btn.disabled = true;

    const hide = id => { const e = document.getElementById(id); if (e) e.style.display = 'none'; };
    const show = (id, d='block') => { const e = document.getElementById(id); if (e) e.style.display = d; };
    hide('isr-summary'); hide('isr-note'); hide('isr-results-wrap');
    document.getElementById('isr-tbody').innerHTML = '';

    // Parse inputs
    const lat      = parseFloat(document.getElementById('isr-lat')?.value) || 48.85;
    const lon      = parseFloat(document.getElementById('isr-lon')?.value) || 2.35;
    const startStr = document.getElementById('isr-start')?.value;
    const hours    = Math.max(1, Math.min(48, parseFloat(document.getElementById('isr-hours')?.value) || 24));
    const minElev  = Math.max(0, parseFloat(document.getElementById('isr-elev')?.value) || 5);

    if (!startStr) {
      stat.textContent = '⚠ Veuillez saisir une date de début.';
      return _done(btn, stat);
    }
    const startMs = new Date(startStr + 'Z').getTime();
    if (isNaN(startMs)) {
      stat.textContent = '⚠ Date invalide.';
      return _done(btn, stat);
    }
    const endMs   = startMs + hours * 3600000;
    const obsLat_r = lat * D2R;
    const obsLon_r = lon * D2R;

    const types = ['opt','rad','eli','sig','rec'].filter(t => document.getElementById(`isr-chk-${t}`)?.checked);
    if (!types.length) {
      stat.textContent = '⚠ Sélectionnez au moins un type de satellite.';
      return _done(btn, stat);
    }

    const queue = types.flatMap(t => ISR_CATALOG[t].map(s => ({ ...s, type: t })));

    // Merge UCS catalog entries (deduplicate by NORAD)
    stat.textContent = '⏳ Chargement du catalogue UCS…';
    stat.className   = 'running';
    try {
      const ucsEntries = await _fetchUCSEntries(types);
      const seenNorads = new Set(queue.map(s => String(s.norad).padStart(5, '0')));
      let added = 0;
      for (const e of ucsEntries) {
        if (!seenNorads.has(e.norad)) {
          queue.push(e);
          seenNorads.add(e.norad);
          added++;
        }
      }
      if (added > 0) console.log(`[ISR] +${added} satellites depuis le catalogue UCS`);
    } catch (_) {}

    // Fetch TLEs
    const satList  = [];
    for (let i = 0; i < queue.length; i++) {
      const s = queue[i];
      stat.textContent = `⏳ TLE ${i+1}/${queue.length} — ${s.name}…`;
      const tle = await getTLE(s.norad);
      if (!tle) continue;

      let satrec = null, kep = null;
      if (_sgp4Ready && window.satellite) {
        try { satrec = satellite.twoline2satrec(tle.l1, tle.l2); } catch (_) {}
      }
      if (!satrec) kep = parseTLEtoKep(tle.l1, tle.l2, s.name);
      if (!satrec && !kep) continue;

      satList.push({ name: s.name, norad: s.norad, type: s.type, satrec, kep });
      if (i % 5 === 4) await new Promise(r => setTimeout(r, 0));
    }

    if (!satList.length) {
      stat.textContent = '⚠ Aucun TLE disponible. Vérifiez la connexion réseau.';
      stat.className = '';
      return _done(btn, stat);
    }

    stat.textContent = `⏳ Calcul des passages (${satList.length} satellites, fenêtre ${hours}h)…`;
    await new Promise(r => setTimeout(r, 0));

    const allPasses = [];
    for (let i = 0; i < satList.length; i++) {
      const se = satList[i];
      const ps = computePasses(se, startMs, endMs, minElev, obsLat_r, obsLon_r);
      for (const p of ps) allPasses.push({ ...p, satName: se.name, type: se.type });
      if (i % 4 === 3) await new Promise(r => setTimeout(r, 0));
    }
    allPasses.sort((a, b) => a.aosMs - b.aosMs);

    _render(allPasses, types, satList.length, minElev);
    stat.textContent = '';
    stat.className   = '';
    _done(btn, stat);
  }

  function _done(btn, stat) {
    _running     = false;
    btn.disabled = false;
  }

  function _render(passes, types, nSats, minElev) {
    // Summary badges
    const sumEl = document.getElementById('isr-summary');
    sumEl.innerHTML = types.map(t => {
      const tp  = ISR_TYPES[t];
      const cnt = passes.filter(p => p.type === t).length;
      return `<div class="isr-sum-badge" style="color:${tp.color};border-color:${tp.color};background:${tp.bg}">
        <span class="isr-type-dot" style="background:${tp.color}"></span>
        ${tp.label}&nbsp;<strong>${cnt}</strong>
      </div>`;
    }).join('') +
    `<span class="isr-sum-total">${nSats} satellites analysés · élév. ≥ ${minElev}°</span>`;
    sumEl.style.display = 'flex';
    document.getElementById('isr-note').style.display = 'block';

    if (!passes.length) {
      document.getElementById('isr-status-line').textContent =
        'Aucun passage détecté. Essayez une fenêtre plus longue ou une élévation minimale plus basse.';
      return;
    }

    const tbody = document.getElementById('isr-tbody');
    tbody.innerHTML = passes.map((p, i) => {
      const tp   = ISR_TYPES[p.type];
      const dur  = Math.round((p.losMs - p.aosMs) / 1000);
      const ec   = p.maxElev > 45 ? 'var(--ok)' : p.maxElev > 20 ? 'var(--warn)' : 'var(--text)';
      return `<tr>
        <td style="color:var(--text-dim);font-size:var(--fs-xs)">${i+1}</td>
        <td style="color:var(--text-bright)">${p.satName}</td>
        <td><span class="isr-tag" style="color:${tp.color};border-color:${tp.color};background:${tp.bg}">${tp.short}</span></td>
        <td>${fmtDt(p.aosMs)}</td>
        <td style="color:var(--text-dim)">${fmtT(p.losMs)}</td>
        <td style="color:var(--text-dim)">${fmtDur(dur)}</td>
        <td style="color:${ec};font-weight:700">${p.maxElev.toFixed(1)}°</td>
      </tr>`;
    }).join('');

    document.getElementById('isr-results-wrap').style.display = 'block';
  }

  /* ── Register ── */
  window.ISR_PASSES = { open, close, _toggle, _run };
  console.log('[22-isr-passes] ISR Pass Counter ready');
})();

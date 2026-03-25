'use strict';

// ── Overhead satellite list renderer + filter bar ──────────────────────────
(function () {
  const MAX_ROWS = 80;

  // ── Filter state (persisted to localStorage) ────────────────────────────
  const LS_KEY = 'orbital_overhead_filters';

  const FILTERS_DEFAULT = {
    type:        'ALL',  // 'ALL' | 'OPT' | 'SAR' | 'RECON' | 'ELINT' | 'SIGINT' | 'NAV' | 'MET' | 'COMM' | 'UNK'
    excludeConst: [],    // array of constellation keys to hide
    search:      '',     // free-text filter on name or NORAD
  };

  let _f = loadFilters();
  let _lastSats = [];

  function loadFilters() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) return { ...FILTERS_DEFAULT, ...JSON.parse(raw) };
    } catch (_) {}
    return { ...FILTERS_DEFAULT };
  }

  function saveFilters() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(_f)); } catch (_) {}
  }

  // ── Constellation detection ──────────────────────────────────────────────
  const CONSTELLATIONS = [
    { key: 'Starlink',  re: /STARLINK/i },
    { key: 'OneWeb',    re: /ONEWEB/i },
    { key: 'Planet',    re: /\b(DOVE|FLOCK|SKYSAT|PELICAN|PLANETSCOPE)\b/i },
    { key: 'Spire',     re: /\b(LEMUR|SPIRE)\b/i },
    { key: 'Iridium',   re: /IRIDIUM/i },
    { key: 'GPS',       re: /\b(GPS|NAVSTAR|BLOCK II)\b/i },
    { key: 'Galileo',   re: /\bGALILEO\b/i },
    { key: 'GLONASS',   re: /\bGLONASS\b/i },
    { key: 'ICEYE',     re: /\bICEYE\b/i },
    { key: 'Capella',   re: /\bCAPELLA\b/i },
    { key: 'Umbra',     re: /\bUMBRA\b/i },
    { key: 'Globalstar',re: /GLOBALSTAR/i },
  ];

  function getConstellation(name) {
    for (const c of CONSTELLATIONS) {
      if (c.re.test(name)) return c.key;
    }
    return null;
  }

  // ── Type labels & config ─────────────────────────────────────────────────
  const TYPE_CHIPS = [
    { value: 'ALL',    label: 'Tous',      title: 'Tous les satellites' },
    { value: 'OPT',    label: 'IMINT OPT', title: 'Imagerie optique' },
    { value: 'SAR',    label: 'IMINT SAR', title: 'Imagerie radar (SAR)' },
    { value: 'RECON',  label: 'RECON',     title: 'Reconnaissance (USA-xxx, KH-x…)' },
    { value: 'ELINT',  label: 'ELINT',     title: 'Renseignement électronique' },
    { value: 'SIGINT', label: 'SIGINT',    title: 'Renseignement sur les signaux' },
    { value: 'NAV',    label: 'NAV',       title: 'Navigation (GPS, Galileo, GLONASS…)' },
    { value: 'MET',    label: 'MET',       title: 'Météorologie' },
    { value: 'COMM',   label: 'COMM',      title: 'Communications (Starlink, Iridium…)' },
    { value: 'UNK',    label: '?',         title: 'Type inconnu' },
  ];

  // ── Filter bar render ────────────────────────────────────────────────────
  function renderFilterBar(sats) {
    const bar = document.getElementById('overhead-filter-bar');
    if (!bar) return;

    // Count satellites per type for badge display
    const typeCounts = {};
    sats.forEach(s => {
      const t = s.sensorType || 'UNK';
      typeCounts[t] = (typeCounts[t] || 0) + 1;
    });
    // Which constellations are present?
    const presentConst = new Set(sats.map(s => getConstellation(s.name)).filter(Boolean));

    // Always show ALL chip + any type that either has sats OR is currently selected
    const typeChips = TYPE_CHIPS
      .filter(t => t.value === 'ALL' || typeCounts[t.value] || _f.type === t.value)
      .map(t => {
        const active = _f.type === t.value;
        const cnt    = t.value === 'ALL' ? sats.length : (typeCounts[t.value] || 0);
        const badge  = cnt > 0 ? ` <span class="of-chip-cnt">${cnt}</span>` : '';
        return `<button class="of-chip${active ? ' active' : ''}${cnt === 0 && t.value !== 'ALL' ? ' of-chip-empty' : ''}"
          onclick="UI.setTypeFilter('${t.value}')"
          title="${t.title}">${t.label}${badge}</button>`;
      }).join('');

    // Constellation exclude chips — show all known constellations present
    let constChips = '';
    if (presentConst.size > 0) {
      constChips = `
        <div class="of-row" id="of-const-row">
          <span class="of-label">EXCL.</span>
          <div class="of-chips">
            ${[...presentConst].sort().map(key => {
              const excluded = _f.excludeConst.includes(key);
              return `<button class="of-chip of-chip-excl${excluded ? ' excluded' : ''}"
                onclick="UI.toggleConstFilter('${key}')"
                title="${excluded ? 'Cliquer pour afficher' : 'Cliquer pour masquer'} ${key}">
                ${excluded ? '✕ ' : ''}${key}
              </button>`;
            }).join('')}
          </div>
        </div>`;
    }

    const greyActive = window.MAP_API?.getShowGrey() === true;
    const greyChip   = `<button class="of-chip${greyActive ? ' active' : ''}"
      onclick="UI.toggleMapGrey()"
      title="${greyActive ? 'Masquer' : 'Afficher'} les points gris (NAV, COMM, UNK) sur la carte">
      ⬤ Tous les points
    </button>`;

    bar.innerHTML = `
      <div class="overhead-filter-bar">
        <div class="of-row">
          <span class="of-label">RECH.</span>
          <input class="of-search" type="search" placeholder="Nom ou NORAD…" value="${esc(_f.search)}"
            oninput="UI.setSearchFilter(this.value)" aria-label="Rechercher un satellite">
        </div>
        <div class="of-row">
          <span class="of-label">TYPE</span>
          <div class="of-chips">${typeChips}</div>
        </div>
        ${constChips}
        <div class="of-row">
          <span class="of-label">CARTE</span>
          <div class="of-chips">${greyChip}</div>
        </div>
      </div>`;
  }

  // ── Filtering logic ──────────────────────────────────────────────────────
  function applyFilters(sats) {
    let out = sats;

    // Free-text search (name or NORAD)
    if (_f.search) {
      const q = _f.search.toLowerCase();
      out = out.filter(s => s.name.toLowerCase().includes(q) || String(s.satnum).includes(q));
    }

    // Type filter
    if (_f.type !== 'ALL') {
      out = out.filter(s => (s.sensorType || 'UNK') === _f.type);
    }

    // Constellation exclusions
    if (_f.excludeConst.length > 0) {
      const excl = new Set(_f.excludeConst);
      out = out.filter(s => !excl.has(getConstellation(s.name)));
    }

    return out;
  }

  // ── Render the satellite list ────────────────────────────────────────────
  function renderList(sats) {
    const el = document.getElementById('overhead-list');
    if (!el) return;

    if (sats.length === 0) {
      const total = _lastSats.length;
      const msg = total > 0
        ? `Aucun satellite avec ce filtre (${total} masqués)`
        : 'Aucun satellite détecté';
      el.innerHTML = `<div class="empty-state">${msg}</div>`;
      return;
    }

    // [color, bg-rgba, border-rgba]
    const TYPE_STYLE = {
      OPT:    ['#4f8ff8', 'rgba(79,143,248,.13)',  'rgba(79,143,248,.30)'],
      SAR:    ['#c084fc', 'rgba(192,132,252,.13)', 'rgba(192,132,252,.30)'],
      RECON:  ['#fb8a30', 'rgba(251,138,48,.13)',  'rgba(251,138,48,.30)'],
      ELINT:  ['#f05353', 'rgba(240,83,83,.13)',   'rgba(240,83,83,.30)'],
      SIGINT: ['#f0bb0e', 'rgba(240,187,14,.13)',  'rgba(240,187,14,.30)'],
      NAV:    ['#22d464', 'rgba(34,212,100,.12)',  'rgba(34,212,100,.28)'],
      MET:    ['#7ee8fa', 'rgba(126,232,250,.12)', 'rgba(126,232,250,.28)'],
      COMM:   ['#6882a4', 'rgba(104,130,164,.12)', 'rgba(104,130,164,.28)'],
      UNK:    ['#3d5070', 'rgba(61,80,112,.12)',   'rgba(61,80,112,.28)'],
    };

    const rows = sats.slice(0, MAX_ROWS).map(s => {
      const sensor = s.sensorType || 'UNK';
      const [clr, bg, bd] = TYPE_STYLE[sensor] || TYPE_STYLE.UNK;
      const typeBadge = `<span class="sat-type-pill" style="color:${clr};background:${bg};border-color:${bd}">${sensor}</span>`;
      const constName = getConstellation(s.name);
      const constBadge = constName ? `<span class="sat-const-badge">${constName}</span>` : '';
      return `<div class="sat-row" data-threat="${s.threatBand}"
        onclick="UI.openDetailBySatnum('${esc(String(s.satnum))}')"
        title="NORAD ${s.satnum} · Az ${s.azimuthDeg}° · ${s.groundDistKm}km">
        <div class="sat-row-main">
          <div class="sat-name-row">
            <span class="sat-name">${esc(s.name)}</span>
            ${typeBadge}
          </div>
          <div class="sat-meta">${s.altKm} km · ${s.groundDistKm} km sol${constBadge}</div>
        </div>
        <div class="sat-elev ${s.threatBand.toLowerCase()}">${s.elevationDeg}°</div>
      </div>`;
    }).join('');

    const sig = sats.slice(0,5).map(s=>`${s.satnum}:${s.elevationDeg}`).join('|') + _f.type + _f.excludeConst.join(',');
    if (el._sig !== sig) {
      el._sig = sig;
      el.innerHTML = rows;
    }
  }

  // ── Public: main render entry point ─────────────────────────────────────
  UI.renderOverhead = function (overhead) {
    if (!overhead) return;
    const sats = overhead.sats || [];
    _lastSats = sats;

    // Update count badge (total, unfiltered)
    if (DOM.overheadCount) DOM.overheadCount.textContent = sats.length;

    // Map always reflects the active filter — same set as the table
    const filtered = applyFilters(sats);
    if (window.MAP_API) MAP_API.update(sats, filtered);

    renderFilterBar(sats);
    renderList(filtered);
  };

  // ── Public: filter controls ──────────────────────────────────────────────
  UI.setTypeFilter = function (type) {
    _f.type = type;
    saveFilters();
    const filtered = applyFilters(_lastSats);
    if (window.MAP_API) MAP_API.update(_lastSats, filtered);
    renderFilterBar(_lastSats);
    renderList(filtered);
  };

  UI.toggleMapGrey = function () {
    if (!window.MAP_API) return;
    MAP_API.setShowGrey(!MAP_API.getShowGrey());
    renderFilterBar(_lastSats);
  };

  UI.setSearchFilter = function (q) {
    _f.search = (q || '').trim();
    saveFilters();
    const filtered = applyFilters(_lastSats);
    if (window.MAP_API) MAP_API.update(_lastSats, filtered);
    renderList(filtered);
  };

  UI.toggleConstFilter = function (key) {
    const idx = _f.excludeConst.indexOf(key);
    if (idx >= 0) _f.excludeConst.splice(idx, 1);
    else _f.excludeConst.push(key);
    saveFilters();
    const filtered = applyFilters(_lastSats);
    if (window.MAP_API) MAP_API.update(_lastSats, filtered);
    renderFilterBar(_lastSats);
    renderList(filtered);
  };

  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Init: render empty filter bar immediately so it's visible before any sat arrives
  document.addEventListener('DOMContentLoaded', () => renderFilterBar([]));

  console.log('[03-overhead] Overhead renderer + filters ready');
})();

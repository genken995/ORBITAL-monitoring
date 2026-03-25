'use strict';

// Global UI namespace + DOM references
window.UI = window.UI || {};
window.STORE = {
  status:       null,
  config:       null,
  mapLayers:    { sats: true, rings: true, launches: false, gpsjam: false },
  collapsed:    {},
  rpo:          null,
};

// DOM refs
window.DOM = {
  sbUtc:          document.getElementById('sb-utc'),
  sbKp:           document.getElementById('sb-kp'),
  sbR:            document.getElementById('sb-R'),
  sbS:            document.getElementById('sb-S'),
  sbG:            document.getElementById('sb-G'),

  overheadCount:  document.getElementById('overhead-count'),
  overheadList:   document.getElementById('overhead-list'),

  kpBar:          document.getElementById('kp-bar'),
  kpValue:        document.getElementById('kp-value'),
  noaaScales:     document.getElementById('noaa-scales'),
  scaleR:         document.getElementById('scale-R'),
  scaleS:         document.getElementById('scale-S'),
  scaleG:         document.getElementById('scale-G'),
  kpChart:        document.getElementById('kp-chart'),
  weatherForecast:document.getElementById('weather-forecast'),
  weatherUpdated: document.getElementById('weather-updated'),

  launchesCount:  document.getElementById('launches-count'),
  launchesList:   document.getElementById('launches-list'),

  conjCount:      document.getElementById('conjunctions-count'),
  conjList:       document.getElementById('conjunctions-list'),

  mapStatusbar:   document.getElementById('map-statusbar'),

  providers: {
    spacetrack: document.getElementById('sbp-spacetrack'),
    celestrak:  document.getElementById('sbp-celestrak'),
    noaa:       document.getElementById('sbp-noaa'),
    ll2:        document.getElementById('sbp-ll2'),
    socrates:   document.getElementById('sbp-socrates'),
  },
};

// Layer toggle
UI.toggleLayer = function (name) {
  STORE.mapLayers[name] = !STORE.mapLayers[name];
  const btn = document.getElementById('btn-layer-' + name);
  if (btn) btn.classList.toggle('active', STORE.mapLayers[name]);
  if (name === 'gpsjam') {
    if (typeof UI.setGPSJamVisible === 'function') UI.setGPSJamVisible(STORE.mapLayers.gpsjam);
  } else {
    if (window.MAP_API) MAP_API.setLayerVisible(name, STORE.mapLayers[name]);
  }
};

// ── 3D Orbital Explorer ───────────────────────────────────────────────────────
// Strategy: URL params are the single source of truth.  backend-bridge.js
// inside the iframe reads ?satnum=, ?t=, ?realearth= and applies them via
// its proven _applyTLE / autoLoadFromURL path.
//
// A silent pre-load 2 s after page startup warms the browser cache for
// Three.js (600 KB CDN) and main.js (415 KB) so that subsequent opens
// cost only parse + init time (~300-500 ms) instead of full network time.
(function () {

  // ── Silent cache warm-up ─────────────────────────────────────────────────
  var _warmDone = false;
  function _warmCache() {
    if (_warmDone) return;
    _warmDone = true;
    var iframe = document.getElementById('orbital-iframe');
    if (iframe) iframe.src = '/orbital?realearth=1&t=' + Date.now();
  }

  // ── UI.open3D ────────────────────────────────────────────────────────────
  UI.open3D = function (satnum) {
    var t      = Date.now();
    var drawer = document.getElementById('orbital-modal');
    var iframe = document.getElementById('orbital-iframe');
    var newwin = document.getElementById('orbital-modal-newwin');

    var url = '/orbital?realearth=1&t=' + t
            + (satnum ? '&satnum=' + encodeURIComponent(satnum) : '');

    if (newwin) newwin.href = url;
    if (iframe) iframe.src = url;
    if (drawer) drawer.classList.add('open');
  };

  // ── UI.close3D ───────────────────────────────────────────────────────────
  UI.close3D = function () {
    var drawer = document.getElementById('orbital-modal');
    var iframe = document.getElementById('orbital-iframe');
    if (drawer) drawer.classList.remove('open');
    if (iframe) iframe.src = 'about:blank';   // free WebGL context + memory
  };

  // ── UI.switchCtxTab — CONTEXTE zone tab switching ────────────────────────
  var _currentCtxTab = 'launches';
  UI.switchCtxTab = function (name) {
    if (name === _currentCtxTab) return;
    _currentCtxTab = name;

    // Update tab buttons
    document.querySelectorAll('.ctx-tab').forEach(function (btn) {
      btn.classList.toggle('ctx-active', btn.dataset.ctx === name);
    });

    // Update panels
    document.querySelectorAll('.ctx-panel').forEach(function (panel) {
      panel.classList.toggle('ctx-active', panel.dataset.ctx === name);
    });
  };

  // ── Trigger cache warm-up 2 s after page load ────────────────────────────
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(_warmCache, 2000); });
  } else {
    setTimeout(_warmCache, 2000);
  }
})();

// Panel collapse/expand
UI.togglePanel = function (id) {
  const body  = document.getElementById('panel-body-' + id);
  const caret = document.getElementById('caret-' + id);
  if (!body) return;
  const collapsed = body.classList.toggle('collapsed');
  if (caret) caret.style.transform = collapsed ? 'rotate(-90deg)' : '';
  STORE.collapsed = STORE.collapsed || {};
  STORE.collapsed[id] = collapsed;
};

// Sidebar mobile toggle
UI.toggleSidebar = function () {
  document.getElementById('sidebar')?.classList.toggle('open');
};

// Open detail by satnum (for overhead list click)
UI.openDetailBySatnum = function (satnum) {
  const sats = STORE.status?.overhead?.sats || [];
  const sat  = sats.find(s => String(s.satnum) === String(satnum));
  if (sat && typeof UI.openDetail === 'function') UI.openDetail(sat);
};

// ── Ground track toggle ──────────────────────────────────────────────────────
UI.toggleMapTracks = function () {
  if (!window.MAP_API) return;
  const next = !MAP_API.getShowTracks();
  MAP_API.setShowTracks(next);
  const btn = document.getElementById('btn-layer-tracks');
  if (btn) btn.classList.toggle('active', next);
};

// ── Refresh rate ─────────────────────────────────────────────────────────────
UI.setMapRefreshRate = function (ms) {
  if (window.MAP_REFRESH) MAP_REFRESH.setMs(parseInt(ms));
};

// ── Map overlay collapse toggle ─────────────────────────────────────────────
(function () {
  const LS_KEY = 'orbital_map_overlay_collapsed';
  const btn = document.getElementById('map-overlay-btn');
  const icon = document.getElementById('map-overlay-toggle-icon');

  // Restore persisted state
  if (localStorage.getItem(LS_KEY) === 'true') {
    btn?.classList.add('collapsed');
    if (icon) icon.textContent = '▶';
  }


  UI.toggleMapOverlay = function () {
    if (!btn) return;
    const collapsed = btn.classList.toggle('collapsed');
    if (icon) icon.textContent = collapsed ? '▶' : '◀';
    try { localStorage.setItem(LS_KEY, String(collapsed)); } catch (_) {}
  };
})();

// ── Info / Documentation modal ──────────────────────────────────────────────
(function () {
  let _scrollSpySetup = false;

  UI.openInfo = function () {
    const modal = document.getElementById('info-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    if (!_scrollSpySetup) {
      _setupScrollSpy();
      _scrollSpySetup = true;
    }
  };

  UI.closeInfo = function () {
    document.getElementById('info-modal')?.classList.add('hidden');
  };

  // Nav links: set active on click + smooth-scroll within content panel
  document.querySelectorAll('.info-nav-link').forEach(function (link) {
    link.addEventListener('click', function (e) {
      e.preventDefault();
      const target = document.querySelector(this.getAttribute('href'));
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        _setActiveLink(this.getAttribute('href').slice(1));
      }
    });
  });

  function _setActiveLink(id) {
    document.querySelectorAll('.info-nav-link').forEach(function (l) {
      l.classList.toggle('active', l.getAttribute('href') === '#' + id);
    });
  }

  // Scroll-spy: highlight nav link matching the topmost visible section
  function _setupScrollSpy() {
    const content = document.getElementById('info-content');
    if (!content) return;
    const sections = Array.from(content.querySelectorAll('.info-section[id]'));
    if (!sections.length) return;

    const observer = new IntersectionObserver(function (entries) {
      // Find the topmost intersecting section
      let topEntry = null;
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          if (!topEntry || e.boundingClientRect.top < topEntry.boundingClientRect.top) {
            topEntry = e;
          }
        }
      });
      if (topEntry) _setActiveLink(topEntry.target.id);
    }, {
      root: content,
      threshold: 0,
      rootMargin: '0px 0px -70% 0px',  // trigger when top 30% of viewport
    });

    sections.forEach(function (s) { observer.observe(s); });

    // Highlight first link on open
    if (sections[0]) _setActiveLink(sections[0].id);
  }
})();

// ── Global keyboard shortcuts ───────────────────────────────────────────────
document.addEventListener('keydown', function (e) {
  // ESC — close topmost open panel/modal
  if (e.key === 'Escape') {
    // 3D drawer first (highest z-index)
    const orbital = document.getElementById('orbital-modal');
    if (orbital && orbital.classList.contains('open')) { UI.close3D(); return; }

    // UCS / TLE catalog modals
    const ucsMod = document.getElementById('ucs-catalog-modal');
    if (ucsMod && !ucsMod.classList.contains('hidden')) { UI.closeUCSCatalog?.(); return; }
    const tleMod = document.getElementById('tlec-modal');
    if (tleMod && !tleMod.classList.contains('hidden')) { window.TLE_CAT?.close?.(); return; }

    // Settings / confidence / launch modals
    const settings = document.getElementById('settings-modal');
    if (settings && !settings.classList.contains('hidden')) { UI.closeSettings?.(); return; }
    const conf = document.getElementById('confidence-modal');
    if (conf && !conf.classList.contains('hidden')) { UI.closeConfidenceModal?.(); return; }
    const launch = document.getElementById('launch-modal');
    if (launch && !launch.classList.contains('hidden')) { UI.closeLaunchModal?.(); return; }

    // Info / documentation modal
    const info = document.getElementById('info-modal');
    if (info && !info.classList.contains('hidden')) { UI.closeInfo(); return; }

    // Shortcut hint overlay
    const shortcut = document.getElementById('shortcut-overlay');
    if (shortcut && !shortcut.classList.contains('hidden')) { UI.closeShortcutHint(); return; }

    // GPSJAM panel
    if (STORE.mapLayers?.gpsjam) { UI.toggleLayer('gpsjam'); return; }

    // Satellite detail panel
    const detail = document.getElementById('sat-detail');
    if (detail && !detail.classList.contains('hidden')) { UI.closeDetail?.(); return; }
  }

  // C — toggle map controls
  if (e.key === 'c' || e.key === 'C') {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    UI.toggleMapOverlay();
  }

  // Ignore all other shortcuts if typing in a field
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  // S — open / close SDA Command
  if (e.key === 's' || e.key === 'S') {
    const overlay = document.getElementById('sda-overlay');
    if (overlay && overlay.style.display !== 'none') {
      UI.closeSDA?.();
    } else {
      UI.openSDA?.();
    }
    return;
  }

  // 1-5 — SDA tabs (only when SDA is open)
  const sdaTabMap = { '1': 'watchlists', '2': 'maneuvers', '3': 'constellations', '4': 'screening', '5': 'sitrep' };
  if (sdaTabMap[e.key]) {
    const overlay = document.getElementById('sda-overlay');
    if (overlay && overlay.style.display !== 'none') {
      UI.openSDA?.(sdaTabMap[e.key]);
      return;
    }
  }

  // P — open Plots Studio
  if (e.key === 'p' || e.key === 'P') {
    if (typeof PLOTS_STUDIO !== 'undefined') PLOTS_STUDIO.open?.();
    return;
  }

  // T — open TLE catalog
  if (e.key === 't' || e.key === 'T') {
    UI.openTLECatalog?.();
    return;
  }

  // R — force TLE refresh
  if (e.key === 'r' || e.key === 'R') {
    fetch('/api/refresh/tles', { method: 'POST' }).catch(() => {});
    return;
  }

  // ? — toggle keyboard shortcut hint overlay
  if (e.key === '?') {
    UI.toggleShortcutHint?.();
    return;
  }
});

UI.openShortcutHint = function () {
  const el = document.getElementById('shortcut-overlay');
  if (el) el.classList.remove('hidden');
};

UI.closeShortcutHint = function () {
  const el = document.getElementById('shortcut-overlay');
  if (el) el.classList.add('hidden');
};

UI.toggleShortcutHint = function () {
  const el = document.getElementById('shortcut-overlay');
  if (el) el.classList.toggle('hidden');
};

console.log('[01-dom] DOM refs ready');

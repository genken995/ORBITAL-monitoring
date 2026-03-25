'use strict';

// ── Foundation: STORE, DOM refs, and UI namespace ────────────────────────────
// This module is the single source of truth for shared state and DOM references.
// All other modules import from here.

export const STORE = {
  status:       null,
  config:       null,
  mapLayers:    { sats: true, rings: true, launches: false, gpsjam: false },
  collapsed:    {},
  rpo:          null,
};

export const DOM = {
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

// ── Layer toggle ─────────────────────────────────────────────────────────────
export function toggleLayer(name) {
  STORE.mapLayers[name] = !STORE.mapLayers[name];
  const btn = document.getElementById('btn-layer-' + name);
  if (btn) btn.classList.toggle('active', STORE.mapLayers[name]);
  if (name === 'gpsjam') {
    if (typeof UI.setGPSJamVisible === 'function') UI.setGPSJamVisible(STORE.mapLayers.gpsjam);
  } else {
    if (window.MAP_API) MAP_API.setLayerVisible(name, STORE.mapLayers[name]);
  }
}

// ── 3D Orbital Explorer ───────────────────────────────────────────────────────
const _warmState = { done: false };
function _warmCache() {
  if (_warmState.done) return;
  _warmState.done = true;
  const iframe = document.getElementById('orbital-iframe');
  if (iframe) iframe.src = '/orbital?realearth=1&t=' + Date.now();
}

export function open3D(satnum) {
  const t      = Date.now();
  const drawer = document.getElementById('orbital-modal');
  const iframe = document.getElementById('orbital-iframe');
  const newwin = document.getElementById('orbital-modal-newwin');

  const url = '/orbital?realearth=1&t=' + t
            + (satnum ? '&satnum=' + encodeURIComponent(satnum) : '');

  if (newwin) newwin.href = url;
  if (iframe) iframe.src = url;
  if (drawer) drawer.classList.add('open');
}

export function close3D() {
  const drawer = document.getElementById('orbital-modal');
  const iframe = document.getElementById('orbital-iframe');
  if (drawer) drawer.classList.remove('open');
  if (iframe) iframe.src = 'about:blank';
}

// ── UI.switchCtxTab — CONTEXTE zone tab switching ────────────────────────────
let _currentCtxTab = 'launches';
export function switchCtxTab(name) {
  if (name === _currentCtxTab) return;
  _currentCtxTab = name;
  document.querySelectorAll('.ctx-tab').forEach(function (btn) {
    btn.classList.toggle('ctx-active', btn.dataset.ctx === name);
  });
  document.querySelectorAll('.ctx-panel').forEach(function (panel) {
    panel.classList.toggle('ctx-active', panel.dataset.ctx === name);
  });
}

// Trigger cache warm-up 2 s after page load
setTimeout(_warmCache, 2000);

// ── Panel collapse/expand ────────────────────────────────────────────────────
export function togglePanel(id) {
  const body  = document.getElementById('panel-body-' + id);
  const caret = document.getElementById('caret-' + id);
  if (!body) return;
  const collapsed = body.classList.toggle('collapsed');
  if (caret) caret.style.transform = collapsed ? 'rotate(-90deg)' : '';
  STORE.collapsed = STORE.collapsed || {};
  STORE.collapsed[id] = collapsed;
}

// ── Sidebar mobile toggle ────────────────────────────────────────────────────
export function toggleSidebar() {
  document.getElementById('sidebar')?.classList.toggle('open');
}

// ── Open detail by satnum (for overhead list click) ──────────────────────────
// Note: openDetail is defined in detail.js; openDetailBySatnum is overridden there.
export function openDetailBySatnum(satnum) {
  const sats = STORE.status?.overhead?.sats || [];
  const sat  = sats.find(s => String(s.satnum) === String(satnum));
  if (sat && typeof UI.openDetail === 'function') UI.openDetail(sat);
}

// ── Ground track toggle ──────────────────────────────────────────────────────
export function toggleMapTracks() {
  if (!window.MAP_API) return;
  const next = !MAP_API.getShowTracks();
  MAP_API.setShowTracks(next);
  const btn = document.getElementById('btn-layer-tracks');
  if (btn) btn.classList.toggle('active', next);
}

// ── Refresh rate ─────────────────────────────────────────────────────────────
export function setMapRefreshRate(ms) {
  if (window.MAP_REFRESH) MAP_REFRESH.setMs(parseInt(ms));
}

// ── Map overlay collapse toggle ─────────────────────────────────────────────
const LS_KEY_OVERLAY = 'orbital_map_overlay_collapsed';
const _overlayBtn  = document.getElementById('map-overlay-btn');
const _overlayIcon = document.getElementById('map-overlay-toggle-icon');

if (localStorage.getItem(LS_KEY_OVERLAY) === 'true') {
  _overlayBtn?.classList.add('collapsed');
  if (_overlayIcon) _overlayIcon.textContent = '▶';
}

export function toggleMapOverlay() {
  if (!_overlayBtn) return;
  const collapsed = _overlayBtn.classList.toggle('collapsed');
  if (_overlayIcon) _overlayIcon.textContent = collapsed ? '▶' : '◀';
  try { localStorage.setItem(LS_KEY_OVERLAY, String(collapsed)); } catch (_) {}
}

// ── Info / Documentation modal ──────────────────────────────────────────────
let _scrollSpySetup = false;

export function openInfo() {
  const modal = document.getElementById('info-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  if (!_scrollSpySetup) {
    _setupScrollSpy();
    _scrollSpySetup = true;
  }
}

export function closeInfo() {
  document.getElementById('info-modal')?.classList.add('hidden');
}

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

function _setupScrollSpy() {
  const content = document.getElementById('info-content');
  if (!content) return;
  const sections = Array.from(content.querySelectorAll('.info-section[id]'));
  if (!sections.length) return;

  const observer = new IntersectionObserver(function (entries) {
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
    rootMargin: '0px 0px -70% 0px',
  });

  sections.forEach(function (s) { observer.observe(s); });
  if (sections[0]) _setActiveLink(sections[0].id);
}

// ── Global keyboard shortcuts ───────────────────────────────────────────────
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    const orbital = document.getElementById('orbital-modal');
    if (orbital && orbital.classList.contains('open')) { close3D(); return; }

    const ucsMod = document.getElementById('ucs-catalog-modal');
    if (ucsMod && !ucsMod.classList.contains('hidden')) { UI.closeUCSCatalog?.(); return; }
    const tleMod = document.getElementById('tlec-modal');
    if (tleMod && !tleMod.classList.contains('hidden')) { window.TLE_CAT?.close?.(); return; }

    const settings = document.getElementById('settings-modal');
    if (settings && !settings.classList.contains('hidden')) { UI.closeSettings?.(); return; }
    const conf = document.getElementById('confidence-modal');
    if (conf && !conf.classList.contains('hidden')) { UI.closeConfidenceModal?.(); return; }
    const launch = document.getElementById('launch-modal');
    if (launch && !launch.classList.contains('hidden')) { UI.closeLaunchModal?.(); return; }

    const info = document.getElementById('info-modal');
    if (info && !info.classList.contains('hidden')) { closeInfo(); return; }

    if (STORE.mapLayers?.gpsjam) { toggleLayer('gpsjam'); return; }

    const detail = document.getElementById('sat-detail');
    if (detail && !detail.classList.contains('hidden')) { UI.closeDetail?.(); return; }
  }

  if (e.key === 'c' || e.key === 'C') {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    toggleMapOverlay();
  }
});

console.log('[dom] DOM refs ready');

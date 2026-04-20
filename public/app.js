/**
 * public/app.js  —  ES module entry point
 *
 * Imports the two new ES modules (dom.js, map.js), exposes window.UI
 * for backward-compatible onclick="" handlers, then loads the remaining
 * legacy modules (03-18) which still use the window.UI/STORE/DOM globals.
 *
 * Migration path: convert legacy modules to ES modules one by one;
 * remove them from the legacy list below once done.
 */
import {
  STORE, DOM,
  toggleLayer, open3D, close3D, switchCtxTab,
  toggleSidebar, togglePanel, openDetailBySatnum,
  toggleMapTracks, setMapRefreshRate, toggleMapOverlay,
  openInfo, closeInfo,
} from '/modules/dom.js';

import { MAP_API } from '/modules/map.js';

// ── Expose globals needed by legacy modules and onclick="" handlers ───────────
window.STORE   = STORE;
window.DOM     = DOM;
window.MAP_API = MAP_API;  // also set directly by map.js; repeated for clarity

// Build window.UI from dom.js exports — onclick="UI.xxx()" handlers use this
window.UI = {
  toggleLayer,
  open3D, close3D,
  switchCtxTab,
  toggleSidebar,
  togglePanel,
  openDetailBySatnum,
  toggleMapTracks,
  setMapRefreshRate,
  toggleMapOverlay,
  openInfo, closeInfo,
  // Filled in by legacy modules as they load:
  // renderOverhead, renderWeather, renderLaunches, renderConjunctions,
  // renderProviders, renderRPO, openDetail, closeDetail, openSettings, ...
};

// ── Load legacy modules in dependency order ───────────────────────────────────
async function loadLegacyModules() {
  const t = Date.now();

  function load(src) {
    return new Promise((resolve, reject) => {
      const s   = document.createElement('script');
      s.src     = src + '?t=' + t;
      s.onload  = resolve;
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  // Phase 1: UI renderers in parallel
  await Promise.all([
    '/modules/03-overhead.js',
    '/modules/04-weather.js',
    '/modules/05-launches.js',
    '/modules/06-conjunctions.js',
    '/modules/07-statusbar.js',
    '/modules/09-detail.js',
    '/modules/10-settings.js',
    '/modules/11-confidence.js',
    '/modules/12-ticker.js',
    '/modules/13-opslog.js',
    '/modules/14-gpsjam.js',
    '/modules/17-ucs-catalog.js',
    '/modules/18-tle-catalog.js',
    '/modules/19-altitude-plot.js',
    '/modules/20-plots-studio.js',
    '/modules/15-sda.js',
    '/modules/21-reports.js',
    '/modules/22-isr-passes.js',
  ].map(m => load(m).catch(e => console.error('[app]', e.message))));

  // Phase 2: startup must be last — it fires the first /api/status fetch + SSE
  await load('/modules/08-startup.js');

  console.log('[app] All modules loaded');
}

loadLegacyModules().catch(e => console.error('[app] Fatal load error:', e.message));

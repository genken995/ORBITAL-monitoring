'use strict';

/**
 * backend/06-launches.js
 * Launch Library 2 integration — upcoming launches + mission timeline.
 */
module.exports = function initLaunches(app) {
  const path = require('path');
  const fs   = require('fs');

  const CACHE_FILE = path.join(DATA_PATHS.cache, 'launches.json');
  const CACHE_MAX_AGE_MS = 30 * 60 * 1000; // 30 min

  // Launch mode window: ±3 hours around NET
  const LAUNCH_MODE_WINDOW_MS = 3 * 60 * 60 * 1000;

  function loadCached() {
    try {
      if (!fs.existsSync(CACHE_FILE)) return false;
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      if (!raw.savedAt || Date.now() - new Date(raw.savedAt).getTime() > CACHE_MAX_AGE_MS)
        return false;
      STATE.launches.upcoming    = raw.upcoming || [];
      STATE.launches.lastUpdated = raw.savedAt;
      _computeActive();
      return true;
    } catch (_) { return false; }
  }

  function saveCache() {
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        upcoming: STATE.launches.upcoming,
      }));
    } catch (_) {}
  }

  // ─── Normalise LL2 launch object ─────────────────────────────────────────
  function normaliseLaunch(raw) {
    const net    = raw.net || raw.window_start;
    const status = raw.status?.name || raw.status?.abbrev || 'TBD';
    const padName = raw.pad?.name || raw.pad?.location?.name || '';
    const ll      = raw.pad?.latitude ? {
      lat: parseFloat(raw.pad.latitude), lon: parseFloat(raw.pad.longitude),
    } : null;

    const phases = [];
    if (raw.mission?.orbit?.name) {
      phases.push({ name: 'LIFTOFF', t: 0, description: `Target: ${raw.mission.orbit.name}` });
    }
    if (raw.rocket?.launcher_stage?.[0]?.landing_attempt) {
      phases.push({ name: 'STAGE SEP', t: 180, description: 'First stage separation' });
      phases.push({ name: 'LANDING', t: 480, description: 'Booster landing attempt' });
    }
    phases.push({ name: 'ORBITAL INSERT', t: 600, description: 'Insertion burn' });

    return {
      id:          raw.id,
      name:        raw.name,
      net,
      status,
      probability: raw.probability || null,
      provider:    raw.launch_service_provider?.name || raw.lsp?.name || '',
      vehicle:     raw.rocket?.configuration?.name || '',
      location:    padName,
      ll,
      missionName: raw.mission?.name || raw.name,
      missionType: raw.mission?.type || '',
      orbit:       raw.mission?.orbit?.name || '',
      webcastUrl:  raw.vidURLs?.[0]?.url || raw.webcast_live || null,
      phases,
    };
  }

  function _computeActive() {
    const now = Date.now();
    STATE.launches.active = STATE.launches.upcoming.find(l => {
      const netMs = l.net ? new Date(l.net).getTime() : 0;
      return Math.abs(now - netMs) < LAUNCH_MODE_WINDOW_MS;
    }) || null;
  }

  global.refreshLaunches = async function () {
    try {
      const data = await PROVIDERS.ll2.fetchUpcoming(20);
      if (!data?.results) throw new Error('No results field in LL2 response');

      STATE.launches.upcoming    = data.results.map(normaliseLaunch);
      STATE.launches.lastUpdated = new Date().toISOString();
      STATE.launches.error       = null;
      _computeActive();
      saveCache();
      providerOk('ll2', `${STATE.launches.upcoming.length} upcoming launches`);
      console.log(`[launches] ${STATE.launches.upcoming.length} launches loaded`);
    } catch (err) {
      STATE.launches.error = err.message;
      providerError('ll2', err.message);
      console.warn('[launches] Fetch failed:', err.message);
    }
  };

  loadCached();
  refreshLaunches().catch(() => {});
  console.log('[launches] Launch module ready');
};

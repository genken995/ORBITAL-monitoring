'use strict';

/**
 * backend/05-weather.js
 * NOAA space weather: Kp index, R/S/G scales, 3-day forecast.
 */
module.exports = function initWeather(app) {
  const path = require('path');
  const fs   = require('fs');

  const CACHE_FILE = path.join(DATA_PATHS.cache, 'space_weather.json');
  const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours stale threshold

  function loadCached() {
    try {
      if (!fs.existsSync(CACHE_FILE)) return false;
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      if (!raw.savedAt) return false;
      Object.assign(STATE.weather, raw.data);
      STATE.weather.lastUpdated = raw.savedAt;
      return true;
    } catch (_) { return false; }
  }

  function saveCache() {
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        data: STATE.weather,
      }));
    } catch (_) {}
  }

  global.refreshWeather = async function () {
    try {
      // Fetch all three endpoints in parallel
      const [kpNowRaw, kpHistRaw, scalesRaw] = await Promise.allSettled([
        PROVIDERS.noaa.fetchKpNow(),
        PROVIDERS.noaa.fetchKpHistory(),
        PROVIDERS.noaa.fetchScales(),
      ]);

      // ── Kp now ────────────────────────────────────────────────────────────
      if (kpNowRaw.status === 'fulfilled' && Array.isArray(kpNowRaw.value)) {
        const last = kpNowRaw.value.at(-1);
        if (last) STATE.weather.kpNow = parseFloat(last.kp_index || last.Kp || last[1] || 0);
      }

      // ── Kp history (3 days) ───────────────────────────────────────────────
      if (kpHistRaw.status === 'fulfilled' && Array.isArray(kpHistRaw.value)) {
        STATE.weather.kpHistory = kpHistRaw.value
          .filter(e => Array.isArray(e) && e.length >= 2)
          .map(e => ({ ts: e[0], kp: parseFloat(e[1]) }))
          .filter(e => !isNaN(e.kp))
          .slice(-72); // last 3 days at 3h intervals
      }

      // ── NOAA R/S/G scales ─────────────────────────────────────────────────
      if (scalesRaw.status === 'fulfilled' && scalesRaw.value) {
        const sc = scalesRaw.value;
        // noaa-scales.json: {"DateStamp":"...", "0": {"R":{"Scale":"0",...},...}, ...}
        // "0" = current, "1" = today, etc.
        const current = sc['0'] || sc['DateStamp'] ? (sc['0'] || {}) : sc;
        STATE.weather.noaaScales = {
          R: parseInt(current.R?.Scale || current.R || 0, 10),
          S: parseInt(current.S?.Scale || current.S || 0, 10),
          G: parseInt(current.G?.Scale || current.G || 0, 10),
        };
        // Forecast for next 3 days
        STATE.weather.forecast = [1, 2, 3].map(d => ({
          day: d,
          R: parseInt(sc[String(d)]?.R?.Scale || 0, 10),
          S: parseInt(sc[String(d)]?.S?.Scale || 0, 10),
          G: parseInt(sc[String(d)]?.G?.Scale || 0, 10),
        }));
      }

      STATE.weather.lastUpdated = new Date().toISOString();
      STATE.weather.error       = null;
      providerOk('noaa', `Kp=${STATE.weather.kpNow}`);
      saveCache();
    } catch (err) {
      STATE.weather.error = err.message;
      providerError('noaa', err.message);
      console.warn('[weather] Fetch failed:', err.message);
    }
  };

  // Load cache on startup, then fetch fresh data
  loadCached();
  refreshWeather().catch(() => {});
  console.log('[weather] Space weather module ready');
};

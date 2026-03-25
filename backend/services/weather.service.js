'use strict';
/**
 * backend/services/weather.service.js
 * NOAA space weather: Kp index, R/S/G scales, 3-day forecast.
 */
const path = require('path');
const fs   = require('fs');

class WeatherService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE = path.join(ctx.DATA_PATHS.cache, 'space_weather.json');
    this.CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours stale threshold
    this._providers = null; // set after providers module init
  }

  _getProviders() {
    // Lazily get providers from ctx (set by services.providers or global)
    return this.ctx.services.providers || global.PROVIDERS;
  }

  _loadCached() {
    try {
      if (!fs.existsSync(this.CACHE_FILE)) return false;
      const raw = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
      if (!raw.savedAt) return false;
      Object.assign(this.ctx.state.weather, raw.data);
      this.ctx.state.weather.lastUpdated = raw.savedAt;
      return true;
    } catch (_) { return false; }
  }

  _saveCache() {
    try {
      fs.writeFileSync(this.CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        data: this.ctx.state.weather,
      }));
    } catch (_) {}
  }

  async refresh() {
    const { state, providerOk, providerError } = this.ctx;
    const PROVIDERS = this._getProviders();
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
        if (last) state.weather.kpNow = parseFloat(last.kp_index || last.Kp || last[1] || 0);
      }

      // ── Kp history (3 days) ───────────────────────────────────────────────
      if (kpHistRaw.status === 'fulfilled' && Array.isArray(kpHistRaw.value)) {
        state.weather.kpHistory = kpHistRaw.value
          .filter(e => Array.isArray(e) && e.length >= 2)
          .map(e => ({ ts: e[0], kp: parseFloat(e[1]) }))
          .filter(e => !isNaN(e.kp))
          .slice(-72); // last 3 days at 3h intervals
      }

      // ── NOAA R/S/G scales ─────────────────────────────────────────────────
      if (scalesRaw.status === 'fulfilled' && scalesRaw.value) {
        const sc = scalesRaw.value;
        const current = sc['0'] || sc['DateStamp'] ? (sc['0'] || {}) : sc;
        state.weather.noaaScales = {
          R: parseInt(current.R?.Scale || current.R || 0, 10),
          S: parseInt(current.S?.Scale || current.S || 0, 10),
          G: parseInt(current.G?.Scale || current.G || 0, 10),
        };
        // Forecast for next 3 days
        state.weather.forecast = [1, 2, 3].map(d => ({
          day: d,
          R: parseInt(sc[String(d)]?.R?.Scale || 0, 10),
          S: parseInt(sc[String(d)]?.S?.Scale || 0, 10),
          G: parseInt(sc[String(d)]?.G?.Scale || 0, 10),
        }));
      }

      state.weather.lastUpdated = new Date().toISOString();
      state.weather.error       = null;
      providerOk('noaa', `Kp=${state.weather.kpNow}`);
      this._saveCache();
    } catch (err) {
      state.weather.error = err.message;
      providerError('noaa', err.message);
      console.warn('[weather] Fetch failed:', err.message);
    }
  }

  init() {
    // Load cache on startup, then fetch fresh data
    this._loadCached();
    this.refresh().catch(() => {});
    console.log('[weather] Space weather service ready');
  }
}

module.exports = { WeatherService };

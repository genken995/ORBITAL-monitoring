'use strict';
/**
 * backend/services/launches.service.js
 * Launch Library 2 integration — upcoming launches + mission timeline.
 */
const path = require('path');
const fs   = require('fs');

class LaunchesService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE = path.join(ctx.DATA_PATHS.cache, 'launches.json');
    this.CACHE_MAX_AGE_MS = 30 * 60 * 1000; // 30 min
    this.LAUNCH_MODE_WINDOW_MS = 3 * 60 * 60 * 1000; // ±3 hours around NET
  }

  _getProviders() {
    return this.ctx.services.providers || global.PROVIDERS;
  }

  _loadCached() {
    try {
      if (!fs.existsSync(this.CACHE_FILE)) return false;
      const raw = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
      if (!raw.savedAt || Date.now() - new Date(raw.savedAt).getTime() > this.CACHE_MAX_AGE_MS)
        return false;
      this.ctx.state.launches.upcoming    = raw.upcoming || [];
      this.ctx.state.launches.lastUpdated = raw.savedAt;
      this._computeActive();
      return true;
    } catch (_) { return false; }
  }

  _saveCache() {
    try {
      fs.writeFileSync(this.CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        upcoming: this.ctx.state.launches.upcoming,
      }));
    } catch (_) {}
  }

  _normaliseLaunch(raw) {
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

  _computeActive() {
    const now = Date.now();
    this.ctx.state.launches.active = this.ctx.state.launches.upcoming.find(l => {
      const netMs = l.net ? new Date(l.net).getTime() : 0;
      return Math.abs(now - netMs) < this.LAUNCH_MODE_WINDOW_MS;
    }) || null;
  }

  async refresh() {
    const { state, providerOk, providerError } = this.ctx;
    const PROVIDERS = this._getProviders();
    try {
      const data = await PROVIDERS.ll2.fetchUpcoming(20);
      if (!data?.results) throw new Error('No results field in LL2 response');

      state.launches.upcoming    = data.results.map(r => this._normaliseLaunch(r));
      state.launches.lastUpdated = new Date().toISOString();
      state.launches.error       = null;
      this._computeActive();
      this._saveCache();
      providerOk('ll2', `${state.launches.upcoming.length} upcoming launches`);
      console.log(`[launches] ${state.launches.upcoming.length} launches loaded`);
    } catch (err) {
      state.launches.error = err.message;
      providerError('ll2', err.message);
      console.warn('[launches] Fetch failed:', err.message);
    }
  }

  init() {
    this._loadCached();
    this.refresh().catch(() => {});
    console.log('[launches] Launch service ready');
  }
}

module.exports = { LaunchesService };

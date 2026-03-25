'use strict';
/**
 * backend/services/providers.service.js
 * HTTP clients for external data providers.
 * Wraps lib/providers/* and adds generic fetchJSON/fetchText.
 */
const fetch = require('node-fetch');

// ── Generic fetch helpers ──────────────────────────────────────────────────
async function _fetchRaw(url, options, timeoutMs) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJSON(url, options = {}, timeoutMs = 15000) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 4000));
    try {
      const res = await _fetchRaw(url, options, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.code !== 'ECONNRESET' && err.type !== 'system') break;
    }
  }
  throw lastErr;
}

async function fetchText(url, options = {}, timeoutMs = 15000) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 4000));
    try {
      const res = await _fetchRaw(url, options, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (err.code !== 'ECONNRESET' && err.type !== 'system') break;
    }
  }
  throw lastErr;
}

// ── SpaceTrack client ─────────────────────────────────────────────────────
const _stLib = require('../../lib/providers/spacetrack-client');
const spacetrack = {
  get ready() { return _stLib.ready; },
  fetchCDM(params = {}) { return _stLib.fetchCDM(params); },
  fetchGP(params = {})  { return _stLib.fetchGP(params);  },
  warmSession()          { return _stLib.warmSession(); },
};

// ── CelesTrak client ──────────────────────────────────────────────────────
const _ctLib = require('../../lib/providers/celestrak-client');
const celestrak = {
  fetchSOCRATES()            { return _ctLib.fetchSOCRATES(); },
  fetchGP(group = 'active')  { return _ctLib.fetchGP(group); },
  fetchGPByNorad(norad)      { return _ctLib.fetchTLEByNorad(norad); },
};

// ── NOAA Space Weather client ─────────────────────────────────────────────
const noaa = {
  BASE: 'https://services.swpc.noaa.gov',
  async fetchKpNow()     { return fetchJSON(`${this.BASE}/json/planetary_k_index_1m.json`, {}, 10000); },
  async fetchKpHistory() { return fetchJSON(`${this.BASE}/products/noaa-planetary-k-index.json`, {}, 10000); },
  async fetchScales()    { return fetchJSON(`${this.BASE}/products/noaa-scales.json`, {}, 10000); },
};

// ── Launch Library 2 client ───────────────────────────────────────────────
const ll2 = {
  BASE: 'https://ll.thespacedevs.com/2.3.0',
  _reqCount: 0,
  _reqWindowStart: Date.now(),
  MAX_PER_HOUR: parseInt(process.env.LL2_API_MAX_REQUESTS_PER_HOUR || '15', 10),

  _checkQuota() {
    const elapsed = Date.now() - this._reqWindowStart;
    if (elapsed > 3_600_000) { this._reqCount = 0; this._reqWindowStart = Date.now(); }
    if (this._reqCount >= this.MAX_PER_HOUR) throw new Error('LL2 hourly quota reached');
    this._reqCount++;
  },

  async fetchUpcoming(limit = 15) {
    this._checkQuota();
    return fetchJSON(`${this.BASE}/launches/upcoming/?limit=${limit}&mode=detailed`, {}, 20000);
  },

  async fetchDetail(id) {
    this._checkQuota();
    return fetchJSON(`${this.BASE}/launches/${id}/`, {}, 15000);
  },
};

// ── GPSJAM client ─────────────────────────────────────────────────────────
const gpsjam = {
  async fetchLatest() {
    const today = new Date().toISOString().slice(0, 10);
    return fetchJSON(`https://gpsjam.org/data/${today}.geojson`, {}, 20000);
  },
};

const PROVIDERS = { spacetrack, celestrak, noaa, ll2, gpsjam, fetchJSON, fetchText };

function initProviders(ctx) {
  // Also set on global for backward compatibility with any remaining code
  global.apiFetch = fetch;
  global.PROVIDERS = PROVIDERS;
  ctx.services.providers = PROVIDERS;
  console.log('[providers] Clients initialised (SpaceTrack→lib, CelesTrak→lib, NOAA, LL2, GPSJAM)');
  return PROVIDERS;
}

module.exports = { initProviders, PROVIDERS };

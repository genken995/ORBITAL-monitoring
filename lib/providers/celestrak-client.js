'use strict';

/**
 * lib/providers/celestrak-client.js
 * CelesTrak data client with global pacing and exponential back-off.
 *
 * Pacing: one request every INTERVAL_MS (default 8 s).
 * Back-off: after ≥ 3 consecutive failures the cooldown doubles each time
 *           (15 min → 30 min → 1 h → 2 h max).
 *
 * Public API:
 *   client.fetchActiveTLEs()          → Promise<string>  (3LE text, all active payloads)
 *   client.fetchTLEByNorad(norad)     → Promise<string>
 *   client.fetchGP(group)             → Promise<string>
 *   client.fetchSOCRATES()            → Promise<string>  (CSV)
 *   client.fetchGPJson(group)         → Promise<Array>   (OMM JSON)
 */

const fetch = require('node-fetch');

const BASE   = 'https://celestrak.org';
const BASE2  = 'https://celestrak.com';           // fallback
const INTERVAL_MS      = parseInt(process.env.CELESTRAK_MIN_INTERVAL_MS || '8000', 10);
const COOLDOWN_BASE_MS = 15 * 60_000;            // 15 minutes initial cool-down
const COOLDOWN_MAX_MS  = 2  * 3_600_000;          // 2 hours maximum

// ── Global singleton pace/back-off state ─────────────────────────────────────
const _g = {
  lastCallAt:      0,
  failCount:       0,
  blockedUntil:    0,
  cooldownLevel:   0,
  pendingQueue:    Promise.resolve(),
};

function _now() { return Date.now(); }

// ── Raw fetch with timeout ────────────────────────────────────────────────────
async function _raw(url, opts = {}, timeoutMs = 30_000) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ── Paced request ─────────────────────────────────────────────────────────────
function _pace(fn) {
  _g.pendingQueue = _g.pendingQueue.then(async () => {
    // Respect exponential back-off
    if (_now() < _g.blockedUntil) {
      const wait = _g.blockedUntil - _now();
      console.warn(`[celestrak] Blocked — waiting ${Math.ceil(wait / 1000)}s`);
      await new Promise(r => setTimeout(r, wait));
    }
    // Enforce minimum interval between requests
    const gap = INTERVAL_MS - (_now() - _g.lastCallAt);
    if (gap > 0) await new Promise(r => setTimeout(r, gap));
    _g.lastCallAt = _now();
  }).then(fn, fn);
  return _g.pendingQueue;
}

// ── Success / failure accounting ─────────────────────────────────────────────
function _onSuccess() {
  _g.failCount     = 0;
  _g.cooldownLevel = 0;
}

function _onFailure() {
  _g.failCount++;
  if (_g.failCount >= 3) {
    const ms = Math.min(COOLDOWN_BASE_MS * Math.pow(2, _g.cooldownLevel), COOLDOWN_MAX_MS);
    _g.blockedUntil  = _now() + ms;
    _g.cooldownLevel++;
    _g.failCount     = 0;
    console.warn(`[celestrak] ${_g.cooldownLevel} consecutive failure runs — cooldown ${Math.ceil(ms / 60_000)} min`);
  }
}

// ── Core request (tries BASE then BASE2) ─────────────────────────────────────
async function _get(path, timeoutMs = 30_000) {
  return _pace(async () => {
    let res;
    try {
      res = await _raw(`${BASE}${path}`, {}, timeoutMs);
    } catch (_) {
      res = await _raw(`${BASE2}${path}`, {}, timeoutMs);
    }
    if (!res.ok) {
      _onFailure();
      throw new Error(`CelesTrak HTTP ${res.status}`);
    }
    _onSuccess();
    return res;
  });
}

// ── Public methods ────────────────────────────────────────────────────────────

/**
 * All current active payloads — the broadest TLE catalogue (~10 k sats).
 */
async function fetchActiveTLEs() {
  return (await _get('/pub/TLE/catalog.txt', 60_000)).text();
}

/**
 * TLE text for a specific named group (e.g. 'active', 'stations', 'visual').
 */
async function fetchGP(group = 'active') {
  return (await _get(`/NORAD/elements/gp.php?GROUP=${encodeURIComponent(group)}&FORMAT=TLE`)).text();
}

/**
 * OMM JSON for a named group.
 */
async function fetchGPJson(group = 'active') {
  return (await _get(`/NORAD/elements/gp.php?GROUP=${encodeURIComponent(group)}&FORMAT=json`)).json();
}

/**
 * TLE(s) for a single NORAD ID, as OMM JSON.
 */
async function fetchTLEByNorad(norad) {
  const res = await _get(`/NORAD/elements/gp.php?CATNR=${encodeURIComponent(norad)}&FORMAT=json`);
  return res.json();
}

/**
 * SOCRATES Plus close-approach data (pre-built CSV, sorted by minimum range).
 * Replaces the old query.php?FORMAT=csv endpoint which was removed.
 */
async function fetchSOCRATES() {
  return (await _get('/SOCRATES/sort-minRange.csv', 60_000)).text();
}

module.exports = {
  fetchActiveTLEs,
  fetchGP,
  fetchGPJson,
  fetchTLEByNorad,
  fetchSOCRATES,
  _state: _g,
};

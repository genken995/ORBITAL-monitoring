'use strict';

/**
 * lib/providers/spacetrack-client.js
 * Space-Track.org authenticated client.
 *
 * Features:
 *  - 3-step login: GET /auth/login (CSRF) → POST /ajaxauth/login → probe
 *  - Serialised request queue (one in-flight at a time)
 *  - Automatic re-login on 401
 *  - Backoff:
 *      credentialBlockedUntil  — 12 h after "Login=Failed"
 *      authBlockedUntil        —  5 min after 3 consecutive auth failures
 *      responseBlockedUntil    — 10 min after 3 consecutive bad responses
 *
 * Public API:
 *   client.ready              → bool
 *   client.fetchActiveTLEs()  → Promise<string>  (3LE text)
 *   client.fetchTLEByNorad(n) → Promise<string>
 *   client.fetchCDM(params)   → Promise<Array>
 *   client.fetchGP(params)    → Promise<Array>
 */

const fetch  = require('node-fetch');
const https  = require('https');
const { mergeCookies, jarToHeader, extractCSRF } = require('../spacetrack-utils');

const BASE = 'https://www.space-track.org';

// Reuse TCP/TLS connections across all requests (avoids handshake overhead)
const _agent = new https.Agent({ keepAlive: true, maxSockets: 4 });

// ── Per-instance backoff state ────────────────────────────────────────────────
const state = {
  jar:                     new Map(),   // cookie jar
  loginAt:                 0,
  credentialBlockedUntil:  0,   // 12 h after "Login=Failed"
  authFailCount:           0,
  authBlockedUntil:        0,   // 5 min after 3 auth failures
  responseFailCount:       0,
  responseBlockedUntil:    0,   // 10 min after 3 bad responses
  queryTail:               Promise.resolve(),   // serialisation chain
  // Daily call counter (resets at UTC midnight)
  dailyCalls:              0,
  dailyDate:               '',  // YYYY-MM-DD
  DAILY_LIMIT:             300,
  DAILY_WARN:              250,
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function _cookieHdr()  { return jarToHeader(state.jar); }
function _now()        { return Date.now(); }

function ready() { return !!(process.env.SPACETRACK_USER && process.env.SPACETRACK_PASS); }

function _todayUTC() { return new Date().toISOString().slice(0, 10); }

function _bumpDailyCounter() {
  const today = _todayUTC();
  if (state.dailyDate !== today) { state.dailyCalls = 0; state.dailyDate = today; }
  state.dailyCalls++;
}

function getDailyQuota() {
  const today = _todayUTC();
  if (state.dailyDate !== today) return { used: 0, limit: state.DAILY_LIMIT, warn: state.DAILY_WARN, pct: 0 };
  return {
    used:  state.dailyCalls,
    limit: state.DAILY_LIMIT,
    warn:  state.DAILY_WARN,
    pct:   Math.min(100, Math.round(state.dailyCalls / state.DAILY_LIMIT * 100)),
    nearLimit: state.dailyCalls >= state.DAILY_WARN,
    atLimit:   state.dailyCalls >= state.DAILY_LIMIT,
  };
}

// ── Raw fetch with timeout + keep-alive agent ─────────────────────────────────
// opts.signal — optional external AbortSignal (e.g. from refreshAll timeout).
// The internal per-request timeout and the external signal are both respected:
// whichever fires first cancels the HTTP request.
async function _raw(url, opts, timeoutMs = 60_000) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  // Bridge external signal → internal controller
  const externalSignal = opts?.signal;
  let _extListener;
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      ctrl.abort();
    } else {
      _extListener = () => ctrl.abort();
      externalSignal.addEventListener('abort', _extListener, { once: true });
    }
  }

  try {
    const { signal: _ignored, ...rest } = opts || {};
    return await fetch(url, { ...rest, signal: ctrl.signal, agent: _agent });
  } finally {
    clearTimeout(timer);
    if (_extListener && externalSignal) {
      externalSignal.removeEventListener('abort', _extListener);
    }
  }
}

// ── 3-step login ──────────────────────────────────────────────────────────────
async function _login() {
  if (!ready()) throw new Error('Space-Track credentials not set');
  if (_now() < state.credentialBlockedUntil)
    throw new Error(`Space-Track credentials blocked until ${new Date(state.credentialBlockedUntil).toISOString()}`);
  if (_now() < state.authBlockedUntil)
    throw new Error(`Space-Track auth blocked until ${new Date(state.authBlockedUntil).toISOString()}`);

  // Step 1: GET /auth/login — collect session cookies + CSRF
  const r1 = await _raw(`${BASE}/auth/login`, {}, 20_000);
  const setCk1 = r1.headers.raw()['set-cookie'] || [];
  mergeCookies(state.jar, setCk1);
  const html   = await r1.text();
  const csrf   = extractCSRF(html);

  // Step 2: POST /ajaxauth/login
  const body = new URLSearchParams({
    identity: process.env.SPACETRACK_USER || '',
    password: process.env.SPACETRACK_PASS || '',
    ...(csrf ? { _csrf: csrf } : {}),
  });
  const r2 = await _raw(`${BASE}/ajaxauth/login`, {
    method:  'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie:         _cookieHdr(),
    },
    body: body.toString(),
    redirect: 'manual',
  }, 30_000);

  const setCk2 = r2.headers.raw()['set-cookie'] || [];
  mergeCookies(state.jar, setCk2);

  const text = await r2.text();

  // Detect explicit login failure
  if (text.includes('Login=Failed') || text.includes('Invalid credentials')) {
    state.credentialBlockedUntil = _now() + 12 * 3_600_000;
    state.authFailCount = 0;
    throw new Error('Space-Track login failed — credentials blocked for 12 h');
  }

  // Step 3: Probe only on first-ever login (loginAt === 0).
  // On re-logins (session expired), skip the probe to save ~5-15s of latency.
  // A subsequent 401 on a real request will trigger a fresh full login.
  if (!state.loginAt) {
    const r3 = await _raw(`${BASE}/basicspacedata/modeldef/class/gp/format/json`, {
      headers: { Cookie: _cookieHdr() },
    }, 15_000);
    if (!r3.ok) {
      state.authFailCount++;
      if (state.authFailCount >= 3) {
        state.authBlockedUntil = _now() + 5 * 60_000;
        state.authFailCount    = 0;
      }
      throw new Error(`Space-Track probe failed: HTTP ${r3.status}`);
    }
  }

  state.authFailCount = 0;
  state.loginAt       = _now();
  console.log('[spacetrack] Login successful');
}

// ── Ensure valid session ──────────────────────────────────────────────────────
const SESSION_TTL = 2 * 3_600_000; // 2 hours

async function _ensureSession() {
  if (state.loginAt && (_now() - state.loginAt) < SESSION_TTL && state.jar.size > 0) return;
  await _login();
}

// ── Authenticated request (via queue) ────────────────────────────────────────
function _enqueue(fn) {
  state.queryTail = state.queryTail.then(fn, fn);
  return state.queryTail;
}

async function _request(url, timeoutMs = 90_000, signal) {
  return _enqueue(async () => {
    // Bail out immediately if the caller already aborted (avoids firing queued requests)
    if (signal?.aborted) throw new Error('Request aborted before execution');

    if (_now() < state.responseBlockedUntil)
      throw new Error(`Space-Track responses blocked until ${new Date(state.responseBlockedUntil).toISOString()}`);

    await _ensureSession();

    let res = await _raw(url, { headers: { Cookie: _cookieHdr() }, signal }, timeoutMs);

    // Re-login once on 401
    if (res.status === 401) {
      state.loginAt = 0;
      await _login();
      if (signal?.aborted) throw new Error('Request aborted after re-login');
      res = await _raw(url, { headers: { Cookie: _cookieHdr() }, signal }, timeoutMs);
    }

    if (!res.ok) {
      state.responseFailCount++;
      if (state.responseFailCount >= 3) {
        state.responseBlockedUntil = _now() + 10 * 60_000;
        state.responseFailCount    = 0;
      }
      throw new Error(`Space-Track HTTP ${res.status} ${res.statusText}`);
    }

    state.responseFailCount = 0;
    _bumpDailyCounter();
    return res;
  });
}

// ── Session pre-warming (call at startup to avoid cold-login latency) ─────────
/**
 * Trigger a login in the background queue so the session is warm
 * before the first user request. Silent — errors are swallowed.
 */
function warmSession() {
  return _enqueue(async () => {
    try { await _ensureSession(); }
    catch (e) { console.warn('[spacetrack] warm-up:', e.message); }
  });
}

// ── Public fetch methods ──────────────────────────────────────────────────────

/**
 * Fetch all current active payload TLEs in 3LE text format.
 */
async function fetchActiveTLEs() {
  const url = `${BASE}/basicspacedata/query/class/gp/CURRENT/true/OBJECT_TYPE/PAYLOAD/MEAN_MOTION/>0/ECCENTRICITY/<0.9/FORMAT/3le`;
  return (await _request(url, 180_000)).text();
}

/**
 * Fetch TLE(s) for a single NORAD ID — 3LE format.
 */
async function fetchTLEByNorad(norad) {
  const url = `${BASE}/basicspacedata/query/class/gp/NORAD_CAT_ID/${encodeURIComponent(norad)}/FORMAT/3le`;
  return (await _request(url, 30_000)).text();
}

/**
 * Incremental fetch — only payloads with EPOCH > sinceIso (e.g. "2025-03-18").
 * Returns ~50-500 TLE instead of ~10 000 for the full catalog.
 * Costs 1 quota unit vs 1-per-satellite.
 * @param {string} sinceIso  ISO date string, e.g. "2025-03-18"
 */
async function fetchIncrementalTLEs(sinceIso, signal) {
  // No OBJECT_TYPE filter: covers PAYLOAD + ROCKET BODY + DEBRIS (all objects in catalog)
  const url = `${BASE}/basicspacedata/query/class/gp/EPOCH/>${sinceIso}`
            + `/MEAN_MOTION/>0/ECCENTRICITY/<0.9/FORMAT/3le`;
  return (await _request(url, 120_000, signal)).text();
}

/**
 * Fetch TLEs for a batch of NORAD IDs (up to 200 per call, comma-separated).
 * Use for targeted refresh of stale satellites.
 * @param {string[]} norads  Array of NORAD ID strings
 * @param {AbortSignal} [signal]  Optional abort signal
 */
async function fetchTLEsByNoradBatch(norads, signal) {
  const ids = norads.slice(0, 200).map(String).join(',');
  const url = `${BASE}/basicspacedata/query/class/gp/NORAD_CAT_ID/${ids}/FORMAT/3le`;
  return (await _request(url, 90_000, signal)).text();
}

/**
 * Fetch conjunction data messages (CDM) as JSON array.
 */
async function fetchCDM(params = {}) {
  const defaults = { FORMAT: 'json', orderby: 'TCA_TIME asc', limit: '500' };
  const q = Object.entries({ ...defaults, ...params })
    .map(([k, v]) => `${k}/${encodeURIComponent(v)}`).join('/');
  const url = `${BASE}/basicspacedata/query/class/cdm_public/${q}`;
  return (await _request(url, 60_000)).json();
}

/**
 * Fetch general perturbations data as JSON array.
 */
async function fetchGP(params = {}) {
  const defaults = { FORMAT: 'json', CURRENT: 'true', OBJECT_TYPE: 'PAYLOAD' };
  const q = Object.entries({ ...defaults, ...params })
    .map(([k, v]) => `${k}/${encodeURIComponent(v)}`).join('/');
  const url = `${BASE}/basicspacedata/query/class/gp/${q}`;
  return (await _request(url, 90_000)).json();
}

module.exports = {
  get ready() { return ready(); },
  warmSession,
  fetchActiveTLEs,
  fetchTLEByNorad,
  fetchIncrementalTLEs,
  fetchTLEsByNoradBatch,
  fetchCDM,
  fetchGP,
  getDailyQuota,
  _state: state,
};

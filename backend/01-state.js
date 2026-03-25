'use strict';

/**
 * backend/01-state.js
 * Global in-memory state, caches, and event history.
 * All other modules read/write these globals.
 */
module.exports = function initState(app) {
  const path = require('path');
  const fs   = require('fs');

  // ─── Data directory ──────────────────────────────────────────────────────
  const DATA_DIR = path.join(__dirname, '..', 'data');
  const PATHS = {
    cache:     path.join(DATA_DIR, 'cache'),
    history:   path.join(DATA_DIR, 'history'),
    state:     path.join(DATA_DIR, 'state'),
    snapshots: path.join(DATA_DIR, 'snapshots'),
    opsLog:    path.join(DATA_DIR, 'history', 'ops_history.json'),
  };

  // Ensure directories exist
  for (const dir of [PATHS.cache, PATHS.history, PATHS.state, PATHS.snapshots]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  global.DATA_PATHS = PATHS;

  // ─── In-memory caches ─────────────────────────────────────────────────────
  global.STATE = {
    // TLE data
    imagingTLEs:   null,   // [{satnum, name, line1, line2, satrec, source}]
    imagingTLEsAt: null,   // Date of last successful TLE refresh

    // Overhead satellites (updated every second by SGP4)
    overhead: {
      sats:        [],
      lastUpdated: null,
      error:       null,
    },

    // Space weather
    weather: {
      kpNow:     null,
      kpHistory: [],
      noaaScales: { R: 0, S: 0, G: 0 },
      forecast:  [],
      lastUpdated: null,
      error:     null,
    },

    // Launches (Launch Library 2)
    launches: {
      upcoming:    [],
      active:      null,   // Next launch within ±3h
      lastUpdated: null,
      error:       null,
    },

    // Conjunction alerts
    conjunctions: {
      alerts:      [],
      monitored:   [],
      lastUpdated: null,
      error:       null,
    },

    // GPS Jamming
    gpsJam: {
      data:        null,
      date:        null,
      lastUpdated: null,
      error:       null,
    },

    // Provider health stats
    providers: {
      spacetrack: { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      celestrak:  { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      spacebook:  { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      mccants:    { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      ll2:        { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      noaa:       { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      gpsjam:     { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
      socrates:   { status: 'unknown', lastSuccess: null, lastError: null, errorMsg: null },
    },

    // Operational history (ring buffer, 800 events max)
    opsHistory:  [],
    OPS_HISTORY_MAX: 800,
  };

  // ─── Ops history helpers ──────────────────────────────────────────────────
  const OPS_DEDUP_WINDOW_MS = 120_000; // 2 minutes

  global.pushOpsEvent = function (type, message, meta = {}) {
    const now = Date.now();
    const recent = STATE.opsHistory.slice(-10);
    const dup = recent.find(e => e.type === type && e.message === message
                                 && (now - new Date(e.ts).getTime()) < OPS_DEDUP_WINDOW_MS);
    if (dup) return;

    const event = { ts: new Date().toISOString(), type, message, ...meta };
    STATE.opsHistory.push(event);
    if (STATE.opsHistory.length > STATE.OPS_HISTORY_MAX)
      STATE.opsHistory.shift();

    // Persist asynchronously (fire-and-forget)
    setImmediate(() => {
      try {
        fs.writeFileSync(PATHS.opsLog,
          JSON.stringify({ events: STATE.opsHistory }, null, 2));
      } catch (_) {}
    });
  };

  // ─── Provider health helpers ──────────────────────────────────────────────
  global.providerOk = function (name, detail = '') {
    if (!STATE.providers[name]) return;
    STATE.providers[name].status      = 'ok';
    STATE.providers[name].lastSuccess = new Date().toISOString();
    STATE.providers[name].errorMsg    = null;
    if (detail) pushOpsEvent('provider_ok', `${name}: ${detail}`);
  };

  global.providerError = function (name, msg) {
    if (!STATE.providers[name]) return;
    STATE.providers[name].status   = 'error';
    STATE.providers[name].lastError = new Date().toISOString();
    STATE.providers[name].errorMsg  = msg;
    pushOpsEvent('provider_error', `${name}: ${msg}`);
  };

  global.providerWarn = function (name, msg) {
    if (!STATE.providers[name]) return;
    STATE.providers[name].status  = 'warn';
    STATE.providers[name].errorMsg = msg;
  };

  // ─── Load persisted ops history on startup ────────────────────────────────
  try {
    if (fs.existsSync(PATHS.opsLog)) {
      const raw = JSON.parse(fs.readFileSync(PATHS.opsLog, 'utf8'));
      if (Array.isArray(raw.events)) {
        STATE.opsHistory = raw.events.slice(-STATE.OPS_HISTORY_MAX);
        console.log(`[state] Loaded ${STATE.opsHistory.length} ops events from disk`);
      }
    }
  } catch (e) {
    console.warn('[state] Could not load ops history:', e.message);
  }

  pushOpsEvent('system', 'Server started', { version: '2.0.0' });
  console.log('[state] Global state initialised');
};

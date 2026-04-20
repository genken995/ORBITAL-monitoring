'use strict';
/**
 * context.js — Dependency injection container.
 * Replaces global.* pollution. Every service and route receives this object.
 */
const path         = require('path');
const fs           = require('fs');
const EventEmitter = require('events');
const { OrbitalDB } = require('./backend/db/database');

function createContext(config) {
  const DATA_DIR = path.join(__dirname, 'data');
  const PATHS = {
    cache:     path.join(DATA_DIR, 'cache'),
    history:   path.join(DATA_DIR, 'history'),
    state:     path.join(DATA_DIR, 'state'),
    snapshots: path.join(DATA_DIR, 'snapshots'),
    opsLog:    path.join(DATA_DIR, 'history', 'ops_history.json'),
  };
  for (const dir of [PATHS.cache, PATHS.history, PATHS.state, PATHS.snapshots]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // ── In-memory state ──────────────────────────────────────────────────────
  const state = {
    imagingTLEs:   null,
    imagingTLEsAt: null,
    tleRefresh:    null,
    overhead: { sats: [], lastUpdated: null, error: null },
    weather:  { kpNow: null, kpHistory: [], noaaScales: { R:0,S:0,G:0 }, forecast: [], lastUpdated: null, error: null },
    launches: { upcoming: [], active: null, lastUpdated: null, error: null },
    conjunctions: { alerts: [], monitored: [], lastUpdated: null, error: null },
    gpsJam:   { data: null, date: null, lastUpdated: null, error: null },
    rpo:      { suspects: [], proximityAlerts: [], allAlerts: [], lastRun: null, hasCDM: false, counts: { suspects: 0, proximity: 0, critical: 0 } },
    providers: {
      spacetrack: { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      celestrak:  { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      spacebook:  { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      mccants:    { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      ll2:        { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      noaa:       { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      gpsjam:     { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
      socrates:   { status:'unknown', lastSuccess:null, lastError:null, errorMsg:null },
    },
    opsHistory: [],
    OPS_HISTORY_MAX: 800,
  };

  // ── DB (created early so pushOpsEvent can reference it) ─────────────────
  const db = new OrbitalDB();

  // ── Ops log helpers ──────────────────────────────────────────────────────
  const OPS_DEDUP_WINDOW_MS = 120_000;
  function pushOpsEvent(type, message, meta = {}) {
    const now = Date.now();
    const recent = state.opsHistory.slice(-10);
    const dup = recent.find(e => e.type === type && e.message === message
                                 && (now - new Date(e.ts).getTime()) < OPS_DEDUP_WINDOW_MS);
    if (dup) return;
    const event = { ts: new Date().toISOString(), type, message, ...meta };
    state.opsHistory.push(event);
    if (state.opsHistory.length > state.OPS_HISTORY_MAX) state.opsHistory.shift();
    setImmediate(() => {
      try { db.logOps(type, message, meta); } catch (_) {}
      try { fs.writeFileSync(PATHS.opsLog, JSON.stringify({ events: state.opsHistory }, null, 2)); } catch (_) {}
    });
  }

  // ── Provider health helpers ──────────────────────────────────────────────
  function providerOk(name, detail = '') {
    if (!state.providers[name]) return;
    state.providers[name].status      = 'ok';
    state.providers[name].lastSuccess = new Date().toISOString();
    state.providers[name].errorMsg    = null;
    if (detail) pushOpsEvent('provider_ok', `${name}: ${detail}`);
  }
  function providerError(name, msg) {
    if (!state.providers[name]) return;
    state.providers[name].status    = 'error';
    state.providers[name].lastError = new Date().toISOString();
    state.providers[name].errorMsg  = msg;
    pushOpsEvent('provider_error', `${name}: ${msg}`);
  }
  function providerWarn(name, msg) {
    if (!state.providers[name]) return;
    state.providers[name].status   = 'warn';
    state.providers[name].errorMsg = msg;
  }

  // ── Load persisted ops history (SQLite primary, JSON fallback) ───────────
  let _opsLoaded = false;
  try {
    const opsRows = db.getOpsLog(state.OPS_HISTORY_MAX);
    if (opsRows.length > 0) {
      state.opsHistory = opsRows.slice().reverse();  // getOpsLog is newest-first; reverse for chrono
      _opsLoaded = true;
    }
  } catch (_) {}
  if (!_opsLoaded) {
    try {
      if (fs.existsSync(PATHS.opsLog)) {
        const raw = JSON.parse(fs.readFileSync(PATHS.opsLog, 'utf8'));
        if (Array.isArray(raw.events)) state.opsHistory = raw.events.slice(-state.OPS_HISTORY_MAX);
      }
    } catch (_) {}
  }

  // ── SSE registry ─────────────────────────────────────────────────────────
  const sseClients = new Set();
  const eventBus   = new EventEmitter();
  eventBus.setMaxListeners(50);   // webhooks, future observers
  function broadcastSSERaw(rawMsg) {
    if (sseClients.size === 0) return;
    for (const res of sseClients) {
      try { res.write(rawMsg); } catch (_) { sseClients.delete(res); }
    }
  }
  function broadcastSSE(event, data) {
    broadcastSSERaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Notify passive observers (webhooks, etc.) — they cannot block SSE delivery
    eventBus.emit(event, data);
  }
  function sseClientCount() { return sseClients.size; }

  // ── Snapshot builders ────────────────────────────────────────────────────
  function buildStatusSnapshot() {
    return {
      timestamp:    new Date().toISOString(),
      overhead:     state.overhead,
      weather:      state.weather,
      launches:     state.launches,
      conjunctions: state.conjunctions,
      providers:    buildHealthSnapshot(),
      config:       { observer: config.observer, visibility: config.visibility },
      uptime:       Math.floor(process.uptime()),
    };
  }
  function buildHealthSnapshot() {
    const now = Date.now();
    const result = {};
    for (const [name, p] of Object.entries(state.providers)) {
      const ageMs = p.lastSuccess ? now - new Date(p.lastSuccess).getTime() : null;
      result[name] = { status: p.status, ageMs, lastSuccess: p.lastSuccess, lastError: p.lastError, errorMsg: p.errorMsg };
    }
    return result;
  }

  pushOpsEvent('system', 'Server started', { version: '2.0.0' });

  return {
    config,
    DATA_PATHS: PATHS,
    state,
    db,
    sseClients,
    eventBus,
    pushOpsEvent,
    providerOk,
    providerError,
    providerWarn,
    broadcastSSE,
    broadcastSSERaw,
    sseClientCount,
    buildStatusSnapshot,
    buildHealthSnapshot,
    // These are set by service modules after init
    services: {},
  };
}

module.exports = { createContext };

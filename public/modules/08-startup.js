'use strict';

// ── Bootstrap: SSE connection + data polling ─────────────────────────────────
(function () {

  function applyStatus(data) {
    STORE.status = data;
    try { UI.renderOverhead(data.overhead); }         catch(e) { console.warn('[startup] overhead:', e); }
    try { UI.renderWeather(data.weather); }           catch(e) { console.warn('[startup] weather:', e); }
    try { UI.renderLaunches(data.launches); }         catch(e) { console.warn('[startup] launches:', e); }
    try { UI.renderConjunctions(data.conjunctions); } catch(e) { console.warn('[startup] conj:', e); }
    try { UI.renderProviders(data.providers); }       catch(e) { console.warn('[startup] providers:', e); }
    try { UI.updateFreshness(data.providers); }       catch(_) {}
    window.dispatchEvent(new CustomEvent('orbital:status', { detail: data }));
  }

  // ── Overhead refresh — decoupled from SSE push rate ───────────────────────
  // The server pushes 'overhead' every 3 s (fixed).
  // The MAP is updated at the user-chosen rate (1 s–30 s).
  // Sidebar panel updates at 1/3 of the map rate (enough for non-real-time list).
  const LS_REFRESH_KEY = 'orbital_map_refresh_ms';
  let _latestOverhead  = null;
  let _overheadTick    = 0;
  let _mapRefreshTimer = null;

  const REFRESH_OPTIONS = [1000, 2000, 3000, 5000, 10000, 30000];
  let _refreshMs = parseInt(localStorage.getItem(LS_REFRESH_KEY)) || 3000;
  if (!REFRESH_OPTIONS.includes(_refreshMs)) _refreshMs = 3000;

  function _applyOverheadToMap() {
    if (!_latestOverhead) return;
    if (window.MAP_API) MAP_API.update(_latestOverhead.sats || []);
    _overheadTick++;
    // Sidebar at 1/3 of map rate
    if (_overheadTick % 3 === 0) {
      if (STORE.status) STORE.status.overhead = _latestOverhead;
      try { UI.renderOverhead(_latestOverhead); } catch (_) {}
    }
  }

  function _startMapTimer() {
    if (_mapRefreshTimer) clearInterval(_mapRefreshTimer);
    _mapRefreshTimer = setInterval(_applyOverheadToMap, _refreshMs);
  }

  // Expose refresh-rate control to the rest of the app
  window.MAP_REFRESH = {
    getMs()   { return _refreshMs; },
    getOptions() { return REFRESH_OPTIONS; },
    setMs(ms) {
      ms = parseInt(ms) || 3000;
      if (!REFRESH_OPTIONS.includes(ms)) return;
      _refreshMs = ms;
      try { localStorage.setItem(LS_REFRESH_KEY, ms); } catch (_) {}
      _startMapTimer();
      // Sync the selector if it exists
      const sel = document.getElementById('map-refresh-sel');
      if (sel) sel.value = String(ms);
    },
  };

  // ── RPO fetch ───────────────────────────────────────────────────────────────
  async function fetchRPO() {
    try {
      const data = await fetch('/api/rpo').then(r => r.json());
      try { UI.renderRPO(data); } catch (_) {}
    } catch (_) {}
  }

  // ── Initial fetch ───────────────────────────────────────────────────────────
  async function fetchStatus() {
    try {
      const res = await fetch('/api/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      applyStatus(await res.json());
    } catch (e) {
      console.warn('[startup] /api/status failed:', e.message);
    }
  }

  // ── SSE connection ──────────────────────────────────────────────────────────
  let sseRetries = 0;

  function connectSSE() {
    const es = new EventSource('/api/events');

    es.addEventListener('connected', () => {
      console.log('[startup] SSE connected');
      sseRetries = 0;
      const dot = document.getElementById('sb-sse');
      if (dot) dot.className = 'sb-sse-dot connected';
    });

    // Full status snapshot (every 5 s from server)
    es.addEventListener('status', (e) => {
      try { applyStatus(JSON.parse(e.data)); } catch (_) {}
    });

    // Overhead-only push (every 3 s from server) — stored, applied at user rate.
    es.addEventListener('overhead', (e) => {
      try { _latestOverhead = JSON.parse(e.data); } catch (_) {}
    });

    // ── SDA event listeners ────────────────────────────────────────────────
    // All detected maneuvers (broadcast to every client)
    es.addEventListener('maneuver', (e) => {
      try { if (typeof UI.sdaOnManeuver === 'function') UI.sdaOnManeuver(JSON.parse(e.data)); } catch (_) {}
    });
    // Priority maneuver alert (watchlist CRITICAL/HIGH only — triggers ticker)
    es.addEventListener('maneuver_alert', (e) => {
      try { if (typeof UI.sdaOnManeuverAlert === 'function') UI.sdaOnManeuverAlert(JSON.parse(e.data)); } catch (_) {}
    });
    es.addEventListener('constellation_health', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (typeof UI.renderConstellationBadge === 'function') UI.renderConstellationBadge(d.constellations || []);
        if (typeof UI.sdaOnConstellationUpdate === 'function') UI.sdaOnConstellationUpdate(d);
      } catch (_) {}
    });
    es.addEventListener('fragmentation', (e) => {
      try { if (typeof UI.sdaOnFragmentation === 'function') UI.sdaOnFragmentation(JSON.parse(e.data)); } catch (_) {}
    });
    es.addEventListener('screening_alert', (e) => {
      try { if (typeof UI.sdaOnScreeningAlert === 'function') UI.sdaOnScreeningAlert(JSON.parse(e.data)); } catch (_) {}
    });
    es.addEventListener('sitrep', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (typeof UI.renderSitrepBadge === 'function') UI.renderSitrepBadge(d.threatLevel, d.reasons);
        if (typeof UI.sdaOnSitrep === 'function') UI.sdaOnSitrep(d);
      } catch (_) {}
    });
    // SACM analysis progress (fired by maneuver.service during POST /api/maneuvers/run)
    es.addEventListener('sacm_progress', (e) => {
      try { if (typeof UI.sdaOnSacmProgress === 'function') UI.sdaOnSacmProgress(JSON.parse(e.data)); } catch (_) {}
    });

    es.onerror = () => {
      es.close();
      sseRetries++;
      const delay = Math.min(1000 * Math.pow(2, sseRetries), 30_000);
      console.warn(`[startup] SSE disconnected — retry in ${delay}ms`);
      const dot = document.getElementById('sb-sse');
      if (dot) dot.className = 'sb-sse-dot disconnected';
      setTimeout(connectSSE, delay);
    };
  }

  // ── RPO polling (every 35 s — data changes infrequently) ──────────────────
  setInterval(fetchRPO, 35_000);
  setTimeout(fetchRPO, 8_000);

  // ── Pre-warm SDA data — eliminates flash on first panel open ──────────────
  setTimeout(() => {
    fetch('/api/watchlists').then(r => r.json()).then(d => {
      if (window.UI && window.UI._sdaState) window.UI._sdaState.watchlists = d;
    }).catch(() => {});
    fetch('/api/sitrep').then(r => r.json()).then(d => {
      if (d && typeof UI.renderSitrepBadge === 'function') UI.renderSitrepBadge(d.threatLevel, d.reasons);
    }).catch(() => {});
  }, 2000);

  // ── Start ───────────────────────────────────────────────────────────────────
  fetchStatus();
  connectSSE();
  _startMapTimer();

  // Sync refresh selector to saved value once DOM is ready
  document.addEventListener('DOMContentLoaded', () => {
    const sel = document.getElementById('map-refresh-sel');
    if (sel) sel.value = String(_refreshMs);
  });
  // Also try immediately (module may load after DOMContentLoaded)
  if (document.readyState !== 'loading') {
    const sel = document.getElementById('map-refresh-sel');
    if (sel) sel.value = String(_refreshMs);
  }

  // ── Alert notifications (sound + browser + title badge) ────────────────────
  let _unreadAlerts = 0;
  let _audioCtx = null;

  function _getAudioCtx() {
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return _audioCtx;
  }

  // Synthesize a tone using Web Audio API (no external audio files needed)
  function _playTone(freqHz, durationS, type = 'sine', vol = 0.25) {
    try {
      const ctx  = _getAudioCtx();
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = freqHz;
      osc.type            = type;
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationS);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + durationS);
    } catch (_) {}
  }

  // HIGH maneuver / fragmentation: two sharp descending beeps
  function _alertCritical() {
    _playTone(880, 0.12, 'square', 0.3);
    setTimeout(() => _playTone(660, 0.18, 'square', 0.25), 150);
  }
  // MEDIUM / warning: single soft beep
  function _alertWarn() {
    _playTone(520, 0.15, 'sine', 0.2);
  }

  // Page title badge
  function _incBadge() {
    _unreadAlerts++;
    document.title = `(${_unreadAlerts}) ORBITAL SDA`;
  }
  function _resetBadge() {
    _unreadAlerts = 0;
    document.title = 'ORBITAL SDA';
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) _resetBadge();
  });

  // Browser push notification (requires permission)
  function _requestNotifPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }
  function _sendNotif(title, body, tag) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (!document.hidden) return;  // only notify when tab is in background
    try {
      new Notification(title, { body, tag, icon: '/favicon.ico' });
    } catch (_) {}
  }

  // Ask permission once on first interaction
  document.addEventListener('click', _requestNotifPermission, { once: true });

  // Hook into existing SSE handlers to trigger alerts
  const _origManeuverAlert = window.UI.sdaOnManeuverAlert?.bind(window.UI);
  window.UI.sdaOnManeuverAlert = function (m) {
    if (_origManeuverAlert) _origManeuverAlert(m);
    _incBadge();
    if (m.severity === 'HIGH') {
      _alertCritical();
      _sendNotif(`⚡ MANEUVER HIGH — ${m.name || m.norad}`,
        `Δa=${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km} km · ΔV≈${m.dvEst_ms} m/s`,
        `maneuver-${m.norad}`);
    } else {
      _alertWarn();
      _sendNotif(`↕ MANEUVER ${m.severity} — ${m.name || m.norad}`,
        `Δa=${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km} km`,
        `maneuver-${m.norad}`);
    }
  };

  const _origFragmentation = window.UI.sdaOnFragmentation?.bind(window.UI);
  window.UI.sdaOnFragmentation = function (evt) {
    if (_origFragmentation) _origFragmentation(evt);
    _incBadge();
    _alertCritical();
    const who = evt.parent?.name || 'Unknown';
    _sendNotif(`💥 FRAGMENTATION — ${who}`,
      `${evt.debrisCount} debris · alt ~${evt.altMeanKm} km`,
      `frag-${who}`);
  };

  console.log('[08-startup] Bootstrap complete — overhead via SSE push');
})();

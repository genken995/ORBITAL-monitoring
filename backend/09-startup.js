'use strict';

/**
 * backend/09-startup.js
 * Periodic refresh loops + SSE broadcast scheduler.
 *
 * Performance strategy:
 *  • After every SGP4 tick: pre-compute + cache /api/overhead and /api/status
 *    so HTTP requests are served directly from pre-gzipped bytes (0 CPU on request).
 *  • Overhead is also broadcast via SSE every 3 s so the frontend map can
 *    update without HTTP polling — one persistent connection replaces N×requests/s.
 *  • Full status SSE every 5 s (unchanged behaviour).
 *  • Snapshot files auto-pruned: keep the last MAX_SNAPSHOTS (default 48 = 4 h).
 */
module.exports = function initStartup(app) {
  const path   = require('path');
  const fs     = require('fs');
  const RCACHE = require('../lib/response-cache');

  const timings = CONFIG.timings || {};

  const IMAGING_TLE_INTERVAL_MS   = timings.imagingTleRefreshMs   || 21_600_000;
  const WEATHER_INTERVAL_MS       = timings.spaceWeatherRefreshMs || 600_000;
  const LAUNCHES_INTERVAL_MS      = timings.launchesRefreshMs     || 900_000;
  const CONJUNCTION_INTERVAL_MS   = timings.conjunctionRefreshMs  || 28_800_000;
  const SNAPSHOT_INTERVAL_MS      = timings.snapshotIntervalMs    || 300_000;
  const SSE_STATUS_INTERVAL_MS    = 5_000;
  const MAX_SNAPSHOTS             = 48;       // keep ~4 h at 5-min intervals

  // ─── SGP4 + SSE overhead — unified 1 s loop ──────────────────────────────
  // SGP4 (~20 ms for 200 sats) runs every second so positions are always fresh.
  // The SSE push fires immediately after, so clients with a 1 s refresh rate
  // receive genuinely new positions every tick (not stale 3-5 s old data).
  // Frontend applies data at its own user-selected rate (1 s / 3 s / … / 30 s).
  setInterval(() => {
    // 1. Propagate all TLEs to current time
    try { updateOverhead(); } catch (_) {}

    // 2. Update response cache (gzipSync level 4: ~2 ms for 150 KB)
    try {
      RCACHE.set('overhead', STATE.overhead);
      RCACHE.set('status',   buildStatusSnapshot());
    } catch (_) {}

    // 3. Push fresh overhead to all SSE clients immediately
    if (sseClientCount() === 0) return;
    try {
      const entry = RCACHE._store.get('overhead');
      if (entry) broadcastSSERaw(`event: overhead\ndata: ${entry.raw}\n\n`);
    } catch (_) {}
  }, 1_000);

  // ─── SSE: full status push (every 5 s) ────────────────────────────────────
  setInterval(() => {
    if (sseClientCount() === 0) return;
    try {
      const entry = RCACHE._store.get('status');
      if (entry) {
        const msg = `event: status\ndata: ${entry.raw}\n\n`;
        broadcastSSERaw(msg);
      } else {
        broadcastSSE('status', buildStatusSnapshot());
      }
    } catch (_) {}
  }, SSE_STATUS_INTERVAL_MS);

  // ─── TLE refresh (every 6 h) ──────────────────────────────────────────────
  setInterval(() => {
    refreshTLEs().catch(e => console.warn('[startup] TLE refresh error:', e.message));
  }, IMAGING_TLE_INTERVAL_MS);

  // ─── Space weather (every 10 min) ─────────────────────────────────────────
  setInterval(() => {
    refreshWeather().catch(e => console.warn('[startup] Weather error:', e.message));
  }, WEATHER_INTERVAL_MS);

  // ─── Launches (every 15 min) ──────────────────────────────────────────────
  setInterval(() => {
    refreshLaunches().catch(e => console.warn('[startup] Launches error:', e.message));
  }, LAUNCHES_INTERVAL_MS);

  // ─── Conjunctions (every 8 h) ─────────────────────────────────────────────
  setInterval(() => {
    refreshConjunctions().catch(e => console.warn('[startup] Conjunctions error:', e.message));
  }, CONJUNCTION_INTERVAL_MS);

  // ─── Snapshots (every 5 min) + auto-prune ────────────────────────────────
  setInterval(() => {
    // Write snapshot asynchronously — never block the event loop
    try {
      const id   = Date.now();
      const snap = { id, ...buildStatusSnapshot() };
      fs.promises
        .writeFile(path.join(DATA_PATHS.snapshots, `status-${id}.json`), JSON.stringify(snap))
        .catch(() => {});
    } catch (_) {}

    // Prune oldest snapshots (keep MAX_SNAPSHOTS most recent)
    try {
      const dir   = DATA_PATHS.snapshots;
      const files = fs.readdirSync(dir)
        .filter(f => f.startsWith('status-') && f.endsWith('.json'))
        .sort();                                  // lexicographic = chronological
      if (files.length > MAX_SNAPSHOTS) {
        const stale = files.slice(0, files.length - MAX_SNAPSHOTS);
        for (const f of stale) fs.unlink(path.join(dir, f), () => {});
      }
    } catch (_) {}
  }, SNAPSHOT_INTERVAL_MS);

  // ─── Overhead summary ops-event (every 5 min) ────────────────────────────
  setInterval(() => {
    try {
      const n = STATE.overhead?.sats?.length || 0;
      if (n > 0) pushOpsEvent('overhead_update', `${n} satellites en vue`, { count: n });
    } catch (_) {}
  }, 300_000);

  // Pre-warm cache immediately on startup so the first /api/status request is fast
  setImmediate(() => {
    try {
      RCACHE.set('overhead', STATE.overhead);
      RCACHE.set('status',   buildStatusSnapshot());
    } catch (_) {}
  });

  console.log('[startup] Periodic loops started');
  console.log('[startup]   overhead + SSE overhead → every 1s (SGP4 + push merged)');
  console.log(`[startup]   SSE status  → every ${SSE_STATUS_INTERVAL_MS / 1000}s`);
  console.log(`[startup]   TLEs        → every ${IMAGING_TLE_INTERVAL_MS / 3_600_000}h`);
  console.log(`[startup]   weather     → every ${WEATHER_INTERVAL_MS / 60_000}min`);
  console.log(`[startup]   launches    → every ${LAUNCHES_INTERVAL_MS / 60_000}min`);
  console.log(`[startup]   conjunctions→ every ${CONJUNCTION_INTERVAL_MS / 3_600_000}h`);
  console.log(`[startup]   snapshots   → every ${SNAPSHOT_INTERVAL_MS / 60_000}min (keep ${MAX_SNAPSHOTS})`);
};

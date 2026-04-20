'use strict';
/**
 * backend/scheduler.js
 * Centralized periodic task runner.
 * All setInterval calls live here instead of being scattered across modules.
 */
const RCACHE = require('../lib/response-cache');

module.exports = function initScheduler(ctx) {
  const { config, state, broadcastSSERaw, broadcastSSE, sseClientCount, buildStatusSnapshot } = ctx;
  const timings = config.timings || {};

  const SGP4_INTERVAL_MS        = timings.sgp4IntervalMs          || 1_000;
  const SSE_STATUS_INTERVAL_MS  = timings.sseStatusIntervalMs     || 5_000;
  const TLE_INTERVAL_MS         = timings.imagingTleRefreshMs     || 21_600_000;
  const WEATHER_INTERVAL_MS     = timings.spaceWeatherRefreshMs   || 600_000;
  const LAUNCHES_INTERVAL_MS    = timings.launchesRefreshMs       || 900_000;
  const CONJUNCTION_INTERVAL_MS = timings.conjunctionRefreshMs    || 28_800_000;
  const SNAPSHOT_INTERVAL_MS    = timings.snapshotIntervalMs      || 300_000;
  const MAX_SNAPSHOTS           = 48;

  const path = require('path');
  const fs   = require('fs');

  // ── SGP4 + SSE overhead — unified 1s loop ────────────────────────────────
  setInterval(() => {
    try { ctx.services.overflight?.updateOverhead(); } catch (_) {}
    try {
      RCACHE.set('overhead', state.overhead);
      RCACHE.set('status',   buildStatusSnapshot());
    } catch (_) {}
    if (sseClientCount() === 0) return;
    try {
      const entry = RCACHE._store.get('overhead');
      if (entry) broadcastSSERaw(`event: overhead\ndata: ${entry.raw}\n\n`);
    } catch (_) {}
  }, SGP4_INTERVAL_MS);

  // ── SSE: full status every 5s ─────────────────────────────────────────────
  setInterval(() => {
    if (sseClientCount() === 0) return;
    try {
      const entry = RCACHE._store.get('status');
      if (entry) broadcastSSERaw(`event: status\ndata: ${entry.raw}\n\n`);
      else broadcastSSE('status', buildStatusSnapshot());
    } catch (_) {}
  }, SSE_STATUS_INTERVAL_MS);

  // ── TLE refresh every 6h — triggers maneuver + constellation post-refresh ──
  setInterval(() => {
    ctx.services.tles?.refresh()
      .then(() => {
        setImmediate(() => {
          try { ctx.services.maneuver?.run(); }
          catch (e) { console.warn('[scheduler] Maneuver detection:', e.message); }
          try { ctx.services.constellation?.scan(); }
          catch (e) { console.warn('[scheduler] Constellation scan:', e.message); }
        });
      })
      .catch(e => console.warn('[scheduler] TLE refresh:', e.message));
  }, TLE_INTERVAL_MS);

  // ── Fragmentation scan — hourly, incremental ──────────────────────────────
  setInterval(() => {
    try { ctx.services.fragmentation?.scan(); }
    catch (e) { console.warn('[scheduler] Fragmentation scan:', e.message); }
  }, 3_600_000);

  // ── Weather every 10min ───────────────────────────────────────────────────
  setInterval(() => {
    ctx.services.weather?.refresh().catch(e => console.warn('[scheduler] Weather:', e.message));
  }, WEATHER_INTERVAL_MS);

  // ── Launches every 15min ──────────────────────────────────────────────────
  setInterval(() => {
    ctx.services.launches?.refresh().catch(e => console.warn('[scheduler] Launches:', e.message));
  }, LAUNCHES_INTERVAL_MS);

  // ── Conjunctions every 8h ─────────────────────────────────────────────────
  setInterval(() => {
    ctx.services.conjunctions?.refresh().catch(e => console.warn('[scheduler] Conjunctions:', e.message));
  }, CONJUNCTION_INTERVAL_MS);

  // ── Snapshots every 5min ─────────────────────────────────────────────────
  setInterval(() => {
    try {
      const id = Date.now();
      const snap = { id, ...buildStatusSnapshot() };
      fs.promises.writeFile(path.join(ctx.DATA_PATHS.snapshots, `status-${id}.json`), JSON.stringify(snap)).catch(() => {});
    } catch (_) {}
    try {
      const dir   = ctx.DATA_PATHS.snapshots;
      const files = fs.readdirSync(dir).filter(f => f.startsWith('status-') && f.endsWith('.json')).sort();
      if (files.length > MAX_SNAPSHOTS) {
        for (const f of files.slice(0, files.length - MAX_SNAPSHOTS)) fs.unlink(path.join(dir, f), () => {});
      }
    } catch (_) {}
  }, SNAPSHOT_INTERVAL_MS);

  // ── Overhead ops-event every 5min ────────────────────────────────────────
  setInterval(() => {
    try {
      const n = state.overhead?.sats?.length || 0;
      if (n > 0) ctx.pushOpsEvent('overhead_update', `${n} satellites en vue`, { count: n });
    } catch (_) {}
  }, 300_000);

  // ── Daily SITREP at 06:00 UTC (recursive setTimeout — no drift) ──────────
  {
    const SITREP_HOUR_UTC = 6;
    function scheduleNextSitrep() {
      const now  = new Date();
      const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), SITREP_HOUR_UTC, 0, 0, 0));
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
      setTimeout(() => {
        try { ctx.services.sitrep?.generate(); } catch (e) { console.warn('[scheduler] SITREP:', e.message); }
        scheduleNextSitrep();   // re-arm for tomorrow
      }, next.getTime() - now.getTime());
    }
    scheduleNextSitrep();
  }

  // ── Daily DB maintenance at 05:00 UTC (prune + vacuum) ───────────────────
  {
    const DB_MAINT_HOUR_UTC = 5;
    function scheduleNextDbMaintenance() {
      const now  = new Date();
      const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), DB_MAINT_HOUR_UTC, 0, 0, 0));
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
      setTimeout(() => {
        try {
          ctx.db?.pruneHistory(90);
          ctx.db?.pruneManeuvers(30);
          ctx.db?.vacuum();
        } catch (e) { console.warn('[scheduler] DB maintenance:', e.message); }
        scheduleNextDbMaintenance();
      }, next.getTime() - now.getTime());
    }
    scheduleNextDbMaintenance();
  }

  // Pre-warm cache immediately
  setImmediate(() => {
    try {
      RCACHE.set('overhead', state.overhead);
      RCACHE.set('status',   buildStatusSnapshot());
    } catch (_) {}
  });

  // SACM startup run at T+30s (TLEs and satrecs are loaded by then)
  setTimeout(() => {
    try { ctx.services.maneuver?.run(); }
    catch (e) { console.warn('[scheduler] SACM startup run:', e.message); }
  }, 30_000);

  console.log('[scheduler] All periodic tasks started');
  console.log(`[scheduler]   SGP4 + SSE overhead  → every ${SGP4_INTERVAL_MS/1000}s`);
  console.log(`[scheduler]   SSE status            → every ${SSE_STATUS_INTERVAL_MS/1000}s`);
  console.log(`[scheduler]   TLEs                  → every ${TLE_INTERVAL_MS/3_600_000}h (+ maneuver + constellation post-refresh)`);
  console.log(`[scheduler]   Weather               → every ${WEATHER_INTERVAL_MS/60_000}min`);
  console.log(`[scheduler]   Launches              → every ${LAUNCHES_INTERVAL_MS/60_000}min`);
  console.log(`[scheduler]   Conjunctions          → every ${CONJUNCTION_INTERVAL_MS/3_600_000}h`);
  console.log(`[scheduler]   Snapshots             → every ${SNAPSHOT_INTERVAL_MS/60_000}min`);
  console.log(`[scheduler]   Fragmentation scan    → every 1h (incremental)`);
  console.log(`[scheduler]   SITREP                → daily at 06:00 UTC (recursive setTimeout)`);
  console.log(`[scheduler]   DB maintenance         → daily at 05:00 UTC (pruneHistory/Maneuvers + VACUUM)`);
};

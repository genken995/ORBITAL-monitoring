'use strict';
/**
 * backend/services/maneuver.service.js
 *
 * Maneuver detection via the Semi-major Axis Change Method (SACM).
 * Reference: Kelecy et al. (2007), "Satellite Maneuver Detection Using Two-Line
 * Element (TLE) Data".
 *
 * Algorithm:
 *   For each manoeuvrable satellite with ≥ MIN_POINTS rolling TLE history entries:
 *     1. Compute Δa (SMA change in km) between consecutive TLE epochs
 *     2. Subtract expected J2 nodal regression from ΔRAAN (avoids false positives)
 *        For SSO satellites, ΔRAAN is forced to 0 (natural precession is intentional)
 *     3. Build a sliding baseline window of WINDOW_SIZE Δa values
 *     4. Compute z-score: |Δa_latest − μ| / max(σ, SIGMA_FLOOR)
 *     5. If z ≥ SIGMA_THRESH AND |Δa| ≥ noiseFloor(regime) → maneuver
 *     6. Classify: in-plane if |Δa| dominates; out-of-plane if |Δi| or |corrected ΔRAAN| dominate
 *     7. Estimate ΔV via vis-viva Hohmann formula
 *     8. Apply behavioural profile: routine sats (Starlink…) are logged only;
 *        surveillance targets (COSMOS, LUCH…) alert even on LOW severity.
 *
 * Only manoeuvrable satellites (isManoeuvrable()) are seeded and analysed.
 * Detection uses getRollingHistory() (90-day window) to avoid loading compiled
 * TLE_COMPILED caches for thousands of satellites simultaneously (OOM guard).
 *
 * run() is triggered:
 *   - After every refreshAll() in tles.service (only updated NORADs)
 *   - Via POST /api/maneuvers/run (manual, satellites with rolling history)
 *   - Startup seed 20 s after init (1 initial point per manoeuvrable satellite)
 *
 * Maneuvers are persisted in data/state/maneuvers.json (rolling 30-day window).
 */
const path = require('path');
const fs   = require('fs');
const { isManoeuvrable } = require('../../lib/orbital-utils');

const MU           = 398600.4418;  // km³/s²
const J2           = 1.08263e-3;   // Earth oblateness coefficient
const R_E          = 6378.137;     // km
const MIN_POINTS   = 3;
const WINDOW_SIZE  = 3;
const SIGMA_THRESH = 3.0;
const SIGMA_FLOOR  = 0.05;         // km — prevents division by zero
const MAX_GAP_H    = 30 * 24;      // 720 h — max TLE gap (covers GEO/MEO)
const MIN_GAP_H    = 0.5;          // 30 min — skip near-duplicate TLEs
const MAX_RETAIN_DAYS = 30;
const SEED_BATCH   = 200;          // satellites per batch during seed (yield between batches)
const RUN_BATCH    = 100;          // satellites per batch during SACM run (yield + memory check)
const HEAP_LIMIT   = 512 * 1024 * 1024;   // 512 MB — abort run if exceeded

// ── J2 nodal regression ───────────────────────────────────────────────────────
function _expectedRaanDriftDeg(inc_deg, sma_km, dtMs) {
  const n    = Math.sqrt(MU / (sma_km ** 3));
  const dOdt = -1.5 * n * J2 * (R_E / sma_km) ** 2 * Math.cos(inc_deg * Math.PI / 180);
  return dOdt * (dtMs / 1000) * (180 / Math.PI);
}

// ── Adaptive noise floor by orbital regime ────────────────────────────────────
function _getNoiseFloor(meanMotionRadMin) {
  const periodMin = meanMotionRadMin > 0 ? (2 * Math.PI / meanMotionRadMin) : 100;
  if (periodMin < 130) return 0.3;   // LEO — atmospheric drag ~0.1–0.3 km/day
  if (periodMin < 720) return 0.1;   // MEO — very stable
  return 0.05;                       // GEO — station-keeping 0.05–0.2 km
}

// ── ΔV via vis-viva Hohmann ───────────────────────────────────────────────────
function _estimateDeltaV(sma1_km, sma2_km) {
  if (sma1_km <= 0 || sma2_km <= 0 || sma1_km === sma2_km) return 0;
  const at  = (sma1_km + sma2_km) / 2;
  const v1  = Math.sqrt(MU / sma1_km);
  const vt1 = Math.sqrt(MU * (2 / sma1_km - 1 / at));
  const vt2 = Math.sqrt(MU * (2 / sma2_km - 1 / at));
  const v2  = Math.sqrt(MU / sma2_km);
  return (Math.abs(vt1 - v1) + Math.abs(v2 - vt2)) * 1000;  // m/s
}

// ── SSO detection ─────────────────────────────────────────────────────────────
// Sun-synchronous orbit: inclination ~97–98° compensates J2 so RAAN stays
// sun-aligned. After J2 correction, the residual ΔRAAN is the exact opposite of
// the natural drift → triggers false "out-of-plane (RAAN)" on every TLE update.
function _isSSO(inc_deg, sma_km) {
  const alt = sma_km - R_E;
  return inc_deg > 96 && inc_deg < 100 && alt > 300 && alt < 1000;
}

class ManeuverService {
  constructor(ctx) {
    this.ctx              = ctx;
    this.FILE             = path.join(ctx.DATA_PATHS.state, 'maneuvers.json');
    this.maneuvers        = [];
    this._running         = false;
    this._aborted         = false;
    this._progress        = { processed: 0, total: 0, found: 0 };
    this._profilePatterns = null;   // lazy-built from CONFIG on first use
  }

  init() {
    this._load();
    setTimeout(() => this._seedHistoryFromCatalog(), 20_000);
    console.log(`[maneuver] SACM service ready (${this.maneuvers.length} records)`);
    console.log('[maneuver] SACM is manual-only — use POST /api/maneuvers/run or SDA "▶ Analyser"');
  }

  // ── Cancel a running SACM analysis ────────────────────────────────────────────
  cancel() {
    if (this._running) {
      this._aborted = true;
      console.log('[maneuver] SACM abort requested');
    }
  }

  // ── Status of the SACM run ────────────────────────────────────────────────────
  getStatus() {
    return {
      running:  this._running,
      aborted:  this._aborted,
      progress: { ...this._progress },
    };
  }

  // ── Main detection run (async) ────────────────────────────────────────────────
  // Processes candidates in batches of RUN_BATCH, yielding to the event loop
  // between each batch so HTTP/SSE requests are never blocked.
  // Memory is checked before each batch — run aborts if heap > HEAP_LIMIT.
  // SACM is NEVER triggered automatically by tles.service.
  // Triggered only by: POST /api/maneuvers/run  OR  "▶ Analyser" button in SDA.
  async run({ only } = {}) {
    if (this._running) return { total: 0, found: 0, aborted: true, reason: 'already_running' };
    this._running = true;
    this._aborted = false;

    try {
      const histSvc = this.ctx.services.tleHistory;
      if (!histSvc) return { total: 0, found: 0, aborted: false };

      const all = this.ctx.state.imagingTLEs || [];

      // Build candidate list (same logic as before, but async-safe)
      const candidates = only instanceof Set && only.size > 0
        ? all.filter(s => only.has(s.satnum) && isManoeuvrable(s))
        : all.filter(s => isManoeuvrable(s) && histSvc.hasRollingData(s.satnum));

      this._progress = { processed: 0, total: candidates.length, found: 0 };
      console.log(`[maneuver] SACM run started: ${candidates.length} candidates`);

      // Collect all results — _record() is called after the loop for all at once
      // so we don't interleave writes/broadcasts with analysis
      const pendingRecords = [];

      // Process in batches of RUN_BATCH
      const batches = [];
      for (let i = 0; i < candidates.length; i += RUN_BATCH)
        batches.push(candidates.slice(i, i + RUN_BATCH));

      for (let bi = 0; bi < batches.length; bi++) {
        if (this._aborted) break;

        // Memory guard — abort if Node heap is too large
        if (process.memoryUsage().heapUsed > HEAP_LIMIT) {
          console.warn('[maneuver] SACM aborted: heap limit reached');
          this._aborted = true;
          break;
        }

        for (const sat of batches[bi]) {
          try {
            const result = this._analyzeSat(sat, histSvc);
            if (result) pendingRecords.push({ sat, result });
          } catch (_) {}
          this._progress.processed++;
        }

        // Yield to event loop between batches
        await new Promise(r => setImmediate(r));

        // Broadcast SSE progress
        this._progress.found = pendingRecords.length;
        try {
          this.ctx.broadcastSSE('sacm_progress', { ...this._progress });
        } catch (_) {}
      }

      // Record all detected maneuvers + single save at the end
      for (const { sat, result } of pendingRecords) {
        this._record(sat, result);
      }

      // Prune old records
      const cutoff = Date.now() - MAX_RETAIN_DAYS * 86_400_000;
      this.maneuvers = this.maneuvers.filter(m => new Date(m.ts).getTime() > cutoff);

      const found = pendingRecords.length;
      if (found > 0 || this.maneuvers.length > 0) {
        this._save();   // single write at the end
      }

      console.log(`[maneuver] SACM done: ${found} new maneuver(s) from ${candidates.length} candidates`
        + (this._aborted ? ' [ABORTED]' : ''));

      // Final SSE broadcast with complete flag
      try {
        this.ctx.broadcastSSE('sacm_progress', {
          ...this._progress,
          done:    true,
          aborted: this._aborted,
        });
      } catch (_) {}

      return { total: candidates.length, found, aborted: this._aborted };

    } finally {
      this._running = false;
    }
  }

  // ── SACM algorithm for a single satellite ─────────────────────────────────────
  _analyzeSat(sat, histSvc) {
    // getRollingHistory() — never getHistory() — avoids compiled TLE_COMPILED
    // cache builds which would consume ~300 KB/satellite × 7 500 sats = OOM.
    const history = histSvc.getRollingHistory(sat.satnum);
    if (!history || history.length < MIN_POINTS) return null;

    const sorted = [...history].sort((a, b) => a.epochMs - b.epochMs);

    // Determine if this is an SSO satellite (suppress RAAN check)
    const lastEntry = sorted[sorted.length - 1];
    const ssoSat = _isSSO(lastEntry.inc || 0, lastEntry.sma || 0);

    const deltas = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const dtMs = curr.epochMs - prev.epochMs;
      const dtH  = dtMs / 3_600_000;
      if (dtH < MIN_GAP_H || dtH > MAX_GAP_H) continue;

      const deltaA   = curr.sma  - prev.sma;
      const deltaI   = curr.inc  - prev.inc;
      const rawDRaan = curr.raan - prev.raan;

      // Subtract expected J2 nodal regression.
      // For SSO satellites, force to 0: their RAAN drift is intentionally
      // compensated by inclination — the J2 correction overshoots and produces
      // a false residual that triggers "out-of-plane (RAAN)" on every TLE.
      const deltaRaan = ssoSat ? 0 : (rawDRaan - _expectedRaanDriftDeg(prev.inc, prev.sma, dtMs));

      deltas.push({ epochMs: curr.epochMs, deltaA, deltaI, deltaRaan, dtH, meanMotion: curr.meanMotion, sma: curr.sma });
    }

    if (deltas.length < MIN_POINTS) return null;

    const baseline      = deltas.slice(-(WINDOW_SIZE + 1), -1);
    const bVals         = baseline.map(d => d.deltaA);
    const mu            = bVals.reduce((s, v) => s + v, 0) / bVals.length;
    const sigma         = Math.sqrt(bVals.reduce((s, v) => s + (v - mu) ** 2, 0) / bVals.length);
    const effectiveSigma = Math.max(sigma, SIGMA_FLOOR);

    const latest  = deltas[deltas.length - 1];
    const zScore  = Math.abs(latest.deltaA - mu) / effectiveSigma;
    const noiseFloor = _getNoiseFloor(latest.meanMotion);

    if (zScore < SIGMA_THRESH || Math.abs(latest.deltaA) < noiseFloor) return null;

    const absI    = Math.abs(latest.deltaI);
    const absRaan = Math.abs(latest.deltaRaan);
    let type;
    if (absI > 0.1 || absRaan > 0.5) {
      type = absI >= absRaan ? 'out-of-plane (inclination)' : 'out-of-plane (RAAN)';
    } else {
      type = latest.deltaA > 0 ? 'in-plane (altitude raise)' : 'in-plane (altitude lower)';
    }

    const dvEst = _estimateDeltaV(latest.sma - latest.deltaA, latest.sma);

    // ── Kinematic classification (overlaid on z-score detection) ─────────────
    // Uses current sat eccentricity to compute perigee altitude, then applies
    // regime-dependent ΔV thresholds to distinguish IMPULSIVE_TRANSFER from
    // STATION_KEEPING.
    const ecc   = sat.satrec?.ecco || 0;
    const altP  = latest.sma * (1 - ecc) - R_E;  // perigee altitude (km)
    let maneuverClass;
    if (dvEst > 0) {
      let threshold_ms;  // m/s
      if      (altP < 300) threshold_ms = 38.6e-3;  // 38.6 mm/s
      else if (altP < 400) threshold_ms =  7.6e-3;  //  7.6 mm/s
      else                 threshold_ms =  2.0e-3;  //  2.0 mm/s
      maneuverClass = dvEst >= threshold_ms ? 'IMPULSIVE_TRANSFER' : 'STATION_KEEPING';
    } else {
      maneuverClass = 'STATION_KEEPING';
    }

    return {
      epochMs:       latest.epochMs,
      type,
      deltaA_km:     +latest.deltaA.toFixed(2),
      deltaI_deg:    +latest.deltaI.toFixed(4),
      deltaRaan_deg: +latest.deltaRaan.toFixed(4),
      zScore:        +zScore.toFixed(1),
      dvEst_ms:      +dvEst.toFixed(1),
      severity:      zScore > 6 ? 'HIGH' : zScore > 4 ? 'MEDIUM' : 'LOW',
      maneuverClass,
    };
  }

  // ── Record a detected maneuver ────────────────────────────────────────────────
  _record(sat, result) {
    const DUP_WINDOW = 6 * 3_600_000;
    const dup = this.maneuvers.find(m =>
      m.norad === sat.satnum &&
      Math.abs(new Date(m.ts).getTime() - result.epochMs) < DUP_WINDOW
    );
    if (dup) return;

    const man = {
      norad:         sat.satnum,
      name:          sat.name,
      ts:            new Date(result.epochMs).toISOString(),
      type:          result.type,
      deltaA_km:     result.deltaA_km,
      deltaI_deg:    result.deltaI_deg,
      deltaRaan_deg: result.deltaRaan_deg,
      zScore:        result.zScore,
      dvEst_ms:      result.dvEst_ms,
      severity:      result.severity,
      maneuverClass: result.maneuverClass,
      detectedAt:    new Date().toISOString(),
    };
    this.maneuvers.unshift(man);

    // Persist to SQLite immediately (INSERT OR IGNORE on dedup by ts proximity handled above)
    const db = this.ctx.db;
    if (db) {
      try { db.insertManeuver(man); } catch (_) {}
    }

    // ── Behavioural profile check ────────────────────────────────────────────
    const profile = this._getProfile(sat.name);

    if (profile === 'routine') {
      // Routine station-keeping (Starlink, OneWeb, Iridium…) — record in store
      // and log, but do NOT broadcast SSE or push to OPS journal.
      // Prevents hundreds of Starlink maneuvers drowning out COSMOS/LUCH events.
      console.log(`[maneuver] Routine: ${sat.name} Δa=${result.deltaA_km}km [${result.severity}]`);
      return;  // save() called once at end of run()
    }

    // Normal + surveillance: OPS journal + SSE
    const tag = result.severity === 'HIGH' ? '⚠ MANŒUVRE' : '↕ manœuvre';
    this.ctx.pushOpsEvent('maneuver',
      `${tag} ${sat.name} (${sat.satnum}) — ${result.type}, Δa=${result.deltaA_km} km, ΔV≈${result.dvEst_ms} m/s [${result.severity}]`,
      { norad: sat.satnum, severity: result.severity, type: result.type }
    );
    try { this.ctx.broadcastSSE('maneuver', man); } catch (_) {}

    // Watchlist escalation: broadcast maneuver_alert for CRITICAL/HIGH watchlist sats.
    // Surveillance targets (COSMOS, LUCH…) escalate even for LOW severity.
    try {
      const wlSvc = this.ctx.services.watchlist;
      if (wlSvc) {
        const wls      = wlSvc.getWatchlistsForNorad(sat.satnum);
        const critical = wls.filter(w => w.priority === 'CRITICAL' || w.priority === 'HIGH');
        // surveillance profile: skip the LOW filter (alert always)
        const isSurveillance = (profile === 'surveillance');
        if (critical.length > 0 && (result.severity !== 'LOW' || isSurveillance)) {
          const names = critical.map(w => w.name).join(', ');
          this.ctx.pushOpsEvent('maneuver_alert',
            `ALERTE — ${sat.name} (watchlist: ${names}): manœuvre ${result.type}`,
            { norad: sat.satnum, watchlists: critical.map(w => w.name), severity: result.severity }
          );
          try { this.ctx.broadcastSSE('maneuver_alert', { ...man, watchlists: critical.map(w => w.name) }); } catch (_) {}
        }
      }
    } catch (_) {}

    // save() is called once at end of run() — not here
  }

  // ── Behavioural profile lookup ────────────────────────────────────────────────
  // Returns 'routine' | 'surveillance' | 'normal'
  _getProfile(name) {
    if (!this._profilePatterns) {
      const cfg = global.CONFIG?.maneuvers || {};
      this._profilePatterns = {
        routine:      (cfg.routinePatterns      || []).map(p => new RegExp(p, 'i')),
        surveillance: (cfg.surveillancePatterns || []).map(p => new RegExp(p, 'i')),
      };
    }
    const n = name || '';
    if (this._profilePatterns.surveillance.some(rx => rx.test(n))) return 'surveillance';
    if (this._profilePatterns.routine.some(rx => rx.test(n)))      return 'routine';
    return 'normal';
  }

  // ── One-time seed ─────────────────────────────────────────────────────────────
  // Pushes 1 rolling history point for every manoeuvrable satellite with no data.
  // After 2–3 TLE refreshes, these satellites will have ≥3 points for SACM.
  //
  // Uses batches of SEED_BATCH with setImmediate yield between them so HTTP/SSE
  // requests are not blocked during the seed (~20–30 s for 7 500 satellites).
  //
  // Does NOT call getHistory() — only hasRollingData() + push() — to avoid
  // triggering compiled TLE_COMPILED cache builds (OOM with 30 000 sats).
  async _seedHistoryFromCatalog() {
    const histSvc = this.ctx.services.tleHistory;
    const sats    = (this.ctx.state.imagingTLEs || []).filter(isManoeuvrable);
    if (!histSvc || sats.length === 0) return;

    let seeded = 0;
    for (let i = 0; i < sats.length; i += SEED_BATCH) {
      const batch = sats.slice(i, i + SEED_BATCH);
      for (const sat of batch) {
        if (!sat.epochMs || !sat.line1 || !sat.line2 || !sat.satrec) continue;
        if (histSvc.hasRollingData(sat.satnum)) continue;
        histSvc.push(sat.satnum, sat);
        seeded++;
      }
      // Yield between batches so the event loop can serve HTTP/SSE requests
      await new Promise(r => setImmediate(r));
    }

    if (seeded > 0)
      console.log(`[maneuver] Seeded ${seeded}/${sats.length} manoeuvrable satellites (1 initial point each)`);
  }

  // ── Public getters ────────────────────────────────────────────────────────────
  getRecent(limit = 50)  { return this.maneuvers.slice(0, limit); }
  getForNorad(norad)     { return this.maneuvers.filter(m => m.norad === String(norad)); }
  getStats() {
    const now     = Date.now();
    const last24h = this.maneuvers.filter(m => now - new Date(m.ts).getTime() < 86_400_000);
    const last7d  = this.maneuvers.filter(m => now - new Date(m.ts).getTime() < 7 * 86_400_000);
    const bySeverity = { HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const m of this.maneuvers) bySeverity[m.severity] = (bySeverity[m.severity] || 0) + 1;
    return { total: this.maneuvers.length, last24h: last24h.length, last7d: last7d.length, bySeverity };
  }

  // ── Persistence (SQLite primary, JSON fallback) ───────────────────────────────
  _load() {
    const db = this.ctx.db;
    if (db) {
      try {
        this.maneuvers = db.getManeuvers(1000);
        return;
      } catch (e) {
        console.warn('[maneuver] SQLite load failed, falling back to JSON:', e.message);
      }
    }
    // Fallback: JSON file
    try {
      if (fs.existsSync(this.FILE)) {
        const raw = JSON.parse(fs.readFileSync(this.FILE, 'utf8'));
        this.maneuvers = Array.isArray(raw.maneuvers) ? raw.maneuvers : [];
      }
    } catch (_) { this.maneuvers = []; }
  }

  _save() {
    // No-op: records are written directly to SQLite in _record().
    // JSON file kept in sync for backup.
    try {
      fs.writeFileSync(this.FILE, JSON.stringify({ maneuvers: this.maneuvers }, null, 2));
    } catch (_) {}
  }
}

module.exports = { ManeuverService };

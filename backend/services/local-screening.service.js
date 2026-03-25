'use strict';
/**
 * backend/services/local-screening.service.js
 *
 * Local conjunction screening — on-demand N² TCA search using SGP4.
 * Complements the external ConjunctionsService (SOCRATES/SpaceTrack CDM) by
 * screening a watchlist against the resident space object catalog.
 *
 * Algorithm:
 *   1. Pre-filter pairs by altitude band (±50 km) and inclination (|Δi| ≤ 5°)
 *      → typically reduces millions of pairs to a few hundred
 *   2. Multi-snapshot coarse check: compute ECI positions at t=0, 4h, 8h, 16h
 *      → discard pairs never within COARSE_KM at any snapshot
 *   3. For surviving pairs: propagate both at 120 s steps over hoursAhead
 *      → find global minimum distance interval
 *   4. Refine minimum with 5 s steps in ±2 min window around coarse minimum
 *   5. Compute Pc using simplified 2D Gaussian (Chan approximation)
 *
 * Performance targets:
 *   - 20-sat watchlist vs 5 000-sat catalog: < 2 s on main thread
 *   - 100-sat watchlist vs itself: < 500 ms
 *
 * Probability of Collision — Foster-Akella 2D (Alfriend et al. 1999):
 *   Pc = (R² / (2 σ_x' σ_y')) × exp(−0.5 × ((xm/σ_x')² + (ym/σ_y')²))
 *   Covariances estimated per orbital regime (LEO/MEO/GEO) instead of a
 *   single forfaitaire sigma, yielding realistic Pc values (10⁻⁵–10⁻³ range)
 *   rather than the astronomically-small values from the Chan approximation.
 *
 * API:
 *   POST /api/screening/run           → run screening { watchlist, hours, screenCatalog }
 *   GET  /api/screening/results       → latest results
 *   GET  /api/screening/stats         → summary counts
 */

const satellite = require('satellite.js');

const MU              = 398600.4418;  // km³/s²
const R_EARTH         = 6378.137;     // km
const ALT_BAND_KM     = 50;
const INC_TOL_DEG     = 5.0;
const COARSE_KM       = 200;          // discard pairs never within this distance
const SCREEN_KM       = 10.0;         // report conjunctions closer than this
const COARSE_STEP_SEC = 120;          // 2-min step for TCA search
const REFINE_STEP_SEC = 5;            // 5-s step for TCA refinement window ±2 min
const MAX_PAIRS       = 1000;         // safety cap on pairs processed per run
const MAX_PRIMARY     = 50;           // cap primary watchlist to avoid O(N²) explosion
const HARD_BODY_R     = 0.020;        // km — 20 m combined hard-body radius (Foster default)
const COARSE_SNAPSHOTS = [0, 4 * 3_600_000, 8 * 3_600_000, 16 * 3_600_000]; // ms offsets

const DEBRIS_RE = /\sDEB$|debris|r\/b|rocket\s*body/i;

class LocalScreeningService {
  constructor(ctx) {
    this.ctx      = ctx;
    this.results  = [];
    this.lastRun  = null;
    this._running = false;
  }

  init() {
    console.log('[screening] Local conjunction screening service ready');
  }

  // ── Main entry point ──────────────────────────────────────────────────────────
  // options:
  //   watchlist     {string}  — name of a watchlist (primary pool)
  //   hours         {number}  — look-ahead window (default 24)
  //   screenCatalog {bool}    — screen primary vs full catalog (default: primary vs itself)
  run({ watchlist: watchlistName, hours = 24, screenCatalog = false } = {}) {
    if (this._running) return { error: 'Screening already running', results: [] };
    this._running = true;
    try {
      return this._doRun({ watchlistName, hours, screenCatalog });
    } finally {
      this._running = false;
    }
  }

  _doRun({ watchlistName, hours, screenCatalog }) {
    const allSats = (this.ctx.state.imagingTLEs || []).filter(s => s.satrec);
    if (allSats.length < 2) return { results: [], pairsScreened: 0 };

    // Build primary pool (capped to avoid O(N²) explosion with large watchlists)
    let primary = [];
    if (watchlistName && this.ctx.services.watchlist) {
      primary = this.ctx.services.watchlist.resolve(watchlistName).filter(s => s.satrec);
    }
    if (primary.length === 0) {
      primary = (this.ctx.state.overhead?.sats || [])
        .map(s => allSats.find(t => t.satnum === s.satnum))
        .filter(Boolean);
    }
    if (primary.length === 0) return { results: [], pairsScreened: 0 };

    const truncated = primary.length > MAX_PRIMARY;
    if (truncated) {
      console.warn(`[screening] Watchlist "${watchlistName}" has ${primary.length} sats; capping to ${MAX_PRIMARY}`);
      primary = primary.slice(0, MAX_PRIMARY);
    }

    // Build secondary pool
    const secondary = screenCatalog ? allSats : primary;

    const now   = Date.now();
    const endMs = now + hours * 3_600_000;

    // ── Step 1: pre-filter by altitude + inclination ─────────────────────────
    const pairs = this._prefilter(primary, secondary);

    // ── Step 2: multi-snapshot coarse distance filter ─────────────────────────
    const survivingPairs = this._coarseFilter(pairs, now);

    // Enforce safety cap
    const screened = survivingPairs.slice(0, MAX_PAIRS);

    // ── Step 3-5: TCA search + Pc ─────────────────────────────────────────────
    const conjunctions = [];
    for (const [s1, s2] of screened) {
      try {
        const tca = this._findTCA(s1, s2, now, endMs);
        if (!tca || tca.missDistKm > SCREEN_KM) continue;
        const pc = this._computePc(s1, s2, tca.missDistKm);
        conjunctions.push({
          norad1:     s1.satnum,
          name1:      s1.name,
          norad2:     s2.satnum,
          name2:      s2.name,
          tca:        new Date(tca.tcaMs).toISOString(),
          tcaMs:      tca.tcaMs,
          missDistKm: +tca.missDistKm.toFixed(3),
          relVelKms:  +tca.relVelKms.toFixed(3),
          pc,
          riskLevel:  _riskLevel(tca.missDistKm, pc),
          label:      _riskLabel(_riskLevel(tca.missDistKm, pc)),
          source:     'local-screening',
        });
      } catch (_) {}
    }

    conjunctions.sort((a, b) => a.missDistKm - b.missDistKm);

    this.results = conjunctions;
    this.lastRun = new Date().toISOString();

    // OPS + SSE alerts
    if (conjunctions.length > 0) {
      this.ctx.pushOpsEvent('screening',
        `Screening local: ${conjunctions.length} conjonction(s) < ${SCREEN_KM} km` +
        (watchlistName ? ` [${watchlistName}]` : ''),
        { count: conjunctions.length, watchlist: watchlistName || null }
      );
      for (const c of conjunctions.filter(x => x.riskLevel >= 4).slice(0, 5)) {
        try { this.ctx.broadcastSSE('screening_alert', c); } catch (_) {}
      }
    }

    return {
      results:       conjunctions,
      pairsScreened: screened.length,
      pairsFiltered: pairs.length,
      runAt:         this.lastRun,
      watchlist:     watchlistName || null,
      hours,
      truncated:     truncated || false,
    };
  }

  // ── Pre-filter: altitude band + inclination ────────────────────────────────────
  _prefilter(primary, secondary) {
    const pairs    = [];
    const primNorads = new Set(primary.map(s => s.satnum));

    const el = (s) => {
      const n   = s.satrec.no / 60;
      const sma = Math.cbrt(MU / (n * n));
      return {
        alt:     sma - R_EARTH,
        inc:     s.satrec.inclo * 180 / Math.PI,
        altBand: Math.round((sma - R_EARTH) / ALT_BAND_KM),
      };
    };

    const primaryEls   = primary.map(s => ({ s, ...el(s) }));
    const secondaryEls = secondary.map(s => ({ s, ...el(s) }));

    for (const p1 of primaryEls) {
      for (const p2 of secondaryEls) {
        if (p1.s.satnum === p2.s.satnum) continue;
        // Avoid duplicate pairs when screening primary vs itself
        if (primNorads.has(p2.s.satnum) && p1.s.satnum >= p2.s.satnum) continue;
        if (Math.abs(p1.altBand - p2.altBand) > 1) continue;
        if (Math.abs(p1.inc - p2.inc) > INC_TOL_DEG) continue;
        pairs.push([p1.s, p2.s]);
      }
    }
    return pairs;
  }

  // ── Multi-snapshot coarse filter ───────────────────────────────────────────────
  // Discard pairs that are never within COARSE_KM at any of the snapshot times.
  _coarseFilter(pairs, nowMs) {
    if (pairs.length === 0) return [];

    // Pre-compute ECI positions for all unique sats at each snapshot
    const satNums  = new Set();
    for (const [s1, s2] of pairs) { satNums.add(s1.satnum); satNums.add(s2.satnum); }

    const satMap = new Map();
    for (const [s1, s2] of pairs) {
      if (!satMap.has(s1.satnum)) satMap.set(s1.satnum, s1);
      if (!satMap.has(s2.satnum)) satMap.set(s2.satnum, s2);
    }

    // positions[snapshotIdx][satnum] = {x,y,z}
    const positions = COARSE_SNAPSHOTS.map(offset => {
      const d   = new Date(nowMs + offset);
      const pos = new Map();
      for (const [num, sat] of satMap) {
        try {
          const pv = satellite.propagate(sat.satrec, d);
          if (pv?.position) pos.set(num, pv.position);
        } catch (_) {}
      }
      return pos;
    });

    return pairs.filter(([s1, s2]) => {
      for (const pos of positions) {
        const p1 = pos.get(s1.satnum);
        const p2 = pos.get(s2.satnum);
        if (!p1 || !p2) continue;
        const dx = p1.x - p2.x, dy = p1.y - p2.y, dz = p1.z - p2.z;
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) <= COARSE_KM) return true;
      }
      return false;
    });
  }

  // ── TCA search ────────────────────────────────────────────────────────────────
  _findTCA(s1, s2, startMs, endMs) {
    let minDist = Infinity, minMs = startMs, minVel = 0;

    // Coarse pass (120 s steps)
    for (let ms = startMs; ms <= endMs; ms += COARSE_STEP_SEC * 1000) {
      const d   = new Date(ms);
      const pv1 = satellite.propagate(s1.satrec, d);
      const pv2 = satellite.propagate(s2.satrec, d);
      if (!pv1?.position || !pv2?.position) continue;
      const dx = pv1.position.x - pv2.position.x;
      const dy = pv1.position.y - pv2.position.y;
      const dz = pv1.position.z - pv2.position.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < minDist) {
        minDist = dist;
        minMs   = ms;
        const dvx = (pv1.velocity?.x || 0) - (pv2.velocity?.x || 0);
        const dvy = (pv1.velocity?.y || 0) - (pv2.velocity?.y || 0);
        const dvz = (pv1.velocity?.z || 0) - (pv2.velocity?.z || 0);
        minVel = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz);
      }
    }

    if (minDist > SCREEN_KM * 3) return null;  // not close enough

    // Refine: 5 s steps in ±2 min window around coarse minimum
    const r0 = Math.max(startMs, minMs - 120_000);
    const r1 = Math.min(endMs,   minMs + 120_000);
    for (let ms = r0; ms <= r1; ms += REFINE_STEP_SEC * 1000) {
      const d   = new Date(ms);
      const pv1 = satellite.propagate(s1.satrec, d);
      const pv2 = satellite.propagate(s2.satrec, d);
      if (!pv1?.position || !pv2?.position) continue;
      const dx = pv1.position.x - pv2.position.x;
      const dy = pv1.position.y - pv2.position.y;
      const dz = pv1.position.z - pv2.position.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist < minDist) {
        minDist = dist;
        minMs   = ms;
        const dvx = (pv1.velocity?.x || 0) - (pv2.velocity?.x || 0);
        const dvy = (pv1.velocity?.y || 0) - (pv2.velocity?.y || 0);
        const dvz = (pv1.velocity?.z || 0) - (pv2.velocity?.z || 0);
        minVel = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz);
      }
    }

    return { missDistKm: minDist, tcaMs: minMs, relVelKms: minVel };
  }

  // ── Probability of collision — Foster-Akella 2D ───────────────────────────────
  // Reference: Alfriend, Akella, Frisbee, Foster, Lee, Wilkins (1999)
  //            "Probability of Collision Error Analysis", Space Debris 1(1):21-35
  //
  // Covariances estimated by orbital regime (CARA/NASA values for public TLEs):
  //   alt < 400 km  : σ_r=0.15, σ_i=1.0,  σ_c=0.08 km
  //   alt < 600 km  : σ_r=0.10, σ_i=0.7,  σ_c=0.05 km
  //   alt < 1000 km : σ_r=0.08, σ_i=0.5,  σ_c=0.04 km
  //   alt < 2000 km : σ_r=0.05, σ_i=0.3,  σ_c=0.03 km
  //   alt < 20000km : σ_r=0.03, σ_i=0.15, σ_c=0.02 km  (MEO)
  //   GEO           : σ_r=0.10, σ_i=0.5,  σ_c=0.05 km
  _computePc(s1, s2, missDistKm) {
    const altOf = (s) => {
      try {
        const n = s.satrec.no / 60; // rad/s
        return Math.cbrt(MU / (n * n)) - R_EARTH;
      } catch (_) { return 500; }
    };
    const covOf = (altKm) => {
      if (altKm < 400)   return { r: 0.15, i: 1.0,  c: 0.08 };
      if (altKm < 600)   return { r: 0.10, i: 0.7,  c: 0.05 };
      if (altKm < 1000)  return { r: 0.08, i: 0.5,  c: 0.04 };
      if (altKm < 2000)  return { r: 0.05, i: 0.3,  c: 0.03 };
      if (altKm < 20000) return { r: 0.03, i: 0.15, c: 0.02 };
      return { r: 0.10, i: 0.5, c: 0.05 }; // GEO
    };

    // Scale debris uncertainty up 3× (no attitude control → more orbital error)
    const scale = (s) => DEBRIS_RE.test(s.name || '') ? 3.0 : 1.0;

    const c1 = covOf(altOf(s1)), sc1 = scale(s1);
    const c2 = covOf(altOf(s2)), sc2 = scale(s2);

    // Combined covariance (RSS)
    const sr = Math.sqrt((c1.r * sc1) ** 2 + (c2.r * sc2) ** 2);
    const si = Math.sqrt((c1.i * sc1) ** 2 + (c2.i * sc2) ** 2);
    const sc = Math.sqrt((c1.c * sc1) ** 2 + (c2.c * sc2) ** 2);

    // B-plane projection: σ_x' = combined radial+cross, σ_y' = in-track
    const sigma_x = Math.sqrt(sr ** 2 + sc ** 2);
    const sigma_y = si;

    // Miss distance projected onto B-plane components (empirical split)
    const xm = missDistKm * 0.3;  // radial + cross-track component
    const ym = missDistKm * 0.95; // in-track component (dominant)

    const u2 = (xm / sigma_x) ** 2 + (ym / sigma_y) ** 2;
    if (u2 > 100) return '0.00e+0'; // exp(-50) ≈ 0, avoid underflow

    const Pc = (HARD_BODY_R * HARD_BODY_R) / (2 * sigma_x * sigma_y) * Math.exp(-0.5 * u2);
    return +Math.max(0, Math.min(1, Pc)).toExponential(2);
  }

  // ── Public getters ────────────────────────────────────────────────────────────
  getResults() { return this.results; }

  getStats() {
    return {
      total:    this.results.length,
      critical: this.results.filter(r => r.riskLevel >= 5).length,
      high:     this.results.filter(r => r.riskLevel === 4).length,
      elevated: this.results.filter(r => r.riskLevel === 3).length,
      lastRun:  this.lastRun,
    };
  }
}

// ── Risk helpers ───────────────────────────────────────────────────────────────
function _riskLevel(distKm, pc) {
  if (distKm < 0.1 || pc > 1e-3) return 5;
  if (distKm < 0.5 || pc > 1e-4) return 4;
  if (distKm < 1.0 || pc > 1e-5) return 3;
  if (distKm < 3.0 || pc > 1e-6) return 2;
  return 1;
}

function _riskLabel(level) {
  return ['Minimal', 'Low', 'Moderate', 'Elevated', 'High', 'Critical'][level] || 'Unknown';
}

module.exports = { LocalScreeningService };

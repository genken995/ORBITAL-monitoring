'use strict';
/**
 * backend/services/local-screening.service.js
 *
 * Headless, event-driven Conjunction Assessment (CA) and Force Protection pipeline.
 * Implements the "Sieve and Refine" methodology for LEO/MEO/GEO screening.
 *
 * Pipeline:
 *   Step 1 — Apogee/Perigee Sieve (geometric impossibility filter)
 *             Inclination tolerance adaptive: 5° LEO / 10° MEO / 15° GEO  [E3]
 *             GEO-GEO pairs filtered by |ΔLon| > 10°                       [E3]
 *   Step 2 — Multi-snapshot coarse filter; sorted by minCoarseDist         [E5]
 *   Step 3 — 60 s coarse SGP4 propagation; flags d ≤ 20 km intervals
 *   Step 4 — Bisection TCA (r·v = 0) + golden section fallback             [E4]
 *             Returns pos/vel at TCA for B-plane projection
 *   Step 5 — Vectorial B-plane projection of miss distance                 [E1+L3]
 *             Covariance rotation RIC → ECI → B-plane                      [E6]
 *             Chan fast-path (miss > 5σ) or Gauss-Legendre 32×16           [E2]
 *   Step 6 — Conjunction duration (entry/exit of threshold)                [L2]
 */

const satellite = require('satellite.js');

// ── Physical constants ─────────────────────────────────────────────────────────
const MU      = 398600.4418;  // km³/s²
const R_EARTH = 6378.137;     // km

// ── Algorithm constants ────────────────────────────────────────────────────────
const DH_MAX_KM          = 50;
const INC_TOL_LEO_DEG    = 5.0;
const INC_TOL_MEO_DEG    = 10.0;
const INC_TOL_GEO_DEG    = 15.0;       // E3: relaxed for GEO
const GEO_LON_TOL_DEG    = 10.0;       // E3: GEO-GEO longitude pre-filter
const SNAPSHOT_COARSE_KM = 200;
const COARSE_STEP_SEC    = 60;
const COARSE_FLAG_KM     = 20;
const BISECT_TOL_MS      = 100;
const BISECT_MAX_ITER    = 60;
const SCREEN_KM_LEO      = 10.0;
const SCREEN_KM_GEO      = 50.0;
const HBR_WL_M           = 10;
const HBR_STD_M          = 2;
const PC_POTENTIAL       = 1e-5;
const MAX_PAIRS          = 1000;
const MAX_PRIMARY        = 50;
const AUTO_HOURS         = 168;
const DURATION_STEP_MS   = 1000;
const DURATION_MAX_MS    = 3_600_000;

const SNAPSHOT_OFFSETS_MS = [
  0,
  24 * 3_600_000,
  48 * 3_600_000,
  72 * 3_600_000,
  96 * 3_600_000,
  120 * 3_600_000,
  144 * 3_600_000,
];

const DEBRIS_RE = /\sDEB$|debris|r\/b|rocket\s*body/i;


// ── Vector math helpers ────────────────────────────────────────────────────────
function _dot(a, b)    { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; }
function _cross(a, b)  { return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; }
function _vecNorm(v)   { return Math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]); }
function _scale(v, s)  { return [v[0]*s, v[1]*s, v[2]*s]; }
function _normalize(v) { const n = _vecNorm(v); return n > 1e-15 ? _scale(v, 1/n) : [0, 0, 0]; }


// ── B-plane projection vectorielle (E1 + L3) ──────────────────────────────────
/**
 * Projects relative position onto the B-plane defined by the relative velocity.
 * Returns (xm, ym) = real B-plane coordinates of miss distance,
 * and (eB1, eB2) = B-plane unit vectors in ECI (needed for covariance rotation).
 */
function _computeBPlaneProjection(pos1, vel1, pos2, vel2) {
  const dr  = [pos1[0]-pos2[0], pos1[1]-pos2[1], pos1[2]-pos2[2]];
  const dv  = [vel1[0]-vel2[0], vel1[1]-vel2[1], vel1[2]-vel2[2]];
  const dvN = _vecNorm(dv);
  if (dvN < 1e-10) return { xm: 0, ym: 0, eB1: [1, 0, 0], eB2: [0, 1, 0] };

  const eV       = _scale(dv, 1/dvN);
  const drDotEv  = _dot(dr, eV);
  const drB      = [dr[0]-drDotEv*eV[0], dr[1]-drDotEv*eV[1], dr[2]-drDotEv*eV[2]];

  const h    = _cross(pos1, vel1);
  const hN   = _vecNorm(h);
  if (hN < 1e-10) return { xm: _vecNorm(drB), ym: 0, eB1: eV, eB2: [0, 0, 1] };
  const hHat = _scale(h, 1/hN);

  const eB2Raw = _cross(eV, hHat);
  const eB2N   = _vecNorm(eB2Raw);
  if (eB2N < 1e-10) return { xm: _vecNorm(drB), ym: 0, eB1: eV, eB2: [0, 0, 1] };
  const eB2 = _scale(eB2Raw, 1/eB2N);
  const eB1 = _cross(eB2, eV);

  return { xm: _dot(drB, eB1), ym: _dot(drB, eB2), eB1, eB2 };
}


// ── Covariance rotation RIC → ECI → B-plane (E6) ─────────────────────────────
/**
 * Rotates diagonal RIC covariance into B-plane coordinates.
 * sigmaR/I/C: combined 1-sigma in radial/in-track/cross-track (km).
 * eB1, eB2: B-plane unit vectors from _computeBPlaneProjection.
 */
function _rotateCovToBPlane(sigmaR, sigmaI, sigmaC, pos, vel, eB1, eB2) {
  const rHat  = _normalize(pos);
  const cHat  = _normalize(_cross(pos, vel));
  const iHat  = _cross(cHat, rHat);

  const axes    = [rHat, iHat, cHat];
  const sigmas2 = [sigmaR**2, sigmaI**2, sigmaC**2];

  // Build 3×3 covariance in ECI: C = Σ_k σ_k² · (axis_k ⊗ axis_k)
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < 3; k++)
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        C[i][j] += axes[k][i] * sigmas2[k] * axes[k][j];

  let sx2 = 0, sy2 = 0;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      sx2 += eB1[i] * C[i][j] * eB1[j];
      sy2 += eB2[i] * C[i][j] * eB2[j];
    }

  return {
    sigmaX: Math.sqrt(Math.max(sx2, 1e-20)),
    sigmaY: Math.sqrt(Math.max(sy2, 1e-20)),
  };
}


// ── Gauss-Legendre 16-point nodes for [0,1] (pre-computed constant) ───────────
const GL16 = [
  { x: 0.0052, w: 0.0134 }, { x: 0.0277, w: 0.0310 }, { x: 0.0672, w: 0.0481 }, { x: 0.1223, w: 0.0637 },
  { x: 0.1910, w: 0.0772 }, { x: 0.2710, w: 0.0880 }, { x: 0.3591, w: 0.0954 }, { x: 0.4524, w: 0.0992 },
  { x: 0.5476, w: 0.0992 }, { x: 0.6409, w: 0.0954 }, { x: 0.7290, w: 0.0880 }, { x: 0.8090, w: 0.0772 },
  { x: 0.8777, w: 0.0637 }, { x: 0.9328, w: 0.0481 }, { x: 0.9723, w: 0.0310 }, { x: 0.9948, w: 0.0134 },
];


// ── Pc — Chan fast-path + Gauss-Legendre 2D quadrature fallback (E2) ──────────
/**
 * Computes collision probability from B-plane coordinates (xm, ym).
 * Uses Chan approximation when miss > 5σ; Gauss-Legendre 32×16 otherwise.
 */
function _computePcFull(xm, ym, sigmaX, sigmaY, hbrKm) {
  if (sigmaX < 1e-12 || sigmaY < 1e-12) return 0;
  const missKm = Math.sqrt(xm*xm + ym*ym);

  // Fast path: Chan for miss >> 5σ
  if (missKm > 5 * Math.max(sigmaX, sigmaY)) {
    const u2 = (xm/sigmaX)**2 + (ym/sigmaY)**2;
    if (u2 > 100) return 0;
    return (hbrKm**2) / (2 * sigmaX * sigmaY) * Math.exp(-0.5 * u2);
  }

  // Exact: Gauss-Legendre polar quadrature over HBR disk
  const N_THETA = 32;
  const dTheta  = 2 * Math.PI / N_THETA;
  const inv2pi  = 1 / (2 * Math.PI * sigmaX * sigmaY);
  let pc = 0;

  for (let it = 0; it < N_THETA; it++) {
    const theta = (it + 0.5) * dTheta;
    const ct = Math.cos(theta), st = Math.sin(theta);
    for (const node of GL16) {
      const rho  = node.x * hbrKm;
      const w    = node.w * hbrKm;
      const px   = xm + rho * ct;
      const py   = ym + rho * st;
      const expV = -0.5 * ((px/sigmaX)**2 + (py/sigmaY)**2);
      if (expV < -50) continue;
      pc += inv2pi * Math.exp(expV) * rho * w * dTheta;
    }
  }
  return Math.max(0, Math.min(pc, 1));
}


// ── Helpers ────────────────────────────────────────────────────────────────────

function _altRegime(altKm) {
  if (altKm < 2000)  return 'LEO';
  if (altKm < 35000) return 'MEO';
  return 'GEO';
}

function _isGEO(el)  { return el.alt >= 34500; }

/** Adaptive inclination tolerance: 5° LEO / 10° MEO / 15° GEO (E3). */
function _incTolerance(el1, el2) {
  if (_isGEO(el1) || _isGEO(el2)) return INC_TOL_GEO_DEG;
  if (el1.alt > 2000 || el2.alt > 2000) return INC_TOL_MEO_DEG;
  return INC_TOL_LEO_DEG;
}

/** Approximate GEO longitude (degrees, 0–360) from ECI + GMST. */
function _geoLonDeg(sat, nowMs) {
  try {
    const pv = satellite.propagate(sat.satrec, new Date(nowMs));
    if (!pv?.position) return null;
    const gmst   = satellite.gstime(new Date(nowMs));
    const lonRad = Math.atan2(pv.position.y, pv.position.x) - gmst;
    return ((lonRad * 180 / Math.PI) % 360 + 360) % 360;
  } catch (_) { return null; }
}

function _mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const s   = intervals.slice().sort((a, b) => a[0] - b[0]);
  const out = [s[0].slice()];
  for (let i = 1; i < s.length; i++) {
    const last = out[out.length - 1];
    if (s[i][0] <= last[1]) last[1] = Math.max(last[1], s[i][1]);
    else out.push(s[i].slice());
  }
  return out;
}

function _orbitalElements(s) {
  const n   = s.satrec.no / 60;
  const sma = Math.cbrt(MU / (n * n));
  const ecc = s.satrec.ecco || 0;
  const inc = s.satrec.inclo * 180 / Math.PI;
  const ra  = sma * (1 + ecc);
  const rp  = sma * (1 - ecc);
  const alt = sma - R_EARTH;
  return { sma, ecc, inc, ra, rp, alt };
}

function _baseCov(altKm) {
  if (altKm < 400)   return { r: 0.15, i: 1.00, c: 0.08 };
  if (altKm < 600)   return { r: 0.10, i: 0.70, c: 0.05 };
  if (altKm < 1000)  return { r: 0.08, i: 0.50, c: 0.04 };
  if (altKm < 2000)  return { r: 0.05, i: 0.30, c: 0.03 };
  if (altKm < 20000) return { r: 0.03, i: 0.15, c: 0.02 };
  return               { r: 0.10, i: 0.50, c: 0.05 };
}

function _ageScale(s) {
  const ageH  = s.epochMs ? (Date.now() - s.epochMs) / 3_600_000 : 24;
  const ageD  = Math.min(Math.max(ageH / 24, 0), 14);
  const altKm = _orbitalElements(s).alt;
  const rate  = altKm < 2000 ? 0.10 : altKm < 20000 ? 0.05 : 0.02;
  return 1 + ageD * rate;
}

function _severity(pc, isPrimaryWL, hasHighPriority) {
  if (pc >= 1e-4)                           return 'CRITICAL';
  if (hasHighPriority && pc >= PC_POTENTIAL) return 'CRITICAL';
  if (pc >= PC_POTENTIAL)                    return 'HIGH';
  if (isPrimaryWL && pc >= 1e-6)             return 'HIGH';
  if (pc >= 1e-6)                            return 'MEDIUM';
  return 'LOW';
}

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


// ── Service ────────────────────────────────────────────────────────────────────
class LocalScreeningService {
  constructor(ctx) {
    this.ctx           = ctx;
    this.results       = [];
    this.lastRun       = null;
    this._running      = false;
    this._autoDebounce = null;
  }

  init() {
    this._scheduleAutoScreen();
    console.log('[screening] Sieve-and-Refine CA pipeline ready (auto-trigger: tles_refreshed)');
  }

  _scheduleAutoScreen() {
    this.ctx.eventBus.on('tles_refreshed', () => {
      clearTimeout(this._autoDebounce);
      this._autoDebounce = setTimeout(() => {
        if (this._running) return;
        this._autoScreen().catch(e => console.warn('[screening] Auto-screen error:', e.message));
      }, 10_000);
    });
  }

  async _autoScreen() {
    const wlSvc = this.ctx.services?.watchlist;
    if (!wlSvc) return;
    const watchlists = wlSvc.getAll ? wlSvc.getAll() : [];
    if (!watchlists.length) return;

    console.log(`[screening] Auto-screen: ${watchlists.length} watchlist(s), ${AUTO_HOURS}h window`);
    for (const wl of watchlists) {
      try {
        this.run({ watchlist: wl.name, hours: AUTO_HOURS, screenCatalog: true });
      } catch (e) {
        console.warn(`[screening] Auto-screen error for "${wl.name}":`, e.message);
      }
    }
  }

  run({ watchlist: watchlistName, hours = AUTO_HOURS, screenCatalog = false, primarySatnums = null } = {}) {
    if (this._running) return { error: 'Screening already running', results: [] };
    this._running = true;
    try {
      return this._doRun({ watchlistName, hours, screenCatalog, primarySatnums });
    } finally {
      this._running = false;
    }
  }

  _doRun({ watchlistName, hours, screenCatalog, primarySatnums }) {
    const rawSats = this.ctx.state.imagingTLEs || [];
    for (const sat of rawSats) {
      if (!sat.satrec && sat.line1 && sat.line2) {
        try { sat.satrec = satellite.twoline2satrec(sat.line1, sat.line2); } catch (_) {}
      }
    }
    const allSats = rawSats.filter(s => s.satrec);
    if (allSats.length < 2) return { results: [], pairsScreened: 0 };

    let primary = [];
    if (primarySatnums && primarySatnums.length > 0) {
      const satSet = new Set(primarySatnums.map(String));
      primary = allSats.filter(s => satSet.has(String(s.satnum)));
    }
    if (!primary.length && watchlistName && this.ctx.services.watchlist) {
      primary = this.ctx.services.watchlist.resolve(watchlistName).filter(s => s.satrec);
    }
    if (!primary.length) {
      primary = (this.ctx.state.overhead?.sats || [])
        .map(s => allSats.find(t => t.satnum === s.satnum)).filter(Boolean);
    }
    if (!primary.length) return { results: [], pairsScreened: 0 };

    const truncated = primary.length > MAX_PRIMARY;
    if (truncated) {
      console.warn(`[screening] Primary pool ${primary.length} > cap ${MAX_PRIMARY} — truncating`);
      primary = primary.slice(0, MAX_PRIMARY);
    }

    const secondary  = screenCatalog ? allSats : primary;
    const wlSvc      = this.ctx.services?.watchlist;
    const primarySet = new Set(primary.map(s => s.satnum));

    const now   = Date.now();
    const endMs = now + hours * 3_600_000;

    // ── Step 1: Apogee/Perigee Sieve ─────────────────────────────────────────
    const pairs = this._apogeePerigeeFilter(primary, secondary, primarySet, now);

    // ── Step 2: Multi-snapshot coarse distance filter ─────────────────────────
    const survivingPairsWithDist = this._coarseFilter(pairs, now);

    // E5: sort by minimum coarse distance before cap — ensures critical pairs aren't dropped
    survivingPairsWithDist.sort((a, b) => a.minCoarseDist - b.minCoarseDist);
    const screened = survivingPairsWithDist.slice(0, MAX_PAIRS).map(x => x.pair);

    // ── Steps 3–6: 60 s propagation → TCA → Pc → duration ────────────────────
    const conjunctions = [];
    for (const [s1, s2] of screened) {
      try {
        const isWL2 = wlSvc?.getWatchlistsForNorad?.(s2.satnum)?.length > 0;
        const hbr1  = HBR_WL_M;
        const hbr2  = isWL2 ? HBR_WL_M : HBR_STD_M;
        const hbrKm = (hbr1 + hbr2) / 1000;

        const tca = this._findTCA(s1, s2, now, endMs);
        if (!tca) continue;

        const alt1     = _orbitalElements(s1).alt;
        const screenKm = _altRegime(alt1) === 'GEO' ? SCREEN_KM_GEO : SCREEN_KM_LEO;
        if (tca.missDistKm > screenKm) continue;

        const pc  = this._computePc(s1, s2, tca, hbrKm);
        const dur = this._conjunctionDuration(s1, s2, tca.tcaMs, screenKm);

        const wls     = wlSvc?.getWatchlistsForNorad?.(s1.satnum) || [];
        const hasHigh = wls.some(w => w.priority === 'CRITICAL' || w.priority === 'HIGH');
        const sev     = _severity(pc, true, hasHigh);
        const riskLvl = _riskLevel(tca.missDistKm, pc);

        conjunctions.push({
          norad1:      s1.satnum,
          name1:       s1.name,
          norad2:      s2.satnum,
          name2:       s2.name,
          tca:         new Date(tca.tcaMs).toISOString(),
          tcaMs:       tca.tcaMs,
          missDistKm:  +tca.missDistKm.toFixed(3),
          relVelKms:   +tca.relVelKms.toFixed(3),
          pc,
          hbrMeters:   +(hbr1 + hbr2),
          riskLevel:   riskLvl,
          label:       _riskLabel(riskLvl),
          severity:    sev,
          durationSec: dur.durationSec,
          entryMs:     dur.entryMs,
          exitMs:      dur.exitMs,
          source:      'local-screening',
        });
      } catch (_) {}
    }

    conjunctions.sort((a, b) => a.missDistKm - b.missDistKm);

    this.results = conjunctions;
    this.lastRun = new Date().toISOString();

    if (conjunctions.length > 0) {
      this.ctx.pushOpsEvent('screening',
        `Screening local: ${conjunctions.length} conjonction(s)` +
        (watchlistName ? ` [${watchlistName}]` : ''),
        { count: conjunctions.length, watchlist: watchlistName || null }
      );
    }

    const alertThreshold = ['HIGH', 'CRITICAL'];
    for (const c of conjunctions.filter(x => alertThreshold.includes(x.severity))) {
      try {
        this.ctx.broadcastSSE('screening_alert', {
          primary:                c.norad1,
          secondary:              c.norad2,
          tca:                    c.tca,
          missDistanceMeters:     +(c.missDistKm * 1000).toFixed(1),
          relativeSpeedKmS:       c.relVelKms,
          probabilityOfCollision: c.pc,
          severity:               c.severity,
          hbrMeters:              c.hbrMeters,
        });
      } catch (_) {}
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


  // ── Step 1: Apogee/Perigee Sieve — adaptive inc tolerance + GEO lon (E3) ────
  _apogeePerigeeFilter(primary, secondary, primarySet, nowMs) {
    const pairs = [];

    const elOf = (s) => { try { return _orbitalElements(s); } catch (_) { return null; } };

    const primEls = primary.map(s   => ({ s, el: elOf(s) })).filter(x => x.el);
    const secEls  = secondary.map(s => ({ s, el: elOf(s) })).filter(x => x.el);

    for (const p1 of primEls) {
      for (const p2 of secEls) {
        if (p1.s.satnum === p2.s.satnum) continue;
        if (primarySet.has(p2.s.satnum) && p1.s.satnum >= p2.s.satnum) continue;

        // E3: adaptive inclination tolerance
        const incTol = _incTolerance(p1.el, p2.el);
        if (Math.abs(p1.el.inc - p2.el.inc) > incTol) continue;

        // E3: GEO-GEO longitude pre-filter
        if (_isGEO(p1.el) && _isGEO(p2.el)) {
          const lon1 = _geoLonDeg(p1.s, nowMs);
          const lon2 = _geoLonDeg(p2.s, nowMs);
          if (lon1 !== null && lon2 !== null) {
            const dLon = Math.abs(lon1 - lon2);
            if (Math.min(dLon, 360 - dLon) > GEO_LON_TOL_DEG) continue;
          }
        }

        // Apogee/Perigee sieve
        if (p2.el.rp > p1.el.ra + DH_MAX_KM) continue;
        if (p2.el.ra < p1.el.rp - DH_MAX_KM) continue;

        pairs.push([p1.s, p2.s]);
      }
    }
    return pairs;
  }


  // ── Step 2: Multi-snapshot coarse filter — returns minCoarseDist (E5) ────────
  _coarseFilter(pairs, nowMs) {
    if (!pairs.length) return [];

    const satMap = new Map();
    for (const [s1, s2] of pairs) {
      satMap.set(s1.satnum, s1);
      satMap.set(s2.satnum, s2);
    }

    const positions = SNAPSHOT_OFFSETS_MS.map(offset => {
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

    const result = [];
    for (const [s1, s2] of pairs) {
      let minDist = Infinity;
      for (const pos of positions) {
        const p1 = pos.get(s1.satnum);
        const p2 = pos.get(s2.satnum);
        if (!p1 || !p2) continue;
        const dx = p1.x - p2.x, dy = p1.y - p2.y, dz = p1.z - p2.z;
        const d  = Math.sqrt(dx*dx + dy*dy + dz*dz);
        if (d < minDist) minDist = d;
      }
      if (minDist <= SNAPSHOT_COARSE_KM) {
        result.push({ pair: [s1, s2], minCoarseDist: minDist });
      }
    }
    return result;
  }


  // ── Step 3 + 4: Coarse 60 s pass → TCA refinement ────────────────────────────
  _findTCA(s1, s2, startMs, endMs) {
    const COARSE_MS    = COARSE_STEP_SEC * 1000;
    const flagIntervals = [];

    for (let ms = startMs; ms <= endMs; ms += COARSE_MS) {
      const pv1 = satellite.propagate(s1.satrec, new Date(ms));
      const pv2 = satellite.propagate(s2.satrec, new Date(ms));
      if (!pv1?.position || !pv2?.position) continue;
      const dx = pv1.position.x - pv2.position.x;
      const dy = pv1.position.y - pv2.position.y;
      const dz = pv1.position.z - pv2.position.z;
      if (Math.sqrt(dx*dx + dy*dy + dz*dz) <= COARSE_FLAG_KM) {
        flagIntervals.push([
          Math.max(startMs, ms - COARSE_MS),
          Math.min(endMs,   ms + COARSE_MS),
        ]);
      }
    }

    if (!flagIntervals.length) return null;

    let best = null;
    for (const [lo, hi] of _mergeIntervals(flagIntervals)) {
      const tca = this._refineTCA(s1, s2, lo, hi);
      if (tca && (!best || tca.missDistKm < best.missDistKm)) best = tca;
    }
    return best;
  }


  // ── Step 4: TCA refinement — bisection + golden section fallback (E4) ─────────
  // Returns { tcaMs, missDistKm, relVelKms, pos1, vel1, pos2, vel2 } at TCA.
  _refineTCA(s1, s2, tLo, tHi) {
    const _evalAt = (ms) => {
      const d   = new Date(ms);
      const pv1 = satellite.propagate(s1.satrec, d);
      const pv2 = satellite.propagate(s2.satrec, d);
      if (!pv1?.position || !pv2?.position) return null;
      const p1 = [pv1.position.x,      pv1.position.y,      pv1.position.z];
      const v1 = [pv1.velocity?.x || 0, pv1.velocity?.y || 0, pv1.velocity?.z || 0];
      const p2 = [pv2.position.x,      pv2.position.y,      pv2.position.z];
      const v2 = [pv2.velocity?.x || 0, pv2.velocity?.y || 0, pv2.velocity?.z || 0];
      const dr = [p1[0]-p2[0], p1[1]-p2[1], p1[2]-p2[2]];
      const dv = [v1[0]-v2[0], v1[1]-v2[1], v1[2]-v2[2]];
      return { rdv: _dot(dr, dv), dist: _vecNorm(dr), vel: _vecNorm(dv), p1, v1, p2, v2 };
    };

    const loRes = _evalAt(tLo);
    const hiRes = _evalAt(tHi);
    if (!loRes || !hiRes) return null;

    let lo = tLo, hi = tHi;

    if (Math.sign(loRes.rdv) !== Math.sign(hiRes.rdv)) {
      // Bisection: seek r·v = 0 (orthogonality condition at TCA)
      const loSign = Math.sign(loRes.rdv);
      let iter = 0;
      while (hi - lo > BISECT_TOL_MS && iter++ < BISECT_MAX_ITER) {
        const mid    = Math.floor((lo + hi) / 2);
        const midRes = _evalAt(mid);
        if (!midRes) break;
        if (Math.sign(midRes.rdv) === loSign) lo = mid;
        else hi = mid;
      }
    } else {
      // E4: golden section search — minimise distance directly
      const PHI = (Math.sqrt(5) - 1) / 2;
      let a = tLo, b = tHi;
      for (let iter = 0; iter < BISECT_MAX_ITER && (b - a) > BISECT_TOL_MS; iter++) {
        const c  = b - PHI * (b - a);
        const dt = a + PHI * (b - a);
        const rc = _evalAt(c), rd = _evalAt(dt);
        if (!rc || !rd) break;
        if (rc.dist < rd.dist) b = dt;
        else a = c;
      }
      lo = a; hi = b;
    }

    const tcaMs = Math.round((lo + hi) / 2);
    const res   = _evalAt(tcaMs);
    if (!res) return null;

    return {
      tcaMs,
      missDistKm: res.dist,
      relVelKms:  res.vel,
      pos1: res.p1, vel1: res.v1,
      pos2: res.p2, vel2: res.v2,
    };
  }


  // ── Step 5: Pc — vectorial B-plane + covariance rotation (E1, E2, E6) ────────
  _computePc(s1, s2, tca, hbrKm) {
    const altOf      = (s) => { try { return _orbitalElements(s).alt; } catch (_) { return 500; } };
    const debrisScale = (s) => DEBRIS_RE.test(s.name || '') ? 3.0 : 1.0;

    const c1  = _baseCov(altOf(s1));
    const c2  = _baseCov(altOf(s2));
    const ds1 = debrisScale(s1) * _ageScale(s1);
    const ds2 = debrisScale(s2) * _ageScale(s2);

    let xm, ym, sigmaX, sigmaY;

    if (tca.pos1 && tca.vel1 && tca.pos2 && tca.vel2) {
      // E1: vectorial B-plane projection
      const bp = _computeBPlaneProjection(tca.pos1, tca.vel1, tca.pos2, tca.vel2);
      xm = bp.xm;
      ym = bp.ym;

      // E6: rotate combined RIC covariance into B-plane
      const cov1 = _rotateCovToBPlane(c1.r*ds1, c1.i*ds1, c1.c*ds1, tca.pos1, tca.vel1, bp.eB1, bp.eB2);
      const cov2 = _rotateCovToBPlane(c2.r*ds2, c2.i*ds2, c2.c*ds2, tca.pos2, tca.vel2, bp.eB1, bp.eB2);
      sigmaX = Math.sqrt(cov1.sigmaX**2 + cov2.sigmaX**2);
      sigmaY = Math.sqrt(cov1.sigmaY**2 + cov2.sigmaY**2);
    } else {
      // Fallback when pos/vel unavailable
      const sr = Math.sqrt((c1.r*ds1)**2 + (c2.r*ds2)**2);
      const si = Math.sqrt((c1.i*ds1)**2 + (c2.i*ds2)**2);
      const sc = Math.sqrt((c1.c*ds1)**2 + (c2.c*ds2)**2);
      sigmaX = Math.sqrt(sr**2 + sc**2);
      sigmaY = si;
      xm = tca.missDistKm * 0.3;
      ym = tca.missDistKm * 0.95;
    }

    const pc = _computePcFull(xm, ym, sigmaX, sigmaY, hbrKm);
    return +Math.max(0, Math.min(1, pc)).toExponential(2);
  }


  // ── Step 6: Conjunction duration — entry/exit of threshold (L2) ───────────────
  _conjunctionDuration(s1, s2, tcaMs, thresholdKm) {
    const distAt = (ms) => {
      try {
        const pv1 = satellite.propagate(s1.satrec, new Date(ms));
        const pv2 = satellite.propagate(s2.satrec, new Date(ms));
        if (!pv1?.position || !pv2?.position) return Infinity;
        const dx = pv1.position.x - pv2.position.x;
        const dy = pv1.position.y - pv2.position.y;
        const dz = pv1.position.z - pv2.position.z;
        return Math.sqrt(dx*dx + dy*dy + dz*dz);
      } catch (_) { return Infinity; }
    };

    let entry = tcaMs, exit = tcaMs;

    for (let dt = DURATION_STEP_MS; dt < DURATION_MAX_MS; dt += DURATION_STEP_MS) {
      if (distAt(tcaMs - dt) > thresholdKm) { entry = tcaMs - dt + DURATION_STEP_MS; break; }
    }
    for (let dt = DURATION_STEP_MS; dt < DURATION_MAX_MS; dt += DURATION_STEP_MS) {
      if (distAt(tcaMs + dt) > thresholdKm) { exit = tcaMs + dt - DURATION_STEP_MS; break; }
    }

    return { entryMs: entry, exitMs: exit, durationSec: Math.max(0, (exit - entry) / 1000) };
  }


  // ── Public getters ─────────────────────────────────────────────────────────────
  getResults() { return this.results; }

  getStats() {
    return {
      total:    this.results.length,
      critical: this.results.filter(r => r.severity === 'CRITICAL').length,
      high:     this.results.filter(r => r.severity === 'HIGH').length,
      elevated: this.results.filter(r => r.severity === 'MEDIUM').length,
      lastRun:  this.lastRun,
    };
  }
}

module.exports = { LocalScreeningService };

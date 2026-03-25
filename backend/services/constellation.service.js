'use strict';
/**
 * backend/services/constellation.service.js
 *
 * Monitors 5 fixed mega-constellations by name-matching against the TLE catalog.
 * Replaces the orbital-clustering approach which fragmented Starlink etc. into
 * dozens of shell-level groups and produced wrong counts.
 *
 * Health score = weighted average TLE freshness:
 *   0.0 → all TLEs ≥ 14 days old
 *   1.0 → all TLEs < 1 day old
 *   NOMINAL   : score > 0.75
 *   DEGRADED  : 0.40 < score ≤ 0.75
 *   CRITICAL  : score ≤ 0.40  OR  count === 0
 *
 * API:
 *   GET  /api/constellations          → all 5 constellations
 *   GET  /api/constellations/stats    → aggregate counts
 *   GET  /api/constellations/:name    → single constellation detail
 *   POST /api/constellations/scan     → force immediate re-scan
 */

const MU      = 398600.4418;  // km³/s²
const R_EARTH = 6378.137;     // km

const SCAN_COOLDOWN = 300_000; // 5 min between full scans

// ── The only 5 constellations to track ───────────────────────────────────────
const KNOWN = [
  {
    id:       'starlink',
    label:    'Starlink',
    patterns: [/^starlink[-\s]/i, /^starlink$/i],
  },
  {
    id:       'oneweb',
    label:    'OneWeb',
    patterns: [/^oneweb[-\s]/i, /^oneweb$/i],
  },
  {
    id:       'guowang',
    label:    'Guowang',
    patterns: [/guowang/i, /^gw-[a-z0-9]/i, /satnet/i],
  },
  {
    id:       'kuiper',
    label:    'Amazon Kuiper',
    patterns: [/kuiper/i, /^kp-\d/i],
  },
  {
    id:       'qianfan',
    label:    'Qianfan',
    patterns: [/qianfan/i, /^ssst[-\s]/i, /thousand.?sail/i],
  },
];

// ── Freshness: TLE age mapped to 0-1 (linear, 0 at 14 days) ─────────────────
function _freshnessScore(ageMs) {
  const MAX_AGE_MS = 14 * 86_400_000;
  return Math.max(0, 1 - ageMs / MAX_AGE_MS);
}

// ── Orbital element extraction ────────────────────────────────────────────────
function _extractOrbital(sat) {
  try {
    const sr   = sat.satrec;
    const n    = sr.no / 60;                    // rad/s
    const sma  = Math.cbrt(MU / (n * n));       // km
    const alt  = +(sma - R_EARTH).toFixed(0);
    const inc  = +(sr.inclo * 180 / Math.PI).toFixed(2);
    const raan = +((sr.nodeo * 180 / Math.PI + 360) % 360).toFixed(2);
    return { alt, inc, raan };
  } catch (_) { return null; }
}

// ── Match a satellite name against a constellation's patterns ─────────────────
function _matches(name, patterns) {
  return patterns.some(p => p.test(name));
}

class ConstellationService {
  constructor(ctx) {
    this.ctx            = ctx;
    this.constellations = [];
    this._lastScanMs    = 0;
  }

  init() {
    setTimeout(() => { try { this.scan(); } catch (_) {} }, 20_000);
    console.log('[constellation] Name-based monitor ready (Starlink, OneWeb, Guowang, Kuiper, Qianfan)');
  }

  // ── Main scan ─────────────────────────────────────────────────────────────────
  scan() {
    const now = Date.now();
    if (now - this._lastScanMs < SCAN_COOLDOWN) return this.constellations;
    this._lastScanMs = now;

    const allSats = this.ctx.state.imagingTLEs || [];
    if (allSats.length === 0) return this.constellations;

    const results = KNOWN.map(def => this._buildConstellation(def, allSats, now));
    this.constellations = results;

    const degraded = results.filter(c => c.health !== 'NOMINAL').length;
    const totalSats = results.reduce((s, c) => s + c.count, 0);
    console.log(`[constellation] Scan: ${results.map(c => `${c.label}=${c.count}`).join(', ')} (${totalSats} total sats)`);

    if (degraded > 0) {
      this.ctx.pushOpsEvent('constellation_scan',
        `${results.length} constellation(s) surveillées, ${degraded} dégradée(s)`);
    }

    return results;
  }

  // ── Build a single constellation entry ────────────────────────────────────────
  _buildConstellation(def, allSats, nowMs) {
    // Match satellites by name
    const matched = allSats.filter(s => _matches(s.name || '', def.patterns));
    const count = matched.length;

    if (count === 0) {
      return {
        id:             def.id,
        name:           def.label,
        label:          def.label,
        count:          0,
        satCount:       0,
        health:         'CRITICAL',
        healthScore:    0,
        freshnessScore: 0,
        alt:            null,
        inc:            null,
        altMeanKm:      null,
        incMeanDeg:     null,
        raanCV:         null,
        stalePct:       100,
        maxAgeDays:     null,
        detectedAt:     new Date(nowMs).toISOString(),
        members:        [],
      };
    }

    // Freshness
    const ages         = matched.map(s => nowMs - (s.epochMs || nowMs));
    const meanAgeMs    = ages.reduce((s, v) => s + v, 0) / ages.length;
    const maxAgeMs     = Math.max(...ages);
    const freshnessScore = _freshnessScore(meanAgeMs);
    const healthScore    = freshnessScore;   // single metric: freshness

    const health = count === 0              ? 'CRITICAL'
                 : healthScore > 0.75       ? 'NOMINAL'
                 : healthScore > 0.40       ? 'DEGRADED'
                 : 'CRITICAL';

    const staleCount = matched.filter(s => {
      const ageH = (nowMs - (s.epochMs || 0)) / 3_600_000;
      return ageH > 48;
    }).length;
    const stalePct = +(staleCount / count * 100).toFixed(1);

    // Orbital elements (only for sats with valid satrec)
    const orb = matched
      .filter(s => s.satrec)
      .map(s => _extractOrbital(s))
      .filter(Boolean);

    const altMeanKm  = orb.length ? +(_mean(orb.map(o => o.alt))).toFixed(0) : null;
    const incMeanDeg = orb.length ? +(_mean(orb.map(o => o.inc))).toFixed(2) : null;

    // RAAN CV (uniformity, informational only — not used for health)
    let raanCV = null;
    if (orb.length >= 3) {
      const raans  = orb.map(o => o.raan).sort((a, b) => a - b);
      const gaps   = raans.map((r, i) => {
        let g = raans[(i + 1) % raans.length] - r;
        if (g < 0) g += 360;
        return g;
      });
      const mu   = _mean(gaps);
      const sigma = mu > 0 ? Math.sqrt(gaps.reduce((s, v) => s + (v - mu) ** 2, 0) / gaps.length) / mu : 0;
      raanCV = +sigma.toFixed(3);
    }

    if (health !== 'NOMINAL') {
      this.ctx.pushOpsEvent('constellation_health',
        `${def.label} — ${health} (fraîcheur: ${(freshnessScore * 100).toFixed(0)}%, périmés: ${staleCount}/${count})`,
        { name: def.label, health, count, stalePct }
      );
    }

    return {
      id:             def.id,
      name:           def.label,
      label:          def.label,
      count,
      satCount:       count,
      health,
      healthScore:    +healthScore.toFixed(3),
      freshnessScore: +freshnessScore.toFixed(3),
      alt:            altMeanKm,    // alias used by frontend table
      inc:            incMeanDeg,   // alias used by frontend table
      altMeanKm,
      incMeanDeg,
      raanCV,
      stalePct,
      maxAgeDays:     +(maxAgeMs / 86_400_000).toFixed(1),
      detectedAt:     new Date(nowMs).toISOString(),
      members:        [],   // omit for performance (thousands of sats)
    };
  }

  // ── Public getters ────────────────────────────────────────────────────────────
  getAll()  { return this.constellations; }

  get(name) {
    return this.constellations.find(c =>
      c.name === name || c.id === name || c.label === name
    ) || null;
  }

  getStats() {
    const c = this.constellations;
    return {
      total:    c.length,
      nominal:  c.filter(x => x.health === 'NOMINAL').length,
      degraded: c.filter(x => x.health === 'DEGRADED').length,
      critical: c.filter(x => x.health === 'CRITICAL').length,
      lastScan: this._lastScanMs ? new Date(this._lastScanMs).toISOString() : null,
    };
  }
}

// ── Math helper ───────────────────────────────────────────────────────────────
function _mean(arr) {
  return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

module.exports = { ConstellationService };

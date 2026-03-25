'use strict';
/**
 * backend/services/rpo.service.js
 * Rendezvous & Proximity Operations (RPO) detection.
 *
 * Phase 2 addition: RIC frame relative motion analysis.
 * For each proximity alert, if both satellites have valid satrecs, compute
 * relative position and velocity in the Radial-InTrack-CrossTrack (RIC) frame
 * and classify the motion pattern (APPROACH, DEPARTURE, STATION_KEEPING, FLY_BY).
 *
 * RIC frame (from primary satellite perspective):
 *   R̂ = r̂₁ (radial outward)
 *   Ĉ = R̂ × v̂₁ (cross-track, orbit normal)
 *   Î = Ĉ × R̂ (in-track, prograde)
 */

const satellite = require('satellite.js');
const R_EARTH   = 6378.137; // km

// Known or suspected inspector / on-orbit servicer / proximity operations satellites
const INSPECTOR_RE = [
  /LUCH/i, /OLYMP/i,
  /COSMOS\s*2(49[0-9]|5[0-9]{2})/i,
  /SHIYAN/i, /SHIJIAN[-\s]?17/i, /SHIJIAN[-\s]?21/i,
  /SJ[-\s]?17/i, /SJ[-\s]?21/i,
  /TONGJI/i, /JSRS/i,
  /US\s*3(1[0-9]|20)/i,
  /GSSAP/i,
  /ANGELS/i,
  /XJS/i,
];

const DEBRIS_RE = [/\sDEB$/i, /DEBRIS/i, /R\/B/i, /ROCKET\s*BODY/i, /^\d+\s*DEB/i];

class RPOService {
  constructor(ctx) {
    this.ctx = ctx;
    // Initialize rpo state if not already set
    if (!ctx.state.rpo) {
      ctx.state.rpo = {
        suspects: [], proximityAlerts: [], allAlerts: [],
        lastRun: null, hasCDM: false,
        counts: { suspects: 0, proximity: 0, critical: 0 }
      };
    }
  }

  _isDebris(name) { return DEBRIS_RE.some(r => r.test(name || '')); }
  _isInspector(name) { return INSPECTOR_RE.some(r => r.test(name || '')); }

  _toECEF(lat_deg, lon_deg, alt_km) {
    const lat = lat_deg * Math.PI / 180;
    const lon = lon_deg * Math.PI / 180;
    const r   = R_EARTH + (alt_km || 400);
    return {
      x: r * Math.cos(lat) * Math.cos(lon),
      y: r * Math.cos(lat) * Math.sin(lon),
      z: r * Math.sin(lat),
    };
  }

  _dist3D(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  _scanProximity() {
    const sats = this.ctx.state.overhead?.sats || [];
    const pool = sats
      .filter(s => (s.elevationDeg || 0) > 20)
      .sort((a, b) => (b.elevationDeg || 0) - (a.elevationDeg || 0))
      .slice(0, 300);
    if (pool.length < 2) return [];

    const pts = pool.map(s => ({
      sat:  s,
      ecef: this._toECEF(s.lat, s.lon, s.altKm),
    }));

    const alerts = [];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = this._dist3D(pts[i].ecef, pts[j].ecef);
        if (d > 200 || d < 1) continue;

        const s1 = pts[i].sat;
        const s2 = pts[j].sat;
        if (s1.satnum === s2.satnum) continue;
        if (s1.name === s2.name && d < 5) continue;
        if (this._isDebris(s1.name) && this._isDebris(s2.name)) continue;

        const rpoFlag  = this._isInspector(s1.name) || this._isInspector(s2.name) ? 'INSPECTOR' : 'PROXIMITY';
        const riskLevel = d < 20 ? 4 : d < 50 ? 3 : d < 100 ? 2 : 1;

        const alert = {
          type:      'PROXIMITY',
          rpoFlag,
          norad1:    s1.satnum,  name1: s1.name,
          norad2:    s2.satnum,  name2: s2.name,
          distKm:    +d.toFixed(2),
          riskLevel,
          label:     ['Minimal', 'Low', 'Moderate', 'Elevated', 'High'][riskLevel] || 'Unknown',
          country1:  s1.country, country2: s2.country,
          tca:       null,
          ric:       null,
          source:    'proximity-scan',
        };

        // RIC frame enrichment (best-effort, requires satrecs)
        try {
          const ric = this._computeRIC(s1.satnum, s2.satnum);
          if (ric) alert.ric = ric;
        } catch (_) {}

        alerts.push(alert);
      }
    }
    return alerts
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, 60);
  }

  _detectRPOFromAlerts(cdmAlerts) {
    const suspects = [];
    const seen = new Set();

    const pairCount = new Map();
    for (const a of cdmAlerts) {
      const key = [a.norad1, a.norad2].sort().join(':');
      pairCount.set(key, (pairCount.get(key) || 0) + 1);
    }

    for (const a of cdmAlerts) {
      const key  = [a.norad1, a.norad2].sort().join(':');
      if (seen.has(key)) continue;

      const insp    = this._isInspector(a.name1) || this._isInspector(a.name2);
      const stalker = (pairCount.get(key) || 0) > 1;
      const tight   = (a.rangekm || Infinity) < 1.0
                      && !this._isDebris(a.name1) && !this._isDebris(a.name2);

      if (insp || stalker || tight) {
        seen.add(key);
        suspects.push({
          ...a,
          rpoFlag: insp ? 'INSPECTOR' : stalker ? 'STALKER' : 'TIGHT_PASS',
        });
      }
    }
    return suspects.sort((a, b) => (b.riskLevel || 0) - (a.riskLevel || 0));
  }

  // ── RIC frame computation ─────────────────────────────────────────────────────
  // Returns relative position and velocity in RIC frame, plus motion classification.
  // Returns null if either satellite lacks a satrec.
  _computeRIC(norad1, norad2) {
    const allSats = this.ctx.state.imagingTLEs || [];
    const s1 = allSats.find(s => s.satnum === String(norad1));
    const s2 = allSats.find(s => s.satnum === String(norad2));
    if (!s1?.satrec || !s2?.satrec) return null;

    const now = new Date();
    const pv1 = satellite.propagate(s1.satrec, now);
    const pv2 = satellite.propagate(s2.satrec, now);
    if (!pv1?.position || !pv2?.position) return null;

    const r1 = pv1.position;   // km ECI
    const v1 = pv1.velocity;   // km/s ECI
    const r2 = pv2.position;
    const v2 = pv2.velocity;

    // Relative position and velocity in ECI (km, km/s)
    const dr = { x: r2.x - r1.x, y: r2.y - r1.y, z: r2.z - r1.z };
    const dv = { x: v2.x - v1.x, y: v2.y - v1.y, z: v2.z - v1.z };

    // RIC unit vectors (primary = sat1)
    const r1mag = Math.sqrt(r1.x ** 2 + r1.y ** 2 + r1.z ** 2);
    const Rhat  = { x: r1.x / r1mag, y: r1.y / r1mag, z: r1.z / r1mag };

    // C = R × V (orbit-normal direction)
    const RC    = _cross(Rhat, v1);
    const RCmag = Math.sqrt(RC.x ** 2 + RC.y ** 2 + RC.z ** 2);
    if (RCmag < 1e-10) return null;
    const Chat  = { x: RC.x / RCmag, y: RC.y / RCmag, z: RC.z / RCmag };

    // I = C × R (in-track, prograde)
    const Ihat = _cross(Chat, Rhat);

    // Project relative vectors onto RIC frame
    const r_km = _dot(dr, Rhat);
    const i_km = _dot(dr, Ihat);
    const c_km = _dot(dr, Chat);
    const vr   = _dot(dv, Rhat) * 1000;   // m/s
    const vi   = _dot(dv, Ihat) * 1000;
    const vc   = _dot(dv, Chat) * 1000;

    const relSpeed = Math.sqrt(vr ** 2 + vi ** 2 + vc ** 2);

    // Motion type classification
    //   STATION_KEEPING : very low relative velocity
    //   APPROACH        : closing in radial + in-track (negative radial rate)
    //   DEPARTURE       : moving away (positive radial rate)
    //   FLY_BY          : fast in-track relative motion, low radial rate
    const motionType =
        relSpeed < 5 && Math.abs(r_km) < 10                   ? 'STATION_KEEPING'
      : vr < -0.5                                              ? 'APPROACH'
      : vr >  0.5                                              ? 'DEPARTURE'
      : 'FLY_BY';

    return {
      r_km:        +r_km.toFixed(2),
      i_km:        +i_km.toFixed(2),
      c_km:        +c_km.toFixed(2),
      vr_ms:       +vr.toFixed(1),
      vi_ms:       +vi.toFixed(1),
      vc_ms:       +vc.toFixed(1),
      relSpeedMs:  +relSpeed.toFixed(1),
      motionType,
      computedAt:  now.toISOString(),
    };
  }

  refresh() {
    const { state, pushOpsEvent } = this.ctx;
    const cdmAlerts       = state.conjunctions?.alerts || [];
    const proximityAlerts = this._scanProximity();
    const cdmSuspects     = this._detectRPOFromAlerts(cdmAlerts);

    state.rpo = {
      suspects:         cdmSuspects,
      proximityAlerts,
      allAlerts:        [...cdmAlerts, ...proximityAlerts],
      lastRun:          new Date().toISOString(),
      hasCDM:           cdmAlerts.length > 0,
      counts: {
        suspects:  cdmSuspects.length,
        proximity: proximityAlerts.length,
        critical:  proximityAlerts.filter(a => a.riskLevel >= 4).length,
      },
    };

    const high = proximityAlerts.filter(a => a.riskLevel >= 3).length;
    const msg = cdmSuspects.length > 0
      ? `RPO: ${cdmSuspects.length} suspects CDM, ${proximityAlerts.length} proximité`
      : `RPO: ${proximityAlerts.length} alertes (${high} élevées)`;
    pushOpsEvent('rpo_scan', msg);
  }

  init() {
    // Periodic scan (proximity changes as sats move)
    setInterval(() => { try { this.refresh(); } catch (_) {} }, 30_000);
    setTimeout(() => { try { this.refresh(); } catch (_) {} }, 6_000);
    console.log('[rpo] RPO detection service ready');
  }
}

// ── Vector math helpers ───────────────────────────────────────────────────────
function _cross(a, b) {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function _dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }

module.exports = { RPOService };

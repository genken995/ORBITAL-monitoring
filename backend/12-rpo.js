'use strict';

/**
 * backend/12-rpo.js
 * Rendezvous & Proximity Operations (RPO) detection.
 *
 * Two modes:
 *  - CDM mode:       parse SpaceTrack alerts for repeat pairs, inspector sats, tight passes
 *  - Proximity mode: scan overhead sats' ECEF positions for close pairs (fallback/supplement)
 */
module.exports = function initRPO(app) {
  const R_EARTH = 6378.137; // km

  // ─── Signature databases ──────────────────────────────────────────────────

  // Known or suspected inspector / on-orbit servicer / proximity operations satellites
  const INSPECTOR_RE = [
    /LUCH/i, /OLYMP/i,
    /COSMOS\s*2(49[0-9]|5[0-9]{2})/i,  // recent Russian COSMOS inspector series
    /SHIYAN/i, /SHIJIAN[-\s]?17/i, /SHIJIAN[-\s]?21/i,
    /SJ[-\s]?17/i, /SJ[-\s]?21/i,
    /TONGJI/i, /JSRS/i,
    /US\s*3(1[0-9]|20)/i,               // US classified inspector range
    /GSSAP/i,                            // Geosynchronous Space Situational Awareness Program
    /ANGELS/i,                           // Autonomous Nanosatellite Guardian
    /XJS/i,                              // Chinese experimental series
  ];

  const DEBRIS_RE = [/\sDEB$/i, /DEBRIS/i, /R\/B/i, /ROCKET\s*BODY/i, /^\d+\s*DEB/i];

  function isDebris(name) { return DEBRIS_RE.some(r => r.test(name || '')); }
  function isInspector(name) { return INSPECTOR_RE.some(r => r.test(name || '')); }

  // ─── Geometry helpers ─────────────────────────────────────────────────────

  function toECEF(lat_deg, lon_deg, alt_km) {
    const lat = lat_deg * Math.PI / 180;
    const lon = lon_deg * Math.PI / 180;
    const r   = R_EARTH + (alt_km || 400);
    return {
      x: r * Math.cos(lat) * Math.cos(lon),
      y: r * Math.cos(lat) * Math.sin(lon),
      z: r * Math.sin(lat),
    };
  }

  function dist3D(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  // ─── Proximity scan (overhead sats, no CDM needed) ────────────────────────

  function scanProximity() {
    const sats = STATE.overhead?.sats || [];
    // Take sats with elevation > 20° (most overhead) for tractable O(n²)
    // Sort by elevation desc, cap at 300 to keep scan fast
    const pool = sats
      .filter(s => (s.elevationDeg || 0) > 20)
      .sort((a, b) => (b.elevationDeg || 0) - (a.elevationDeg || 0))
      .slice(0, 300);
    if (pool.length < 2) return [];

    const pts = pool.map(s => ({
      sat:  s,
      ecef: toECEF(s.lat, s.lon, s.altKm),
    }));

    const alerts = [];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = dist3D(pts[i].ecef, pts[j].ecef);
        if (d > 200 || d < 1) continue; // skip same object / duplicates

        const s1 = pts[i].sat;
        const s2 = pts[j].sat;
        if (s1.satnum === s2.satnum) continue;             // same NORAD ID
        if (s1.name === s2.name && d < 5) continue;       // probable duplicate TLE
        if (isDebris(s1.name) && isDebris(s2.name)) continue; // debris-debris noise

        const rpoFlag  = isInspector(s1.name) || isInspector(s2.name) ? 'INSPECTOR' : 'PROXIMITY';
        const riskLevel = d < 20 ? 4 : d < 50 ? 3 : d < 100 ? 2 : 1;

        alerts.push({
          type:      'PROXIMITY',
          rpoFlag,
          norad1:    s1.satnum,  name1: s1.name,
          norad2:    s2.satnum,  name2: s2.name,
          distKm:    +d.toFixed(2),
          riskLevel,
          label:     ['Minimal', 'Low', 'Moderate', 'Elevated', 'High'][riskLevel] || 'Unknown',
          country1:  s1.country, country2: s2.country,
          tca:       null,
          source:    'proximity-scan',
        });
      }
    }
    return alerts
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, 60);
  }

  // ─── CDM / SOCRATES RPO analysis ─────────────────────────────────────────

  function detectRPOFromAlerts(cdmAlerts) {
    const suspects = [];
    const seen = new Set();

    // Count occurrences per NORAD pair (repeat appearances = possible sustained proximity)
    const pairCount = new Map();
    for (const a of cdmAlerts) {
      const key = [a.norad1, a.norad2].sort().join(':');
      pairCount.set(key, (pairCount.get(key) || 0) + 1);
    }

    for (const a of cdmAlerts) {
      const key  = [a.norad1, a.norad2].sort().join(':');
      if (seen.has(key)) continue; // deduplicate per pair

      const insp    = isInspector(a.name1) || isInspector(a.name2);
      const stalker = (pairCount.get(key) || 0) > 1;
      const tight   = (a.rangekm || Infinity) < 1.0
                      && !isDebris(a.name1) && !isDebris(a.name2);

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

  // ─── Main refresh ─────────────────────────────────────────────────────────

  global.refreshRPO = function () {
    const cdmAlerts      = STATE.conjunctions?.alerts || [];
    const proximityAlerts = scanProximity();
    const cdmSuspects    = detectRPOFromAlerts(cdmAlerts);

    STATE.rpo = {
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
  };

  // ─── Initial state ────────────────────────────────────────────────────────

  STATE.rpo = { suspects: [], proximityAlerts: [], allAlerts: [], lastRun: null, hasCDM: false, counts: { suspects: 0, proximity: 0, critical: 0 } };

  // ─── Routes ───────────────────────────────────────────────────────────────

  app.get('/api/rpo', (req, res) => res.json(STATE.rpo));

  // Patch the conjunction refresh to also re-run RPO after each CDM update
  const _origRefreshConj = global.refreshConjunctions;
  if (_origRefreshConj) {
    global.refreshConjunctions = async function (...args) {
      await _origRefreshConj(...args);
      try { refreshRPO(); } catch (_) {}
    };
  }

  // ─── Periodic scan (proximity changes as sats move) ───────────────────────
  setInterval(() => { try { refreshRPO(); } catch (_) {} }, 30_000);
  setTimeout(() => { try { refreshRPO(); } catch (_) {} }, 6_000); // first run after overhead stabilises

  console.log('[rpo] RPO detection module ready');
};

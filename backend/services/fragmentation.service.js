'use strict';
/**
 * backend/services/fragmentation.service.js
 *
 * Breakup / fragmentation event detection.
 *
 * Algorithm:
 *   After each TLE refresh (called from refreshAll's setImmediate chain),
 *   scan all satellites whose first-seen epoch is within NEW_OBJ_DAYS:
 *     1. Filter by name patterns matching debris (DEB, R/B, DEBRIS, FRAG)
 *     2. Extract orbital elements (alt, inc, RAAN)
 *     3. Cluster by (alt_band±50km, inc_band±1°, raan_band±10°)
 *     4. Clusters with ≥ MIN_DEBRIS_CLUSTER debris pieces → candidate fragmentation
 *     5. For each candidate: find likely parent (same alt/inc, non-debris, closest epochMs)
 *     6. Dedup against already-known events (same parent/epoch within ±1 day)
 *     7. Persist to data/state/fragmentations.json
 *
 * Each detected event:
 *   { id, detectedAt, epoch (ISO of earliest debris piece), parent: {satnum, name}?,
 *     debrisCount, altMeanKm, incMeanDeg, raanMeanDeg, pieces: [{satnum,name,epochMs}...] }
 *
 * Also detects "new active objects" (non-debris, new epoch, no TLE history) for
 * launch correlation:
 *   GET /api/new-objects?days=14  → new active satellites (potential launches)
 *
 * API:
 *   GET  /api/fragmentations        → all detected fragmentation events
 *   GET  /api/fragmentations/stats  → summary
 *   POST /api/fragmentations/scan   → force immediate re-scan
 *   GET  /api/new-objects           → new active objects (launch correlation)
 */

const path = require('path');
const fs   = require('fs');

const MU              = 398600.4418;
const R_EARTH         = 6378.137;
const NEW_OBJ_DAYS    = 30;        // scan objects with epochs within this window
const MIN_DEBRIS_CLUSTER = 5;      // minimum debris pieces to declare fragmentation
const ALT_BAND_KM     = 50;
const INC_BAND_DEG    = 1.0;
const RAAN_BAND_DEG   = 10.0;
const DUP_WINDOW_MS   = 86_400_000; // 1 day — dedup window for same-event re-detection
const MAX_RETAIN_DAYS = 180;        // keep fragmentation events for 6 months

const DEBRIS_RE   = /\sDEB$|^[0-9]+ DEB|\bDEBRIS\b|R\/B|ROCKET BODY|\bFRAG\b/i;
const NEW_NORAD_RE = /^[0-9]{5}$/;  // basic sanity check

class FragmentationService {
  constructor(ctx) {
    this.ctx         = ctx;
    this.FILE        = path.join(ctx.DATA_PATHS.state, 'fragmentations.json');
    this.events      = [];
    this._lastScanMs = 0;
    this._COOLDOWN   = 3_600_000;  // min 1h between scans
    this._knownNorads = new Set(); // incremental: skip already-seen NORAD IDs
  }

  init() {
    this._load();
    console.log(`[fragmentation] Service ready (${this.events.length} recorded event(s))`);
  }

  // ── Main scan (incremental — only processes NORAD IDs not seen before) ───────
  scan() {
    const now = Date.now();
    if (now - this._lastScanMs < this._COOLDOWN) return this.events;
    this._lastScanMs = now;

    const allSats   = this.ctx.state.imagingTLEs || [];
    const cutoffMs  = now - NEW_OBJ_DAYS * 86_400_000;
    const pruneCut  = now - MAX_RETAIN_DAYS * 86_400_000;

    // ── Guard: first scan seeds the known set without detecting anything ───────
    // After a server restart the set is empty; without this guard every satellite
    // in the catalog would be treated as "new", causing false fragmentation alerts.
    if (this._knownNorads.size === 0) {
      for (const s of allSats) this._knownNorads.add(s.satnum);
      console.log(`[fragmentation] First scan: seeded ${this._knownNorads.size} known IDs (no detection)`);
      return this.events;
    }

    // ── 1. Find truly new objects — not yet in _knownNorads ───────────────────
    const newObjects = allSats.filter(s =>
      s.epochMs && s.epochMs >= cutoffMs && s.epochMs <= now
      && !this._knownNorads.has(s.satnum)
      && s.name   // must have a name — unnamed objects are often parsing artefacts
    );

    // Always update the known set with everything in the catalog
    for (const s of allSats) this._knownNorads.add(s.satnum);

    if (newObjects.length === 0) return this.events;

    // ── Guard: bulk TLE refresh (>500 new objects) is never a fragmentation ────
    // A real fragmentation produces 10–200 debris. A catalogue refresh that brings
    // thousands of new NORAD IDs after a restart or data-gap would trigger false
    // cluster detections without this guard.
    if (newObjects.length > 500) {
      console.warn(`[fragmentation] ${newObjects.length} new objects in one scan — looks like a bulk TLE refresh, skipping detection`);
      return this.events;
    }

    // ── 2. Separate debris from active new objects ─────────────────────────────
    const newDebris = newObjects.filter(s => DEBRIS_RE.test(s.name || ''));
    const newActive = newObjects.filter(s => !DEBRIS_RE.test(s.name || ''));

    // ── 3. Extract orbital elements for debris ─────────────────────────────────
    const debrisEls = newDebris.map(s => {
      try {
        const el = _extractEl(s);
        return el ? { s, ...el } : null;
      } catch (_) { return null; }
    }).filter(Boolean);

    // ── 4. Cluster debris by (alt_band, inc_band, raan_band) ──────────────────
    const clusters = new Map();
    for (const d of debrisEls) {
      const key = `${d.altBand}_${d.incBand}_${d.raanBand}`;
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(d);
    }

    // ── 5. Identify fragmentation events ──────────────────────────────────────
    let newCount = 0;
    for (const members of clusters.values()) {
      if (members.length < MIN_DEBRIS_CLUSTER) continue;

      // Use the earliest debris epoch as the event epoch
      const sorted     = members.slice().sort((a, b) => a.s.epochMs - b.s.epochMs);
      const epochMs    = sorted[0].s.epochMs;
      const epochISO   = new Date(epochMs).toISOString();

      // Find likely parent: non-debris sat in same alt/inc band with closest pre-event epoch
      const parent = this._findParent(allSats, members[0], epochMs);

      // Dedup: same parent (or same alt/inc/epochDay) already recorded?
      const dup = this.events.find(e => {
        const sameParent = parent && e.parent?.satnum === parent.satnum;
        const sameEpoch  = Math.abs(new Date(e.epoch).getTime() - epochMs) < DUP_WINDOW_MS;
        const sameRegion = e.altMeanKm && Math.abs(e.altMeanKm - _mean(members.map(m => m.alt))) < ALT_BAND_KM
                         && Math.abs(e.incMeanDeg - _mean(members.map(m => m.inc))) < INC_BAND_DEG * 2;
        return (sameParent && sameEpoch) || (sameRegion && sameEpoch);
      });
      if (dup) continue;

      const event = {
        id:           `frag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        detectedAt:   new Date().toISOString(),
        epoch:        epochISO,
        epochMs,
        parent:       parent ? { satnum: parent.satnum, name: parent.name } : null,
        debrisCount:  members.length,
        altMeanKm:    +_mean(members.map(m => m.alt)).toFixed(0),
        incMeanDeg:   +_mean(members.map(m => m.inc)).toFixed(2),
        raanMeanDeg:  +_mean(members.map(m => m.raan)).toFixed(1),
        pieces:       sorted.map(m => ({
          satnum:  m.s.satnum,
          name:    m.s.name,
          epochMs: m.s.epochMs,
          raan:    +m.raan.toFixed(1),
          alt:     +m.alt.toFixed(0),
        })).slice(0, 50),  // cap piece list for JSON size
      };

      this.events.unshift(event);
      newCount++;

      // OPS event + SSE
      const who = parent ? `de ${parent.name} (${parent.satnum})` : `inconnu`;
      this.ctx.pushOpsEvent('fragmentation',
        `FRAGMENTATION détectée — parent ${who}, ${members.length} débris, alt ~${event.altMeanKm} km`,
        { eventId: event.id, debrisCount: members.length, parent: event.parent }
      );
      try { this.ctx.broadcastSSE('fragmentation', event); } catch (_) {}
    }

    // ── 6. Prune old events ────────────────────────────────────────────────────
    this.events = this.events.filter(e => e.epochMs > pruneCut);

    if (newCount > 0) {
      this._save();
      console.log(`[fragmentation] ${newCount} new fragmentation event(s) detected`);
    }

    return this.events;
  }

  // ── Find likely parent satellite ───────────────────────────────────────────────
  _findParent(allSats, refEl, eventEpochMs) {
    const altBand = refEl.altBand;
    const incMean = refEl.inc;

    // Active (non-debris) sats in same altitude/inclination region with epoch before event
    const candidates = allSats.filter(s => {
      if (DEBRIS_RE.test(s.name || '')) return false;
      if (!s.satrec) return false;
      if (s.epochMs && s.epochMs > eventEpochMs + DUP_WINDOW_MS) return false;
      try {
        const el = _extractEl(s);
        if (!el) return false;
        return Math.abs(el.altBand - altBand) <= 1
            && Math.abs(el.inc - incMean) <= INC_BAND_DEG * 2;
      } catch (_) { return false; }
    });

    if (candidates.length === 0) return null;

    // Closest epoch before the event
    return candidates.reduce((best, s) => {
      const bestDelta = Math.abs((best?.epochMs || 0) - eventEpochMs);
      const thisDelta = Math.abs((s.epochMs || 0) - eventEpochMs);
      return thisDelta < bestDelta ? s : best;
    }, null);
  }

  // ── New active objects (launch correlation) ────────────────────────────────────
  // Returns active (non-debris) objects that appeared in the catalog recently,
  // annotated with matching launches from launch service if available.
  getNewObjects(days = 14) {
    const now     = Date.now();
    const cutMs   = now - days * 86_400_000;
    const allSats = this.ctx.state.imagingTLEs || [];
    const histSvc = this.ctx.services.tleHistory;

    const newActive = allSats.filter(s => {
      if (DEBRIS_RE.test(s.name || '')) return false;
      if (!s.epochMs || s.epochMs < cutMs) return false;
      // "New" = only 1 TLE history entry (never updated)
      const hist = histSvc ? histSvc.getHistory(s.satnum) : [];
      return hist.length <= 1;
    });

    // Try to match each new object to an upcoming/recent launch
    const launches = this.ctx.state.launches?.upcoming || [];
    return newActive.map(s => {
      let matchedLaunch = null;
      if (s.satrec && launches.length > 0) {
        try {
          const el     = _extractEl(s);
          const launchWindowMs = s.epochMs;
          for (const l of launches) {
            if (!l.window_start) continue;
            const lMs = new Date(l.window_start).getTime();
            if (Math.abs(lMs - launchWindowMs) > 7 * 86_400_000) continue;
            // Check orbit class: LEO if alt < 2000, GEO if alt > 30000
            const orbitClass = (l.orbit_class || l.orbit || '').toUpperCase();
            if (el && el.alt < 2000 && (orbitClass.includes('LEO') || orbitClass.includes('LOW'))) {
              matchedLaunch = { name: l.name, window_start: l.window_start };
              break;
            }
            if (el && el.alt > 30000 && (orbitClass.includes('GEO') || orbitClass.includes('GSO'))) {
              matchedLaunch = { name: l.name, window_start: l.window_start };
              break;
            }
          }
        } catch (_) {}
      }
      return {
        satnum:          s.satnum,
        name:            s.name,
        epochMs:         s.epochMs,
        firstSeen:       new Date(s.epochMs || 0).toISOString(),
        altKm:           s.satrec ? +(_extractEl(s)?.alt || 0).toFixed(0) : null,
        incDeg:          s.satrec ? +(_extractEl(s)?.inc || 0).toFixed(2) : null,
        matchedLaunch,
      };
    }).sort((a, b) => (b.epochMs || 0) - (a.epochMs || 0));
  }

  // ── Public getters ────────────────────────────────────────────────────────────
  getAll()   { return this.events; }
  getStats() {
    const now = Date.now();
    return {
      total:   this.events.length,
      last30d: this.events.filter(e => e.epochMs > now - 30 * 86_400_000).length,
      last7d:  this.events.filter(e => e.epochMs > now - 7  * 86_400_000).length,
    };
  }

  // ── Persistence ───────────────────────────────────────────────────────────────
  _load() {
    try {
      if (fs.existsSync(this.FILE)) {
        const raw = JSON.parse(fs.readFileSync(this.FILE, 'utf8'));
        this.events = Array.isArray(raw.events) ? raw.events : [];
      }
    } catch (_) { this.events = []; }
  }

  _save() {
    try {
      fs.writeFileSync(this.FILE, JSON.stringify({ events: this.events }, null, 2));
    } catch (e) { console.warn('[fragmentation] Save failed:', e.message); }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _extractEl(sat) {
  if (!sat.satrec) return null;
  const n    = sat.satrec.no / 60;
  const sma  = Math.cbrt(MU / (n * n));
  const alt  = sma - R_EARTH;
  const inc  = sat.satrec.inclo * 180 / Math.PI;
  const raan = ((sat.satrec.nodeo * 180 / Math.PI) + 360) % 360;
  return {
    alt,  inc,  raan,
    altBand:  Math.round(alt  / ALT_BAND_KM)   * ALT_BAND_KM,
    incBand:  Math.round(inc  / INC_BAND_DEG)  * INC_BAND_DEG,
    raanBand: Math.round(raan / RAAN_BAND_DEG) * RAAN_BAND_DEG,
  };
}

function _mean(arr) {
  return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

module.exports = { FragmentationService };

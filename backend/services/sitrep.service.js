'use strict';
/**
 * backend/services/sitrep.service.js
 *
 * Auto-generated daily Situation Report (SITREP).
 *
 * Generated automatically at 06:00 UTC every day (via scheduler).
 * Can also be triggered manually via POST /api/sitrep/generate.
 *
 * Sections:
 *   1. threatLevel     — NOMINAL / ELEVATED / HIGH
 *   2. tleCatalog      — total sats, freshness, last refresh time
 *   3. maneuvers       — detections last 24h, HIGH severity events
 *   4. rpo             — suspects, inspector alerts, critical proximity
 *   5. constellations  — total detected, degraded/critical names
 *   6. weather         — Kp index, NOAA scales
 *   7. launches        — next 48h events
 *
 * Persisted to data/state/sitrep_latest.json.
 * Rolling archive in data/history/sitreps/ (30-day retention).
 *
 * API:
 *   GET  /api/sitrep            → latest SITREP
 *   GET  /api/sitrep/archive    → list of archived SITREPs
 *   POST /api/sitrep/generate   → force immediate generation
 */

const path = require('path');
const fs   = require('fs');

const ARCHIVE_DIR    = 'sitreps';   // relative to DATA_PATHS.history
const MAX_ARCHIVE    = 30;          // keep 30 daily reports
const STALE_TLE_DAYS = 7;          // TLE older than this = stale

class SitrepService {
  constructor(ctx) {
    this.ctx    = ctx;
    this.latest = null;
    this._archiveDir = path.join(ctx.DATA_PATHS.history, ARCHIVE_DIR);
    fs.mkdirSync(this._archiveDir, { recursive: true });
  }

  init() {
    this._loadLatest();
    console.log('[sitrep] SITREP service ready' + (this.latest ? ` (last: ${this.latest.generatedAt})` : ''));
  }

  // ── Generate a new SITREP ─────────────────────────────────────────────────────
  generate() {
    const state        = this.ctx.state;
    const maneuverSvc  = this.ctx.services.maneuver;
    const constellSvc  = this.ctx.services.constellation;
    const fragSvc      = this.ctx.services.fragmentation;
    const screeningSvc = this.ctx.services.screening;
    const webhookSvc   = this.ctx.services.webhook;

    const now      = new Date();
    const nowMs    = now.getTime();
    const last24Ms = nowMs - 86_400_000;
    const last48Ms = nowMs + 48 * 3_600_000;

    // ── 1. TLE catalog ──────────────────────────────────────────────────────────
    const tles       = state.imagingTLEs || [];
    const staleCutMs = nowMs - STALE_TLE_DAYS * 86_400_000;
    const freshCount = tles.filter(s => (s.epochMs || 0) > staleCutMs).length;
    const staleCount = tles.length - freshCount;

    // ── 2. Maneuvers last 24h ───────────────────────────────────────────────────
    let maneuvers24h = [], highManeuvers = [];
    if (maneuverSvc) {
      maneuvers24h  = maneuverSvc.getRecent(200).filter(m => new Date(m.ts).getTime() > last24Ms);
      highManeuvers = maneuvers24h.filter(m => m.severity === 'HIGH');
    }

    // ── 3. RPO ──────────────────────────────────────────────────────────────────
    const rpoSuspects  = state.rpo?.suspects        || [];
    const rpoProximity = (state.rpo?.proximityAlerts || []).filter(a => a.riskLevel >= 3);
    const inspectors   = rpoSuspects.filter(s => s.rpoFlag === 'INSPECTOR');

    // ── 4. Constellations ───────────────────────────────────────────────────────
    const constels         = constellSvc ? constellSvc.getAll() : [];
    const degradedConstels = constels.filter(c => c.status !== 'NOMINAL');

    // ── 5. Space weather ────────────────────────────────────────────────────────
    const kp           = state.weather?.kpNow || 0;
    const noaaScales   = state.weather?.noaaScales || { R: 0, S: 0, G: 0 };
    const weatherAlert = kp >= 5 || noaaScales.G >= 1 || noaaScales.S >= 1;

    // ── 6. Fragmentation events — split by recency (48h threshold) ──────────────
    // All events in last 7 days
    const fragEvents7d = fragSvc
      ? fragSvc.getAll().filter(e => {
          // Use detectedAt (ISO string) for recency; fall back to epochMs
          const detMs = e.detectedAt ? new Date(e.detectedAt).getTime() : (e.epochMs || 0);
          return detMs > nowMs - 7 * 86_400_000;
        })
      : [];
    // < 48h since detection → HIGH; ≥ 48h → ELEVATED
    const fragRecent = fragEvents7d.filter(e => {
      const detMs = e.detectedAt ? new Date(e.detectedAt).getTime() : (e.epochMs || 0);
      return nowMs - detMs < 48 * 3_600_000;
    });
    const fragOlder = fragEvents7d.filter(e => {
      const detMs = e.detectedAt ? new Date(e.detectedAt).getTime() : (e.epochMs || 0);
      return nowMs - detMs >= 48 * 3_600_000;
    });

    // ── 7. Local screening ──────────────────────────────────────────────────────
    const screeningStats   = screeningSvc ? screeningSvc.getStats() : null;
    const screeningResults = screeningSvc ? (screeningSvc.getResults ? screeningSvc.getResults() : []) : [];
    const maxPc = screeningResults.length > 0
      ? Math.max(...screeningResults.map(r => r.pc || 0))
      : 0;
    const topPairs = screeningResults
      .filter(r => (r.pc || 0) > 1e-5)
      .sort((a, b) => (b.pc || 0) - (a.pc || 0))
      .slice(0, 3)
      .map(r => ({ name1: r.name1, name2: r.name2, pc: r.pc, distKm: r.missDistKm }));
    const criticalPc = maxPc > 1e-4;

    // ── 8. Upcoming launches ────────────────────────────────────────────────────
    const launches48h = (state.launches?.upcoming || [])
      .filter(l => l.window_start && new Date(l.window_start).getTime() < last48Ms);

    // ── Threat level with explicit reasons ──────────────────────────────────────
    const reasons = [];

    // HIGH triggers
    if (highManeuvers.length > 0) {
      reasons.push({
        level:   'HIGH',
        source:  'MANEUVERS',
        text:    `${highManeuvers.length} HIGH-severity maneuver(s) in 24h`,
        details: highManeuvers.slice(0, 3).map(m => `${m.name || m.norad} Δa=${m.deltaA_km}km`),
      });
    }
    if (inspectors.length > 0) {
      reasons.push({
        level:   'HIGH',
        source:  'RPO',
        text:    `${inspectors.length} inspector satellite(s) detected`,
        details: inspectors.slice(0, 3).map(i => `${i.name1 || i.norad1} / ${i.name2 || i.norad2}`),
      });
    }
    if (fragRecent.length > 0) {
      reasons.push({
        level:   'HIGH',
        source:  'FRAGMENTATION',
        text:    `${fragRecent.length} fragmentation event(s) in last 48h`,
        details: fragRecent.map(f => `${f.parent?.name || 'Unknown'}: ${f.debrisCount} debris @ ${f.altMeanKm}km`),
      });
    }

    // ELEVATED triggers
    if (fragOlder.length > 0) {
      reasons.push({
        level:   'ELEVATED',
        source:  'FRAGMENTATION',
        text:    `${fragOlder.length} fragmentation event(s) in last 7d (>48h ago)`,
        details: fragOlder.map(f => f.parent?.name || 'Unknown'),
      });
    }
    if (maneuvers24h.length > 2) {
      reasons.push({
        level:  'ELEVATED',
        source: 'MANEUVERS',
        text:   `${maneuvers24h.length} maneuvers in 24h (threshold: 2)`,
      });
    }
    if (rpoProximity.length > 0) {
      reasons.push({
        level:   'ELEVATED',
        source:  'RPO',
        text:    `${rpoProximity.length} proximity alert(s) (risk ≥ 3)`,
        details: rpoProximity.slice(0, 3).map(r => `${r.name1 || r.norad1} / ${r.name2 || r.norad2}: ${r.distKm || r.missDistKm || '?'}km`),
      });
    }
    if (degradedConstels.length > 1) {
      reasons.push({
        level:   'ELEVATED',
        source:  'CONSTELLATIONS',
        text:    `${degradedConstels.length} constellations degraded`,
        details: degradedConstels.map(c => c.name),
      });
    }
    if (weatherAlert) {
      reasons.push({
        level:  'ELEVATED',
        source: 'WEATHER',
        text:   `Space weather alert: Kp=${kp}${noaaScales.G >= 1 ? ' G'+noaaScales.G : ''}${noaaScales.S >= 1 ? ' S'+noaaScales.S : ''}`,
      });
    }
    if (criticalPc) {
      reasons.push({
        level:   'ELEVATED',
        source:  'SCREENING',
        text:    `Critical conjunction: Pc=${maxPc.toExponential(1)}`,
        details: topPairs.map(p => `${p.name1}/${p.name2}: Pc=${p.pc.toExponential(1)}`),
      });
    }

    // Derive final threat level from highest reason
    const hasHigh     = reasons.some(r => r.level === 'HIGH');
    const hasElevated = reasons.some(r => r.level === 'ELEVATED');
    const threatLevel = hasHigh ? 'HIGH' : hasElevated ? 'ELEVATED' : 'NOMINAL';

    if (threatLevel === 'NOMINAL') {
      reasons.push({ level: 'NOMINAL', source: 'ALL', text: 'No active threats detected' });
    }

    // ── Assemble SITREP ─────────────────────────────────────────────────────────
    const sitrep = {
      generatedAt:  now.toISOString(),
      period: {
        start: new Date(last24Ms).toISOString(),
        end:   now.toISOString(),
      },
      threatLevel,
      reasons,   // explicit justification for every trigger

      tleCatalog: {
        total:       tles.length,
        fresh7d:     freshCount,
        staleCount,
        lastRefresh: state.imagingTLEsAt || null,
      },

      maneuvers: {
        last24h:      maneuvers24h.length,
        highSeverity: highManeuvers.length,
        events: maneuvers24h.slice(0, 10).map(m => ({
          norad:     m.norad,
          name:      m.name,
          type:      m.type,
          deltaA_km: m.deltaA_km,
          dvEst_ms:  m.dvEst_ms,
          severity:  m.severity,
          ts:        m.ts,
        })),
      },

      rpo: {
        suspects:          rpoSuspects.length,
        inspectorAlerts:   inspectors.length,
        criticalProximity: rpoProximity.length,
        inspectorNames:    inspectors.slice(0, 5).map(s => `${s.name1 || s.norad1} / ${s.name2 || s.norad2}`),
      },

      constellations: {
        total:         constels.length,
        nominal:       constels.filter(c => c.status === 'NOMINAL').length,
        degraded:      degradedConstels.length,
        degradedNames: degradedConstels.map(c => c.name),
      },

      weather: {
        kpIndex:    +kp,
        alert:      weatherAlert,
        scales:     noaaScales,
        lastUpdate: state.weather?.lastUpdated || null,
      },

      fragmentation: {
        last7d:    fragEvents7d.length,
        last48h:   fragRecent.length,
        events:    fragEvents7d.slice(0, 3).map(e => ({
          id:          e.id,
          detectedAt:  e.detectedAt,
          epoch:       e.epoch,
          debrisCount: e.debrisCount,
          parent:      e.parent,
          altMeanKm:   e.altMeanKm,
        })),
      },

      screening: screeningStats ? {
        pairsScreened: screeningStats.total,
        activeAlerts:  (screeningStats.critical || 0) + (screeningStats.high || 0),
        maxPc,
        topPairs,
        lastRun: screeningStats.lastRun,
      } : null,

      webhooks: webhookSvc ? {
        configured: webhookSvc.getAll().length,
        enabled:    webhookSvc.getAll().filter(w => w.enabled).length,
      } : null,

      launches: {
        next48h: launches48h.length,
        events:  launches48h.slice(0, 5).map(l => ({
          name:         l.name,
          window_start: l.window_start,
          orbit_class:  l.orbit_class || null,
          provider:     l.launch_service_provider?.name || null,
        })),
      },
    };

    // Persist
    this.latest = sitrep;
    this._saveLatest(sitrep);
    this._archive(sitrep);

    // Build ops-event message with top reason
    const topReason = reasons.find(r => r.level === threatLevel);
    const reasonText = topReason ? ` — ${topReason.source}: ${topReason.text}` : '';
    this.ctx.pushOpsEvent('sitrep',
      `SITREP généré — menace: ${threatLevel}${reasonText}`,
      { threatLevel }
    );

    try { this.ctx.broadcastSSE('sitrep', sitrep); } catch (_) {}

    console.log(`[sitrep] Generated: threatLevel=${threatLevel}${reasonText}`);
    return sitrep;
  }

  // ── Public getters ────────────────────────────────────────────────────────────
  getLatest()  { return this.latest; }

  listArchive() {
    // Primary: SQLite
    const db = this.ctx.db;
    if (db) {
      try {
        return db.getSitrepArchive().map(r => ({
          id:          r.id,
          generatedAt: r.generated_at,
          threatLevel: r.threat_level,
          // synthetic filename for backwards-compat with file-based routes
          file: `sitrep-${r.generated_at.slice(0, 19).replace(/[:.]/g, '-')}.json`,
        }));
      } catch (_) {}
    }
    // Fallback: file listing
    try {
      return fs.readdirSync(this._archiveDir)
        .filter(f => f.endsWith('.json'))
        .sort()
        .reverse()
        .map(f => ({
          file:        f,
          generatedAt: f.replace('sitrep-', '').replace('.json', ''),
        }));
    } catch (_) { return []; }
  }

  getArchived(idOrFile) {
    // Primary: SQLite by id (numeric)
    const db = this.ctx.db;
    if (db && /^\d+$/.test(String(idOrFile))) {
      try {
        const s = db.getSitrepById(Number(idOrFile));
        if (s) return s;
      } catch (_) {}
    }
    // Fallback: JSON file
    try {
      const safe = path.basename(String(idOrFile));
      return JSON.parse(fs.readFileSync(path.join(this._archiveDir, safe), 'utf8'));
    } catch (_) { return null; }
  }

  // ── Persistence ───────────────────────────────────────────────────────────────
  _loadLatest() {
    // Primary: SQLite
    const db = this.ctx.db;
    if (db) {
      try {
        const s = db.getLatestSitrep();
        if (s) { this.latest = s; return; }
      } catch (e) { console.warn('[sitrep] SQLite load failed:', e.message); }
    }
    // Fallback: JSON file
    try {
      const file = path.join(this.ctx.DATA_PATHS.state, 'sitrep_latest.json');
      if (fs.existsSync(file)) {
        this.latest = JSON.parse(fs.readFileSync(file, 'utf8'));
      }
    } catch (_) { this.latest = null; }
  }

  _saveLatest(sitrep) {
    // Primary: SQLite (inserts + prunes to 30 most recent)
    const db = this.ctx.db;
    if (db) {
      try { db.saveSitrep(sitrep); } catch (e) { console.warn('[sitrep] SQLite save failed:', e.message); }
    }
    // Backup: JSON file
    try {
      fs.writeFileSync(
        path.join(this.ctx.DATA_PATHS.state, 'sitrep_latest.json'),
        JSON.stringify(sitrep, null, 2)
      );
    } catch (_) {}
  }

  _archive(sitrep) {
    // SQLite archiving is handled by saveSitrep() in _saveLatest().
    // Keep JSON files as backup only.
    try {
      const stamp = sitrep.generatedAt.slice(0, 19).replace(/[:.]/g, '-');
      const file  = path.join(this._archiveDir, `sitrep-${stamp}.json`);
      fs.writeFileSync(file, JSON.stringify(sitrep, null, 2));
      const files = fs.readdirSync(this._archiveDir)
        .filter(f => f.endsWith('.json'))
        .sort();
      if (files.length > MAX_ARCHIVE) {
        for (const old of files.slice(0, files.length - MAX_ARCHIVE))
          fs.unlink(path.join(this._archiveDir, old), () => {});
      }
    } catch (e) { console.warn('[sitrep] Archive failed:', e.message); }
  }
}

module.exports = { SitrepService };

'use strict';
/**
 * backend/services/watchlist.service.js
 *
 * Configurable satellite watchlists for Space Domain Awareness.
 * Persisted to data/state/watchlist.json.
 *
 * A watchlist can match satellites by:
 *   - explicit NORAD IDs (satellites array)
 *   - name regex filter (filter.name_regex)
 *   - orbital filter (filter.inc: [center, tolerance_deg])
 *
 * Priorities: CRITICAL | HIGH | MEDIUM | LOW
 * Alert types: maneuver | conjunction | rpo | coverage_loss | constellation_health
 */
const path = require('path');
const fs   = require('fs');

class WatchlistService {
  constructor(ctx) {
    this.ctx  = ctx;
    this.FILE = path.join(ctx.DATA_PATHS.state, 'watchlist.json');
    this.watchlists = [];
  }

  init() {
    this._load();
    console.log(`[watchlist] ${this.watchlists.length} watchlist(s) loaded`);
  }

  // ── CRUD ──────────────────────────────────────────────────────────────────────
  getAll() { return this.watchlists; }

  get(name) {
    return this.watchlists.find(w => w.name === name) || null;
  }

  create(data) {
    if (!data?.name?.trim()) throw new Error('name is required');
    if (this.get(data.name)) throw new Error(`Watchlist "${data.name}" already exists`);
    const wl = {
      name:       data.name.trim(),
      description: data.description || '',
      priority:   _validatePriority(data.priority || 'LOW'),
      satellites: (data.satellites || []).map(String),
      filter:     data.filter || null,
      alerts:     data.alerts || ['maneuver', 'conjunction', 'rpo'],
      createdAt:  new Date().toISOString(),
    };
    this.watchlists.push(wl);
    this._save();
    this.ctx.pushOpsEvent('watchlist', `Watchlist créée : "${wl.name}" (${wl.priority})`);
    return wl;
  }

  update(name, data) {
    const idx = this.watchlists.findIndex(w => w.name === name);
    if (idx < 0) throw new Error(`Watchlist "${name}" not found`);
    const wl = { ...this.watchlists[idx], ...data, name, updatedAt: new Date().toISOString() };
    if (data.priority) wl.priority = _validatePriority(data.priority);
    if (data.satellites) wl.satellites = data.satellites.map(String);
    this.watchlists[idx] = wl;
    this._save();
    return wl;
  }

  delete(name) {
    const before = this.watchlists.length;
    this.watchlists = this.watchlists.filter(w => w.name !== name);
    if (this.watchlists.length === before) throw new Error(`Watchlist "${name}" not found`);
    this._save();
    this.ctx.pushOpsEvent('watchlist', `Watchlist supprimée : "${name}"`);
  }

  addSatellite(name, satnum) {
    const wl = this.get(name);
    if (!wl) throw new Error(`Watchlist "${name}" not found`);
    const s = String(satnum);
    if (!wl.satellites.includes(s)) { wl.satellites.push(s); this._save(); }
    return wl;
  }

  removeSatellite(name, satnum) {
    const wl = this.get(name);
    if (!wl) throw new Error(`Watchlist "${name}" not found`);
    wl.satellites = wl.satellites.filter(s => s !== String(satnum));
    this._save();
    return wl;
  }

  // ── Resolve a watchlist to actual satellite objects ───────────────────────────
  // Returns array of sat objects from state.imagingTLEs matching the watchlist spec.
  resolve(name) {
    const wl = this.get(name);
    if (!wl) return [];
    return this._filterSats(this.ctx.state.imagingTLEs || [], wl);
  }

  // Returns {name, priority, sats} for all watchlists — used by alert routing.
  resolveAll() {
    const all = this.ctx.state.imagingTLEs || [];
    return this.watchlists.map(wl => ({
      name:     wl.name,
      priority: wl.priority,
      alerts:   wl.alerts,
      sats:     this._filterSats(all, wl),
    }));
  }

  // Checks whether a NORAD ID belongs to at least one watchlist (for fast alert routing).
  getWatchlistsForNorad(norad) {
    const s = String(norad);
    const all = this.ctx.state.imagingTLEs || [];
    return this.watchlists.filter(wl => this._filterSats(all, wl).some(sat => sat.satnum === s));
  }

  // ── Internal ──────────────────────────────────────────────────────────────────
  _filterSats(all, wl) {
    const satnumSet = new Set((wl.satellites || []).map(String));
    const results   = new Map();   // deduplicate by satnum

    for (const sat of all) {
      // Direct NORAD match
      if (satnumSet.has(sat.satnum)) { results.set(sat.satnum, sat); continue; }
      if (!wl.filter) continue;

      // Name regex filter
      if (wl.filter.name_regex) {
        try {
          if (new RegExp(wl.filter.name_regex, 'i').test(sat.name)) {
            results.set(sat.satnum, sat); continue;
          }
        } catch (_) {}
      }

      // Inclination range filter [center_deg, tolerance_deg]
      if (wl.filter.inc && sat.satrec) {
        const incDeg = sat.satrec.inclo * 180 / Math.PI;
        const [center, tol] = wl.filter.inc;
        if (Math.abs(incDeg - center) <= (tol || 1)) {
          results.set(sat.satnum, sat);
        }
      }
    }
    return Array.from(results.values());
  }

  _load() {
    // Primary: SQLite
    const db = this.ctx.db;
    if (db) {
      try {
        this.watchlists = db.getWatchlists();
        return;
      } catch (e) {
        console.warn('[watchlist] SQLite load failed, falling back to JSON:', e.message);
      }
    }
    // Fallback: JSON file
    try {
      if (fs.existsSync(this.FILE)) {
        const raw = JSON.parse(fs.readFileSync(this.FILE, 'utf8'));
        this.watchlists = Array.isArray(raw) ? raw : [];
      }
    } catch (_) { this.watchlists = []; }
  }

  _save() {
    // Primary: SQLite
    const db = this.ctx.db;
    if (db) {
      try { db.saveWatchlists(this.watchlists); } catch (e) {
        console.warn('[watchlist] SQLite save failed:', e.message);
      }
    }
    // Backup: JSON file
    try {
      fs.writeFileSync(this.FILE, JSON.stringify(this.watchlists, null, 2));
    } catch (_) {}
  }
}

function _validatePriority(p) {
  const valid = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  return valid.includes(p?.toUpperCase()) ? p.toUpperCase() : 'LOW';
}

module.exports = { WatchlistService };

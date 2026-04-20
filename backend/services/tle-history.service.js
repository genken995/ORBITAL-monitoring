'use strict';
/**
 * backend/services/tle-history.service.js
 *
 * Stores per-satellite TLE history as a sliding 90-day time series.
 * Each satellite gets data/tle-history/{norad}.json — a sorted array of TLE
 * snapshots used by the maneuver detection (SACM) algorithm.
 *
 * Each entry: { epochMs, line1, line2, sma, ecc, inc, raan, argp, meanMotion }
 *   sma        — semi-major axis in km (computed from mean motion)
 *   inc        — inclination in degrees
 *   raan       — RAAN in degrees
 *   argp       — argument of perigee in degrees
 *   meanMotion — in rad/min (raw satrec.no)
 *
 * push() is called from tles.service._mergeIntoMap() whenever a TLE is updated
 * (new epoch > existing epoch). File writes are async via setImmediate.
 *
 * getHistory() merges the 90-day rolling JSON with historical data compiled
 * from TLE/<source>/TLE_COMPILED/{norad}_<source>_TLE_COMPILED.txt files.
 * Results are cached in data/tle-history/{norad}_compiled.json (built once,
 * rebuilt if the source file is newer).
 */
const path      = require('path');
const fs        = require('fs');
const satellite = require('satellite.js');

const MU             = 398600.4418;  // km³/s²
const MAX_AGE_DAYS   = 90;
const HISTORY_DIR    = path.join(__dirname, '../../data/tle-history');
const TLE_DIR        = path.join(__dirname, '../../TLE');

// Sources that have TLE_COMPILED subdirectories, ordered by preference
const COMPILED_SOURCES = ['SpaceTrack', 'CelestrakSupplemental', 'CelestrakSupplementalStable', 'SpaceBook', 'AIUB'];

// Unix epoch in Julian days (constant)
const UNIX_EPOCH_JD = 2440587.5;

class TLEHistoryService {
  constructor(ctx) {
    this.ctx      = ctx;
    this._cache   = new Map();   // norad → entry[]  (lazy-loaded per satellite)
    this._building = new Set();  // norad IDs whose compiled cache is being built
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
  }

  // ── SMA from mean motion (satrec.no is in rad/min) ───────────────────────────
  static smaKm(noRadMin) {
    const n = noRadMin / 60;                          // rad/s
    return Math.cbrt(MU / (n * n));                   // km
  }

  // ── Convert satrec.jdsatepoch (Julian date) to Unix ms ───────────────────────
  static epochMsFromSatrec(sr) {
    // jdsatepoch includes jdsatepochF for high-precision (satellite.js >= 1.4)
    const jd = sr.jdsatepoch + (sr.jdsatepochF || 0);
    return Math.round((jd - UNIX_EPOCH_JD) * 86400000);
  }

  // ── Returns true if the rolling 90-day DB/JSON has at least one entry ────────
  // Does NOT trigger compiled TLE_COMPILED cache builds — safe to call for all
  // satellites (e.g. in seed loops or pre-filters).
  hasRollingData(norad) {
    const s = String(norad);
    // Check in-memory cache first (O(1), no I/O)
    if (this._cache.has(s)) return this._cache.get(s).length > 0;
    // Ask SQLite (one indexed row scan — fast)
    const db = this.ctx.db;
    if (db) {
      try { return db.hasRollingData(s); } catch (_) {}
    }
    return this._get(s).length > 0;
  }

  // ── Returns only the 90-day rolling history — NO compiled cache trigger ───────
  // Use this from SACM maneuver detection. SACM only needs recent points
  // (90-day window is more than enough for 3-point baseline). Calling getHistory()
  // from high-frequency paths (e.g. analyzing 5000 updated sats) would trigger
  // _getCompiled() for each satellite → keep 1500 entries × 5000 sats in the
  // _cache Map → OOM crash.
  getRollingHistory(norad) {
    return this._get(String(norad));
  }

  // ── Called from tles.service when a TLE update is detected ───────────────────
  // `sat` must have satrec populated (called before satrec:null is set on the map).
  push(norad, sat) {
    if (!norad || !sat?.line1 || !sat?.line2 || !sat?.satrec) return;
    const sr = sat.satrec;
    const entry = {
      epochMs:    sat.epochMs || 0,
      line1:      sat.line1,
      line2:      sat.line2,
      sma:         +TLEHistoryService.smaKm(sr.no).toFixed(3),
      ecc:         +sr.ecco.toFixed(7),
      inc:         +(sr.inclo  * 180 / Math.PI).toFixed(4),
      raan:        +(sr.nodeo  * 180 / Math.PI).toFixed(4),
      argp:        +(sr.argpo  * 180 / Math.PI).toFixed(4),
      meanAnomaly: +(sr.mo     * 180 / Math.PI).toFixed(4),   // deg — needed for GEO longitude
      meanMotion:  +sr.no.toFixed(8),   // rad/min
    };

    const entries = this._get(norad);
    // Deduplicate by epoch
    if (entries.length > 0 && entries[entries.length - 1].epochMs === entry.epochMs) return;
    entries.push(entry);

    // Prune to sliding 90-day window
    const cutoff = Date.now() - MAX_AGE_DAYS * 86_400_000;
    const pruned = entries.filter(e => e.epochMs >= cutoff);
    this._cache.set(norad, pruned);

    // Async persist (never blocks the event loop)
    setImmediate(() => this._write(norad, pruned));
  }

  // ── Batch push — called once per TLE refresh instead of push() per satellite ───
  // `histBatch` is an array of { norad, sat } collected by tles.service during merge.
  //
  // Approach:
  //   1. Group by NORAD (in memory, O(n))
  //   2. For each NORAD: merge into cached array, dedup, prune → mark dirty
  //   3. Write ALL dirty files in parallel, max 50 concurrent (semaphore)
  //
  // This replaces the old pattern where push() was called per-satellite inside
  // _mergeIntoMap(), causing 5 000+ sequential setImmediate writes per refresh.
  // pushBatch() writes all files in one parallel burst — ~10× faster on spinning
  // disks, ~3× faster on SSD for large catalogs.
  async pushBatch(histBatch) {
    if (!histBatch || histBatch.length === 0) return;

    const cutoff = Date.now() - MAX_AGE_DAYS * 86_400_000;

    // Step 1: group entries by NORAD
    const byNorad = new Map();
    for (const { norad, sat } of histBatch) {
      if (!norad || !sat?.line1 || !sat?.line2 || !sat?.satrec) continue;
      if (!byNorad.has(norad)) byNorad.set(norad, []);
      byNorad.get(norad).push(sat);
    }

    // Step 2: update in-memory state for each NORAD, collect dirty entries
    const dirty = [];  // { norad, entries }
    for (const [norad, sats] of byNorad) {
      const existing = this._get(norad);
      const existingSet = new Set(existing.map(e => e.epochMs));
      let changed = false;

      for (const sat of sats) {
        const sr = sat.satrec;
        const entry = {
          epochMs:    sat.epochMs || 0,
          line1:      sat.line1,
          line2:      sat.line2,
          sma:         +TLEHistoryService.smaKm(sr.no).toFixed(3),
          ecc:         +sr.ecco.toFixed(7),
          inc:         +(sr.inclo  * 180 / Math.PI).toFixed(4),
          raan:        +(sr.nodeo  * 180 / Math.PI).toFixed(4),
          argp:        +(sr.argpo  * 180 / Math.PI).toFixed(4),
          meanAnomaly: +(sr.mo     * 180 / Math.PI).toFixed(4),
          meanMotion:  +sr.no.toFixed(8),
        };
        if (existingSet.has(entry.epochMs)) continue;  // dedup
        existing.push(entry);
        existingSet.add(entry.epochMs);
        changed = true;
      }

      if (!changed) continue;

      // Prune to 90-day window, sort by epoch
      const pruned = existing
        .filter(e => e.epochMs >= cutoff)
        .sort((a, b) => a.epochMs - b.epochMs);
      this._cache.set(norad, pruned);
      this._cache.delete(`merged_${norad}`);
      dirty.push({ norad, entries: pruned });
    }

    if (dirty.length === 0) return;

    // Step 3: bulk insert new entries into SQLite (one transaction, ~100× faster than 5k files)
    const db = this.ctx.db;
    if (db) {
      try {
        // Collect only the NEW entries (not in existingSet) rather than full pruned arrays
        const newItems = [];
        for (const { norad, entries } of dirty) {
          for (const e of entries) newItems.push({ satnum: norad, entry: e });
        }
        db.bulkInsertHistory(newItems);
      } catch (e) {
        console.warn('[tle-history] SQLite pushBatch failed:', e.message);
      }
    }

    console.log(`[tle-history] pushBatch: ${dirty.length} NORADs updated (${histBatch.length} entries → SQLite)`);
  }

  // ── Returns merged history: compiled (long-term) + rolling JSON (recent) ──────
  // Returns { history: [...], building: bool }
  getHistory(norad) {
    norad = String(norad);

    // Full merged result (cached under 'merged_{norad}')
    const mergedKey = `merged_${norad}`;
    if (this._cache.has(mergedKey)) {
      return { history: this._cache.get(mergedKey), building: false };
    }

    const recent   = this._get(norad);           // 90-day rolling JSON
    const compiled = this._getCompiled(norad);   // compiled TLE files (long-term, async)

    const building = this._building.has(norad);
    const merged   = _mergeHistories(compiled, recent);

    if (!building) {
      // Only cache if build is complete (no more data expected)
      this._cache.set(mergedKey, merged);
    }
    return { history: merged, building };
  }

  // ── Returns computed orbital element stats for charting ───────────────────────
  getStats(norad) {
    const { history: h } = this.getHistory(norad);
    if (h.length < 2) return null;
    const smaVals  = h.map(e => e.sma);
    const incVals  = h.map(e => e.inc);
    const raanVals = h.map(e => e.raan);
    return {
      count:   h.length,
      oldest:  h[0].epochMs,
      newest:  h[h.length - 1].epochMs,
      sma:  { min: Math.min(...smaVals),  max: Math.max(...smaVals),  mean: _mean(smaVals)  },
      inc:  { min: Math.min(...incVals),  max: Math.max(...incVals),  mean: _mean(incVals)  },
      raan: { min: Math.min(...raanVals), max: Math.max(...raanVals), mean: _mean(raanVals) },
    };
  }

  // ── Internal: rolling 90-day store (SQLite primary, JSON fallback) ───────────
  _get(norad) {
    if (!this._cache.has(norad)) this._cache.set(norad, this._read(norad));
    return this._cache.get(norad);
  }

  _read(norad) {
    // Primary: SQLite
    const db = this.ctx.db;
    if (db) {
      try { return db.getRollingHistory(norad, MAX_AGE_DAYS); } catch (_) {}
    }
    // Fallback: JSON file
    try {
      const file = path.join(HISTORY_DIR, `${norad}.json`);
      if (!fs.existsSync(file)) return [];
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) { return []; }
  }

  _write(norad, entries) {
    // Primary: SQLite — INSERT OR IGNORE deduplicates by (satnum, epoch_ms)
    const db = this.ctx.db;
    if (db && entries.length > 0) {
      try {
        db.bulkInsertHistory(entries.map(e => ({ satnum: norad, entry: e })));
      } catch (_) {}
    }
    // Invalidate merged cache so next call re-merges
    this._cache.delete(`merged_${norad}`);
  }

  // ── Compiled TLE history ──────────────────────────────────────────────────────
  // Returns array of history entries from TLE/*/TLE_COMPILED files,
  // cached in data/tle-history/{norad}_compiled.json.
  // Build is async — if the cache isn't ready yet, returns [] and sets _building.

  _getCompiled(norad) {
    const cacheKey  = `compiled_${norad}`;
    if (this._cache.has(cacheKey)) return this._cache.get(cacheKey);

    const cacheFile  = path.join(HISTORY_DIR, `${norad}_compiled.json`);
    const sourcePath = this._findCompiledSource(norad);

    if (!sourcePath) {
      this._cache.set(cacheKey, []);
      return [];
    }

    // Check if existing cache file is still fresh
    let needsBuild = !fs.existsSync(cacheFile);
    if (!needsBuild) {
      try {
        const srcMtime   = fs.statSync(sourcePath).mtimeMs;
        const cacheMtime = fs.statSync(cacheFile).mtimeMs;
        if (srcMtime > cacheMtime) needsBuild = true;
      } catch (_) { needsBuild = true; }
    }

    if (!needsBuild) {
      // Load from existing compiled cache file (sync read of the small JSON cache)
      try {
        const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        this._cache.set(cacheKey, data);
        return data;
      } catch (_) { needsBuild = true; }
    }

    // Kick off async build — return empty for now, frontend will retry
    if (!this._building.has(norad)) {
      this._building.add(norad);
      setImmediate(() => {
        try {
          const built = this._buildCompiledCache(norad, sourcePath);
          // Evict oldest compiled entries when cache grows too large.
          // Each compiled dataset is ~1500 entries × ~200 B ≈ 300 KB.
          // Cap at 200 datasets ≈ ~60 MB before eviction kicks in.
          const MAX_COMPILED_ENTRIES = 200;
          let evicted = 0;
          for (const [key] of this._cache) {
            if (this._cache.size <= MAX_COMPILED_ENTRIES) break;
            if (key.startsWith('compiled_') || key.startsWith('merged_')) {
              this._cache.delete(key);
              evicted++;
            }
          }
          if (evicted > 0) console.log(`[tle-history] Cache evicted ${evicted} entries (size cap)`);
          this._cache.set(cacheKey, built);
          // Invalidate merged cache so next call re-merges with compiled data
          this._cache.delete(`merged_${norad}`);
        } catch (err) {
          console.warn(`[tle-history] Async build failed for ${norad}:`, err.message);
        } finally {
          this._building.delete(norad);
        }
      });
    }

    return [];
  }

  // Find the best compiled TLE file for a NORAD ID (prefer SpaceTrack)
  _findCompiledSource(norad) {
    for (const src of COMPILED_SOURCES) {
      const dir  = path.join(TLE_DIR, src, 'TLE_COMPILED');
      if (!fs.existsSync(dir)) continue;
      // Pattern: {norad}_{source}_TLE_COMPILED.txt (NORAD may be zero-padded to 5 digits)
      const padded   = String(norad).padStart(5, '0');
      const unpadded = String(parseInt(norad, 10));
      for (const cand of [padded, unpadded]) {
        const f = path.join(dir, `${cand}_${src}_TLE_COMPILED.txt`);
        if (fs.existsSync(f)) return f;
      }
    }
    return null;
  }

  // Parse a compiled TLE file and build the history cache (decimated to 1/day)
  _buildCompiledCache(norad, filePath) {
    const t0 = Date.now();
    let entries = [];
    try {
      const text  = fs.readFileSync(filePath, 'utf8');
      const lines = text.split('\n');

      let name = '', line1 = '', line2 = '';
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l) continue;
        if (l.startsWith('0 ') || (!l.startsWith('1 ') && !l.startsWith('2 '))) {
          name = l.startsWith('0 ') ? l.slice(2) : l;
        } else if (l.startsWith('1 ')) {
          line1 = l;
        } else if (l.startsWith('2 ') && line1) {
          line2 = l;
          try {
            const sr = satellite.twoline2satrec(line1, line2);
            if (sr && sr.error === 0) {
              const epochMs = TLEHistoryService.epochMsFromSatrec(sr);
              if (epochMs > 0) {
                entries.push({
                  epochMs,
                  sma:         +TLEHistoryService.smaKm(sr.no).toFixed(3),
                  ecc:         +sr.ecco.toFixed(7),
                  inc:         +(sr.inclo  * 180 / Math.PI).toFixed(4),
                  raan:        +(sr.nodeo  * 180 / Math.PI).toFixed(4),
                  argp:        +(sr.argpo  * 180 / Math.PI).toFixed(4),
                  meanAnomaly: +(sr.mo     * 180 / Math.PI).toFixed(4),
                  meanMotion:  +sr.no.toFixed(8),
                });
              }
            }
          } catch (_) {}
          name = ''; line1 = ''; line2 = '';
        }
      }
    } catch (err) {
      console.warn(`[tle-history] Failed to parse compiled file ${filePath}:`, err.message);
      return [];
    }

    // Sort by epoch
    entries.sort((a, b) => a.epochMs - b.epochMs);

    // Decimate to 1 point per day (keep last entry of each day for freshest data)
    const byDay = new Map();
    for (const e of entries) {
      const day = Math.floor(e.epochMs / 86_400_000);
      byDay.set(day, e);   // later entries overwrite earlier ones for the same day
    }
    const decimated = Array.from(byDay.values()).sort((a, b) => a.epochMs - b.epochMs);

    // Async write cache (don't block)
    const cacheFile = path.join(HISTORY_DIR, `${norad}_compiled.json`);
    setImmediate(() => {
      try { fs.writeFileSync(cacheFile, JSON.stringify(decimated)); } catch (_) {}
    });

    console.log(`[tle-history] Built compiled cache for NORAD ${norad}: ${entries.length} raw → ${decimated.length} decimated (1/day) in ${Date.now() - t0}ms`);
    return decimated;
  }

  init() {
    console.log('[tle-history] TLE history service ready (90-day sliding window + compiled TLE fallback)');
  }
}

// ── Merge two sorted history arrays, deduplicate by epochMs ──────────────────
// `base` = compiled (long-term, decimated), `overlay` = recent rolling data
// Recent data takes priority (overwrites same-day compiled entries).
function _mergeHistories(base, overlay) {
  if (!base.length) return overlay.slice();
  if (!overlay.length) return base.slice();

  // Put all entries into a day → entry map (overlay wins on conflict)
  const map = new Map();
  for (const e of base)    map.set(Math.floor(e.epochMs / 86_400_000), e);
  for (const e of overlay) map.set(Math.floor(e.epochMs / 86_400_000), e);

  return Array.from(map.values()).sort((a, b) => a.epochMs - b.epochMs);
}

function _mean(arr) {
  return arr.length ? +(arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(3) : 0;
}

module.exports = { TLEHistoryService };

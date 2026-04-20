'use strict';
/**
 * backend/services/tles.service.js
 * TLE orchestrator — local-first, SpaceTrack additive.
 *
 * Fixes applied (see CRITIQUE_DIAGNOSTIC_TLE.md):
 *  P1  refresh() uses additive merge, never replaces the catalog
 *  P3  refreshAll() uses a single persistent Map — one Array→Map at start, one Map→Array at end
 *  P4  _computeSinceIso() ignores future epochs + 14-day floor → no spurious empty responses
 *  P5  _isValidEpoch() rejects TLEs with aberrant epochs (> 24h future / > 1 year past)
 *  P6  _loadAllLocalTLEFiles() skips disk reads when TEMP_* mtimes are unchanged
 *  P7  _mergeIntoMap() sets satrec:null on update; _rebuildMissingSatrecs() lazily refills
 *  P8  _writeCache() refuses to write if count drops below 80% of last known count
 */
const path      = require('path');
const fs        = require('fs');
const stClient  = require('../../lib/providers/spacetrack-client');
const ctClient  = require('../../lib/providers/celestrak-client');
const utils     = require('../../lib/spacetrack-utils');
const satellite = require('satellite.js');
const { isManoeuvrable } = require('../../lib/orbital-utils');
const { scoreCapability, scoreOrigin } = require('../../lib/threat-matrix');

const TLE_DIR       = path.join(__dirname, '../../TLE');
const CACHE_MAX_AGE = 24 * 3_600_000; // 24 h

class TLEService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE        = path.join(ctx.DATA_PATHS.cache, 'imaging_tles.json');
    this.CT_STAMP_FILE     = path.join(ctx.DATA_PATHS.cache, 'celestrak_last_fetch.json');
    this._lastLocalMtimes  = null;   // P6: mtime fingerprint for file-change detection
    this._lastCacheCount   = 0;      // P8: shrinkage guard baseline
    this._searchIndex      = null;   // pre-built lowercase index for fast /api/tles/search
  }

  // ── P4 / P5: Epoch validation ─────────────────────────────────────────────────
  // TLE epochs that are more than 24 h in the future or more than 1 year in the
  // past are almost certainly parsing errors or corrupted lines.
  _isValidEpoch(epochMs) {
    if (!epochMs) return false;
    const now = Date.now();
    return epochMs > (now - 365 * 86_400_000) && epochMs < (now + 24 * 3_600_000);
  }

  // ── P4: Safe sinceIso for SpaceTrack incremental fetch ────────────────────────
  // Only considers past epochs (ignores future-dated corrupted TLEs).
  // Floor of 14 days prevents massive downloads when the catalog is stale.
  // Margin of 2 h accounts for SpaceTrack publication latency.
  _computeSinceIso(map) {
    const now = Date.now();
    let newestValidMs = 0;
    for (const [, sat] of map) {
      const ep = sat.epochMs || 0;
      if (ep > newestValidMs && ep <= now) newestValidMs = ep;
    }
    if (newestValidMs === 0) newestValidMs = now - 7 * 86_400_000;  // fallback: 7 days
    const sinceMs = Math.max(newestValidMs - 2 * 3_600_000, now - 14 * 86_400_000);
    return new Date(sinceMs).toISOString().slice(0, 10);
  }

  // ── P3 / P5 / P7: In-place Map merge ─────────────────────────────────────────
  // Mutates `map` directly — avoids repeated Array→Map conversions.
  // Rejects corrupted epochs (P5). Sets satrec:null on updated entries so it is
  // rebuilt lazily by _getSatrec() before use (P7).
  // When `trackHistory:true`, collects updated TLEs into `histBatch` (returned)
  // for the caller to pass to tleHistory.pushBatch() once after all merges.
  // Direct push() calls were removed: batching all writes in one parallel burst
  // is 3–10× faster than per-satellite setImmediate writes.
  _mergeIntoMap(map, incoming, { addNew = false, trackHistory = false } = {}) {
    let added = 0, updated = 0, unchanged = 0, skipped = 0, rejected = 0;
    const updatedNorads = new Set();
    const histBatch = [];  // collected for tleHistory.pushBatch()
    for (const sat of incoming) {
      if (!sat || !sat.satnum) continue;
      if (sat.epochMs && !this._isValidEpoch(sat.epochMs)) { rejected++; continue; }
      const existing = map.get(sat.satnum);
      if (!existing) {
        if (addNew) { map.set(sat.satnum, sat); added++; }
        else skipped++;
      } else if ((sat.epochMs || 0) > (existing.epochMs || 0)) {
        // Collect for history — only manoeuvrable satellites.
        // Debris/rocket-bodies would fill 20 000+ useless history files and
        // generate false-positive maneuver detections from atmospheric drag.
        if (trackHistory && sat.satrec && isManoeuvrable(existing)) {
          histBatch.push({ norad: sat.satnum, sat });
        }
        // Preserve enrichment metadata; satrec will be rebuilt lazily (P7)
        // Invalidate pre-computed threat statics so _precomputeThreatStatics() refreshes them
        map.set(sat.satnum, {
          ...existing,
          line1:     sat.line1,
          line2:     sat.line2,
          epochMs:   sat.epochMs,
          satrec:    null,   // P7: rebuilt by _rebuildMissingSatrecs() after all merges
          name:      sat.name !== `SAT-${sat.satnum}` ? sat.name : (existing.name || sat.name),
          _threatCap: null,  // P1-critique: stale after TLE update
          _threatOrg: null,
        });
        updated++;
        updatedNorads.add(sat.satnum);
      } else {
        unchanged++;
      }
    }
    const parts = [`+${added} new`, `~${updated} updated`, `${unchanged} unchanged`];
    if (skipped)  parts.push(`${skipped} skipped (no NORAD match)`);
    if (rejected) parts.push(`${rejected} rejected (bad epoch)`);
    console.log(`[tles] Merge into map: ${parts.join(', ')} → ${map.size} total`);
    return { added, updated, unchanged, skipped, rejected, updatedNorads, histBatch };
  }

  // ── P7: Lazy satrec rebuild ───────────────────────────────────────────────────
  // Rebuilds satrec from line1/line2 on demand (for use outside the SGP4 worker).
  _getSatrec(sat) {
    if (!sat.satrec && sat.line1 && sat.line2) {
      try { sat.satrec = satellite.twoline2satrec(sat.line1, sat.line2); } catch (_) {}
    }
    return sat.satrec;
  }

  // Rebuilds all missing satrecs after a batch merge (P7).
  _rebuildMissingSatrecs() {
    let rebuilt = 0;
    for (const sat of (this.ctx.state.imagingTLEs || [])) {
      if (!sat.satrec) { this._getSatrec(sat); if (sat.satrec) rebuilt++; }
    }
    if (rebuilt > 0) console.log(`[tles] Rebuilt ${rebuilt} satrec objects after merge`);
  }

  // ── P1 (critique): Pre-compute static threat components ─────────────────────
  // scoreCapability and scoreOrigin are pure functions of catalog metadata:
  // they never change between refreshes, so computing them at 1 Hz in the worker
  // is wasteful. Pre-compute once at catalog load/merge and cache on the sat object.
  _precomputeThreatStatics() {
    let n = 0;
    for (const sat of (this.ctx.state.imagingTLEs || [])) {
      if (sat._threatCap == null) { sat._threatCap = scoreCapability(sat); n++; }
      if (sat._threatOrg == null) { sat._threatOrg = scoreOrigin(sat); n++; }
    }
    if (n > 0) console.log(`[tles] Pre-computed ${n / 2} static threat scores (cap+org)`);
  }

  // ── P6: Local TEMP_* file loader with mtime-based skip ───────────────────────
  // Returns [] (no-op) when all TEMP_* files are unchanged since last read.
  // Prevents 4 useless multi-MB disk reads per day during the 6h auto-refresh.
  _loadAllLocalTLEFiles({ force = false } = {}) {
    let fileNames = [];
    try {
      fileNames = fs.readdirSync(TLE_DIR)
        .filter(f => f.startsWith('TEMP_') && f.endsWith('_latest_TLE_for_all.txt'));
    } catch (e) {
      console.warn('[tles] Cannot list TLE dir:', e.message);
      return [];
    }
    if (!fileNames.length) {
      console.warn('[tles] No TEMP_*_latest_TLE_for_all.txt files found in TLE/');
      return [];
    }

    // P6: build an mtime fingerprint and skip re-read if nothing changed
    let currentMtimes = null;
    try {
      currentMtimes = fileNames
        .map(f => `${f}:${fs.statSync(path.join(TLE_DIR, f)).mtimeMs}`)
        .join('|');
    } catch (_) {}

    if (!force && currentMtimes && currentMtimes === this._lastLocalMtimes) {
      console.log('[tles] Local TLE files unchanged — skipping re-read');
      return [];
    }
    this._lastLocalMtimes = currentMtimes;

    const PRIORITY = ['SpaceTrack', 'CelestrakSupplementalStable', 'CelestrakSupplemental',
                      'SpaceBook', 'AIUB', 'MacCant'];
    fileNames.sort((a, b) => {
      const ia = PRIORITY.findIndex(k => a.includes(k));
      const ib = PRIORITY.findIndex(k => b.includes(k));
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    const best = new Map();
    let rawTotal = 0;
    for (const name of fileNames) {
      const p = path.join(TLE_DIR, name);
      try {
        const text = fs.readFileSync(p, 'utf8');
        const sats = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
        rawTotal += sats.length;
        let added = 0, upd = 0;
        for (const sat of sats) {
          const prev = best.get(sat.satnum);
          if (!prev) { best.set(sat.satnum, sat); added++; }
          else if ((sat.epochMs || 0) > (prev.epochMs || 0)) { best.set(sat.satnum, sat); upd++; }
        }
        console.log(`[tles] ${name}: ${sats.length} entries, +${added} new, ~${upd} updated → ${best.size} unique`);
      } catch (e) {
        console.warn(`[tles] Cannot parse ${name}: ${e.message}`);
      }
    }
    const result = Array.from(best.values());
    console.log(`[tles] Local files total: ${rawTotal} raw → ${result.length} unique NORADs`);
    return result;
  }

  // ── Disk/DB cache ─────────────────────────────────────────────────────────────
  _readCache() {
    // Primary: SQLite (fast, indexed, no large JSON parse)
    const db = this.ctx.db;
    if (db) {
      try {
        const rows = db.getAllSatellites();
        if (rows.length > 0) {
          // Rebuild satrecs lazily after load
          const sats = rows.filter(s => s.line1 && s.line2);
          if (sats.length > 0) {
            // Determine staleness from last update_at in DB
            const lastUpdated = db.db.prepare('SELECT MAX(updated_at) AS t FROM satellites').get()?.t;
            const savedAt = lastUpdated ? new Date(lastUpdated) : null;
            const ageMs   = savedAt ? Date.now() - savedAt.getTime() : Infinity;
            this._lastCacheCount = sats.length;
            console.log(`[tles] ${sats.length} TLEs from SQLite (${Math.round(ageMs / 3_600_000)}h old)`);
            return { sats, savedAt, isStale: ageMs > CACHE_MAX_AGE, ageHours: Math.round(ageMs / 3_600_000) };
          }
        }
      } catch (e) {
        console.warn('[tles] SQLite read failed, falling back to JSON:', e.message);
      }
    }
    // Fallback: JSON file (used only when DB is empty / on first run without migration)
    try {
      if (!fs.existsSync(this.CACHE_FILE)) return null;
      const raw     = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
      const savedAt = raw.savedAt ? new Date(raw.savedAt) : null;
      const ageMs   = savedAt ? Date.now() - savedAt.getTime() : Infinity;
      const sats    = (raw.sats || []).map(s => {
        if (!s || !s.line1 || !s.line2) return null;
        try { return { ...s, satrec: satellite.twoline2satrec(s.line1, s.line2) }; }
        catch (_) { return null; }
      }).filter(Boolean);
      if (!sats.length) return null;
      this._lastCacheCount = sats.length;
      return { sats, savedAt, isStale: ageMs > CACHE_MAX_AGE, ageHours: Math.round(ageMs / 3_600_000) };
    } catch (_) { return null; }
  }

  // P8: Shrinkage guard — refuse to persist a catalog that lost >20% of entries.
  _writeCache(sats) {
    const count = sats.length;
    if (this._lastCacheCount > 0 && count < this._lastCacheCount * 0.8) {
      const lost = this._lastCacheCount - count;
      console.error(
        `[tles] REFUSING cache write: catalog shrank ${this._lastCacheCount} → ${count} `
        + `(${lost} satellites lost). Existing cache preserved.`
      );
      this.ctx.pushOpsEvent('error',
        `Cache TLE non sauvegardé — perte suspecte de ${lost} satellites`
      );
      return;
    }
    // Primary: SQLite (upsert — only updates rows with newer epoch)
    const db = this.ctx.db;
    if (db) {
      try {
        db.upsertSatellites(sats);
        this._lastCacheCount = count;
        console.log(`[tles] ${count} TLEs upserted to SQLite`);
      } catch (e) {
        console.warn('[tles] SQLite write failed:', e.message);
      }
    }
    // Secondary: JSON file (kept as backup so imaging_tles.json stays in sync)
    try {
      fs.writeFileSync(this.CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        count,
        sats:    sats.map(({ satrec: _, ...s }) => s),
      }));
    } catch (e) {
      console.warn('[tles] JSON cache write failed:', e.message);
    }
  }

  // ── Progress broadcast ────────────────────────────────────────────────────────
  _setProgress(status, source, pct, count) {
    const { state, broadcastSSE } = this.ctx;
    state.tleRefresh = { status, source: source || null, pct: pct || 0, count: count || 0, ts: Date.now() };
    try {
      if (typeof broadcastSSE === 'function')
        broadcastSSE('tleProgress', { ...state.tleRefresh, quota: stClient.getDailyQuota() });
    } catch (_) {}
  }

  // ── Startup / periodic refresh (every 6 h) ───────────────────────────────────
  async refresh(force = false) {
    const { state, providerOk } = this.ctx;
    if (state.tleRefresh?.status === 'refreshing') return;

    try {
      // Step 1 — load JSON cache for instant startup availability
      if (!state.imagingTLEs) {
        const cached = this._readCache();
        if (cached) {
          state.imagingTLEs   = cached.sats;
          state.imagingTLEsAt = cached.savedAt;
          console.log(`[tles] ${cached.sats.length} TLEs from cache (${cached.ageHours}h old)`);
          this._triggerEnrich();
          this._rebuildMissingSatrecs();   // P7: SQLite rows have no satrec — build them now
          if (!force && !cached.isStale) {
            this._setProgress('idle', 'cache', 100, cached.sats.length);
            return;
          }
          console.log('[tles] Cache stale — merging local TLE files…');
        }
      }

      // Step 2 — P1: additive merge of local TEMP_* files (never replace the catalog)
      this._setProgress('fetching', 'local', 20);
      const local = this._loadAllLocalTLEFiles();   // P6: returns [] if files unchanged

      if (local.length > 0) {
        const map = new Map((state.imagingTLEs || []).map(s => [s.satnum, s]));
        this._mergeIntoMap(map, local, { addNew: true });
        state.imagingTLEs   = Array.from(map.values());
        state.imagingTLEsAt = new Date();
        this._rebuildMissingSatrecs();   // P7
        this._precomputeThreatStatics(); // P1-critique
        this._setProgress('saving', 'local', 85);
        this._writeCache(state.imagingTLEs);
        this._triggerEnrich();
        this._triggerRebuildCatalogs();
        providerOk('celestrak', `${state.imagingTLEs.length} TLEs (fichiers locaux mergés)`);
        if (stClient.ready) {
          setTimeout(() => stClient.warmSession()
            .catch(e => console.warn('[tles] ST warm-up failed:', e.message)), 8000);
        }
      } else if (!state.imagingTLEs?.length) {
        console.warn('[tles] No TLE files changed and no cache — catalog is empty');
      }
    } catch (err) {
      console.error('[tles] refresh() error:', err.message);
    } finally {
      if (state.tleRefresh?.status !== 'idle')
        this._setProgress('idle', null, 100, state.imagingTLEs?.length || 0);
    }
  }

  // ── Full manual refresh (POST /api/tles/refresh) ──────────────────────────────
  // Uses a single persistent Map throughout all steps (P3).
  // Guaranteed to return status:'idle' via try/finally.
  async refreshAll() {
    const { state, broadcastSSE, providerOk, providerError } = this.ctx;
    if (state.tleRefresh?.status === 'refreshing')
      return { ok: false, reason: 'already_running' };

    const TIMEOUT_MS = 120_000;
    const abort      = new AbortController();
    const _timeoutId = setTimeout(() => {
      abort.abort();
      console.warn('[tles] refreshAll timeout (2 min)');
      try { broadcastSSE('tleProgress', { status: 'error', message: 'Timeout (2 min) — vérifiez la connexion SpaceTrack', ts: Date.now() }); } catch (_) {}
    }, TIMEOUT_MS);

    try {
      this._setProgress('refreshing', null, 0);

      // ── P3: Build the working Map ONCE from the existing in-memory catalog ───
      const map = new Map((state.imagingTLEs || []).map(s => [s.satnum, s]));

      // ── Step 1: Merge TEMP_* local files into the Map (P1, P6) ───────────────
      this._setProgress('fetching', 'local', 10);
      const local = this._loadAllLocalTLEFiles();   // P6: [] if files unchanged
      if (local.length > 0) this._mergeIntoMap(map, local, { addNew: true });

      // Accumulate history entries for pushBatch() + updated NORADs for the result
      const allHistBatch    = [];
      const allUpdatedNorads = new Set();

      // ── Step 2: SpaceTrack incremental fetch ──────────────────────────────────
      if (stClient.ready && !abort.signal.aborted) {
        // P4: sinceIso ignores future epochs + 14-day floor
        const sinceIso = this._computeSinceIso(map);
        this._setProgress('fetching', 'SpaceTrack', 30);
        console.log(`[tles] ST incremental since ${sinceIso}… (catalog: ${map.size} sats)`);

        try {
          const text  = await stClient.fetchIncrementalTLEs(sinceIso, abort.signal);
          const fresh = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
          console.log(`[tles] ST incremental: ${fresh.length} TLEs received`);
          this._setProgress('parsing', 'SpaceTrack', 55);
          // Large catalog → protect enrichment metadata; small → allow growth
          // trackHistory: push updated TLEs to tle-history for SACM maneuver detection
          const r1 = this._mergeIntoMap(map, fresh, { addNew: map.size < 10_000, trackHistory: true });
          for (const n of r1.updatedNorads) allUpdatedNorads.add(n);
          allHistBatch.push(...r1.histBatch);
          providerOk('spacetrack', `${fresh.length} TLEs (incrémental depuis ${sinceIso})`);
        } catch (err) {
          console.warn('[tles] ST incremental failed:', err.message);
          if (typeof providerError === 'function') providerError('spacetrack', err.message);
        }

        // ── Step 3: Targeted stale-satellite refresh (oldest first, cap 600) ───
        if (!abort.signal.aborted) {
          const now   = Date.now();
          const stale = Array.from(map.values())
            .filter(s => {
              const ageH = s.epochMs ? (now - s.epochMs) / 3_600_000 : Infinity;
              return ageH > 48;
            })
            .sort((a, b) => (a.epochMs || 0) - (b.epochMs || 0))
            .slice(0, 600);

          if (stale.length > 0) {
            console.log(`[tles] Fetching ${stale.length} stale sats in batches…`);
            const BATCH = 200;
            for (let i = 0; i < stale.length && !abort.signal.aborted; i += BATCH) {
              try {
                const batch = stale.slice(i, i + BATCH);
                const text  = await stClient.fetchTLEsByNoradBatch(batch.map(s => s.satnum), abort.signal);
                const fresh = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
                if (fresh.length) {
                  const r2 = this._mergeIntoMap(map, fresh, { addNew: false, trackHistory: true });
                  for (const n of r2.updatedNorads) allUpdatedNorads.add(n);
                  allHistBatch.push(...r2.histBatch);
                }
                const pct = 55 + Math.round((i + batch.length) / stale.length * 25);
                this._setProgress('fetching', `stale ${i + batch.length}/${stale.length}`, pct);
              } catch (err) {
                console.warn('[tles] Stale batch failed:', err.message);
                break;
              }
            }
          }
        }
      }

      // ── Step 4: Prune entries older than 30 days (operates directly on Map) ──
      if (!abort.signal.aborted) {
        const cutoff = Date.now() - 30 * 86_400_000;
        let pruned = 0;
        for (const [satnum, sat] of map) {
          if (sat.epochMs && sat.epochMs < cutoff) { map.delete(satnum); pruned++; }
        }
        if (pruned > 0) console.log(`[tles] Pruned ${pruned} satellites older than 30 days`);
      }

      // ── Step 5: P3 single Map→Array conversion + P7 satrec rebuild + save ───
      if (!abort.signal.aborted) {
        state.imagingTLEs   = Array.from(map.values());
        state.imagingTLEsAt = new Date();
        this._rebuildMissingSatrecs();   // P7: fill in satrec:null left by _mergeIntoMap
        this._precomputeThreatStatics(); // P1-critique
        this._setProgress('saving', null, 88);
        this._writeCache(state.imagingTLEs);   // P8: shrinkage guard inside
        this._triggerEnrich();
        this._triggerRebuildCatalogs();

        // ── Push TLE history batch (v2: one parallel burst, not per-satellite) ─
        // SACM is no longer triggered automatically after refresh.
        // The operator launches it manually via "▶ Analyser" in SDA → Manœuvres.
        if (allHistBatch.length > 0) {
          const histSvc = this.ctx.services?.tleHistory;
          if (histSvc?.pushBatch) {
            histSvc.pushBatch(allHistBatch).catch(e =>
              console.warn('[tles] pushBatch error:', e.message)
            );
          }
        }
      }

      const finalCount = state.imagingTLEs?.length || 0;
      const staleCount = (state.imagingTLEs || []).filter(s => {
        const ageH = s.epochMs ? (Date.now() - s.epochMs) / 3_600_000 : Infinity;
        return ageH > 48;
      }).length;

      // Signal catalog update to decoupled services (eventBus — non-blocking)
      setImmediate(() => this.ctx.eventBus.emit('tles_refreshed', { count: finalCount }));

      return { ok: true, count: finalCount, staleCount, aborted: abort.signal.aborted };

    } catch (err) {
      console.error('[tles] refreshAll error:', err.message);
      try { broadcastSSE('tleProgress', { status: 'error', message: err.message, ts: Date.now() }); } catch (_) {}
      return { ok: false, error: err.message };
    } finally {
      clearTimeout(_timeoutId);
      if (state.tleRefresh?.status !== 'idle')
        this._setProgress('idle', null, 100, state.imagingTLEs?.length || 0);
    }
  }

  // ── CelesTrak auto-fetch (once per day at startup, or manual force) ──────────
  _ctLastFetch() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.CT_STAMP_FILE, 'utf8'));
      return raw.ts ? new Date(raw.ts).getTime() : 0;
    } catch (_) { return 0; }
  }

  _ctSaveStamp() {
    try { fs.writeFileSync(this.CT_STAMP_FILE, JSON.stringify({ ts: new Date().toISOString() })); }
    catch (_) {}
  }

  async refreshFromCelestrak(force = false) {
    const { state, providerOk, providerWarn } = this.ctx;
    const ageMs = Date.now() - this._ctLastFetch();
    if (!force && ageMs < 24 * 3_600_000) {
      console.log(`[tles/ct] Last CelesTrak fetch ${Math.round(ageMs / 3_600_000)}h ago — skipping`);
      return { ok: true, skipped: true };
    }
    if (state.tleRefresh?.status === 'refreshing') {
      return { ok: false, reason: 'already_running' };
    }

    console.log('[tles/ct] Fetching active TLEs from CelesTrak…');
    this._setProgress('fetching', 'CelesTrak', 10);

    try {
      const text = await ctClient.fetchGP('active');
      if (!text || text.length < 200) throw new Error('Empty response from CelesTrak');

      this._setProgress('parsing', 'CelesTrak', 40);
      const incoming = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
      console.log(`[tles/ct] Parsed ${incoming.length} TLEs from CelesTrak`);
      if (!incoming.length) throw new Error('No valid TLEs parsed from CelesTrak response');

      // Additive merge — adds new satellites, updates if epoch is newer
      const map = new Map((state.imagingTLEs || []).map(s => [s.satnum, s]));
      const before = map.size;
      const rCT = this._mergeIntoMap(map, incoming, { addNew: true, trackHistory: true });
      state.imagingTLEs   = Array.from(map.values());
      state.imagingTLEsAt = new Date();
      this._rebuildMissingSatrecs();
      this._precomputeThreatStatics(); // P1-critique

      this._setProgress('saving', 'CelesTrak', 85);
      this._writeCache(state.imagingTLEs);
      this._ctSaveStamp();
      this._triggerEnrich();
      this._triggerRebuildCatalogs();

      // Push TLE history batch — no SACM trigger (manual only)
      if (rCT.histBatch.length > 0) {
        const histSvc = this.ctx.services?.tleHistory;
        if (histSvc?.pushBatch) {
          histSvc.pushBatch(rCT.histBatch).catch(e =>
            console.warn('[tles/ct] pushBatch error:', e.message)
          );
        }
      }

      const added = map.size - before;
      const msg = `CelesTrak: ${incoming.length} TLEs reçus, +${added} nouveaux → ${map.size} total`;
      console.log(`[tles/ct] ${msg}`);
      providerOk('celestrak', msg);
      return { ok: true, received: incoming.length, added, total: map.size };

    } catch (err) {
      console.warn('[tles/ct] CelesTrak fetch failed:', err.message);
      providerWarn('celestrak', err.message);
      return { ok: false, error: err.message };
    } finally {
      if (state.tleRefresh?.status !== 'idle')
        this._setProgress('idle', null, 100, state.imagingTLEs?.length || 0);
    }
  }

  // ── Prune helper (also callable from tests / admin routes) ───────────────────
  pruneStale(maxAgeDays = 30) {
    const cutoff = Date.now() - maxAgeDays * 86_400_000;
    const before = (this.ctx.state.imagingTLEs || []).length;
    this.ctx.state.imagingTLEs = (this.ctx.state.imagingTLEs || [])
      .filter(s => !s.epochMs || s.epochMs > cutoff);
    return before - this.ctx.state.imagingTLEs.length;
  }

  // ── Internal helpers ──────────────────────────────────────────────────────────
  _triggerEnrich() {
    const svc = this.ctx.services.satcat;
    if (svc?.enrichTLEs) svc.enrichTLEs();
  }

  _triggerRebuildCatalogs() {
    this._searchIndex = null;  // invalidate — rebuilt lazily on next search()
    const svc = this.ctx.services.ucs;
    if (svc?.rebuildCatalogCaches) setImmediate(() => svc.rebuildCatalogCaches());
  }

  // ── Public API ────────────────────────────────────────────────────────────────
  getTLEAgeHours(satrec) {
    return utils.tleAgeHours({ satrec, epochMs: utils.satrec2epochMs(satrec) });
  }

  getAll()  { return this.ctx.state.imagingTLEs || []; }

  // ── In-memory search index ────────────────────────────────────────────────
  // Built once after catalog load; invalidated by _triggerRebuildCatalogs().
  // Stores pre-lowercased name strings so search() does zero allocations per call.
  _buildSearchIndex() {
    this._searchIndex = (this.ctx.state.imagingTLEs || []).map(s => ({
      satnum: s.satnum,
      name:   s.name,
      _lower: (s.name || '').toLowerCase(),
    }));
    console.log(`[tles] Search index built (${this._searchIndex.length} entries)`);
  }

  // Prefix-first search: exact NORAD → prefix name → contains name.
  // Returns ≤ limit entries with { name, satnum } in <5 ms on 33k entries.
  search(q, limit = 20) {
    const query = (q || '').trim();
    if (!query) return [];
    if (!this._searchIndex) this._buildSearchIndex();

    const qLow = query.toLowerCase();
    const seen  = new Set();
    const out   = [];

    // 1. NORAD exact match (highest priority)
    if (/^\d+$/.test(query)) {
      const ex = this._searchIndex.find(s => s.satnum === query);
      if (ex) { out.push(ex); seen.add(ex.satnum); }
    }

    // 2. Prefix match on name
    for (const s of this._searchIndex) {
      if (out.length >= limit) break;
      if (!seen.has(s.satnum) && s._lower.startsWith(qLow)) {
        out.push(s); seen.add(s.satnum);
      }
    }

    // 3. Contains match (fills remaining slots)
    if (out.length < limit) {
      for (const s of this._searchIndex) {
        if (out.length >= limit) break;
        if (!seen.has(s.satnum) && s._lower.includes(qLow)) {
          out.push(s); seen.add(s.satnum);
        }
      }
    }

    return out.map(s => ({ name: s.name, satnum: s.satnum }));
  }

  fetchByNorad(norad) {
    return this.getAll().find(s => s.satnum === String(norad)) || null;
  }

  getStClient() { return stClient; }

  async fetchNoradFromSpacetrack(norad) {
    if (!stClient.ready) throw new Error('SpaceTrack non configuré');
    const text = await stClient.fetchTLEByNorad(norad);
    return utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
  }

  init() {
    // Load local cache/files first (fast, sync-ish), then fetch CelesTrak in background
    this.refresh().then(() => {
      // 10s delay: let the rest of the app finish initializing before the network request
      setTimeout(() => {
        this.refreshFromCelestrak().catch(e =>
          console.warn('[tles/ct] Startup CelesTrak fetch failed:', e.message));
      }, 10_000);
    }).catch(e => console.warn('[tles] Initial load error:', e.message));
    console.log('[tles] TLE service ready (local-first, CelesTrak daily, ST additive)');
  }
}

module.exports = { TLEService };

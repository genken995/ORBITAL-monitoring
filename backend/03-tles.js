'use strict';

/**
 * backend/03-tles.js
 * TLE orchestrator — local-first, SpaceTrack additive.
 *
 * Strategy:
 *  1. Startup: load disk cache instantly if it exists (any age).
 *  2. Background: if cache is stale (>24h) or missing → load ALL local
 *     TEMP_*_latest_TLE_for_all.txt files from TLE/, merge by NORAD ID
 *     (newest epoch wins), save new cache.
 *  3. SpaceTrack is NEVER called automatically — only via:
 *       POST /api/tles/refresh  (manual, additive merge)
 *       POST /api/tles/fetch-norad  (single satellite)
 *
 * API routes:
 *   GET  /api/tles/status          → current state + quota
 *   GET  /api/tles/catalog         → full satellite list
 *   POST /api/tles/refresh         → reload local files + optional ST additive
 *   POST /api/tles/fetch-norad     → single satellite via SpaceTrack
 *   GET  /api/tles/search?q=&limit=
 *   GET  /api/tles/:satnum
 */
module.exports = function initTLEs(app) {
  const path      = require('path');
  const fs        = require('fs');
  const stClient  = require('../lib/providers/spacetrack-client');
  const utils     = require('../lib/spacetrack-utils');
  const satellite = require('satellite.js');

  const TLE_DIR        = path.join(__dirname, '..', 'TLE');
  const CACHE_FILE     = path.join(DATA_PATHS.cache, 'imaging_tles.json');
  const CACHE_MAX_AGE  = 24 * 3_600_000;   // 24 h — after this, reload local files

  // ── Progress tracking + SSE broadcast ────────────────────────────────────────
  function setProgress(status, source, pct, count) {
    STATE.tleRefresh = {
      status,
      source: source || null,
      pct:    pct   || 0,
      count:  count || 0,
      ts:     Date.now(),
    };
    if (typeof broadcastSSE === 'function') {
      broadcastSSE('tleProgress', { ...STATE.tleRefresh, quota: stClient.getDailyQuota() });
    }
  }

  // ── Load ALL local TEMP_* TLE files, deduplicate by NORAD (newest epoch) ─────
  function loadAllLocalTLEFiles() {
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

    // Priority order: SpaceTrack first (most authoritative), then others
    const PRIORITY = ['SpaceTrack', 'CelestrakSupplementalStable', 'CelestrakSupplemental',
                      'SpaceBook', 'AIUB', 'MacCant'];
    fileNames.sort((a, b) => {
      const ia = PRIORITY.findIndex(k => a.includes(k));
      const ib = PRIORITY.findIndex(k => b.includes(k));
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    const best = new Map();   // satnum → sat (newest epoch wins)
    let rawTotal = 0;

    for (const name of fileNames) {
      const p = path.join(TLE_DIR, name);
      try {
        const text = fs.readFileSync(p, 'utf8');
        const sats = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
        rawTotal += sats.length;
        let added = 0, updated = 0;
        for (const sat of sats) {
          const prev = best.get(sat.satnum);
          if (!prev) { best.set(sat.satnum, sat); added++; }
          else if ((sat.epochMs || 0) > (prev.epochMs || 0)) {
            best.set(sat.satnum, sat); updated++;
          }
        }
        console.log(`[tles] ${name}: ${sats.length} entries, +${added} new, ~${updated} updated → ${best.size} unique`);
      } catch (e) {
        console.warn(`[tles] Cannot parse ${name}: ${e.message}`);
      }
    }

    const result = Array.from(best.values());
    console.log(`[tles] Local files total: ${rawTotal} raw entries → ${result.length} unique NORADs`);
    return result;
  }

  // ── Additive merge: keep existing enrichment, only add/update TLE data ────────
  function mergeAdditive(existing, newSats) {
    const map = new Map(existing.map(s => [s.satnum, s]));
    let added = 0, updated = 0;
    for (const sat of newSats) {
      if (!sat || !sat.satnum || !sat.satrec) continue;
      const prev = map.get(sat.satnum);
      if (!prev) {
        map.set(sat.satnum, sat);
        added++;
      } else if ((sat.epochMs || 0) > (prev.epochMs || 0)) {
        // Update TLE lines but preserve enrichment metadata
        map.set(sat.satnum, {
          ...prev,
          line1:   sat.line1,
          line2:   sat.line2,
          epochMs: sat.epochMs,
          satrec:  sat.satrec,
          name:    sat.name !== `SAT-${sat.satnum}` ? sat.name : (prev.name || sat.name),
        });
        updated++;
      }
    }
    const unchanged = map.size - added - updated;
    console.log(`[tles] Additive merge: +${added} new, ~${updated} updated, ${unchanged} unchanged → ${map.size} total`);
    return Array.from(map.values());
  }

  // ── Disk cache ────────────────────────────────────────────────────────────────
  function readCache() {
    try {
      if (!fs.existsSync(CACHE_FILE)) return null;
      const raw     = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      const savedAt = raw.savedAt ? new Date(raw.savedAt) : null;
      const ageMs   = savedAt ? Date.now() - savedAt.getTime() : Infinity;

      const sats = (raw.sats || []).map(s => {
        if (!s || !s.line1 || !s.line2) return null;
        try { return { ...s, satrec: satellite.twoline2satrec(s.line1, s.line2) }; }
        catch (_) { return null; }
      }).filter(Boolean);

      if (!sats.length) return null;
      return { sats, savedAt, isStale: ageMs > CACHE_MAX_AGE, ageHours: Math.round(ageMs / 3_600_000) };
    } catch (_) { return null; }
  }

  function writeCache(sats) {
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        count:   sats.length,
        sats:    sats.map(({ satrec: _, ...s }) => s),  // strip satrec (not serialisable)
      }));
      console.log(`[tles] Cache saved: ${sats.length} TLEs`);
    } catch (e) {
      console.warn('[tles] Cache write failed:', e.message);
    }
  }

  // ── Startup load ──────────────────────────────────────────────────────────────
  global.refreshTLEs = async function (force = false) {
    if (STATE.tleRefresh?.status === 'refreshing') return;

    // Step 1 — load disk cache for instant availability
    if (!STATE.imagingTLEs) {
      const cached = readCache();
      if (cached) {
        STATE.imagingTLEs   = cached.sats;
        STATE.imagingTLEsAt = cached.savedAt;
        console.log(`[tles] ${cached.sats.length} TLEs from cache (${cached.ageHours}h old)`);
        if (typeof enrichTLEs === 'function') enrichTLEs();
        if (!force && !cached.isStale) {
          setProgress('idle', 'cache', 100, cached.sats.length);
          return;
        }
        // Cache is stale — reload local files in background
        console.log('[tles] Cache is stale — reloading from local TLE files…');
      }
    }

    // Step 2 — load local TLE files (deduped by NORAD, newest epoch wins)
    setProgress('fetching', 'local', 20);
    const local = loadAllLocalTLEFiles();

    if (local.length > 0) {
      STATE.imagingTLEs   = local;
      STATE.imagingTLEsAt = new Date();
      setProgress('saving', 'local', 85);
      writeCache(local);
      if (typeof enrichTLEs === 'function') enrichTLEs();
      if (typeof rebuildCatalogCaches === 'function') setImmediate(rebuildCatalogCaches);
      setProgress('idle', 'local', 100, local.length);
      providerOk('celestrak', `${local.length} TLEs (fichiers locaux)`);
      // Pre-warm SpaceTrack session in background so first user request is fast
      if (stClient.ready) {
        setTimeout(() => stClient.warmSession().catch(e =>
          console.warn('[tles] ST session pre-warm failed:', e.message)
        ), 8000);
      }
      return;
    }

    // Step 3 — no local files, no cache — indicate error
    if (!STATE.imagingTLEs?.length) {
      console.warn('[tles] No local TLE files found and no cache — catalog is empty');
      setProgress('idle', null, 0, 0);
    } else {
      setProgress('idle', 'cache', 100, STATE.imagingTLEs.length);
    }
  };

  // ── Age helper ────────────────────────────────────────────────────────────────
  global.getTLEAgeHours = function (satrec) {
    return utils.tleAgeHours({ satrec, epochMs: utils.satrec2epochMs(satrec) });
  };

  // ── API: status ───────────────────────────────────────────────────────────────
  app.get('/api/tles/status', (req, res) => {
    const ageMs = STATE.imagingTLEsAt
      ? Date.now() - new Date(STATE.imagingTLEsAt).getTime() : null;
    res.json({
      count:     STATE.imagingTLEs?.length || 0,
      updatedAt: STATE.imagingTLEsAt || null,
      ageHours:  ageMs !== null ? Math.round(ageMs / 3_600_000 * 10) / 10 : null,
      stale:     ageMs !== null ? ageMs > CACHE_MAX_AGE : true,
      refresh:   STATE.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
      quota:     stClient.getDailyQuota(),
    });
  });

  // ── API: catalog ──────────────────────────────────────────────────────────────
  app.get('/api/tles/catalog', (req, res) => {
    const RCACHE = require('../lib/response-cache');
    if (RCACHE.serve('tles-catalog', req, res)) return;
    // Fallback: compute inline if cache not yet warm
    const tles = STATE.imagingTLEs || [];
    const now  = Date.now();
    const typeDist = {};
    let staleCount = 0;

    const sats = tles.map(s => {
      const ageH = s.epochMs ? Math.round((now - s.epochMs) / 3_600_000 * 10) / 10 : null;
      if (ageH !== null && ageH > 48) staleCount++;
      const t = s.sensorType || 'UNK';
      typeDist[t] = (typeDist[t] || 0) + 1;
      return {
        satnum:      s.satnum,
        name:        s.name,
        sensorType:  t,
        country:     s.country     || '',
        epochMs:     s.epochMs     || null,
        ageHours:    ageH,
        userClass:   s.userClass   || null,
        ucsPurpose:  s.ucsPurpose  || null,
        ucsDetailed: s.ucsDetailed || null,
        operator:    s.operator    || null,
      };
    });

    res.json({
      sats,
      meta: {
        count:      tles.length,
        staleCount,
        updatedAt:  STATE.imagingTLEsAt || null,
        typeDist,
        quota:      stClient.getDailyQuota(),
        refresh:    STATE.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
      },
    });
  });

  // ── API: manual refresh (local files only — fast, no quota) ──────────────────
  app.post('/api/tles/refresh', async (req, res) => {
    if (STATE.tleRefresh?.status === 'refreshing') {
      return res.json({ ok: false, reason: 'already_running', refresh: STATE.tleRefresh });
    }

    // Kick off async — respond immediately so button gets instant feedback
    (async () => {
      try {
        setProgress('refreshing', null, 10);

        setProgress('fetching', 'local', 30);
        const local = loadAllLocalTLEFiles();
        const merged = local.length > 0 ? local : (STATE.imagingTLEs || []);

        setProgress('saving', null, 80);
        STATE.imagingTLEs   = merged;
        STATE.imagingTLEsAt = new Date();
        writeCache(merged);
        if (typeof enrichTLEs === 'function') enrichTLEs();
        if (typeof rebuildCatalogCaches === 'function') setImmediate(rebuildCatalogCaches);
        setProgress('idle', null, 100, merged.length);
        pushOpsEvent('tles', `TLEs actualisés: ${merged.length} satellites`);

      } catch (e) {
        console.warn('[tles] Refresh error:', e.message);
        setProgress('idle', null, 0, STATE.imagingTLEs?.length || 0);
      }
    })();

    res.json({ ok: true, message: 'Refresh démarré' });
  });

  // ── API: single satellite fetch (SpaceTrack, additive) ────────────────────────
  app.post('/api/tles/fetch-norad', async (req, res) => {
    const norad = String(req.body?.norad || '').trim();
    if (!norad || !/^\d{1,9}$/.test(norad)) {
      return res.status(400).json({ ok: false, message: 'NORAD ID invalide' });
    }
    if (!stClient.ready) {
      return res.status(503).json({ ok: false, message: 'SpaceTrack non configuré' });
    }
    try {
      const text = await stClient.fetchTLEByNorad(norad);
      const sats = utils.parseTLEBlock(text).filter(s => s && s.satnum && s.satrec);
      if (!sats.length) return res.status(404).json({ ok: false, message: `Aucun TLE pour NORAD ${norad}` });

      const sat = sats[0];
      if (STATE.imagingTLEs) {
        const idx = STATE.imagingTLEs.findIndex(s => s.satnum === sat.satnum);
        if (idx >= 0) {
          // Update TLE data, preserve enrichment
          const prev = STATE.imagingTLEs[idx];
          STATE.imagingTLEs[idx] = {
            ...prev,
            line1:   sat.line1,
            line2:   sat.line2,
            epochMs: sat.epochMs,
            satrec:  sat.satrec,
            name:    sat.name !== `SAT-${sat.satnum}` ? sat.name : prev.name,
          };
        } else {
          STATE.imagingTLEs.push(sat);
        }
      }
      res.json({ ok: true, sat: { name: sat.name, satnum: sat.satnum } });
    } catch (err) {
      res.status(502).json({ ok: false, message: err.message });
    }
  });

  // ── API: search + single lookup ───────────────────────────────────────────────
  app.get('/api/tles/search', (req, res) => {
    const q     = (req.query.q || '').toLowerCase().trim();
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 200);
    if (!q) return res.json([]);
    const results = (STATE.imagingTLEs || [])
      .filter(s => s.name.toLowerCase().includes(q) || s.satnum.includes(q))
      .slice(0, limit)
      .map(s => ({ name: s.name, satnum: s.satnum, line1: s.line1, line2: s.line2 }));
    res.json(results);
  });

  app.get('/api/tles/:satnum', (req, res) => {
    const satnum = req.params.satnum.trim();
    const sat = (STATE.imagingTLEs || []).find(s => s.satnum === satnum);
    if (!sat) return res.status(404).json({ error: 'Satellite not found' });
    res.json({ name: sat.name, satnum: sat.satnum, line1: sat.line1, line2: sat.line2 });
  });

  // ── Startup ───────────────────────────────────────────────────────────────────
  refreshTLEs().catch(e => console.warn('[tles] Initial load error:', e.message));
  console.log('[tles] TLE orchestrator ready (local-first, ST additive)');
};

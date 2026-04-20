'use strict';
/**
 * backend/routes/sda.routes.js
 * Space Domain Awareness API — Phase 1 + Phase 2.
 *
 * Watchlists:
 *   GET    /api/watchlists
 *   POST   /api/watchlists
 *   GET    /api/watchlists/:name
 *   PUT    /api/watchlists/:name
 *   DELETE /api/watchlists/:name
 *   POST   /api/watchlists/:name/satellites
 *   DELETE /api/watchlists/:name/satellites/:norad
 *
 * Maneuvers:
 *   GET    /api/maneuvers              → recent maneuvers (all satellites)
 *   GET    /api/maneuvers/stats        → counts by severity / window
 *   GET    /api/maneuvers/:norad       → maneuvers for one satellite
 *   POST   /api/maneuvers/run          → trigger SACM detection run
 *
 * TLE History:
 *   GET    /api/tle-history/:norad     → sorted TLE history array
 *   GET    /api/tle-history/:norad/stats → summary stats (SMA range, inc drift...)
 *
 * Multi-satellite passes (Gantt):
 *   GET    /api/passes?watchlist=NAME&hours=24&maxPasses=4
 *
 * ── Phase 2 ─────────────────────────────────────────────────────────────────
 *
 * Constellations:
 *   GET    /api/constellations            → all detected constellations
 *   GET    /api/constellations/stats      → aggregate health counts
 *   POST   /api/constellations/scan       → force immediate re-scan
 *   GET    /api/constellations/:name      → single constellation detail
 *
 * Vulnerability windows:
 *   GET    /api/vulnerabilities?watchlist=NAME&hours=24&criticalGapMin=120
 *
 * SITREP:
 *   GET    /api/sitrep                → latest SITREP
 *   GET    /api/sitrep/archive        → list archived SITREPs
 *   GET    /api/sitrep/archive/:file  → retrieve archived SITREP
 *   POST   /api/sitrep/generate       → force immediate generation
 *
 * ── Phase 3 ─────────────────────────────────────────────────────────────────
 *
 * Local conjunction screening:
 *   POST   /api/screening/run         → run screening { watchlist, hours, screenCatalog }
 *   GET    /api/screening/results     → latest screening results
 *   GET    /api/screening/stats       → summary counts
 *
 * Fragmentation / breakup detection:
 *   GET    /api/fragmentations        → all detected fragmentation events
 *   GET    /api/fragmentations/stats  → summary counts
 *   POST   /api/fragmentations/scan   → force re-scan
 *
 * New objects / launch correlation:
 *   GET    /api/new-objects?days=14   → new active objects in catalog
 */
const express = require('express');

module.exports = function sdaRoutes(ctx) {
  const router = express.Router();

  // ── Helper: get service or 503 ────────────────────────────────────────────────
  function svc(name, res) {
    const s = ctx.services[name];
    if (!s) { res.status(503).json({ error: `${name} service not available` }); return null; }
    return s;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // WATCHLISTS
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/watchlists', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    const wls = s.getAll().map(wl => ({
      ...wl,
      satCount: s.resolve(wl.name).length,
    }));
    res.json(wls);
  });

  router.post('/api/watchlists', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    try {
      const wl = s.create(req.body);
      res.status(201).json(wl);
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.get('/api/watchlists/:name', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    const wl = s.get(req.params.name);
    if (!wl) return res.status(404).json({ error: `Watchlist "${req.params.name}" not found` });
    const sats = s.resolve(req.params.name)
      .map(sat => ({ satnum: sat.satnum, name: sat.name, epochMs: sat.epochMs || null }));
    res.json({ ...wl, resolvedSats: sats, satCount: sats.length });
  });

  router.put('/api/watchlists/:name', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    try {
      res.json(s.update(req.params.name, req.body));
    } catch (e) { res.status(404).json({ error: e.message }); }
  });

  router.delete('/api/watchlists/:name', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    try { s.delete(req.params.name); res.json({ ok: true }); }
    catch (e) { res.status(404).json({ error: e.message }); }
  });

  router.post('/api/watchlists/:name/satellites', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    try {
      if (!req.body?.satnum) return res.status(400).json({ error: 'satnum required' });
      res.json(s.addSatellite(req.params.name, req.body.satnum));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.delete('/api/watchlists/:name/satellites/:norad', (req, res) => {
    const s = svc('watchlist', res); if (!s) return;
    try {
      res.json(s.removeSatellite(req.params.name, req.params.norad));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // MANEUVERS
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/maneuvers', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    const limit = Math.min(parseInt(req.query.limit || '100'), 500);
    const since = req.query.since ? new Date(req.query.since).getTime() : 0;
    const severity = req.query.severity?.toUpperCase();
    let results = s.getRecent(limit);
    if (since)    results = results.filter(m => new Date(m.ts).getTime() >= since);
    if (severity) results = results.filter(m => m.severity === severity);
    res.set('Cache-Control', 'no-cache');
    res.json(results);
  });

  router.get('/api/maneuvers/stats', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    res.json(s.getStats());
  });

  router.get('/api/maneuvers/:norad', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=60');
    res.json(s.getForNorad(req.params.norad));
  });

  // POST /api/maneuvers/run — starts SACM async, returns immediately.
  // Progress comes via SSE event "sacm_progress" { processed, total, found, done?, aborted? }
  router.post('/api/maneuvers/run', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    if (s.getStatus().running) {
      return res.status(409).json({ ok: false, reason: 'already_running' });
    }
    // Fire-and-forget: client tracks progress via SSE
    s.run(req.body?.only ? { only: new Set(req.body.only) } : {})
      .catch(e => console.error('[maneuver] run() error:', e.message));
    res.json({ ok: true, running: true });
  });

  // POST /api/maneuvers/cancel — abort the running SACM analysis
  router.post('/api/maneuvers/cancel', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    s.cancel();
    res.json({ ok: true });
  });

  // GET /api/maneuvers/status — current SACM run state
  router.get('/api/maneuvers/status', (req, res) => {
    const s = svc('maneuver', res); if (!s) return;
    res.set('Cache-Control', 'no-cache');
    res.json(s.getStatus());
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // TLE HISTORY
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/tle-history/:norad', (req, res) => {
    const s = svc('tleHistory', res); if (!s) return;
    const { history, building } = s.getHistory(req.params.norad);
    // Don't cache when a build is in progress — client should retry
    res.set('Cache-Control', building ? 'no-cache' : 'public, max-age=60');
    res.json({ norad: req.params.norad, count: history.length, history, building });
  });

  router.get('/api/tle-history/:norad/stats', (req, res) => {
    const s = svc('tleHistory', res); if (!s) return;
    const stats = s.getStats(req.params.norad);
    if (!stats) return res.status(404).json({ error: 'Insufficient TLE history (< 2 entries)' });
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ norad: req.params.norad, ...stats });
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // MULTI-SATELLITE PASS PREDICTION (Gantt)
  // ═══════════════════════════════════════════════════════════════════════════════
  //
  // GET /api/passes?watchlist=NAME&hours=24&maxPasses=4
  //
  // Returns Gantt-style array sorted by next AOS:
  //   [{ satnum, name, passes: [{ risetime, settime, maxElevDeg, maxAzDeg, durationMin }] }]

  router.get('/api/passes', (req, res) => {
    const watchlistName = req.query.watchlist;
    if (!watchlistName)
      return res.status(400).json({ error: 'watchlist parameter required' });

    const hours     = Math.min(72, Math.max(1,  parseFloat(req.query.hours)     || 24));
    const maxPasses = Math.min(20, Math.max(1,  parseInt(req.query.maxPasses)   || 4));

    const wlSvc  = svc('watchlist',  res); if (!wlSvc)  return;
    const ovfSvc = svc('overflight', res); if (!ovfSvc) return;

    const sats = wlSvc.resolve(watchlistName);
    if (!sats.length)
      return res.status(404).json({ error: `Watchlist "${watchlistName}" vide ou introuvable` });

    // Rebuild missing satrecs before pass computation
    const tleSvc = ctx.services.tles;
    const results = [];
    for (const sat of sats) {
      if (!sat.satrec && tleSvc) tleSvc._getSatrec(sat);
      if (!sat.satrec) continue;
      try {
        const passes = ovfSvc.computeNextPasses(sat, hours, maxPasses);
        if (passes.length > 0) results.push({ satnum: sat.satnum, name: sat.name, passes });
      } catch (_) {}
    }

    // Sort by earliest AOS
    results.sort((a, b) =>
      new Date(a.passes[0]?.risetime || 0) - new Date(b.passes[0]?.risetime || 0)
    );

    // Build Gantt timeline metadata
    const now    = Date.now();
    const endMs  = now + hours * 3_600_000;
    const gantt  = results.map(r => ({
      satnum: r.satnum,
      name:   r.name,
      passes: r.passes.map(p => ({
        ...p,
        aosMs:   new Date(p.risetime).getTime(),
        losMs:   new Date(p.settime).getTime(),
        offsetMinutes: +((new Date(p.risetime).getTime() - now) / 60_000).toFixed(1),
      })),
    }));

    res.set('Cache-Control', 'public, max-age=60');
    res.json({
      watchlist:  watchlistName,
      hours,
      maxPasses,
      observer:   ctx.config.observer,
      windowStart: new Date(now).toISOString(),
      windowEnd:   new Date(endMs).toISOString(),
      satCount:    sats.length,
      withPasses:  results.length,
      passes:      gantt,
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // CONSTELLATIONS (Phase 2)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/constellations', (req, res) => {
    const s = svc('constellation', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=300');
    res.json(s.getAll());
  });

  router.get('/api/constellations/stats', (req, res) => {
    const s = svc('constellation', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=60');
    res.json(s.getStats());
  });

  router.post('/api/constellations/scan', (req, res) => {
    const s = svc('constellation', res); if (!s) return;
    try {
      s._lastScanMs = 0;  // reset cooldown so scan runs immediately
      const results = s.scan();
      res.json({ ok: true, detected: results.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/api/constellations/:name', (req, res) => {
    const s = svc('constellation', res); if (!s) return;
    const c = s.get(req.params.name);
    if (!c) return res.status(404).json({ error: `Constellation "${req.params.name}" not found` });
    res.set('Cache-Control', 'public, max-age=300');
    res.json(c);
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // VULNERABILITY WINDOWS (Phase 2)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/vulnerabilities', (req, res) => {
    const watchlistName = req.query.watchlist;
    if (!watchlistName)
      return res.status(400).json({ error: 'watchlist parameter required' });

    const s = svc('vulnerability', res); if (!s) return;

    const hours          = Math.min(72, Math.max(1, parseFloat(req.query.hours) || 24));
    const criticalGapMin = Math.max(1, parseFloat(req.query.criticalGapMin) || 120);

    const result = s.compute(watchlistName, { hours, criticalGapMin });
    if (!result) return res.status(503).json({ error: 'Vulnerability service unavailable' });
    if (result.error) return res.status(404).json({ error: result.error });

    res.set('Cache-Control', 'public, max-age=120');
    res.json(result);
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // SITREP (Phase 2)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/sitrep', (req, res) => {
    const s = svc('sitrep', res); if (!s) return;
    const latest = s.getLatest();
    if (!latest) return res.status(404).json({ error: 'No SITREP generated yet. POST /api/sitrep/generate to create one.' });
    res.set('Cache-Control', 'public, max-age=300');
    res.json(latest);
  });

  router.get('/api/sitrep/archive', (req, res) => {
    const s = svc('sitrep', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=60');
    res.json(s.listArchive());
  });

  router.get('/api/sitrep/archive/:file', (req, res) => {
    const s = svc('sitrep', res); if (!s) return;
    const report = s.getArchived(req.params.file);
    if (!report) return res.status(404).json({ error: 'Archived SITREP not found' });
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(report);
  });

  router.post('/api/sitrep/generate', (req, res) => {
    const s = svc('sitrep', res); if (!s) return;
    try {
      const sitrep = s.generate();
      res.json({ ok: true, generatedAt: sitrep.generatedAt, threatLevel: sitrep.threatLevel });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // LOCAL CONJUNCTION SCREENING (Phase 3)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.post('/api/screening/run', (req, res) => {
    const s = svc('screening', res); if (!s) return;
    const { watchlist, hours, screenCatalog, primarySatnums } = req.body || {};
    const result = s.run({
      watchlistName:  watchlist || null,
      hours:          Math.min(168, Math.max(1, parseFloat(hours) || 24)),
      screenCatalog:  !!screenCatalog,
      primarySatnums: Array.isArray(primarySatnums) && primarySatnums.length ? primarySatnums : null,
    });
    if (result.error) return res.status(409).json(result);
    res.json(result);
  });

  router.get('/api/screening/results', (req, res) => {
    const s = svc('screening', res); if (!s) return;
    const limit = Math.min(500, parseInt(req.query.limit || '100'));
    res.set('Cache-Control', 'no-cache');
    res.json(s.getResults().slice(0, limit));
  });

  router.get('/api/screening/stats', (req, res) => {
    const s = svc('screening', res); if (!s) return;
    res.set('Cache-Control', 'no-cache');
    res.json(s.getStats());
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // FRAGMENTATION / BREAKUP DETECTION (Phase 3)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/fragmentations', (req, res) => {
    const s = svc('fragmentation', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=300');
    res.json(s.getAll());
  });

  router.get('/api/fragmentations/stats', (req, res) => {
    const s = svc('fragmentation', res); if (!s) return;
    res.set('Cache-Control', 'public, max-age=60');
    res.json(s.getStats());
  });

  router.post('/api/fragmentations/scan', (req, res) => {
    const s = svc('fragmentation', res); if (!s) return;
    try {
      s._lastScanMs = 0;  // reset cooldown
      const events = s.scan();
      res.json({ ok: true, total: events.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // NEW OBJECTS / LAUNCH CORRELATION (Phase 3)
  // ═══════════════════════════════════════════════════════════════════════════════

  router.get('/api/new-objects', (req, res) => {
    const s = svc('fragmentation', res); if (!s) return;
    const days = Math.min(90, Math.max(1, parseInt(req.query.days || '14')));
    res.set('Cache-Control', 'public, max-age=600');
    res.json(s.getNewObjects(days));
  });

  // ═══════════════════════════════════════════════════════════════════════════════
  // SAVED PLOTS (Plots Studio exports)
  // ═══════════════════════════════════════════════════════════════════════════════
  {
    const plotsPath = require('path');
    const plotsFs   = require('fs');
    const SAVED_PLOTS_DIR = plotsPath.join(__dirname, '..', '..', 'saved_plots');
    plotsFs.mkdirSync(SAVED_PLOTS_DIR, { recursive: true });

    // List saved plots
    router.get('/api/plots/saved', (req, res) => {
      try {
        const files = plotsFs.readdirSync(SAVED_PLOTS_DIR)
          .filter(f => f.endsWith('.png'))
          .sort()
          .reverse()
          .map(f => {
            const stat = plotsFs.statSync(plotsPath.join(SAVED_PLOTS_DIR, f));
            const dateMatch = f.replace('.png', '').match(/(\d{2}-\d{2}-\d{4})$/);
            return {
              filename: f,
              name: f.replace('.png', ''),
              date: dateMatch ? dateMatch[1] : null,
              sizeKb: Math.round(stat.size / 1024),
              savedAt: stat.mtime.toISOString(),
            };
          });
        res.set('Cache-Control', 'no-cache');
        res.json({ plots: files });
      } catch (e) {
        res.status(500).json({ plots: [], error: e.message });
      }
    });

    // Serve a single saved plot image
    router.get('/api/plots/saved/:filename', (req, res) => {
      const safe = plotsPath.basename(req.params.filename);
      if (!safe.endsWith('.png')) return res.status(400).json({ error: 'Only PNG files' });
      const file = plotsPath.join(SAVED_PLOTS_DIR, safe);
      if (!plotsFs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
      res.set('Cache-Control', 'public, max-age=86400');
      res.sendFile(file);
    });

    // Save a new plot — raw binary PNG, metadata in query params
    router.post('/api/plots/save',
      require('express').raw({ type: 'application/octet-stream', limit: '30mb' }),
      (req, res) => {
        const name  = String(req.query.name  || '').trim();
        const norad = String(req.query.norad || '');
        if (!name || !Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ ok: false, error: 'name query param and binary PNG body required' });
        }
        const safeName = name.replace(/[^a-zA-Z0-9_\-. ]/g, '_').replace(/\s+/g, '_').slice(0, 120);
        const filename = `${safeName}.png`;
        const file = plotsPath.join(SAVED_PLOTS_DIR, filename);
        try {
          plotsFs.writeFileSync(file, req.body);
          console.log(`[plots] Saved: ${filename} (${Math.round(req.body.length / 1024)} KB) NORAD ${norad}`);
          res.json({ ok: true, filename, sizeKb: Math.round(req.body.length / 1024) });
        } catch (e) {
          res.status(500).json({ ok: false, error: e.message });
        }
      }
    );

    // Delete a saved plot
    router.delete('/api/plots/saved/:filename', (req, res) => {
      const safe = plotsPath.basename(req.params.filename);
      if (!safe.endsWith('.png')) return res.status(400).json({ ok: false, error: 'Only PNG files' });
      const file = plotsPath.join(SAVED_PLOTS_DIR, safe);
      try {
        if (plotsFs.existsSync(file)) plotsFs.unlinkSync(file);
        res.json({ ok: true });
      } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
      }
    });
  }

  return router;
};

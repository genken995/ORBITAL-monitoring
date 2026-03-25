'use strict';

/**
 * backend/08-routes.js
 * All HTTP API routes exposed to the frontend + SSE stream.
 *
 * Performance notes:
 *  • /api/status and /api/overhead are served from RCACHE (pre-gzipped,
 *    re-computed after each SGP4 tick in 09-startup.js).
 *  • /api/tles/catalog and /api/ucs/catalog are served from RCACHE
 *    (re-computed when their data changes in 03-tles.js / 16-ucs.js).
 *  • Stable endpoints (weather, launches, conjunctions) carry Cache-Control
 *    headers so browsers / proxies avoid redundant requests.
 *  • ETag support on all cached routes → 304 Not Modified in <1 ms.
 */
module.exports = function initRoutes(app) {

  const RCACHE  = require('../lib/response-cache');
  const credStore = require('../lib/runtime-credentials');

  // Load on startup so credentials survive server restarts
  credStore.loadIntoEnv().catch(e => console.warn('[credentials] Startup load:', e.message));

  // ─── SSE clients registry ──────────────────────────────────────────────────
  const sseClients = new Set();

  // Broadcast from a pre-built string (avoids JSON.stringify on hot path)
  global.broadcastSSERaw = function (rawMsg) {
    if (sseClients.size === 0) return;
    for (const res of sseClients) {
      try { res.write(rawMsg); } catch (_) { sseClients.delete(res); }
    }
  };

  global.broadcastSSE = function (event, data) {
    if (sseClients.size === 0) return;
    broadcastSSERaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  global.sseClientCount = () => sseClients.size;

  // ─── SSE endpoint ──────────────────────────────────────────────────────────
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type',  'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection',    'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');    // prevent Nginx buffering
    res.flushHeaders();
    res.write('event: connected\ndata: {}\n\n');

    sseClients.add(res);

    // Immediately send current state so the client doesn't have to wait for
    // the next broadcast tick — feels instant on page load.
    if (RCACHE.has('status'))   res.write(`event: status\ndata: ${RCACHE._store.get('status').raw}\n\n`);
    if (RCACHE.has('overhead')) res.write(`event: overhead\ndata: ${RCACHE._store.get('overhead').raw}\n\n`);

    req.on('close', () => sseClients.delete(res));
  });

  // ─── Status snapshot (served from pre-computed cache) ─────────────────────
  app.get('/api/status', (req, res) => {
    if (!RCACHE.serve('status', req, res)) {
      res.json(buildStatusSnapshot());
    }
  });

  // ─── Overhead satellites (served from pre-computed cache) ─────────────────
  app.get('/api/overhead', (req, res) => {
    if (!RCACHE.serve('overhead', req, res)) {
      res.json(STATE.overhead);
    }
  });

  // ─── Space weather (changes every 10 min — allow browser caching) ─────────
  app.get('/api/weather', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json(STATE.weather);
  });

  // ─── Launches (refreshed every 15 min) ────────────────────────────────────
  app.get('/api/launches', (req, res) => {
    res.set('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
    res.json(STATE.launches);
  });

  // ─── Conjunctions (refreshed every 8 h) ───────────────────────────────────
  app.get('/api/conjunctions', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    res.json(STATE.conjunctions);
  });

  // ─── Provider health ───────────────────────────────────────────────────────
  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json(buildHealthSnapshot());
  });

  // ─── Ops history ───────────────────────────────────────────────────────────
  app.get('/api/history', (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || '200', 10), 800);
    res.set('Cache-Control', 'no-cache');
    res.json({ events: STATE.opsHistory.slice(-limit) });
  });

  // ─── Config ────────────────────────────────────────────────────────────────
  app.get('/api/config', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ observer: CONFIG.observer, visibility: CONFIG.visibility });
  });

  app.post('/api/config/observer', (req, res) => {
    const { lat, lon, alt_m, name } = req.body || {};
    if (typeof lat !== 'number' || typeof lon !== 'number')
      return res.status(400).json({ error: 'lat and lon required' });
    CONFIG.observer.lat   = lat;
    CONFIG.observer.lon   = lon;
    CONFIG.observer.alt_m = alt_m || 0;
    if (name) CONFIG.observer.name = name;
    const fspath = require('path');
    const fsmod  = require('fs');
    try {
      fsmod.writeFileSync(
        fspath.join(__dirname, '..', 'config.json'),
        JSON.stringify(CONFIG, null, 2)
      );
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ─── Next passes ──────────────────────────────────────────────────────────
  app.get('/api/passes/:satnum', (req, res) => {
    const satnum = req.params.satnum;
    const sat = STATE.imagingTLEs?.find(s => s.satnum === satnum);
    if (!sat) return res.status(404).json({ error: 'Satellite not found' });
    try {
      const passes = computeNextPasses(sat, 24, 3);
      // Passes change every few minutes — short TTL is fine
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ satnum, name: sat.name, passes });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Credentials (SpaceTrack) ──────────────────────────────────────────────
  app.get('/api/credentials', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      spacetrack: {
        user:      process.env.SPACETRACK_USER ? '***' : '',
        hasPass:   !!process.env.SPACETRACK_PASS,
        ready:     PROVIDERS.spacetrack.ready,
        persisted: credStore.hasFile(),
        storedAt:  credStore.filePath,
      },
    });
  });

  app.post('/api/credentials', async (req, res) => {
    const { spacetrack } = req.body || {};
    if (spacetrack?.user) process.env.SPACETRACK_USER = spacetrack.user;
    if (spacetrack?.pass) process.env.SPACETRACK_PASS = spacetrack.pass;
    if (spacetrack?.user && spacetrack?.pass) {
      await credStore.store({ SPACETRACK_USER: spacetrack.user, SPACETRACK_PASS: spacetrack.pass })
        .catch(e => console.warn('[credentials] Store error:', e.message));
      refreshTLEs().catch(() => {});
    }
    res.json({ ok: true, ready: PROVIDERS.spacetrack.ready, persisted: credStore.hasFile() });
  });

  app.delete('/api/credentials', (req, res) => {
    delete process.env.SPACETRACK_USER;
    delete process.env.SPACETRACK_PASS;
    credStore.clear();
    res.json({ ok: true, cleared: true });
  });

  // ─── Confidence score ─────────────────────────────────────────────────────
  app.get('/api/confidence', (req, res) => {
    if (typeof getConfidence === 'function') return res.json(getConfidence());
    res.status(503).json({ error: 'Confidence module not loaded' });
  });

  // ─── Manual refresh triggers ──────────────────────────────────────────────
  app.post('/api/refresh/tles',         async (req, res) => { await refreshTLEs().catch(()=>{}); res.json({ ok: true }); });
  app.post('/api/refresh/weather',      async (req, res) => { await refreshWeather().catch(()=>{}); res.json({ ok: true }); });
  app.post('/api/refresh/launches',     async (req, res) => { await refreshLaunches().catch(()=>{}); res.json({ ok: true }); });
  app.post('/api/refresh/conjunctions', async (req, res) => { await refreshConjunctions().catch(()=>{}); res.json({ ok: true }); });
  app.post('/api/refresh/gpsjam',       async (req, res) => { await refreshGPSJam().catch(()=>{}); res.json({ ok: true }); });

  // ─── Saved plots (figures exported from Plots Studio) ────────────────────
  {
    const plotsPath = require('path');
    const plotsFs   = require('fs');
    const SAVED_PLOTS_DIR = plotsPath.join(__dirname, '..', 'saved_plots');
    plotsFs.mkdirSync(SAVED_PLOTS_DIR, { recursive: true });

    // List saved plots
    app.get('/api/plots/saved', (req, res) => {
      try {
        const files = plotsFs.readdirSync(SAVED_PLOTS_DIR)
          .filter(f => f.endsWith('.png'))
          .sort()
          .reverse()
          .map(f => {
            const stat = plotsFs.statSync(plotsPath.join(SAVED_PLOTS_DIR, f));
            // Extract date from filename if in the {name}-DD-MM-YYYY format
            const dateMatch = f.replace('.png','').match(/(\d{2}-\d{2}-\d{4})$/);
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
    app.get('/api/plots/saved/:filename', (req, res) => {
      const safe = plotsPath.basename(req.params.filename);
      if (!safe.endsWith('.png')) return res.status(400).json({ error: 'Only PNG files' });
      const file = plotsPath.join(SAVED_PLOTS_DIR, safe);
      if (!plotsFs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
      res.set('Cache-Control', 'public, max-age=86400');
      res.sendFile(file);
    });

    // Save a new plot — raw binary PNG, metadata in query params.
    // Uses express.raw() scoped to this route only so the global JSON limit is not affected.
    app.post('/api/plots/save',
      require('express').raw({ type: 'application/octet-stream', limit: '30mb' }),
      (req, res) => {
        const name   = String(req.query.name   || '').trim();
        const norad  = String(req.query.norad  || '');
        if (!name || !Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ ok: false, error: 'name query param and binary PNG body required' });
        }

        const safeName = name.replace(/[^a-zA-Z0-9_\-. ]/g, '_').replace(/\s+/g, '_').slice(0, 120);
        const filename = `${safeName}.png`;
        const file = plotsPath.join(SAVED_PLOTS_DIR, filename);

        try {
          plotsFs.writeFileSync(file, req.body);
          console.log(`[plots] Saved figure: ${filename} (${Math.round(req.body.length / 1024)} KB) for NORAD ${norad}`);
          res.json({ ok: true, filename, sizeKb: Math.round(req.body.length / 1024) });
        } catch (e) {
          res.status(500).json({ ok: false, error: e.message });
        }
      }
    );

    // Delete a saved plot
    app.delete('/api/plots/saved/:filename', (req, res) => {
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

  // ─── Snapshot capture ─────────────────────────────────────────────────────
  app.post('/api/snapshots/capture', (req, res) => {
    const snapPath = require('path');
    const snapFs   = require('fs');
    const id   = Date.now();
    const snap = { id, ...buildStatusSnapshot() };
    try {
      snapFs.promises
        .writeFile(snapPath.join(DATA_PATHS.snapshots, `status-${id}.json`), JSON.stringify(snap))
        .catch(() => {});
      res.json({ ok: true, id });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  console.log('[routes] API routes registered');
};

// ─── Snapshot builders (exported to global scope) ────────────────────────────
global.buildStatusSnapshot = function () {
  return {
    timestamp:    new Date().toISOString(),
    overhead:     STATE.overhead,
    weather:      STATE.weather,
    launches:     STATE.launches,
    conjunctions: STATE.conjunctions,
    providers:    buildHealthSnapshot(),
    config:       { observer: CONFIG.observer, visibility: CONFIG.visibility },
    uptime:       Math.floor(process.uptime()),
  };
};

global.buildHealthSnapshot = function () {
  const now = Date.now();
  const result = {};
  for (const [name, p] of Object.entries(STATE.providers)) {
    const ageMs = p.lastSuccess ? now - new Date(p.lastSuccess).getTime() : null;
    result[name] = {
      status:      p.status,
      ageMs,
      lastSuccess: p.lastSuccess,
      lastError:   p.lastError,
      errorMsg:    p.errorMsg,
    };
  }
  return result;
};

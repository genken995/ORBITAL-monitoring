'use strict';
/**
 * backend/routes/tle.routes.js
 * All /api/tles/* routes.
 */
const express = require('express');
const RCACHE  = require('../../lib/response-cache');

module.exports = function tleRoutes(ctx) {
  const router = express.Router();

  // GET /api/tles — summary stats
  router.get('/api/tles', (req, res) => {
    const state = ctx.state;
    const tles = state.imagingTLEs || [];
    res.json({
      count: tles.length,
      lastUpdated: state.providers?.celestrak?.lastSuccess || null,
    });
  });

  // GET /api/tles/status
  router.get('/api/tles/status', (req, res) => {
    const { state } = ctx;
    const tleSvc = ctx.services.tles;
    const stClient = tleSvc?.getStClient?.();
    const ageMs = state.imagingTLEsAt
      ? Date.now() - new Date(state.imagingTLEsAt).getTime() : null;
    const CACHE_MAX_AGE = 24 * 3_600_000;
    res.json({
      count:     state.imagingTLEs?.length || 0,
      updatedAt: state.imagingTLEsAt || null,
      ageHours:  ageMs !== null ? Math.round(ageMs / 3_600_000 * 10) / 10 : null,
      stale:     ageMs !== null ? ageMs > CACHE_MAX_AGE : true,
      refresh:   state.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
      quota:     stClient ? stClient.getDailyQuota() : {},
    });
  });

  // GET /api/tles/catalog
  router.get('/api/tles/catalog', (req, res) => {
    if (RCACHE.serve('tles-catalog', req, res)) return;
    // Fallback: compute inline
    const { state } = ctx;
    const tles = state.imagingTLEs || [];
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

    const tleSvc = ctx.services.tles;
    const stClient = tleSvc?.getStClient?.();
    res.json({
      sats,
      meta: {
        count:      tles.length,
        staleCount,
        updatedAt:  state.imagingTLEsAt || null,
        typeDist,
        quota:      stClient ? stClient.getDailyQuota() : {},
        refresh:    state.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
      },
    });
  });

  // POST /api/tles/refresh — full manual refresh (local + SpaceTrack incremental + stale batch)
  router.post('/api/tles/refresh', async (req, res) => {
    const { state, pushOpsEvent } = ctx;
    const tleSvc = ctx.services.tles;
    if (state.tleRefresh?.status === 'refreshing') {
      return res.json({ ok: false, reason: 'already_running', refresh: state.tleRefresh });
    }

    // Respond immediately — refreshAll() runs async in the background
    res.json({ ok: true, message: 'Refresh démarré (local + SpaceTrack incrémental)' });

    // Fire-and-forget: refreshAll() guarantees return to 'idle' via try/finally
    tleSvc.refreshAll().then(result => {
      if (result.ok) {
        pushOpsEvent('tles', `TLEs actualisés: ${result.count} satellites, ${result.staleCount} périmés, ${result.pruned || 0} purgés`);
      }
    }).catch(e => console.warn('[tles] refreshAll error:', e.message));
  });

  // POST /api/tles/refresh-celestrak — manual CelesTrak active catalog fetch
  router.post('/api/tles/refresh-celestrak', async (req, res) => {
    const { state, pushOpsEvent } = ctx;
    const tleSvc = ctx.services.tles;
    if (state.tleRefresh?.status === 'refreshing') {
      return res.json({ ok: false, reason: 'already_running', refresh: state.tleRefresh });
    }
    // Respond immediately, run async
    res.json({ ok: true, message: 'Fetch CelesTrak démarré' });
    tleSvc.refreshFromCelestrak(true).then(result => {
      if (result.ok && !result.skipped) {
        pushOpsEvent('tles', `CelesTrak: ${result.received} TLEs, +${result.added} nouveaux, total ${result.total}`);
      }
    }).catch(e => console.warn('[tles/ct] Manual refresh error:', e.message));
  });

  // POST /api/tles/fetch-norad — single satellite via SpaceTrack
  router.post('/api/tles/fetch-norad', async (req, res) => {
    const { state } = ctx;
    const tleSvc = ctx.services.tles;
    const norad = String(req.body?.norad || '').trim();
    if (!norad || !/^\d{1,9}$/.test(norad)) {
      return res.status(400).json({ ok: false, message: 'NORAD ID invalide' });
    }
    const stClient = tleSvc?.getStClient?.();
    if (!stClient?.ready) {
      return res.status(503).json({ ok: false, message: 'SpaceTrack non configuré' });
    }
    try {
      const sats = await tleSvc.fetchNoradFromSpacetrack(norad);
      if (!sats.length) return res.status(404).json({ ok: false, message: `Aucun TLE pour NORAD ${norad}` });

      const sat = sats[0];
      if (state.imagingTLEs) {
        const idx = state.imagingTLEs.findIndex(s => s.satnum === sat.satnum);
        if (idx >= 0) {
          const prev = state.imagingTLEs[idx];
          state.imagingTLEs[idx] = {
            ...prev,
            line1:   sat.line1,
            line2:   sat.line2,
            epochMs: sat.epochMs,
            satrec:  sat.satrec,
            name:    sat.name !== `SAT-${sat.satnum}` ? sat.name : prev.name,
          };
        } else {
          state.imagingTLEs.push(sat);
        }
      }
      res.json({ ok: true, sat: { name: sat.name, satnum: sat.satnum } });
    } catch (err) {
      res.status(502).json({ ok: false, message: err.message });
    }
  });

  // GET /api/tles/search?q=&limit=
  router.get('/api/tles/search', (req, res) => {
    const q     = (req.query.q || '').toLowerCase().trim();
    const limit = Math.min(parseInt(req.query.limit || '20', 10), 200);
    if (!q) return res.json([]);
    const tleSvc = ctx.services.tles;
    const results = tleSvc ? tleSvc.search(q, limit) :
      (ctx.state.imagingTLEs || [])
        .filter(s => s.name.toLowerCase().includes(q) || s.satnum.includes(q))
        .slice(0, limit)
        .map(s => ({ name: s.name, satnum: s.satnum, line1: s.line1, line2: s.line2 }));
    res.json(results);
  });

  // GET /api/tles/:satnum
  router.get('/api/tles/:satnum', (req, res) => {
    const satnum = req.params.satnum.trim();
    const sat = (ctx.state.imagingTLEs || []).find(s => s.satnum === satnum);
    if (!sat) return res.status(404).json({ error: 'Satellite not found' });
    res.json({ name: sat.name, satnum: sat.satnum, line1: sat.line1, line2: sat.line2 });
  });

  return router;
};

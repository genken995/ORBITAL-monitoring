'use strict';
/**
 * backend/routes/overhead.routes.js
 * /api/overhead, /api/passes/:satnum, /api/groundtrack/:norad, /api/groundtracks
 */
const express   = require('express');
const satellite = require('satellite.js');
const RCACHE    = require('../../lib/response-cache');

module.exports = function overheadRoutes(ctx) {
  const router = express.Router();
  const { state } = ctx;

  // Ground track cache
  const _trackCache = new Map();

  // Adaptive TTL: LEO orbits change fast, GEO is nearly static.
  // satrec.no is in rad/min → period = 2π / no (minutes)
  function _trackTTLms(satEntry) {
    if (!satEntry?.satrec?.no) return 5 * 60_000;
    const periodMin = (2 * Math.PI) / satEntry.satrec.no;
    if (periodMin < 130)  return  2 * 60_000;  // LEO  (~90 min orbit)  → 2 min
    if (periodMin < 720)  return 10 * 60_000;  // MEO  (~12 h orbit)    → 10 min
    return 60 * 60_000;                         // GEO/HEO (≥ 24 h)     → 1 h
  }

  function _propagatePoints(satEntry, startMs, endMs, stepMs) {
    const pts = [];
    for (let ms = startMs; ms <= endMs; ms += stepMs) {
      try {
        const date = new Date(ms);
        const pv   = satellite.propagate(satEntry.satrec, date);
        if (!pv?.position) continue;
        const gmst = satellite.gstime(date);
        const gd   = satellite.eciToGeodetic(pv.position, gmst);
        pts.push([
          +(gd.latitude  * 180 / Math.PI).toFixed(3),
          +satellite.degreesLong(gd.longitude).toFixed(3),
        ]);
      } catch (_) {}
    }
    return pts;
  }

  // Overhead satellites (served from pre-computed cache)
  router.get('/api/overhead', (req, res) => {
    if (!RCACHE.serve('overhead', req, res)) {
      res.json(state.overhead);
    }
  });

  // Next passes
  router.get('/api/passes/:satnum', (req, res) => {
    const satnum = req.params.satnum;
    const sat = state.imagingTLEs?.find(s => s.satnum === satnum);
    if (!sat) return res.status(404).json({ error: 'Satellite not found' });
    try {
      const passes = ctx.services.overflight.computeNextPasses(sat, 24, 3);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ satnum, name: sat.name, passes });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Ground track for single satellite
  // Query params:
  //   minutes     (10-200, default 100) — future track duration
  //   step        (10-120, default 30)  — propagation step in seconds
  //   pastMinutes (0-60,   default 0)   — past track duration (dashed line)
  router.get('/api/groundtrack/:norad', (req, res) => {
    const norad       = req.params.norad;
    const minutes     = Math.min(200, Math.max(10, parseInt(req.query.minutes)     || 100));
    const step        = Math.min(120, Math.max(10, parseInt(req.query.step)        || 30));
    const pastMinutes = Math.min( 60, Math.max( 0, parseInt(req.query.pastMinutes) || 0));

    const satEntry = state.imagingTLEs?.find(s => String(s.satnum) === norad);
    if (!satEntry) return res.status(404).json({ error: 'Satellite not found', norad });

    const ttl    = _trackTTLms(satEntry);
    const cached = _trackCache.get(norad);
    // Cache hit: only when no past track is requested (past = always fresh)
    if (!pastMinutes && cached && Date.now() - cached.computedAt < ttl) {
      res.set('Cache-Control', `public, max-age=${Math.floor(ttl / 1000)}`);
      return res.json(cached);
    }

    const now    = Date.now();
    const stepMs = step * 1000;

    const points = _propagatePoints(satEntry, now, now + minutes * 60_000, stepMs);

    let past;
    if (pastMinutes > 0) {
      past = _propagatePoints(satEntry, now - pastMinutes * 60_000, now, stepMs);
    }

    const result = { satnum: norad, name: satEntry.name, points, past, computedAt: now };
    if (!pastMinutes) _trackCache.set(norad, result);
    res.set('Cache-Control', `public, max-age=${Math.floor(ttl / 1000)}`);
    res.json(result);
  });

  // Batch ground tracks (up to 50 satellites)
  router.post('/api/groundtracks', (req, res) => {
    const satnums = (req.body?.satnums || []).slice(0, 50).map(String);
    if (!satnums.length) return res.json({});

    const now    = Date.now();
    const stepMs = 30 * 1000;
    const endMs  = now + 100 * 60 * 1000;
    const result = {};
    let   minTTL = 60 * 60_000; // track smallest TTL in batch for Cache-Control

    for (const norad of satnums) {
      const satEntry = state.imagingTLEs?.find(s => String(s.satnum) === norad);
      if (!satEntry) continue;

      const ttl    = _trackTTLms(satEntry);
      if (ttl < minTTL) minTTL = ttl;

      const cached = _trackCache.get(norad);
      if (cached && now - cached.computedAt < ttl) {
        result[norad] = { points: cached.points };
        continue;
      }

      const points = _propagatePoints(satEntry, now, endMs, stepMs);
      _trackCache.set(norad, { points, computedAt: now });
      result[norad] = { points };
    }

    res.set('Cache-Control', `public, max-age=${Math.floor(minTTL / 1000)}`);
    res.json(result);
  });

  return router;
};

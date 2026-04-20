'use strict';
/**
 * backend/routes/misc.routes.js
 * /api/confidence, /api/rpo, /api/snapshots/capture, misc refresh routes,
 * /api/gpsjam/*, /api/ucs/*
 */
const express = require('express');
const path    = require('path');
const fs      = require('fs');
const RCACHE  = require('../../lib/response-cache');

module.exports = function miscRoutes(ctx) {
  const router = express.Router();
  const { state, pushOpsEvent, DATA_PATHS } = ctx;

  // ── DB stats ──────────────────────────────────────────────────────────────
  router.get('/api/db/stats', (req, res) => {
    const db = ctx.db;
    if (!db) return res.status(503).json({ error: 'DB not available' });
    try { res.json(db.getStats()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Confidence ────────────────────────────────────────────────────────────
  router.get('/api/confidence', (req, res) => {
    const svc = ctx.services.confidence;
    if (svc) return res.json(svc.computeConfidence());
    res.status(503).json({ error: 'Confidence module not loaded' });
  });

  // ── RPO ───────────────────────────────────────────────────────────────────
  router.get('/api/rpo', (req, res) => res.json(state.rpo || {}));

  // ── Snapshot capture ──────────────────────────────────────────────────────
  router.post('/api/snapshots/capture', (req, res) => {
    const id   = Date.now();
    const snap = { id, ...ctx.buildStatusSnapshot() };
    try {
      fs.promises
        .writeFile(path.join(DATA_PATHS.snapshots, `status-${id}.json`), JSON.stringify(snap))
        .catch(() => {});
      res.json({ ok: true, id });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── Manual refresh triggers ────────────────────────────────────────────────
  router.post('/api/refresh/tles', async (req, res) => {
    await ctx.services.tles?.refresh(true).catch(() => {});
    res.json({ ok: true });
  });
  router.post('/api/refresh/gpsjam', async (req, res) => {
    await ctx.services.gpsjam?.refresh().catch(() => {});
    res.json({ ok: true });
  });

  // ── GPS Jam routes ────────────────────────────────────────────────────────
  router.get('/api/gpsjam', (req, res) => {
    res.json(state.gpsJam || { date: null, hexCount: 0, lastUpdated: null, error: null });
  });

  router.get('/api/gpsjam/list', (req, res) => {
    const svc = ctx.services.gpsjam;
    if (!svc) return res.status(503).json({ error: 'GPS Jam service not loaded' });
    res.json(svc.listDates());
  });

  router.get('/api/gpsjam/data/:date', (req, res) => {
    const date = req.params.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date' });
    const svc = ctx.services.gpsjam;
    if (!svc) return res.status(503).json({ error: 'GPS Jam service not loaded' });
    svc.serveDate(req, res, date);
  });

  router.post('/api/gpsjam/fetch', async (req, res) => {
    const date = req.body?.date || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date' });
    const svc = ctx.services.gpsjam;
    if (!svc) return res.status(503).json({ error: 'GPS Jam service not loaded' });
    try {
      const data = await svc.fetchAndSave(date);
      state.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
      ctx.providerOk('gpsjam', `${data.hexes.length} hexes`);
      res.json({ ok: true, date, hexCount: data.hexes.length });
    } catch (e) {
      ctx.providerError('gpsjam', e.message);
      res.status(502).json({ error: e.message, date });
    }
  });

  // ── UCS routes ────────────────────────────────────────────────────────────
  router.get('/api/ucs/status', (req, res) => {
    const svc = ctx.services.ucs;
    if (!svc) return res.status(503).json({ error: 'UCS service not loaded' });
    res.json({
      count:    svc.UCS.size,
      savedAt:  svc.UCS_META.savedAt,
      ageHours: svc.UCS_META.savedAt
        ? Math.round((Date.now() - new Date(svc.UCS_META.savedAt).getTime()) / 3_600_000 * 10) / 10
        : null,
    });
  });

  router.get('/api/ucs/catalog', (req, res) => {
    if (RCACHE.serve('ucs-catalog', req, res)) return;
    const svc = ctx.services.ucs;
    if (!svc) return res.status(503).json({ error: 'UCS service not loaded' });
    const entries = svc.UCS_ARRAY.map(e => ({
      norad:           e.norad,
      name:            e.name,
      country:         e.country,
      users:           e.users,
      purpose:         e.purpose,
      detailedPurpose: e.detailedPurpose,
      orbitClass:      e.orbitClass,
      perigee:         e.perigee,
      apogee:          e.apogee,
      inclination:     e.inclination,
      launchDate:      e.launchDate,
      operator:        e.operator,
      sensorType:      e.sensorType,
      userClass:       e.userClass,
    }));
    res.json({
      count:   svc.UCS_ARRAY.length,
      savedAt: svc.UCS_META.savedAt,
      entries,
    });
  });

  router.get('/api/ucs/:norad', (req, res) => {
    const svc = ctx.services.ucs;
    if (!svc) return res.status(503).json({ error: 'UCS service not loaded' });
    const entry = svc.UCS.get(String(req.params.norad));
    if (!entry) return res.status(404).json({ error: 'not found' });
    res.json(entry);
  });

  router.post('/api/ucs/refresh', async (req, res) => {
    const svc = ctx.services.ucs;
    if (!svc) return res.status(503).json({ error: 'UCS service not loaded' });
    svc.forceRefresh().catch(() => {});
    res.json({ ok: true, message: 'UCS refresh démarré' });
  });

  return router;
};

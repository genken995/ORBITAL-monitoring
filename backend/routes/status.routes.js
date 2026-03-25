'use strict';
/**
 * backend/routes/status.routes.js
 * /api/status, /api/ping, /api/health, /api/history, /api/history/export
 */
const express = require('express');
const fs      = require('fs');
const path    = require('path');
const RCACHE  = require('../../lib/response-cache');

const HISTORY_DIR = path.join(__dirname, '../../data/tle-history');

module.exports = function statusRoutes(ctx) {
  const router = express.Router();
  const { state, config, buildStatusSnapshot, buildHealthSnapshot } = ctx;

  // Status snapshot (served from pre-computed cache)
  router.get('/api/status', (req, res) => {
    if (!RCACHE.serve('status', req, res)) {
      res.json(buildStatusSnapshot());
    }
  });

  // Ping / health check
  router.get('/api/ping', (req, res) => {
    res.json({
      ok: true,
      version: '2.0.0',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      config: {
        observer: config.observer,
        port: config.server?.port || 8080,
      },
    });
  });

  // Comprehensive health check — providers + service-level stats
  router.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    const now = Date.now();

    const maneuverSvc = ctx.services.maneuver;
    const tleCount    = (state.imagingTLEs || []).length;
    const maneuvers   = maneuverSvc?.getAll?.() || state.maneuvers || [];
    const man24h      = maneuvers.filter(m => now - new Date(m.detectedAt || m.ts).getTime() < 86_400_000).length;

    let histSatCount = 0;
    try {
      if (fs.existsSync(HISTORY_DIR)) {
        histSatCount = fs.readdirSync(HISTORY_DIR)
          .filter(f => f.endsWith('.json') && !f.includes('compiled')).length;
      }
    } catch (_) {}

    const providerStatuses = Object.values(state.providers || {}).map(p => p.status);
    const overallStatus = providerStatuses.some(s => s === 'error') ? 'degraded'
                        : providerStatuses.some(s => s === 'warn')  ? 'warn'
                        : 'operational';

    res.json({
      status:    overallStatus,
      uptime:    Math.floor(process.uptime()),
      version:   '2.0.0',
      timestamp: new Date().toISOString(),
      services: {
        tles:       { ok: tleCount > 0,  count: tleCount, lastRefresh: state.providers?.spacetrack?.lastSuccess || state.providers?.celestrak?.lastSuccess || null },
        maneuver:   { ok: true, detected30d: maneuvers.length, detected24h: man24h },
        tleHistory: { ok: true, satellites: histSatCount },
        sse:        { clients: ctx.sseClientCount?.() ?? 0 },
      },
      providers: buildHealthSnapshot(),
      alerts: {
        sitrep:             state.sitrep?.threatLevel || 'NOMINAL',
        activeManeuvers24h: man24h,
        activeConjunctions: (state.conjunctions || []).length,
      },
    });
  });

  // Ops history
  router.get('/api/history', (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || '200', 10), 800);
    res.set('Cache-Control', 'no-cache');
    res.json({ events: state.opsHistory.slice(-limit) });
  });

  // Ops history export (JSON or CSV)
  router.get('/api/history/export', (req, res) => {
    const fmt    = (req.query.format || 'json').toLowerCase();
    const limit  = Math.min(parseInt(req.query.limit || '800', 10), 800);
    const events = state.opsHistory.slice(-limit);

    if (fmt === 'csv') {
      const rows = ['ts,type,message'];
      for (const ev of events) {
        const ts  = (ev.ts  || '').replace(/,/g, ' ');
        const typ = (ev.type    || '').replace(/,/g, ' ');
        const msg = (ev.message || '').replace(/"/g, '""').replace(/\n/g, ' ');
        rows.push(`${ts},${typ},"${msg}"`);
      }
      res.set('Content-Type', 'text/csv');
      res.set('Content-Disposition', `attachment; filename="orbital-ops-${Date.now()}.csv"`);
      res.send(rows.join('\n'));
    } else {
      res.set('Content-Disposition', `attachment; filename="orbital-ops-${Date.now()}.json"`);
      res.json({ exportedAt: new Date().toISOString(), count: events.length, events });
    }
  });

  return router;
};

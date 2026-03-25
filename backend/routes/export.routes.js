'use strict';
/**
 * backend/routes/export.routes.js
 *
 * Data export endpoints — CCSDS OEM, CDM, KML.
 *
 * All responses use Content-Disposition: attachment so browsers trigger a download.
 *
 *   GET /api/export/oem/:norad
 *         ?hours=24         look-ahead window (default 24, max 72)
 *         ?stepSec=60       time step in seconds (default 60, min 10, max 600)
 *
 *   GET /api/export/cdm/screening
 *         → CDM batch for all current local-screening results
 *
 *   GET /api/export/cdm/:norad1/:norad2
 *         → CDM for a single conjunction pair (must be in latest screening results)
 *
 *   GET /api/export/kml
 *         ?watchlist=NAME   export all satellites in a watchlist
 *         ?satnum=NORAD     export single satellite
 *         ?hours=24         ground-track duration (default 24, max 72)
 *         ?stepSec=60       propagation step (default 60)
 *
 *   GET /api/export/kml/:norad
 *         → shorthand for single-satellite KML
 */
const express = require('express');

module.exports = function exportRoutes(ctx) {
  const router = express.Router();

  function svc(res) {
    const s = ctx.services.export;
    if (!s) { res.status(503).json({ error: 'export service not available' }); return null; }
    return s;
  }

  function sendFile(res, result) {
    if (!result) return res.status(404).json({ error: 'No data to export — satellite not found or no results' });
    res.set('Content-Type', result.mimeType || 'text/plain; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.set('Cache-Control', 'no-cache');
    res.send(result.content);
  }

  // ── OEM ───────────────────────────────────────────────────────────────────────
  router.get('/api/export/oem/:norad', (req, res) => {
    const s = svc(res); if (!s) return;
    const hours   = Math.min(72, Math.max(1,   parseFloat(req.query.hours)   || 24));
    const stepSec = Math.min(600, Math.max(10, parseInt(req.query.stepSec)   || 60));
    const result  = s.generateOEM(req.params.norad, { hoursAhead: hours, stepSec });
    sendFile(res, result);
  });

  // ── CDM batch (all screening results) ────────────────────────────────────────
  router.get('/api/export/cdm/screening', (req, res) => {
    const s = svc(res); if (!s) return;
    const result = s.generateCDMBatch();
    if (!result) return res.status(404).json({ error: 'No screening results — run POST /api/screening/run first' });
    sendFile(res, result);
  });

  // ── CDM single pair ───────────────────────────────────────────────────────────
  router.get('/api/export/cdm/:norad1/:norad2', (req, res) => {
    const s = svc(res); if (!s) return;
    const { norad1, norad2 } = req.params;

    // Find the conjunction in latest screening results or external conjunctions
    const results = ctx.services.screening?.getResults() || [];
    let conj = results.find(c =>
      (c.norad1 === norad1 && c.norad2 === norad2) ||
      (c.norad1 === norad2 && c.norad2 === norad1)
    );

    // Fallback to external CDM data
    if (!conj) {
      const extAlerts = ctx.state.conjunctions?.alerts || [];
      conj = extAlerts.find(c =>
        (c.norad1 === norad1 && c.norad2 === norad2) ||
        (c.norad1 === norad2 && c.norad2 === norad1)
      );
    }

    if (!conj) {
      return res.status(404).json({
        error: `No conjunction found for pair ${norad1}/${norad2}. ` +
               'Run POST /api/screening/run to generate local results.',
      });
    }
    sendFile(res, s.generateCDM(conj));
  });

  // ── KML (watchlist or single sat via query) ───────────────────────────────────
  router.get('/api/export/kml', (req, res) => {
    const s = svc(res); if (!s) return;
    if (!req.query.watchlist && !req.query.satnum) {
      return res.status(400).json({ error: 'watchlist or satnum parameter required' });
    }
    const hours   = Math.min(72, Math.max(1, parseFloat(req.query.hours)   || 24));
    const stepSec = Math.min(600, Math.max(30, parseInt(req.query.stepSec) || 60));
    const result  = s.generateKML({
      watchlist: req.query.watchlist || null,
      satnum:    req.query.satnum    || null,
      hoursAhead: hours,
      stepSec,
    });
    sendFile(res, result);
  });

  // ── KML single satellite (shorthand) ─────────────────────────────────────────
  router.get('/api/export/kml/:norad', (req, res) => {
    const s = svc(res); if (!s) return;
    const hours   = Math.min(72, Math.max(1, parseFloat(req.query.hours)   || 24));
    const stepSec = Math.min(600, Math.max(30, parseInt(req.query.stepSec) || 60));
    const result  = s.generateKML({ satnum: req.params.norad, hoursAhead: hours, stepSec });
    sendFile(res, result);
  });

  return router;
};

'use strict';
/**
 * backend/routes/config.routes.js
 * GET/POST /api/config and /api/config/observer
 */
const express = require('express');
const path    = require('path');
const fs      = require('fs');

module.exports = function configRoutes(ctx) {
  const router = express.Router();
  const { config } = ctx;

  router.get('/api/config', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ observer: config.observer, visibility: config.visibility });
  });

  router.post('/api/config/observer', (req, res) => {
    const { lat, lon, alt_m, name } = req.body || {};
    if (typeof lat !== 'number' || typeof lon !== 'number')
      return res.status(400).json({ error: 'lat and lon required' });
    config.observer.lat   = lat;
    config.observer.lon   = lon;
    config.observer.alt_m = alt_m || 0;
    if (name) config.observer.name = name;
    try {
      fs.writeFileSync(
        path.join(__dirname, '../../config.json'),
        JSON.stringify(config, null, 2)
      );
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
};

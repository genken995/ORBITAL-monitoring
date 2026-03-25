'use strict';
/**
 * backend/routes/weather.routes.js
 * /api/weather + POST /api/refresh/weather
 */
const express = require('express');

module.exports = function weatherRoutes(ctx) {
  const router = express.Router();
  const { state } = ctx;

  router.get('/api/weather', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json(state.weather);
  });

  router.post('/api/refresh/weather', async (req, res) => {
    await ctx.services.weather?.refresh().catch(() => {});
    res.json({ ok: true });
  });

  return router;
};

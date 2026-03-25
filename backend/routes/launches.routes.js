'use strict';
/**
 * backend/routes/launches.routes.js
 * /api/launches + POST /api/refresh/launches
 */
const express = require('express');

module.exports = function launchesRoutes(ctx) {
  const router = express.Router();
  const { state } = ctx;

  router.get('/api/launches', (req, res) => {
    res.set('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
    res.json(state.launches);
  });

  router.post('/api/refresh/launches', async (req, res) => {
    await ctx.services.launches?.refresh().catch(() => {});
    res.json({ ok: true });
  });

  return router;
};

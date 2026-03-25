'use strict';
/**
 * backend/routes/conjunctions.routes.js
 * /api/conjunctions + POST /api/refresh/conjunctions
 */
const express = require('express');

module.exports = function conjunctionsRoutes(ctx) {
  const router = express.Router();
  const { state } = ctx;

  router.get('/api/conjunctions', (req, res) => {
    res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    res.json(state.conjunctions);
  });

  router.post('/api/refresh/conjunctions', async (req, res) => {
    await ctx.services.conjunctions?.refresh().catch(() => {});
    // Also re-run RPO after conjunction refresh
    try { ctx.services.rpo?.refresh(); } catch (_) {}
    res.json({ ok: true });
  });

  return router;
};

'use strict';
/**
 * backend/routes/credentials.routes.js
 * GET/POST/DELETE /api/credentials — with Zod validation
 */
const express = require('express');
const { CredentialsSchema } = require('../../schemas/credentials');
const { validate } = require('../middleware/validate');

module.exports = function credentialsRoutes(ctx) {
  const router = express.Router();
  const credStore = require('../../lib/runtime-credentials');
  const PROVIDERS = ctx.services.providers || global.PROVIDERS;

  router.get('/api/credentials', (req, res) => {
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

  router.post('/api/credentials', validate(CredentialsSchema), async (req, res) => {
    const { spacetrack } = req.body || {};
    if (spacetrack?.user) process.env.SPACETRACK_USER = spacetrack.user;
    if (spacetrack?.pass) process.env.SPACETRACK_PASS = spacetrack.pass;
    if (spacetrack?.user && spacetrack?.pass) {
      await credStore.store({ SPACETRACK_USER: spacetrack.user, SPACETRACK_PASS: spacetrack.pass })
        .catch(e => console.warn('[credentials] Store error:', e.message));
      ctx.services.tles?.refresh().catch(() => {});
    }
    res.json({ ok: true, ready: PROVIDERS.spacetrack.ready, persisted: credStore.hasFile() });
  });

  router.delete('/api/credentials', (req, res) => {
    delete process.env.SPACETRACK_USER;
    delete process.env.SPACETRACK_PASS;
    credStore.clear();
    res.json({ ok: true, cleared: true });
  });

  return router;
};

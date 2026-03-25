'use strict';
/**
 * backend/routes/webhook.routes.js
 *
 * C2 webhook management API.
 *
 *   GET    /api/webhooks               → list all webhooks
 *   POST   /api/webhooks               → create webhook
 *   GET    /api/webhooks/:id           → get single webhook
 *   PUT    /api/webhooks/:id           → update webhook
 *   DELETE /api/webhooks/:id           → delete webhook
 *   POST   /api/webhooks/:id/test      → send test ping
 *   GET    /api/webhooks/:id/log       → last N delivery results
 *
 * Create payload:
 *   {
 *     url:         "https://example.com/hook",   // required
 *     events:      ["maneuver","fragmentation"],  // optional, default full set
 *     secret:      "mysecret",                   // optional, HMAC-SHA256 signing
 *     enabled:     true,                         // optional, default true
 *     description: "My ops channel"              // optional
 *   }
 *
 * Supported event types:
 *   maneuver  maneuver_alert  fragmentation  sitrep
 *   screening_alert  constellation_health  conjunction_alert
 *   rpo_scan  provider_error  *  (all events)
 */
const express = require('express');

module.exports = function webhookRoutes(ctx) {
  const router = express.Router();

  function svc(res) {
    const s = ctx.services.webhook;
    if (!s) { res.status(503).json({ error: 'webhook service not available' }); return null; }
    return s;
  }

  router.get('/api/webhooks', (req, res) => {
    const s = svc(res); if (!s) return;
    res.set('Cache-Control', 'no-cache');
    res.json(s.getAll().map(wh => ({
      ...wh,
      secret: wh.secret ? '***' : null,  // never expose secret in list
    })));
  });

  router.post('/api/webhooks', (req, res) => {
    const s = svc(res); if (!s) return;
    try {
      res.status(201).json(s.create(req.body));
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.get('/api/webhooks/:id', (req, res) => {
    const s = svc(res); if (!s) return;
    const wh = s.get(req.params.id);
    if (!wh) return res.status(404).json({ error: `Webhook "${req.params.id}" not found` });
    res.set('Cache-Control', 'no-cache');
    res.json({ ...wh, secret: wh.secret ? '***' : null });
  });

  router.put('/api/webhooks/:id', (req, res) => {
    const s = svc(res); if (!s) return;
    try {
      res.json(s.update(req.params.id, req.body));
    } catch (e) { res.status(404).json({ error: e.message }); }
  });

  router.delete('/api/webhooks/:id', (req, res) => {
    const s = svc(res); if (!s) return;
    try { s.delete(req.params.id); res.json({ ok: true }); }
    catch (e) { res.status(404).json({ error: e.message }); }
  });

  router.post('/api/webhooks/:id/test', async (req, res) => {
    const s = svc(res); if (!s) return;
    try {
      const ok = await s.test(req.params.id);
      res.json({ ok, message: ok ? 'Test ping delivered successfully' : 'Delivery failed — check URL and connectivity' });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.get('/api/webhooks/:id/log', (req, res) => {
    const s = svc(res); if (!s) return;
    const wh = s.get(req.params.id);
    if (!wh) return res.status(404).json({ error: `Webhook "${req.params.id}" not found` });
    const limit = Math.min(50, parseInt(req.query.limit || '20'));
    res.set('Cache-Control', 'no-cache');
    res.json(s.getLog(req.params.id).slice(0, limit));
  });

  return router;
};

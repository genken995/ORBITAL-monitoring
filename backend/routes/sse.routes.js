'use strict';
/**
 * backend/routes/sse.routes.js
 * Server-Sent Events endpoint.
 */
const express = require('express');
const RCACHE  = require('../../lib/response-cache');

module.exports = function sseRoutes(ctx) {
  const router = express.Router();
  const { sseClients, broadcastSSERaw, broadcastSSE } = ctx;

  // SSE endpoint
  router.get('/api/events', (req, res) => {
    res.setHeader('Content-Type',  'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection',    'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('event: connected\ndata: {}\n\n');

    sseClients.add(res);

    // Immediately send current state so client doesn't wait for next broadcast tick
    if (RCACHE.has('status'))   res.write(`event: status\ndata: ${RCACHE._store.get('status').raw}\n\n`);
    if (RCACHE.has('overhead')) res.write(`event: overhead\ndata: ${RCACHE._store.get('overhead').raw}\n\n`);

    req.on('close', () => sseClients.delete(res));
  });

  return router;
};

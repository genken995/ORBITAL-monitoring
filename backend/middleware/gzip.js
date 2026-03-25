'use strict';
/**
 * backend/middleware/gzip.js
 * Compresses all JSON responses (not SSE streams) using Node built-in zlib.
 * Reduces 100 KB status payloads to ~10 KB; 1 MB catalog responses to ~80 KB.
 */
const zlib = require('zlib');

function gzipMiddleware(req, res, next) {
  if (!(req.headers['accept-encoding'] || '').includes('gzip')) return next();

  const _json = res.json.bind(res);
  res.json = function gzippedJson(data) {
    if (res.headersSent) return;
    const raw = JSON.stringify(data);
    if (raw.length < 1024) return _json(data);          // skip tiny payloads
    zlib.gzip(Buffer.from(raw, 'utf8'), { level: 6 }, (err, buf) => {
      if (err || res.headersSent) return _json(data);   // fallback on error
      res.set({
        'Content-Type':     'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Content-Length':   buf.length,
        'Vary':             'Accept-Encoding',
      });
      res.end(buf);
    });
  };
  next();
}

module.exports = { gzipMiddleware };

'use strict';

/**
 * lib/response-cache.js
 *
 * Pre-computed, pre-gzipped response cache for heavy API endpoints.
 *
 * Strategy:
 *  • When underlying data changes (TLE update, UCS load, SGP4 tick…) the
 *    producer calls `RCACHE.set(key, data)`.  The JSON is serialised and
 *    compressed ONCE, synchronously (zlib.gzipSync is fast at level 4).
 *  • On every subsequent HTTP request the raw bytes are written directly —
 *    no JSON.stringify, no async gzip, no middleware overhead.
 *  • ETag support: clients that already have the response get a 304 in <1 ms.
 *
 * Usage:
 *   const RCACHE = require('../lib/response-cache');
 *
 *   // Produce (called from background loops):
 *   RCACHE.set('status', buildStatusSnapshot());
 *   RCACHE.set('overhead', STATE.overhead);
 *
 *   // Consume (called from route handlers):
 *   app.get('/api/status', (req, res) => {
 *     if (!RCACHE.serve('status', req, res)) res.json(buildStatusSnapshot());
 *   });
 */

const zlib = require('zlib');

class ResponseCache {
  constructor() {
    this._store = new Map();
  }

  /**
   * Serialise `data`, compress it, and store the result.
   * Called from background update loops (not from request handlers).
   * @param {string} key
   * @param {*}      data   — anything JSON-serialisable
   */
  set(key, data) {
    try {
      const raw     = JSON.stringify(data);
      const gzipped = zlib.gzipSync(Buffer.from(raw, 'utf8'), { level: 4 });
      // Simple ETag: hex of the compressed length + first 8 chars of raw
      const etag    = `"${gzipped.length.toString(16)}${raw.slice(1, 5)}"`;
      this._store.set(key, { raw, gzipped, etag, ts: Date.now() });
    } catch (e) {
      console.warn('[rcache] set failed for', key, e.message);
    }
    return this;
  }

  /** Remove a single entry (force-miss on next request). */
  invalidate(key) {
    this._store.delete(key);
    return this;
  }

  /** Return true if key exists in cache. */
  has(key) {
    return this._store.has(key);
  }

  /** Age of a cache entry in milliseconds, or Infinity if not cached. */
  ageMs(key) {
    const e = this._store.get(key);
    return e ? Date.now() - e.ts : Infinity;
  }

  /**
   * Serve a cached entry directly to `res`, bypassing the gzip middleware.
   * Returns true if cache hit; false if caller must build the response itself.
   *
   * @param {string}           key
   * @param {express.Request}  req
   * @param {express.Response} res
   * @returns {boolean}
   */
  serve(key, req, res) {
    const entry = this._store.get(key);
    if (!entry) return false;

    // ETag / conditional-GET support
    if (req.headers['if-none-match'] === entry.etag) {
      res.status(304).end();
      return true;
    }

    const acceptsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'ETag':         entry.etag,
      'Vary':         'Accept-Encoding',
    });

    if (acceptsGzip) {
      res.set({ 'Content-Encoding': 'gzip', 'Content-Length': entry.gzipped.length });
      res.end(entry.gzipped);
    } else {
      res.set({ 'Content-Length': Buffer.byteLength(entry.raw) });
      res.end(entry.raw);
    }
    return true;
  }
}

// Singleton — shared across all backend modules that require() this file.
module.exports = new ResponseCache();

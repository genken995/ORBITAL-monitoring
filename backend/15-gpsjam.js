'use strict';

/**
 * backend/15-gpsjam.js
 * GPS Jamming data layer — gpsjam.org H3 hex feed.
 *
 * Data flow:
 *   1. Fetch CSV  https://gpsjam.org/data/YYYY-MM-DD-h3_4.csv
 *      (custom full-body timeout — fixes hang caused by PROVIDERS.fetchText
 *       clearing the AbortController timer after headers arrive)
 *   2. Parse → { date, maxProb, hexes:[{id,prob}] }
 *   3. Save raw JSON  GPSJAM/YYYY-MM-DD.json
 *   4. Pre-compute GeoJSON once, gzip it, store:
 *        memory  → _cache Map (last MAX_CACHED_DATES dates)
 *        disk    → GPSJAM/YYYY-MM-DD.geo.gz  (survives restarts)
 *   5. Serve pre-gzipped bytes directly — no JSON.stringify / no H3 work per request
 *
 * Routes:
 *   GET  /api/gpsjam/list          → [{date, count}]
 *   GET  /api/gpsjam/data/:date    → GeoJSON FeatureCollection (pre-built, gzipped)
 *   POST /api/gpsjam/fetch         → { date? } fetch + save given date (default today)
 */
module.exports = function initGPSJam(app) {
  const h3   = require('h3-js');
  const path = require('path');
  const fs   = require('fs');
  const zlib = require('zlib');

  const GPSJAM_DIR       = path.join(__dirname, '..', 'GPSJAM');
  const MAX_CACHED_DATES = 7;

  if (!fs.existsSync(GPSJAM_DIR)) fs.mkdirSync(GPSJAM_DIR, { recursive: true });

  // ── In-memory cache: date → { gzipped:Buffer, etag:string, hexCount:int } ─
  const _cache = new Map();

  function todayStr()   { return new Date().toISOString().slice(0, 10); }
  function rawPath(d)   { return path.join(GPSJAM_DIR, `${d}.json`); }
  function geoGzPath(d) { return path.join(GPSJAM_DIR, `${d}.geo.gz`); }

  // ── CSV parse ─────────────────────────────────────────────────────────────
  function parseCSV(csv, date) {
    const lines = csv.trim().split('\n');
    const hexes = [];
    let maxProb = 0;
    for (const line of lines) {
      const parts = line.trim().split(',');
      if (parts.length < 3) continue;
      const id = parts[0].trim();
      if (!/^[0-9a-f]{15}$/i.test(id)) continue;
      const good  = parseInt(parts[1], 10);
      const bad   = parseInt(parts[2], 10);
      const total = good + bad;
      if (!total || bad === 0) continue;
      const prob = bad / total;
      if (!isFinite(prob) || prob < 0.02) continue;
      const p = Math.min(1, prob);
      if (p > maxProb) maxProb = p;
      hexes.push({ id, prob: Math.round(p * 10000) / 10000 });
    }
    return { date, maxProb, hexes };
  }

  // ── H3 → GeoJSON (one-time computation) ──────────────────────────────────
  function buildGeoJSON(hexes) {
    const features = [];
    for (const hex of hexes) {
      let boundary;
      try { boundary = h3.cellToBoundary(hex.id); } catch (_) { continue; }
      const coords = [...boundary, boundary[0]].map(([lat, lon]) => [lon, lat]);
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [coords] },
        properties: { prob: hex.prob },
      });
    }
    return { type: 'FeatureCollection', features };
  }

  // ── Pre-build + cache (memory + disk) ────────────────────────────────────
  function _buildAndCache(data) {
    const t0      = Date.now();
    const geojson = buildGeoJSON(data.hexes);
    const payload = { date: data.date, hexCount: data.hexes.length, maxProb: data.maxProb, geojson };
    const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 5 });
    const etag    = `"gz-${gzipped.length.toString(16)}-${data.date}"`;
    const entry   = { gzipped, etag, hexCount: data.hexes.length };

    // LRU eviction
    if (_cache.size >= MAX_CACHED_DATES) _cache.delete(_cache.keys().next().value);
    _cache.set(data.date, entry);

    // Persist to disk (fire-and-forget)
    fs.promises.writeFile(geoGzPath(data.date), gzipped).catch(() => {});

    console.log(`[gpsjam] GeoJSON built: ${data.hexes.length} hexes → ${(gzipped.length / 1024).toFixed(0)} KB gz in ${Date.now() - t0}ms`);
    return entry;
  }

  // ── Send cached entry ─────────────────────────────────────────────────────
  function _sendCached(req, res, entry) {
    if (req.headers['if-none-match'] === entry.etag) return res.status(304).end();
    const wantsGzip = (req.headers['accept-encoding'] || '').includes('gzip');
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'ETag': entry.etag,
               'Cache-Control': 'public, max-age=3600', 'Vary': 'Accept-Encoding' });
    if (wantsGzip) {
      res.set({ 'Content-Encoding': 'gzip', 'Content-Length': entry.gzipped.length });
      return res.end(entry.gzipped);
    }
    const raw = zlib.gunzipSync(entry.gzipped);
    res.set('Content-Length', raw.length);
    res.end(raw);
  }

  // ── Serve a date: memory → disk geo.gz → raw JSON fallback ───────────────
  function _serveDate(req, res, date) {
    // 1. Memory cache (instant)
    if (_cache.has(date)) return _sendCached(req, res, _cache.get(date));

    // 2. Pre-built gzip on disk (fast — just read + send)
    const gp = geoGzPath(date);
    if (fs.existsSync(gp)) {
      try {
        const gzipped = fs.readFileSync(gp);
        const etag    = `"gz-${gzipped.length.toString(16)}-${date}"`;
        const entry   = { gzipped, etag, hexCount: 0 };
        if (_cache.size >= MAX_CACHED_DATES) _cache.delete(_cache.keys().next().value);
        _cache.set(date, entry);
        return _sendCached(req, res, entry);
      } catch (_) { /* fall through */ }
    }

    // 3. Raw JSON fallback (first request after server restart without geo.gz)
    const rp = rawPath(date);
    if (!fs.existsSync(rp)) return res.status(404).json({ error: 'Date not cached', date });
    try {
      const data  = JSON.parse(fs.readFileSync(rp, 'utf8'));
      const entry = _buildAndCache(data);
      return _sendCached(req, res, entry);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // ── CSV download with FULL-BODY timeout ───────────────────────────────────
  // PROVIDERS.fetchText clears the AbortController timer when response headers
  // arrive (in _fetchRaw's finally block), leaving the body read without any
  // timeout. This custom function keeps the signal active for the entire
  // download including the response body.
  async function _fetchCSV(url, timeoutMs) {
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await apiFetch(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent':      'Mozilla/5.0 ORBITAL-OPS/2.0',
          'Accept':          'text/csv,*/*',
          'Accept-Encoding': 'gzip, deflate, br',
          'Referer':         'https://gpsjam.org/',
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      // res.text() is still covered by the abort signal (timer not yet cleared)
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Fetch + save ──────────────────────────────────────────────────────────
  async function fetchAndSave(date) {
    const url = `https://gpsjam.org/data/${date}-h3_4.csv`;
    console.log(`[gpsjam] Downloading ${url}`);

    const csv  = await _fetchCSV(url, 120_000); // 2-min total-body timeout
    const data = parseCSV(csv, date);
    if (data.hexes.length === 0) throw new Error('No hex data parsed from CSV');

    // Save raw JSON (async, non-blocking)
    fs.promises.writeFile(rawPath(date), JSON.stringify(data)).catch(() => {});
    console.log(`[gpsjam] Saved ${data.hexes.length} hexes for ${date} — building GeoJSON…`);

    // Pre-compute GeoJSON synchronously so the next GET is instant
    _buildAndCache(data);

    return data;
  }

  // ── Warm in-memory cache from disk on startup ─────────────────────────────
  function _warmCache() {
    try {
      const dates = fs.readdirSync(GPSJAM_DIR)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.geo\.gz$/.test(f))
        .map(f => f.replace('.geo.gz', ''))
        .sort().reverse()
        .slice(0, MAX_CACHED_DATES);

      for (const date of dates) {
        try {
          const gzipped = fs.readFileSync(geoGzPath(date));
          const etag    = `"gz-${gzipped.length.toString(16)}-${date}"`;
          _cache.set(date, { gzipped, etag, hexCount: 0 });
        } catch (_) {}
      }
      if (dates.length) console.log(`[gpsjam] Warmed cache for: ${dates.join(', ')}`);
    } catch (e) {
      console.warn('[gpsjam] Cache warm failed:', e.message);
    }
  }

  // ── Global refresh (called by 09-startup.js) ──────────────────────────────
  global.refreshGPSJam = async function () {
    const date = todayStr();
    try {
      const fp = rawPath(date);
      if (fs.existsSync(fp)) {
        const age = Date.now() - fs.statSync(fp).mtimeMs;
        if (age < 3_600_000) {
          const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
          // Ensure geo cache exists (rebuild if missing after restart)
          if (!_cache.has(date) && !fs.existsSync(geoGzPath(date))) _buildAndCache(data);
          STATE.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
          providerOk('gpsjam', `${data.hexes.length} hexes (cached)`);
          return;
        }
      }
      const data = await fetchAndSave(date);
      STATE.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
      providerOk('gpsjam', `${data.hexes.length} hexes`);
      pushOpsEvent('gpsjam', `GPSJAM mis à jour: ${data.hexes.length} cellules (${date})`);
    } catch (e) {
      STATE.gpsJam = { ...STATE.gpsJam, error: e.message };
      providerError('gpsjam', e.message);
      console.warn('[gpsjam] Fetch failed:', e.message);
    }
  };

  // ── Routes ────────────────────────────────────────────────────────────────

  app.get('/api/gpsjam/list', (req, res) => {
    try {
      const files = fs.readdirSync(GPSJAM_DIR)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort().reverse()
        .map(f => {
          const date = f.replace('.json', '');
          // Use in-memory count if available, else read from raw file
          if (_cache.has(date) && _cache.get(date).hexCount > 0) {
            return { date, count: _cache.get(date).hexCount };
          }
          let count = 0;
          try { count = JSON.parse(fs.readFileSync(path.join(GPSJAM_DIR, f), 'utf8')).hexes?.length || 0; } catch (_) {}
          return { date, count };
        });
      res.json(files);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Serve GeoJSON — pre-built, pre-gzipped, served in <10ms for cached dates
  app.get('/api/gpsjam/data/:date', (req, res) => {
    const date = req.params.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date' });
    _serveDate(req, res, date);
  });

  app.post('/api/gpsjam/fetch', async (req, res) => {
    const date = req.body?.date || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date' });
    try {
      const data = await fetchAndSave(date);
      STATE.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
      providerOk('gpsjam', `${data.hexes.length} hexes`);
      res.json({ ok: true, date, hexCount: data.hexes.length });
    } catch (e) {
      providerError('gpsjam', e.message);
      res.status(502).json({ error: e.message, date });
    }
  });

  app.get('/api/gpsjam', (req, res) => {
    res.json(STATE.gpsJam || { date: null, hexCount: 0, lastUpdated: null, error: null });
  });

  // ── Auto-refresh schedule ─────────────────────────────────────────────────
  const GPSJAM_INTERVAL_MS = CONFIG.timings?.gpsjamRefreshMs || 14_400_000; // 4h

  setImmediate(() => {
    _warmCache();
    refreshGPSJam().catch(e => console.warn('[gpsjam] Initial fetch:', e.message));
  });
  setInterval(() => {
    refreshGPSJam().catch(e => console.warn('[gpsjam] Refresh error:', e.message));
  }, GPSJAM_INTERVAL_MS);

  console.log('[15-gpsjam] GPSJAM routes registered');
};

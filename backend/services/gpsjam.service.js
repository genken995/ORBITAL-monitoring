'use strict';
/**
 * backend/services/gpsjam.service.js
 * GPS Jamming data layer — gpsjam.org H3 hex feed.
 */
const h3   = require('h3-js');
const path = require('path');
const fs   = require('fs');
const zlib = require('zlib');

const GPSJAM_DIR       = path.join(__dirname, '../../GPSJAM');
const MAX_CACHED_DATES = 7;

class GPSJamService {
  constructor(ctx) {
    this.ctx = ctx;
    this._cache = new Map(); // date → { gzipped:Buffer, etag:string, hexCount:int }
    if (!fs.existsSync(GPSJAM_DIR)) fs.mkdirSync(GPSJAM_DIR, { recursive: true });
  }

  _todayStr()   { return new Date().toISOString().slice(0, 10); }
  _rawPath(d)   { return path.join(GPSJAM_DIR, `${d}.json`); }
  _geoGzPath(d) { return path.join(GPSJAM_DIR, `${d}.geo.gz`); }

  _parseCSV(csv, date) {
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

  _buildGeoJSON(hexes) {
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

  _buildAndCache(data) {
    const t0      = Date.now();
    const geojson = this._buildGeoJSON(data.hexes);
    const payload = { date: data.date, hexCount: data.hexes.length, maxProb: data.maxProb, geojson };
    const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 5 });
    const etag    = `"gz-${gzipped.length.toString(16)}-${data.date}"`;
    const entry   = { gzipped, etag, hexCount: data.hexes.length };

    if (this._cache.size >= MAX_CACHED_DATES) this._cache.delete(this._cache.keys().next().value);
    this._cache.set(data.date, entry);

    fs.promises.writeFile(this._geoGzPath(data.date), gzipped).catch(() => {});

    console.log(`[gpsjam] GeoJSON built: ${data.hexes.length} hexes → ${(gzipped.length / 1024).toFixed(0)} KB gz in ${Date.now() - t0}ms`);
    return entry;
  }

  _sendCached(req, res, entry) {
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

  serveDate(req, res, date) {
    // 1. Memory cache (instant)
    if (this._cache.has(date)) return this._sendCached(req, res, this._cache.get(date));

    // 2. Pre-built gzip on disk
    const gp = this._geoGzPath(date);
    if (fs.existsSync(gp)) {
      try {
        const gzipped = fs.readFileSync(gp);
        const etag    = `"gz-${gzipped.length.toString(16)}-${date}"`;
        const entry   = { gzipped, etag, hexCount: 0 };
        if (this._cache.size >= MAX_CACHED_DATES) this._cache.delete(this._cache.keys().next().value);
        this._cache.set(date, entry);
        return this._sendCached(req, res, entry);
      } catch (_) {}
    }

    // 3. Raw JSON fallback
    const rp = this._rawPath(date);
    if (!fs.existsSync(rp)) return res.status(404).json({ error: 'Date not cached', date });
    try {
      const data  = JSON.parse(fs.readFileSync(rp, 'utf8'));
      const entry = this._buildAndCache(data);
      return this._sendCached(req, res, entry);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }

  async _fetchCSV(url, timeoutMs) {
    const apiFetch = global.apiFetch || require('node-fetch');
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
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchAndSave(date) {
    const url = `https://gpsjam.org/data/${date}-h3_4.csv`;
    console.log(`[gpsjam] Downloading ${url}`);

    const csv  = await this._fetchCSV(url, 120_000);
    const data = this._parseCSV(csv, date);
    if (data.hexes.length === 0) throw new Error('No hex data parsed from CSV');

    fs.promises.writeFile(this._rawPath(date), JSON.stringify(data)).catch(() => {});
    console.log(`[gpsjam] Saved ${data.hexes.length} hexes for ${date} — building GeoJSON…`);

    this._buildAndCache(data);
    return data;
  }

  warmCache() {
    try {
      const dates = fs.readdirSync(GPSJAM_DIR)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.geo\.gz$/.test(f))
        .map(f => f.replace('.geo.gz', ''))
        .sort().reverse()
        .slice(0, MAX_CACHED_DATES);

      for (const date of dates) {
        try {
          const gzipped = fs.readFileSync(this._geoGzPath(date));
          const etag    = `"gz-${gzipped.length.toString(16)}-${date}"`;
          this._cache.set(date, { gzipped, etag, hexCount: 0 });
        } catch (_) {}
      }
      if (dates.length) console.log(`[gpsjam] Warmed cache for: ${dates.join(', ')}`);
    } catch (e) {
      console.warn('[gpsjam] Cache warm failed:', e.message);
    }
  }

  listDates() {
    try {
      return fs.readdirSync(GPSJAM_DIR)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort().reverse()
        .map(f => {
          const date = f.replace('.json', '');
          if (this._cache.has(date) && this._cache.get(date).hexCount > 0) {
            return { date, count: this._cache.get(date).hexCount };
          }
          let count = 0;
          try { count = JSON.parse(fs.readFileSync(path.join(GPSJAM_DIR, f), 'utf8')).hexes?.length || 0; } catch (_) {}
          return { date, count };
        });
    } catch (_) { return []; }
  }

  async refresh() {
    const { state, providerOk, providerError, pushOpsEvent } = this.ctx;
    const date = this._todayStr();
    try {
      const fp = this._rawPath(date);
      if (fs.existsSync(fp)) {
        const age = Date.now() - fs.statSync(fp).mtimeMs;
        if (age < 3_600_000) {
          const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
          if (!this._cache.has(date) && !fs.existsSync(this._geoGzPath(date))) this._buildAndCache(data);
          state.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
          providerOk('gpsjam', `${data.hexes.length} hexes (cached)`);
          return;
        }
      }
      const data = await this.fetchAndSave(date);
      state.gpsJam = { date, hexCount: data.hexes.length, lastUpdated: new Date().toISOString(), error: null };
      providerOk('gpsjam', `${data.hexes.length} hexes`);
      pushOpsEvent('gpsjam', `GPSJAM mis à jour: ${data.hexes.length} cellules (${date})`);
    } catch (e) {
      state.gpsJam = { ...state.gpsJam, error: e.message };
      providerError('gpsjam', e.message);
      console.warn('[gpsjam] Fetch failed:', e.message);
    }
  }

  init() {
    const GPSJAM_INTERVAL_MS = this.ctx.config.timings?.gpsjamRefreshMs || 14_400_000; // 4h
    setImmediate(() => {
      this.warmCache();
      this.refresh().catch(e => console.warn('[gpsjam] Initial fetch:', e.message));
    });
    setInterval(() => {
      this.refresh().catch(e => console.warn('[gpsjam] Refresh error:', e.message));
    }, GPSJAM_INTERVAL_MS);
    console.log('[gpsjam] GPSJAM service ready');
  }
}

module.exports = { GPSJamService };

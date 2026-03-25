'use strict';
/**
 * backend/services/conjunctions.service.js
 * Conjunction alerts: SpaceTrack CDM (primary) → SOCRATES (fallback).
 */
const path = require('path');
const fs   = require('fs');

class ConjunctionsService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE = path.join(ctx.DATA_PATHS.cache, 'conjunctions.json');
    this.CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours
  }

  _getProviders() {
    return this.ctx.services.providers || global.PROVIDERS;
  }

  _readCache() {
    try {
      if (!fs.existsSync(this.CACHE_FILE)) return null;
      const raw     = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
      const savedAt = raw.savedAt ? new Date(raw.savedAt) : null;
      const ageMs   = savedAt ? Date.now() - savedAt.getTime() : Infinity;
      const isStale = ageMs > this.CACHE_MAX_AGE_MS;
      const alerts  = raw.alerts || [];
      if (!alerts.length) return null;
      return { alerts, savedAt, isStale, ageHours: Math.round(ageMs / 3_600_000) };
    } catch (_) { return null; }
  }

  _saveCache() {
    const { state } = this.ctx;
    try {
      fs.writeFileSync(this.CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        count:   state.conjunctions.alerts.length,
        alerts:  state.conjunctions.alerts,
      }));
      console.log(`[conjunctions] Cache saved: ${state.conjunctions.alerts.length} events`);
    } catch (e) {
      console.warn('[conjunctions] Cache write failed:', e.message);
    }
  }

  _parseSOCRATES(csv) {
    const lines  = csv.split('\n').map(l => l.trim()).filter(Boolean);
    const header = lines[0].toLowerCase();

    const cols = header.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    // Try multiple column name variants (old format vs SOCRATES Plus)
    const pick = (...keys) => { for (const k of keys) { const i = cols.findIndex(c => c.includes(k)); if (i >= 0) return i; } return -1; };
    const iN1  = pick('noradcat1','sat1_id','cat1','norad1');
    const iNm1 = pick('sat1_name','name1');
    const iN2  = pick('noradcat2','sat2_id','cat2','norad2');
    const iNm2 = pick('sat2_name','name2');
    const iTCA = pick('tca_time','tca');
    const iRng = pick('min_rng','miss_dist','miss');
    const iVel = pick('rel_speed','rel vel','relvel');
    const iProb = pick('max_prob','pc','probability','max prob');
    if (iRng < 0) return [];

    const alerts = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(',');
      const get   = j => parts[j]?.trim() || '';
      const rangekm = parseFloat(get(iRng));
      if (isNaN(rangekm)) continue;

      const prob   = parseFloat(get(iProb)) || 0;
      const level  = this._riskLevel(rangekm, prob);

      alerts.push({
        type:       'CONJUNCTION',
        riskLevel:   level,
        norad1:      get(iN1),
        name1:       get(iNm1),
        norad2:      get(iN2),
        name2:       get(iNm2),
        tca:         get(iTCA),
        rangekm:     +rangekm.toFixed(3),
        relVelKms:   parseFloat(get(iVel)) || null,
        probability: prob || null,
        label:       this._riskLabel(level),
      });
    }
    return alerts.sort((a, b) => a.rangekm - b.rangekm);
  }

  _riskLevel(rangekm, prob) {
    if (rangekm < 0.2 || prob > 1e-3) return 5;
    if (rangekm < 0.5 || prob > 1e-4) return 4;
    if (rangekm < 1.0 || prob > 1e-5) return 3;
    if (rangekm < 3.0 || prob > 1e-6) return 2;
    if (rangekm < 5.0) return 1;
    return 0;
  }

  _riskLabel(level) {
    return ['Minimal','Low','Moderate','Elevated','High','Critical'][level] || 'Unknown';
  }

  _parseCDM(json) {
    if (!Array.isArray(json)) return [];
    return json.map(c => {
      const range   = parseFloat(c.MISS_DISTANCE || c.PC_MAX || 0);
      const prob    = parseFloat(c.COLLISION_PROBABILITY || 0);
      const level   = this._riskLevel(range, prob);
      return {
        type:       'CONJUNCTION',
        riskLevel:   level,
        norad1:      c.SAT_1_ID || '',
        name1:       c.SAT_1_NAME || c.SAT_1_ID || '',
        norad2:      c.SAT_2_ID || '',
        name2:       c.SAT_2_NAME || c.SAT_2_ID || '',
        tca:         c.TCA || '',
        rangekm:     +range.toFixed(3),
        relVelKms:   parseFloat(c.RELATIVE_SPEED || 0) || null,
        probability: prob || null,
        label:       this._riskLabel(level),
      };
    }).filter(a => !isNaN(a.rangekm))
      .sort((a, b) => a.rangekm - b.rangekm);
  }

  async refresh() {
    const { state, providerOk, providerError, providerWarn } = this.ctx;
    const PROVIDERS = this._getProviders();

    // ── Step 1: Serve from cache immediately (no age check) ─────────────────
    if (!state.conjunctions.alerts?.length) {
      const cached = this._readCache();
      if (cached) {
        state.conjunctions.alerts      = cached.alerts;
        state.conjunctions.lastUpdated = cached.savedAt?.toISOString();
        console.log(`[conjunctions] Loaded ${cached.alerts.length} events from disk cache ` +
                    `(${cached.ageHours}h old${cached.isStale ? ' — STALE, will refresh' : ''})`);
      }
    }

    // ── Step 2: Skip network if cache is still fresh ──────────────────────
    if (state.conjunctions.alerts?.length && state.conjunctions.lastUpdated) {
      const ageMs = Date.now() - new Date(state.conjunctions.lastUpdated).getTime();
      if (ageMs < this.CACHE_MAX_AGE_MS) {
        console.log(`[conjunctions] Cache is ${Math.round(ageMs/3600000)}h old — skipping network fetch`);
        providerOk('socrates', `${state.conjunctions.alerts.length} events (cache)`);
        return;
      }
    }

    if (process.env.DISABLE_TLE_PROVIDER_REQUESTS === 'true') {
      console.log('[conjunctions] Network requests disabled — using cache only');
      return;
    }

    // ── Step 3: SpaceTrack CDM ──────────────────────────────────────────────
    if (PROVIDERS.spacetrack.ready) {
      try {
        const data = await PROVIDERS.spacetrack.fetchCDM({ limit: '500' });
        if (Array.isArray(data) && data.length > 0) {
          const alerts = this._parseCDM(data);
          state.conjunctions.alerts      = alerts;
          state.conjunctions.lastUpdated = new Date().toISOString();
          state.conjunctions.error       = null;
          state.conjunctions.source      = 'spacetrack-cdm';
          this._saveCache();
          providerOk('socrates', `${alerts.length} CDM events (SpaceTrack)`);
          console.log(`[conjunctions] ${alerts.length} CDM events from SpaceTrack`);
          return;
        }
      } catch (err) {
        console.warn('[conjunctions] SpaceTrack CDM failed:', err.message);
        providerError('socrates', err.message);
      }
    }

    // ── Step 4: SOCRATES fallback ────────────────────────────────────────────
    try {
      const csv = await PROVIDERS.celestrak.fetchSOCRATES();
      if (!csv || csv.length < 100) throw new Error('Empty or malformed SOCRATES response');
      const alerts = this._parseSOCRATES(csv);
      state.conjunctions.alerts      = alerts;
      state.conjunctions.lastUpdated = new Date().toISOString();
      state.conjunctions.error       = null;
      state.conjunctions.source      = 'socrates';
      this._saveCache();
      providerOk('socrates', `${alerts.length} events (SOCRATES)`);
      console.log(`[conjunctions] ${alerts.length} events from SOCRATES`);
    } catch (err) {
      if (!state.conjunctions.alerts?.length) {
        state.conjunctions.error  = 'SOCRATES indisponible — configurez SpaceTrack pour les données CDM';
        state.conjunctions.source = 'none';
      }
      providerWarn('socrates', err.message);
      console.warn('[conjunctions] All sources failed:', err.message);
    }
  }

  init() {
    // Load cache immediately on startup (synchronous), async network refresh follows
    const boot = this._readCache();
    if (boot) {
      this.ctx.state.conjunctions.alerts      = boot.alerts;
      this.ctx.state.conjunctions.lastUpdated = boot.savedAt?.toISOString();
      console.log(`[conjunctions] Boot cache: ${boot.alerts.length} events (${boot.ageHours}h old)`);
    }
    this.refresh().catch(e => console.warn('[conjunctions] Initial load error:', e.message));
    console.log('[conjunctions] Conjunction service ready');
  }
}

module.exports = { ConjunctionsService };

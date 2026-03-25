'use strict';

/**
 * backend/07-conjunctions.js
 * Conjunction alerts: SpaceTrack CDM (primary) → SOCRATES (fallback).
 *
 * Cache strategy (mirrors 03-tles.js):
 *  1. STARTUP  — load disk cache immediately regardless of age
 *  2. REFRESH  — skip network when cache is fresher than CACHE_MAX_AGE_MS (12 h)
 *  3. PERSIST  — save to data/cache/conjunctions.json after every successful fetch
 *
 * SpaceTrack quota: at most 2 CDM requests per 24 h (well within limits).
 */
module.exports = function initConjunctions(app) {
  const path = require('path');
  const fs   = require('fs');

  const CACHE_FILE      = path.join(DATA_PATHS.cache, 'conjunctions.json');
  const CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours

  // Returns { alerts, savedAt, isStale } or null
  function readCache() {
    try {
      if (!fs.existsSync(CACHE_FILE)) return null;
      const raw     = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      const savedAt = raw.savedAt ? new Date(raw.savedAt) : null;
      const ageMs   = savedAt ? Date.now() - savedAt.getTime() : Infinity;
      const isStale = ageMs > CACHE_MAX_AGE_MS;
      const alerts  = raw.alerts || [];
      if (!alerts.length) return null;
      return { alerts, savedAt, isStale, ageHours: Math.round(ageMs / 3_600_000) };
    } catch (_) { return null; }
  }

  function saveCache() {
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify({
        savedAt: new Date().toISOString(),
        count:   STATE.conjunctions.alerts.length,
        alerts:  STATE.conjunctions.alerts,
      }));
      console.log(`[conjunctions] Cache saved: ${STATE.conjunctions.alerts.length} events → ${CACHE_FILE}`);
    } catch (e) {
      console.warn('[conjunctions] Cache write failed:', e.message);
    }
  }

  // ─── SOCRATES CSV parser (handles old query.php and new sort-minRange.csv) ──
  function parseSOCRATES(csv) {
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
      const level  = riskLevel(rangekm, prob);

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
        label:       riskLabel(level),
      });
    }
    return alerts.sort((a, b) => a.rangekm - b.rangekm);
  }

  function riskLevel(rangekm, prob) {
    if (rangekm < 0.2 || prob > 1e-3) return 5;
    if (rangekm < 0.5 || prob > 1e-4) return 4;
    if (rangekm < 1.0 || prob > 1e-5) return 3;
    if (rangekm < 3.0 || prob > 1e-6) return 2;
    if (rangekm < 5.0) return 1;
    return 0;
  }

  function riskLabel(level) {
    return ['Minimal','Low','Moderate','Elevated','High','Critical'][level] || 'Unknown';
  }

  // ─── SpaceTrack CDM parser ────────────────────────────────────────────────
  function parseCDM(json) {
    if (!Array.isArray(json)) return [];
    return json.map(c => {
      const range   = parseFloat(c.MISS_DISTANCE || c.PC_MAX || 0);
      const prob    = parseFloat(c.COLLISION_PROBABILITY || 0);
      const level   = riskLevel(range, prob);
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
        label:       riskLabel(level),
      };
    }).filter(a => !isNaN(a.rangekm))
      .sort((a, b) => a.rangekm - b.rangekm);
  }

  global.refreshConjunctions = async function () {
    // ── Step 1: Serve from cache immediately (no age check) ─────────────────
    if (!STATE.conjunctions.alerts?.length) {
      const cached = readCache();
      if (cached) {
        STATE.conjunctions.alerts      = cached.alerts;
        STATE.conjunctions.lastUpdated = cached.savedAt?.toISOString();
        console.log(`[conjunctions] Loaded ${cached.alerts.length} events from disk cache ` +
                    `(${cached.ageHours}h old${cached.isStale ? ' — STALE, will refresh' : ''})`);
      }
    }

    // ── Step 2: Skip network if cache is still fresh ──────────────────────
    if (STATE.conjunctions.alerts?.length && STATE.conjunctions.lastUpdated) {
      const ageMs = Date.now() - new Date(STATE.conjunctions.lastUpdated).getTime();
      if (ageMs < CACHE_MAX_AGE_MS) {
        console.log(`[conjunctions] Cache is ${Math.round(ageMs/3600000)}h old — skipping network fetch (max ${CACHE_MAX_AGE_MS/3600000}h)`);
        providerOk('socrates', `${STATE.conjunctions.alerts.length} events (cache)`);
        return;
      }
    }

    if (process.env.DISABLE_TLE_PROVIDER_REQUESTS === 'true') {
      console.log('[conjunctions] Network requests disabled — using cache only');
      return;
    }

    // ── Step 3: SpaceTrack CDM (correct endpoint via fetchCDM) ──────────────
    if (PROVIDERS.spacetrack.ready) {
      try {
        const data = await PROVIDERS.spacetrack.fetchCDM({ limit: '500' });
        if (Array.isArray(data) && data.length > 0) {
          const alerts = parseCDM(data);
          STATE.conjunctions.alerts      = alerts;
          STATE.conjunctions.lastUpdated = new Date().toISOString();
          STATE.conjunctions.error       = null;
          STATE.conjunctions.source      = 'spacetrack-cdm';
          saveCache();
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
      const alerts = parseSOCRATES(csv);
      STATE.conjunctions.alerts      = alerts;
      STATE.conjunctions.lastUpdated = new Date().toISOString();
      STATE.conjunctions.error       = null;
      STATE.conjunctions.source      = 'socrates';
      saveCache();
      providerOk('socrates', `${alerts.length} events (SOCRATES)`);
      console.log(`[conjunctions] ${alerts.length} events from SOCRATES`);
    } catch (err) {
      // Don't overwrite state if we still have stale data
      if (!STATE.conjunctions.alerts?.length) {
        STATE.conjunctions.error  = 'SOCRATES indisponible — configurez SpaceTrack pour les données CDM';
        STATE.conjunctions.source = 'none';
      }
      providerWarn('socrates', err.message);
      console.warn('[conjunctions] All sources failed:', err.message);
    }
  };

  // Load cache immediately on startup (synchronous), async network refresh follows
  const boot = readCache();
  if (boot) {
    STATE.conjunctions.alerts      = boot.alerts;
    STATE.conjunctions.lastUpdated = boot.savedAt?.toISOString();
    console.log(`[conjunctions] Boot cache: ${boot.alerts.length} events (${boot.ageHours}h old)`);
  }
  refreshConjunctions().catch(e => console.warn('[conjunctions] Initial load error:', e.message));
  console.log('[conjunctions] Conjunction module ready');
};

'use strict';

/**
 * backend/16-ucs.js
 * UCS Satellite Database — authoritative satellite classification.
 * Source: https://www.ucs.org/sites/default/files/2024-01/UCS-Satellite-Database%205-1-2023%20%28text%29.txt
 * ~7 500 satellites, tab-delimited, free/public.
 *
 * Provides per-satellite: sensorType, userClass, country, purpose, detailedPurpose,
 * orbitClass, perigee, apogee, inclination, launchDate, operator, contractor, launchSite, cospar
 *
 * Routes:
 *   GET  /api/ucs/status   → { count, savedAt, ageHours }
 *   GET  /api/ucs/catalog  → { count, savedAt, entries: [...] }
 *   POST /api/ucs/refresh  → force re-download
 */
module.exports = function initUCS(app) {
  const path = require('path');
  const fs   = require('fs');

  const CACHE_V      = 3;                        // bump whenever schema/URL changes
  const CACHE_FILE   = path.join(DATA_PATHS.cache, 'ucs.json');
  const CACHE_MAX_MS = 7 * 24 * 3_600_000;       // 1 week
  const UCS_URL      = 'https://www.ucs.org/sites/default/files/2024-01/UCS-Satellite-Database%205-1-2023%20%28text%29.txt';

  // Global lookups
  global.UCS       = new Map();                  // norad (string) → UCS entry
  global.UCS_ARRAY = [];                         // flat array for catalog API
  global.UCS_META  = { savedAt: null, count: 0 };

  // ── Sensor type classifier ────────────────────────────────────────────────
  // Priority (high → low): ELINT → SIGINT → RECON → SAR → MET → OPT → NAV → COMM → UNK
  function classifySensor(detailed, purpose, comments) {
    const dp   = (detailed  || '').toLowerCase();
    const p    = (purpose   || '').toLowerCase();
    const c    = (comments  || '').toLowerCase();
    const full = `${dp} ${p} ${c}`;

    // ── Intelligence / surveillance (highest priority) ───────────────────────
    if (dp.includes('electronic intelligence'))                              return 'ELINT';
    if (full.includes('signals intelligence') || full.includes('sigint'))   return 'SIGINT';
    if (dp.includes('reconnaissance') || p.includes('reconnaissance') ||
        p.includes('surveillance'))                                          return 'RECON';
    if (dp.includes('situational awareness') || dp.includes('early warning')) return 'RECON';

    // ── SAR / radar imaging ──────────────────────────────────────────────────
    if (dp.includes('radar imaging') || dp.includes('synthetic aperture') ||
        dp.includes('radar surveillance') || dp.includes('maritime surveillance') ||
        dp.includes('subsurface imaging'))                                   return 'SAR';
    if (['sar', 'synthetic aperture radar'].some(kw => dp.includes(kw)))   return 'SAR';

    // ── Meteorology ──────────────────────────────────────────────────────────
    if (dp.includes('meteorolog') || p.includes('meteorolog') ||
        p.includes('meteorological') ||
        dp.includes('weather') || p.includes('weather'))                    return 'MET';

    // ── Optical / earth observation imaging ──────────────────────────────────
    if (dp.includes('optical') || dp.includes('multispectral') ||
        dp.includes('hyperspectral') || dp.includes('infrared') ||
        dp.includes('thermal') || dp.includes('video') ||
        dp.includes('imaging') || dp.includes('remote sensing'))            return 'OPT';
    if (p.includes('earth observation') || p.includes('imaging') ||
        p.includes('earth science') || p.includes('earth/space observation'))  return 'OPT';
    if (dp.includes('earth science') || dp.includes('automatic identification system') ||
        dp.includes(' ais') || dp.includes('maritime observation') ||
        dp.includes('microwave radiometer'))                                 return 'OPT';

    // ── Navigation ───────────────────────────────────────────────────────────
    if (p.includes('navigation') || dp.includes('navigation') ||
        p.includes('positioning') || dp.includes('positioning'))            return 'NAV';

    // ── Communications / data services ──────────────────────────────────────
    if (p.includes('communications') || dp.includes('communications') ||
        dp.includes('data relay') || dp.includes('internet of things') ||
        dp.includes('iot') || dp.includes('amateur radio') ||
        p.includes('communications/maritime'))                              return 'COMM';

    return 'UNK';
  }

  // ── User class ────────────────────────────────────────────────────────────
  function classifyUsers(users) {
    const u = (users || '').toLowerCase();
    const mil = u.includes('military');
    const gov = u.includes('government');
    const civ = u.includes('civil');
    const com = u.includes('commercial');
    if (mil && gov) return 'MIL_GOV';
    if (mil)        return 'MIL';
    if (gov)        return 'GOV';
    if (civ)        return 'CIV';
    if (com)        return 'COM';
    return 'UNK';
  }

  // ── TSV parser ────────────────────────────────────────────────────────────
  function parseUCS(tsv) {
    UCS.clear();
    const lines = tsv.split(/\r?\n/);
    if (lines.length < 2) throw new Error('UCS file appears empty');

    const rawHeaders = lines[0].split('\t').map(h => h.replace(/^"|"$/g, '').trim().toLowerCase());

    // Find columns dynamically — resilient to column reordering
    const col = (...needles) => rawHeaders.findIndex(h => needles.some(n => h.includes(n)));

    const iName       = col('name of satellite', 'alternate names');
    const iOfficName  = col('current official name');
    const iCountry    = col('country of operator', 'country of owner');
    const iOperator   = rawHeaders.findIndex(h => h === 'operator/owner');
    const iUsers      = col('users');
    const iPurpose    = col('purpose');
    const iDetailed   = col('detailed purpose');
    const iOrbitClass = col('class of orbit');
    const iPerigee    = col('perigee');
    const iApogee     = col('apogee');
    const iInclination= col('inclination');
    const iLaunchDate = col('date of launch');
    const iContractor = col('contractor');
    const iLaunchSite = col('launch site');
    const iCospar     = col('cospar');
    const iNorad      = col('norad');
    const iComments   = col('comments');

    if (iNorad < 0) throw new Error('Could not find NORAD column in UCS TSV');

    function get(parts, idx) {
      if (idx < 0 || idx >= parts.length) return '';
      return (parts[idx] || '').trim().replace(/^"|"$/g, '').trim();
    }

    let added = 0;
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split('\t');
      if (parts.length < 10) continue;

      const norad = get(parts, iNorad).replace(/\D/g, '');
      if (!norad || isNaN(parseInt(norad))) continue;

      const nameRaw = iOfficName >= 0 ? get(parts, iOfficName) : '';
      const name    = nameRaw || get(parts, iName);
      if (!name) continue;

      const country    = get(parts, iCountry);
      const operator   = iOperator >= 0 ? get(parts, iOperator) : '';
      const users      = get(parts, iUsers);
      const purpose    = get(parts, iPurpose);
      const detail     = get(parts, iDetailed);
      const comments   = get(parts, iComments);
      const orbitClass = iOrbitClass >= 0 ? get(parts, iOrbitClass) : '';
      const perigee    = iPerigee    >= 0 ? get(parts, iPerigee)    : '';
      const apogee     = iApogee     >= 0 ? get(parts, iApogee)     : '';
      const inclination= iInclination>= 0 ? get(parts, iInclination): '';
      const launchDate = iLaunchDate >= 0 ? get(parts, iLaunchDate) : '';
      const contractor = iContractor >= 0 ? get(parts, iContractor) : '';
      const launchSite = iLaunchSite >= 0 ? get(parts, iLaunchSite) : '';
      const cospar     = iCospar     >= 0 ? get(parts, iCospar)     : '';

      const entry = {
        norad,
        name,
        country,
        operator,
        users,
        purpose,
        detailedPurpose: detail,
        orbitClass,
        perigee,
        apogee,
        inclination,
        launchDate,
        contractor,
        launchSite,
        cospar,
        comments,
        sensorType: classifySensor(detail, purpose, comments),
        userClass:  classifyUsers(users),
      };

      UCS.set(norad, entry);
      added++;
    }

    // Build flat array for catalog API
    UCS_ARRAY.length = 0;
    UCS.forEach(v => UCS_ARRAY.push(v));
    // Sort by name for consistent catalog display
    UCS_ARRAY.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    UCS_META.count   = added;
    UCS_META.savedAt = new Date().toISOString();
    console.log(`[ucs] Parsed ${added} satellites from UCS database`);
  }

  // ── Enrich TLEs from UCS ──────────────────────────────────────────────────
  global.enrichTLEsFromUCS = function () {
    if (!STATE.imagingTLEs || !UCS.size) return;
    let enriched = 0;
    for (const sat of STATE.imagingTLEs) {
      const entry = UCS.get(sat.satnum);
      if (!entry) continue;
      // UCS is authoritative: override heuristic guesses
      if (entry.sensorType !== 'UNK') sat.sensorType = entry.sensorType;
      sat.userClass      = entry.userClass;
      sat.ucsPurpose     = entry.purpose;
      sat.ucsDetailed    = entry.detailedPurpose;
      // Fill country from UCS if not already set
      if (!sat.country && entry.country) sat.country = entry.country;
      enriched++;
    }
    console.log(`[ucs] Enriched ${enriched}/${STATE.imagingTLEs.length} TLEs from UCS`);

    // Rebuild both catalog response caches now that enrichment is complete.
    // This is the final step in the satcat → UCS enrichment chain, so both
    // /api/tles/catalog and /api/ucs/catalog will reflect the latest data.
    setImmediate(_rebuildCatalogs);
  };

  // ── Pre-compute catalog response caches ───────────────────────────────────
  function _rebuildCatalogs() {
    try {
      const RCACHE = require('../lib/response-cache');

      // UCS catalog (slim fields, heavy ones fetched lazily via /api/ucs/:norad)
      const ucsEntries = UCS_ARRAY.map(e => ({
        norad:           e.norad,
        name:            e.name,
        country:         e.country,
        users:           e.users,
        purpose:         e.purpose,
        detailedPurpose: e.detailedPurpose,
        orbitClass:      e.orbitClass,
        perigee:         e.perigee,
        apogee:          e.apogee,
        inclination:     e.inclination,
        launchDate:      e.launchDate,
        operator:        e.operator,
        sensorType:      e.sensorType,
        userClass:       e.userClass,
      }));
      RCACHE.set('ucs-catalog', {
        count:   UCS_ARRAY.length,
        savedAt: UCS_META.savedAt,
        entries: ucsEntries,
      });

      // TLE catalog (no line1/line2 — those are fetched lazily per-sat)
      if (STATE.imagingTLEs) {
        const now = Date.now();
        const typeDist = {};
        let staleCount = 0;
        const sats = STATE.imagingTLEs.map(s => {
          const ageH = s.epochMs ? Math.round((now - s.epochMs) / 3_600_000 * 10) / 10 : null;
          if (ageH !== null && ageH > 48) staleCount++;
          const t = s.sensorType || 'UNK';
          typeDist[t] = (typeDist[t] || 0) + 1;
          return {
            satnum:      s.satnum,
            name:        s.name,
            sensorType:  t,
            country:     s.country     || '',
            epochMs:     s.epochMs     || null,
            ageHours:    ageH,
            userClass:   s.userClass   || null,
            ucsPurpose:  s.ucsPurpose  || null,
            ucsDetailed: s.ucsDetailed || null,
            operator:    s.operator    || null,
          };
        });
        RCACHE.set('tles-catalog', {
          sats,
          meta: {
            count:      STATE.imagingTLEs.length,
            staleCount,
            updatedAt:  STATE.imagingTLEsAt || null,
            typeDist,
            quota:      typeof stClient !== 'undefined' ? stClient.getDailyQuota() : {},
            refresh:    STATE.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
          },
        });
      }

      console.log('[ucs] Catalog response caches rebuilt');
    } catch (e) {
      console.warn('[ucs] _rebuildCatalogs failed:', e.message);
    }
  }

  // Expose so 03-tles.js can also trigger a rebuild when quota/refresh changes
  global.rebuildCatalogCaches = _rebuildCatalogs;

  // ── Disk cache ────────────────────────────────────────────────────────────
  function saveCache() {
    const obj = {};
    UCS.forEach((v, k) => { obj[k] = v; });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({
      v:       CACHE_V,
      savedAt: UCS_META.savedAt,
      count:   UCS.size,
      data:    obj,
    }));
  }

  function loadCache() {
    const raw   = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (raw.v !== CACHE_V) return false;          // schema changed → re-download
    const ageMs = Date.now() - new Date(raw.savedAt).getTime();
    if (ageMs > CACHE_MAX_MS) return false;        // stale
    for (const [k, v] of Object.entries(raw.data || {})) UCS.set(k, v);
    // Rebuild flat array
    UCS_ARRAY.length = 0;
    UCS.forEach(v => UCS_ARRAY.push(v));
    UCS_ARRAY.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    UCS_META.savedAt = raw.savedAt;
    UCS_META.count   = UCS.size;
    console.log(`[ucs] ${UCS.size} entries from cache (${Math.round(ageMs / 86_400_000 * 10) / 10}d old)`);
    return true;
  }

  // ── Main loader ───────────────────────────────────────────────────────────
  async function loadUCS() {
    // Try cache first
    try {
      if (fs.existsSync(CACHE_FILE) && loadCache()) {
        enrichTLEsFromUCS();
        providerOk('ucs', `${UCS.size} sats classifiés (cache)`);
        return;
      }
    } catch (_) {}

    // Fetch fresh from UCS
    try {
      console.log('[ucs] Fetching UCS satellite database…');
      const tsv = await PROVIDERS.fetchText(UCS_URL, {
        headers: {
          'User-Agent': 'Mozilla/5.0 ORBITAL-OPS/2.0',
          'Accept': 'text/plain,text/tab-separated-values,*/*',
        },
      }, 60_000);

      parseUCS(tsv);

      if (UCS.size > 500) {
        saveCache();
        providerOk('ucs', `${UCS.size} sats classifiés`);
        pushOpsEvent('ucs', `UCS chargée: ${UCS.size} satellites classifiés`);
      } else {
        throw new Error(`Only ${UCS.size} entries parsed — likely a fetch error`);
      }
      enrichTLEsFromUCS();
    } catch (err) {
      console.warn('[ucs] Fetch/parse failed:', err.message);
      providerError('ucs', err.message);
    }
  }

  // ── Routes ────────────────────────────────────────────────────────────────
  app.get('/api/ucs/status', (req, res) => {
    res.json({
      count:    UCS.size,
      savedAt:  UCS_META.savedAt,
      ageHours: UCS_META.savedAt
        ? Math.round((Date.now() - new Date(UCS_META.savedAt).getTime()) / 3_600_000 * 10) / 10
        : null,
    });
  });

  app.get('/api/ucs/catalog', (req, res) => {
    const RCACHE = require('../lib/response-cache');
    if (RCACHE.serve('ucs-catalog', req, res)) return;
    // Fallback: compute inline if cache not yet warm
    const entries = UCS_ARRAY.map(e => ({
      norad:           e.norad,
      name:            e.name,
      country:         e.country,
      users:           e.users,
      purpose:         e.purpose,
      detailedPurpose: e.detailedPurpose,
      orbitClass:      e.orbitClass,
      perigee:         e.perigee,
      apogee:          e.apogee,
      inclination:     e.inclination,
      launchDate:      e.launchDate,
      operator:        e.operator,
      sensorType:      e.sensorType,
      userClass:       e.userClass,
    }));
    res.json({
      count:   UCS_ARRAY.length,
      savedAt: UCS_META.savedAt,
      entries,
    });
  });

  app.get('/api/ucs/:norad', (req, res) => {
    const entry = UCS.get(String(req.params.norad));
    if (!entry) return res.status(404).json({ error: 'not found' });
    res.json(entry);
  });

  app.post('/api/ucs/refresh', async (req, res) => {
    try { fs.unlinkSync(CACHE_FILE); } catch (_) {}
    UCS.clear();
    UCS_ARRAY.length = 0;
    loadUCS().catch(() => {});
    res.json({ ok: true, message: 'UCS refresh démarré' });
  });

  // ── Startup ───────────────────────────────────────────────────────────────
  setImmediate(() => loadUCS().catch(e => console.warn('[ucs] Init error:', e.message)));

  console.log('[16-ucs] UCS classification module ready');
};

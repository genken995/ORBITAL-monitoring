'use strict';

/**
 * backend/10-satcat.js
 * CelesTrak satcat.csv → NORAD → {country, type} mapping.
 * Runs as background task; enriches STATE.imagingTLEs when ready.
 */
module.exports = function initSatcat(app) {
  const path = require('path');
  const fs   = require('fs');

  const CACHE_FILE   = path.join(DATA_PATHS.cache, 'satcat.json');
  const CACHE_MAX_MS = 7 * 24 * 3600_000; // 1 week
  const SATCAT_URL   = 'https://celestrak.org/pub/satcat.csv';

  // In-memory lookup: norad (string) → {country, type}
  global.SATCAT = new Map();

  // ── Parse satcat CSV ──────────────────────────────────────────────────────
  function parseSatcat(csv) {
    const lines = csv.split('\n');
    const header = lines[0].toLowerCase().split(',');
    const iNorad   = header.findIndex(h => h.includes('norad') || h.includes('cat_id'));
    const iCountry = header.findIndex(h => h.includes('country') || h.includes('source'));
    const iType    = header.findIndex(h => h.includes('object_type') || h.includes('type'));
    const iName    = header.findIndex(h => h.includes('satname') || h.includes('name'));

    if (iNorad < 0) { console.warn('[satcat] Could not find NORAD column'); return; }

    let count = 0;
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(',');
      if (parts.length < 3) continue;
      const norad   = parts[iNorad]?.trim();
      const country = parts[iCountry]?.trim() || '';
      const type    = parts[iType]?.trim() || '';
      const name    = iName >= 0 ? parts[iName]?.trim() || '' : '';
      if (!norad || isNaN(parseInt(norad))) continue;
      SATCAT.set(norad, { country, type, name });
      count++;
    }
    console.log(`[satcat] ${count} entries loaded`);
  }

  // ── Sensor type from name heuristics ─────────────────────────────────────
  // Priority order: SAR > OPT > RECON > ELINT > SIGINT > NAV > MET > COMM > UNK
  // SAR: radar imaging satellites (active microwave)
  const SAR_RE = /\b(SAR|COSMO|CSG|ICEYE|CAPELLA|UMBRA|SYNSPECTIVE|KOMPSAT-5|KOMPSAT-6|TERRASAR|TANDEM-X|RISAT|ALOS|ONYX|LACROSSE|TOPAZ|KONDOR|RAZDAN|PAZ|SAOCOM|RADARSAT|RCM|NOVASAR|HISEA|LUTAN|GF-3|GF-10)\b|SENTINEL-1[AB0-9]?/i;

  // OPT: optical/electro-optical imaging (commercial + civil + some military)
  const OPT_RE = /\b(PLANET|DOVE|FLOCK|SKYSAT|PELICAN|SUPERDOVE|WORLDVIEW|WV[\d-]|PLEIADES|SPOT[\d-]|PHR|GAOFEN|GF[\d-]|JILIN|SENTINEL-2|SENTINEL-3|LANDSAT|FORMOSAT|KH-|CORONA|IKONOS|GEOEYE|DEIMOS|BEIJING|ZIYUAN|ZY-|CARTOSAT|KOMPSAT|EROS|SUPERVIEW|SATELLOGIC|NUSAT|ALSAT|KANOPUS|RESURS-P|RESURS-DK|PRISMA|THEOS|DUBAISAT|MAXAR|LEGION)\b/i;

  // RECON: government-classified reconnaissance (no public imagery)
  const RECON_RE = /\b(MISTY|USA-\d+|KH-\d|HEXAGON|GAMBIT|KENNAN|CRYSTAL|YAOGAN)\b/i;

  const ELINT_RE  = /\b(TRUMPET|FERRET|JUMPSEAT|MERIDIAN|OLYMP|LUCH|COSMOS-245[0-9]|COSMOS-246[0-9]|COSMOS-247[0-9]|COSMOS-248[0-9]|COSMOS-249[0-9]|PERSONA|YANTAR)\b/i;
  const SIGINT_RE = /\b(MENTOR|ADVANCED[\s-]ORION|RHYOLITE|VORTEX|CHALET|AQUACADE|MAGNUM)\b/i;
  const NAV_RE    = /\b(GPS|NAVSTAR|GLONASS|GALILEO|BEIDOU|BDS|COMPASS|IRNSS|NAVIC|BLOCK[\s-]II|SVN[\d-])\b/i;
  const MET_RE    = /\b(METEOSAT|GOES|NOAA-\d|FENGYUN|FY-\d|METEOR-|ELEKTRO|HIMAWARI|MTSAT|MSG[\d-])\b/i;
  const COMM_RE   = /\b(STARLINK|ONEWEB|IRIDIUM|GLOBALSTAR|O3B|SES[\s-]|VIASAT|TELESAT|ORBCOMM|INTELSAT|EUTELSAT|SPACECOM|ASTRA|OPTUS|HOTBIRD|ECHOSTAR|DIRECTV|JCSAT|MEASAT|APSTAR)\b/i;

  global.guessSensorType = function (name, type = '') {
    const n = (name + ' ' + type).toUpperCase();
    if (SAR_RE.test(n))    return 'SAR';
    if (OPT_RE.test(n))    return 'OPT';
    if (RECON_RE.test(n))  return 'RECON';
    if (ELINT_RE.test(n))  return 'ELINT';
    if (SIGINT_RE.test(n)) return 'SIGINT';
    if (NAV_RE.test(n))    return 'NAV';
    if (MET_RE.test(n))    return 'MET';
    if (COMM_RE.test(n))   return 'COMM';
    if (/EARTH[\s-]OBS|EARTH[\s-]OBSERV|REMOTE[\s-]SENS|EO[\s-]|IMAGER/i.test(n)) return 'OPT';
    return 'UNK';
  };

  // ── Enrich imagingTLEs with satcat data ──────────────────────────────────
  global.enrichTLEs = function () {
    if (!STATE.imagingTLEs || !SATCAT.size) return;
    let enriched = 0;
    for (const sat of STATE.imagingTLEs) {
      const entry = SATCAT.get(sat.satnum);
      // Re-run heuristics if sensorType is missing or still 'UNK'
      const needsGuess = !sat.sensorType || sat.sensorType === 'UNK';
      if (entry) {
        if (entry.name && sat.name.startsWith('SAT-')) sat.name = entry.name;
        sat.country    = sat.country || entry.country;
        if (needsGuess) sat.sensorType = guessSensorType(sat.name, entry.type);
        enriched++;
      } else {
        if (needsGuess) sat.sensorType = guessSensorType(sat.name);
      }
    }
    console.log(`[satcat] Enriched ${enriched}/${STATE.imagingTLEs.length} TLEs`);
    if (typeof enrichTLEsFromUCS === 'function') enrichTLEsFromUCS();
  };

  // ── Load from cache or fetch ──────────────────────────────────────────────
  async function loadSatcat() {
    // Try cache first
    try {
      if (fs.existsSync(CACHE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
        if (raw.savedAt && Date.now() - new Date(raw.savedAt).getTime() < CACHE_MAX_MS) {
          for (const [k, v] of Object.entries(raw.data || {})) SATCAT.set(k, v);
          console.log(`[satcat] ${SATCAT.size} entries from cache`);
          enrichTLEs();
          return;
        }
      }
    } catch (_) {}

    // Fetch fresh
    try {
      const csv = await PROVIDERS.fetchText(SATCAT_URL, {}, 60_000);
      parseSatcat(csv);
      if (SATCAT.size > 100) {
        const obj = {};
        SATCAT.forEach((v, k) => { obj[k] = v; });
        fs.writeFileSync(CACHE_FILE, JSON.stringify({ savedAt: new Date().toISOString(), data: obj }));
        providerOk('celestrak', `satcat: ${SATCAT.size} objects`);
      }
      enrichTLEs();
    } catch (err) {
      console.warn('[satcat] Fetch failed:', err.message);
      // Apply name-only heuristics even without satcat
      enrichTLEs();
    }
  }

  // Also apply heuristics immediately even before satcat loads
  if (STATE.imagingTLEs) {
    for (const sat of STATE.imagingTLEs) {
      sat.sensorType = guessSensorType(sat.name);
    }
  }

  // Run satcat fetch in background (non-blocking)
  setImmediate(() => loadSatcat().catch(() => {}));

  console.log('[satcat] Satcat enrichment module ready');
};

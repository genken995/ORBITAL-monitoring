'use strict';
/**
 * backend/services/satcat.service.js
 * CelesTrak satcat.csv → NORAD → {country, type} mapping.
 * Runs as background task; enriches state.imagingTLEs when ready.
 */
const path = require('path');
const fs   = require('fs');

const SATCAT_URL = 'https://celestrak.org/pub/satcat.csv';

// ── Sensor type regex constants ───────────────────────────────────────────
const SAR_RE = /\b(SAR|COSMO|CSG|ICEYE|CAPELLA|UMBRA|SYNSPECTIVE|KOMPSAT-5|KOMPSAT-6|TERRASAR|TANDEM-X|RISAT|ALOS|ONYX|LACROSSE|TOPAZ|KONDOR|RAZDAN|PAZ|SAOCOM|RADARSAT|RCM|NOVASAR|HISEA|LUTAN|GF-3|GF-10)\b|SENTINEL-1[AB0-9]?/i;
const OPT_RE = /\b(PLANET|DOVE|FLOCK|SKYSAT|PELICAN|SUPERDOVE|WORLDVIEW|WV[\d-]|PLEIADES|SPOT[\d-]|PHR|GAOFEN|GF[\d-]|JILIN|SENTINEL-2|SENTINEL-3|LANDSAT|FORMOSAT|KH-|CORONA|IKONOS|GEOEYE|DEIMOS|BEIJING|ZIYUAN|ZY-|CARTOSAT|KOMPSAT|EROS|SUPERVIEW|SATELLOGIC|NUSAT|ALSAT|KANOPUS|RESURS-P|RESURS-DK|PRISMA|THEOS|DUBAISAT|MAXAR|LEGION)\b/i;
const RECON_RE = /\b(MISTY|USA-\d+|KH-\d|HEXAGON|GAMBIT|KENNAN|CRYSTAL|YAOGAN)\b/i;
const ELINT_RE  = /\b(TRUMPET|FERRET|JUMPSEAT|MERIDIAN|OLYMP|LUCH|COSMOS-245[0-9]|COSMOS-246[0-9]|COSMOS-247[0-9]|COSMOS-248[0-9]|COSMOS-249[0-9]|PERSONA|YANTAR)\b/i;
const SIGINT_RE = /\b(MENTOR|ADVANCED[\s-]ORION|RHYOLITE|VORTEX|CHALET|AQUACADE|MAGNUM)\b/i;
const NAV_RE    = /\b(GPS|NAVSTAR|GLONASS|GALILEO|BEIDOU|BDS|COMPASS|IRNSS|NAVIC|BLOCK[\s-]II|SVN[\d-])\b/i;
const MET_RE    = /\b(METEOSAT|GOES|NOAA-\d|FENGYUN|FY-\d|METEOR-|ELEKTRO|HIMAWARI|MTSAT|MSG[\d-])\b/i;
const COMM_RE   = /\b(STARLINK|ONEWEB|IRIDIUM|GLOBALSTAR|O3B|SES[\s-]|VIASAT|TELESAT|ORBCOMM|INTELSAT|EUTELSAT|SPACECOM|ASTRA|OPTUS|HOTBIRD|ECHOSTAR|DIRECTV|JCSAT|MEASAT|APSTAR)\b/i;

class SatcatService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE   = path.join(ctx.DATA_PATHS.cache, 'satcat.json');
    this.CACHE_MAX_MS = 7 * 24 * 3600_000; // 1 week
    this.SATCAT = new Map(); // norad (string) → {country, type, name}
  }

  _getProviders() {
    return this.ctx.services.providers || global.PROVIDERS;
  }

  guessSensorType(name, type = '') {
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
  }

  _parseSatcat(csv) {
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
      this.SATCAT.set(norad, { country, type, name });
      count++;
    }
    console.log(`[satcat] ${count} entries loaded`);
  }

  enrichTLEs() {
    const { state } = this.ctx;
    if (!state.imagingTLEs || !this.SATCAT.size) return;
    let enriched = 0;
    for (const sat of state.imagingTLEs) {
      const entry = this.SATCAT.get(sat.satnum);
      const needsGuess = !sat.sensorType || sat.sensorType === 'UNK';
      if (entry) {
        if (entry.name && sat.name.startsWith('SAT-')) sat.name = entry.name;
        sat.country    = sat.country || entry.country;
        if (needsGuess) sat.sensorType = this.guessSensorType(sat.name, entry.type);
        enriched++;
      } else {
        if (needsGuess) sat.sensorType = this.guessSensorType(sat.name);
      }
    }
    console.log(`[satcat] Enriched ${enriched}/${state.imagingTLEs.length} TLEs`);
    // Chain to UCS enrichment
    const ucsSvc = this.ctx.services.ucs;
    if (ucsSvc && typeof ucsSvc.enrichTLEsFromUCS === 'function') {
      ucsSvc.enrichTLEsFromUCS();
    }
  }

  async _loadSatcat() {
    const { providerOk } = this.ctx;
    const PROVIDERS = this._getProviders();

    // Try cache first
    try {
      if (fs.existsSync(this.CACHE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
        if (raw.savedAt && Date.now() - new Date(raw.savedAt).getTime() < this.CACHE_MAX_MS) {
          for (const [k, v] of Object.entries(raw.data || {})) this.SATCAT.set(k, v);
          console.log(`[satcat] ${this.SATCAT.size} entries from cache`);
          this.enrichTLEs();
          return;
        }
      }
    } catch (_) {}

    // Fetch fresh
    try {
      const csv = await PROVIDERS.fetchText(SATCAT_URL, {}, 60_000);
      this._parseSatcat(csv);
      if (this.SATCAT.size > 100) {
        const obj = {};
        this.SATCAT.forEach((v, k) => { obj[k] = v; });
        fs.writeFileSync(this.CACHE_FILE, JSON.stringify({ savedAt: new Date().toISOString(), data: obj }));
        providerOk('celestrak', `satcat: ${this.SATCAT.size} objects`);
      }
      this.enrichTLEs();
    } catch (err) {
      console.warn('[satcat] Fetch failed:', err.message);
      this.enrichTLEs();
    }
  }

  init() {
    const { state } = this.ctx;
    // Apply heuristics immediately even before satcat loads
    if (state.imagingTLEs) {
      for (const sat of state.imagingTLEs) {
        sat.sensorType = this.guessSensorType(sat.name);
      }
    }
    // Run satcat fetch in background (non-blocking)
    setImmediate(() => this._loadSatcat().catch(() => {}));
    console.log('[satcat] Satcat enrichment service ready');
  }
}

module.exports = { SatcatService };

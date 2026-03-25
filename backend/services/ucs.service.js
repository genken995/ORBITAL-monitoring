'use strict';
/**
 * backend/services/ucs.service.js
 * UCS Satellite Database — authoritative satellite classification.
 */
const path = require('path');
const fs   = require('fs');

const CACHE_V      = 3;
const CACHE_MAX_MS = 7 * 24 * 3_600_000; // 1 week
const UCS_URL      = 'https://www.ucs.org/sites/default/files/2024-01/UCS-Satellite-Database%205-1-2023%20%28text%29.txt';

class UCSService {
  constructor(ctx) {
    this.ctx = ctx;
    this.CACHE_FILE = path.join(ctx.DATA_PATHS.cache, 'ucs.json');
    this.UCS        = new Map(); // norad (string) → UCS entry
    this.UCS_ARRAY  = [];        // flat array for catalog API
    this.UCS_META   = { savedAt: null, count: 0 };
  }

  _getProviders() {
    return this.ctx.services.providers || global.PROVIDERS;
  }

  // ── Sensor type classifier ────────────────────────────────────────────────
  _classifySensor(detailed, purpose, comments) {
    const dp   = (detailed  || '').toLowerCase();
    const p    = (purpose   || '').toLowerCase();
    const c    = (comments  || '').toLowerCase();
    const full = `${dp} ${p} ${c}`;

    if (dp.includes('electronic intelligence'))                              return 'ELINT';
    if (full.includes('signals intelligence') || full.includes('sigint'))   return 'SIGINT';
    if (dp.includes('reconnaissance') || p.includes('reconnaissance') ||
        p.includes('surveillance'))                                          return 'RECON';
    if (dp.includes('situational awareness') || dp.includes('early warning')) return 'RECON';
    if (dp.includes('radar imaging') || dp.includes('synthetic aperture') ||
        dp.includes('radar surveillance') || dp.includes('maritime surveillance') ||
        dp.includes('subsurface imaging'))                                   return 'SAR';
    if (['sar', 'synthetic aperture radar'].some(kw => dp.includes(kw)))   return 'SAR';
    if (dp.includes('meteorolog') || p.includes('meteorolog') ||
        p.includes('meteorological') ||
        dp.includes('weather') || p.includes('weather'))                    return 'MET';
    if (dp.includes('optical') || dp.includes('multispectral') ||
        dp.includes('hyperspectral') || dp.includes('infrared') ||
        dp.includes('thermal') || dp.includes('video') ||
        dp.includes('imaging') || dp.includes('remote sensing'))            return 'OPT';
    if (p.includes('earth observation') || p.includes('imaging') ||
        p.includes('earth science') || p.includes('earth/space observation'))  return 'OPT';
    if (dp.includes('earth science') || dp.includes('automatic identification system') ||
        dp.includes(' ais') || dp.includes('maritime observation') ||
        dp.includes('microwave radiometer'))                                 return 'OPT';
    if (p.includes('navigation') || dp.includes('navigation') ||
        p.includes('positioning') || dp.includes('positioning'))            return 'NAV';
    if (p.includes('communications') || dp.includes('communications') ||
        dp.includes('data relay') || dp.includes('internet of things') ||
        dp.includes('iot') || dp.includes('amateur radio') ||
        p.includes('communications/maritime'))                              return 'COMM';
    return 'UNK';
  }

  _classifyUsers(users) {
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

  _parseUCS(tsv) {
    this.UCS.clear();
    const lines = tsv.split(/\r?\n/);
    if (lines.length < 2) throw new Error('UCS file appears empty');

    const rawHeaders = lines[0].split('\t').map(h => h.replace(/^"|"$/g, '').trim().toLowerCase());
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
        norad, name, country, operator, users, purpose,
        detailedPurpose: detail, orbitClass, perigee, apogee, inclination,
        launchDate, contractor, launchSite, cospar, comments,
        sensorType: this._classifySensor(detail, purpose, comments),
        userClass:  this._classifyUsers(users),
      };

      this.UCS.set(norad, entry);
      added++;
    }

    this.UCS_ARRAY.length = 0;
    this.UCS.forEach(v => this.UCS_ARRAY.push(v));
    this.UCS_ARRAY.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    this.UCS_META.count   = added;
    this.UCS_META.savedAt = new Date().toISOString();
    console.log(`[ucs] Parsed ${added} satellites from UCS database`);
  }

  enrichTLEsFromUCS() {
    const { state } = this.ctx;
    if (!state.imagingTLEs || !this.UCS.size) return;
    let enriched = 0;
    for (const sat of state.imagingTLEs) {
      const entry = this.UCS.get(sat.satnum);
      if (!entry) continue;
      if (entry.sensorType !== 'UNK') sat.sensorType = entry.sensorType;
      sat.userClass      = entry.userClass;
      sat.ucsPurpose     = entry.purpose;
      sat.ucsDetailed    = entry.detailedPurpose;
      if (!sat.country && entry.country) sat.country = entry.country;
      enriched++;
    }
    console.log(`[ucs] Enriched ${enriched}/${state.imagingTLEs.length} TLEs from UCS`);
    setImmediate(() => this.rebuildCatalogCaches());
  }

  rebuildCatalogCaches() {
    try {
      const RCACHE = require('../../lib/response-cache');
      const stClient = this.ctx.services.tles?.getStClient?.();

      // UCS catalog
      const ucsEntries = this.UCS_ARRAY.map(e => ({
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
        count:   this.UCS_ARRAY.length,
        savedAt: this.UCS_META.savedAt,
        entries: ucsEntries,
      });

      // TLE catalog
      const { state } = this.ctx;
      if (state.imagingTLEs) {
        const now = Date.now();
        const typeDist = {};
        let staleCount = 0;
        const sats = state.imagingTLEs.map(s => {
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
            count:      state.imagingTLEs.length,
            staleCount,
            updatedAt:  state.imagingTLEsAt || null,
            typeDist,
            quota:      stClient ? stClient.getDailyQuota() : {},
            refresh:    state.tleRefresh || { status: 'idle', pct: 0, ts: Date.now() },
          },
        });
      }

      console.log('[ucs] Catalog response caches rebuilt');
    } catch (e) {
      console.warn('[ucs] rebuildCatalogCaches failed:', e.message);
    }
  }

  _saveCache() {
    const obj = {};
    this.UCS.forEach((v, k) => { obj[k] = v; });
    fs.writeFileSync(this.CACHE_FILE, JSON.stringify({
      v:       CACHE_V,
      savedAt: this.UCS_META.savedAt,
      count:   this.UCS.size,
      data:    obj,
    }));
  }

  _loadCache() {
    const raw   = JSON.parse(fs.readFileSync(this.CACHE_FILE, 'utf8'));
    if (raw.v !== CACHE_V) return false;
    const ageMs = Date.now() - new Date(raw.savedAt).getTime();
    if (ageMs > CACHE_MAX_MS) return false;
    for (const [k, v] of Object.entries(raw.data || {})) this.UCS.set(k, v);
    this.UCS_ARRAY.length = 0;
    this.UCS.forEach(v => this.UCS_ARRAY.push(v));
    this.UCS_ARRAY.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    this.UCS_META.savedAt = raw.savedAt;
    this.UCS_META.count   = this.UCS.size;
    console.log(`[ucs] ${this.UCS.size} entries from cache (${Math.round(ageMs / 86_400_000 * 10) / 10}d old)`);
    return true;
  }

  async loadUCS() {
    const { providerOk, providerError, pushOpsEvent } = this.ctx;
    const PROVIDERS = this._getProviders();

    // Try cache first
    try {
      if (fs.existsSync(this.CACHE_FILE) && this._loadCache()) {
        this.enrichTLEsFromUCS();
        providerOk('ucs', `${this.UCS.size} sats classifiés (cache)`);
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

      this._parseUCS(tsv);

      if (this.UCS.size > 500) {
        this._saveCache();
        providerOk('ucs', `${this.UCS.size} sats classifiés`);
        pushOpsEvent('ucs', `UCS chargée: ${this.UCS.size} satellites classifiés`);
      } else {
        throw new Error(`Only ${this.UCS.size} entries parsed — likely a fetch error`);
      }
      this.enrichTLEsFromUCS();
    } catch (err) {
      console.warn('[ucs] Fetch/parse failed:', err.message);
      providerError('ucs', err.message);
    }
  }

  async forceRefresh() {
    try { fs.unlinkSync(this.CACHE_FILE); } catch (_) {}
    this.UCS.clear();
    this.UCS_ARRAY.length = 0;
    return this.loadUCS().catch(() => {});
  }

  init() {
    setImmediate(() => this.loadUCS().catch(e => console.warn('[ucs] Init error:', e.message)));
    console.log('[ucs] UCS classification service ready');
  }
}

module.exports = { UCSService };

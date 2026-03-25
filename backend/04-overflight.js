'use strict';

/**
 * backend/04-overflight.js
 * SGP4 propagation → overhead satellite detection.
 * Updates STATE.overhead every second.
 */
module.exports = function initOverflight(app) {
  const satellite = require('satellite.js');
  const { observer, visibility } = CONFIG;
  const { minElevationDeg, maxGroundDistKm } = visibility;

  // Observer geodetic (radians)
  const OBS_LAT_RAD = observer.lat * Math.PI / 180;
  const OBS_LON_RAD = observer.lon * Math.PI / 180;
  const OBS_ALT_KM  = (observer.alt_m || 0) / 1000;

  // ─── Haversine distance ──────────────────────────────────────────────────
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R  = 6371;
    const dL = (lat2 - lat1) * Math.PI / 180;
    const dO = (lon2 - lon1) * Math.PI / 180;
    const a  = Math.sin(dL/2)**2 +
               Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dO/2)**2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // ─── Observer ECI position (manual — satellite.js v5 has no geodeticToEci) ─
  const R_EARTH_KM = 6378.137;

  function observerECI(gmst) {
    // Local sidereal time = GMST + observer longitude
    const lst = gmst + OBS_LON_RAD;
    const r   = R_EARTH_KM + OBS_ALT_KM;
    return {
      x: r * Math.cos(OBS_LAT_RAD) * Math.cos(lst),
      y: r * Math.cos(OBS_LAT_RAD) * Math.sin(lst),
      z: r * Math.sin(OBS_LAT_RAD),
    };
  }

  // ─── Elevation from ECI position ─────────────────────────────────────────
  function computeElevation(posEci, gmst) {
    const obs = observerECI(gmst);

    // Range vector (ECI)
    const rx = posEci.x - obs.x;
    const ry = posEci.y - obs.y;
    const rz = posEci.z - obs.z;
    const rng = Math.sqrt(rx*rx + ry*ry + rz*rz);

    // Rotate to South-East-Zenith (SEZ) topocentric frame
    const lst  = satellite.gstime(new Date()) + OBS_LON_RAD;  // local sidereal time
    const cosL = Math.cos(OBS_LAT_RAD);
    const sinL = Math.sin(OBS_LAT_RAD);
    const cosT = Math.cos(lst);
    const sinT = Math.sin(lst);

    // SEZ components
    const S = sinL*cosT*rx + sinL*sinT*ry - cosL*rz;
    const E = -sinT*rx     + cosT*ry;
    const Z = cosL*cosT*rx + cosL*sinT*ry + sinL*rz;

    const elRad = Math.atan2(Z, Math.sqrt(S*S + E*E));
    const azRad = Math.atan2(-E, -S);  // measured from South, clockwise

    return {
      elevationDeg: elRad * 180 / Math.PI,
      azimuthDeg:   ((azRad * 180 / Math.PI) + 360) % 360,
      rangekm:      rng,
    };
  }

  // ─── Threat scoring (additive, UCS-aware) ────────────────────────────────
  // Points table from UCS methodology:
  //   Sensor:  SAR/ELINT/SIGINT +2, OPT +1, RECON +3
  //   Users:   MIL_GOV +3, MIL +2, GOV +1
  //   Country: China/Russia +3, USA +1
  //   Dist:    ≤350km +3, ≤700km +2, ≤1200km +1
  //   Elev:    ≥55° +2, ≥35° +1
  //   Alt:     ≤900km +1
  // Band:  ≥9 CRITICAL, ≥6 WATCH, else ROUTINE

  const ADVERSARY_RE = /\b(CHN|PRC|CIS|RUS|CHINA|RUSSIA|PEOPLE'S REPUBLIC)/i;
  const USA_RE       = /\b(USA|UNITED STATES)/i;

  function threatScore(sat, elevDeg, distKm, altKm) {
    let score = 0;

    // Sensor type
    switch ((sat.sensorType || '').toUpperCase()) {
      case 'RECON':  score += 3; break;
      case 'SAR':    score += 2; break;
      case 'ELINT':  score += 2; break;
      case 'SIGINT': score += 2; break;
      case 'OPT':    score += 1; break;
    }

    // Operator class (from UCS — more accurate than country heuristic alone)
    switch ((sat.userClass || '').toUpperCase()) {
      case 'MIL_GOV': score += 3; break;
      case 'MIL':     score += 2; break;
      case 'GOV':     score += 1; break;
    }

    // Country of operator
    const country = sat.country || '';
    if (ADVERSARY_RE.test(country)) score += 3;
    else if (USA_RE.test(country))  score += 1;

    // Ground distance
    if      (distKm <= 350)  score += 3;
    else if (distKm <= 700)  score += 2;
    else if (distKm <= 1200) score += 1;

    // Elevation
    if      (elevDeg >= 55) score += 2;
    else if (elevDeg >= 35) score += 1;

    // Orbital altitude
    if (altKm <= 900) score += 1;

    return score;
  }

  function threatBand(score) {
    if (score >= 9) return 'CRITICAL';
    if (score >= 6) return 'WATCH';
    return 'ROUTINE';
  }

  // ─── Main propagation loop ────────────────────────────────────────────────
  global.updateOverhead = function () {
    if (!STATE.imagingTLEs || STATE.imagingTLEs.length === 0) return;

    const now  = new Date();
    const gmst = satellite.gstime(now);
    const results = [];

    for (const s of STATE.imagingTLEs) {
      try {
        const pv = satellite.propagate(s.satrec, now);
        if (!pv || !pv.position || typeof pv.position !== 'object') continue;

        const posEci = pv.position;
        const gd     = satellite.eciToGeodetic(posEci, gmst);
        const lat    = gd.latitude  * 180 / Math.PI;
        const lon    = satellite.degreesLong(gd.longitude);
        const altKm  = gd.height;

        // Quick distance filter
        const dist = haversineKm(observer.lat, observer.lon, lat, lon);
        if (dist > maxGroundDistKm * 1.5) continue;

        const { elevationDeg, azimuthDeg, rangekm } = computeElevation(posEci, gmst);
        if (elevationDeg < minElevationDeg) continue;
        if (dist > maxGroundDistKm) continue;

        const score = threatScore(s, elevationDeg, dist, altKm);
        const band  = threatBand(score);
        const tleAge = getTLEAgeHours(s.satrec);

        results.push({
          satnum:      s.satnum,
          name:        s.name,
          lat:         +lat.toFixed(4),
          lon:         +lon.toFixed(4),
          altKm:       +altKm.toFixed(1),
          elevationDeg: +elevationDeg.toFixed(1),
          azimuthDeg:  +azimuthDeg.toFixed(1),
          rangekm:     +rangekm.toFixed(0),
          groundDistKm: +dist.toFixed(0),
          country:      s.country    || 'UNK',
          sensorType:   s.sensorType || (typeof global.guessSensorType === 'function' ? global.guessSensorType(s.name) : 'UNK'),
          userClass:    s.userClass  || null,
          ucsPurpose:   s.ucsPurpose || null,
          ucsDetailed:  s.ucsDetailed|| null,
          threatScore:  score,
          threatBand:   band,
          tleAgeHours:  tleAge ? +tleAge.toFixed(1) : null,
          source:       s.source || 'celestrak',
        });
      } catch (_) {}
    }

    results.sort((a, b) => b.threatScore - a.threatScore);
    STATE.overhead.sats        = results;
    STATE.overhead.lastUpdated = now.toISOString();
    STATE.overhead.error       = null;
  };

  // ─── Ground track endpoint ───────────────────────────────────────────────
  // Returns future lat/lon points for a given satellite (SGP4 forward prop).
  // Cached per satnum for 5 min — orbital path barely changes in that window.
  const _trackCache = new Map(); // satnum → { satnum, name, points, computedAt }
  const TRACK_TTL   = 5 * 60 * 1000; // 5 min

  app.get('/api/groundtrack/:norad', (req, res) => {
    const norad   = req.params.norad;
    const minutes = Math.min(200, Math.max(10, parseInt(req.query.minutes) || 100));
    const step    = Math.min(120, Math.max(10, parseInt(req.query.step)    || 30));

    const cached = _trackCache.get(norad);
    if (cached && Date.now() - cached.computedAt < TRACK_TTL) {
      res.set('Cache-Control', 'public, max-age=300');
      return res.json(cached);
    }

    const satEntry = STATE.imagingTLEs?.find(s => String(s.satnum) === norad);
    if (!satEntry) return res.status(404).json({ error: 'Satellite not found', norad });

    const points = [];
    const now    = Date.now();
    const stepMs = step * 1000;
    const endMs  = now + minutes * 60 * 1000;

    for (let ms = now; ms <= endMs; ms += stepMs) {
      try {
        const date = new Date(ms);
        const pv   = satellite.propagate(satEntry.satrec, date);
        if (!pv?.position) continue;
        const gmst = satellite.gstime(date);
        const gd   = satellite.eciToGeodetic(pv.position, gmst);
        points.push([
          +(gd.latitude  * 180 / Math.PI).toFixed(3),
          +satellite.degreesLong(gd.longitude).toFixed(3),
        ]);
      } catch (_) {}
    }

    const result = { satnum: norad, name: satEntry.name, points, computedAt: now };
    _trackCache.set(norad, result);
    res.set('Cache-Control', 'public, max-age=300');
    res.json(result);
  });

  // ─── Batch ground track endpoint ─────────────────────────────────────────
  // Single POST replaces N individual GET requests.
  // Body: { satnums: ['12345', ...] }  — max 50
  // Returns: { '12345': { points: [[lat,lon],...] }, ... }
  app.post('/api/groundtracks', (req, res) => {
    const satnums = (req.body?.satnums || []).slice(0, 50).map(String);
    if (!satnums.length) return res.json({});

    const now    = Date.now();
    const stepMs = 30 * 1000;
    const endMs  = now + 100 * 60 * 1000;
    const result = {};

    for (const norad of satnums) {
      // Serve from cache if still fresh
      const cached = _trackCache.get(norad);
      if (cached && now - cached.computedAt < TRACK_TTL) {
        result[norad] = { points: cached.points };
        continue;
      }

      const satEntry = STATE.imagingTLEs?.find(s => String(s.satnum) === norad);
      if (!satEntry) continue;

      const points = [];
      for (let ms = now; ms <= endMs; ms += stepMs) {
        try {
          const date = new Date(ms);
          const pv   = satellite.propagate(satEntry.satrec, date);
          if (!pv?.position) continue;
          const gmst = satellite.gstime(date);
          const gd   = satellite.eciToGeodetic(pv.position, gmst);
          points.push([
            +(gd.latitude * 180 / Math.PI).toFixed(3),
            +satellite.degreesLong(gd.longitude).toFixed(3),
          ]);
        } catch (_) {}
      }

      _trackCache.set(norad, { points, computedAt: now });
      result[norad] = { points };
    }

    res.set('Cache-Control', 'public, max-age=300');
    res.json(result);
  });

  // ─── Next passes computation ──────────────────────────────────────────────
  global.computeNextPasses = function (sat, hoursAhead = 24, maxPasses = 4) {
    const satellite = require('satellite.js');
    const stepSec = 30;
    const endMs   = Date.now() + hoursAhead * 3_600_000;
    const passes  = [];

    let inPass   = false;
    let riseTime = null;
    let maxElev  = -Infinity;
    let maxAz    = 0;

    for (let ms = Date.now(); ms < endMs; ms += stepSec * 1000) {
      const date = new Date(ms);
      const pv   = satellite.propagate(sat.satrec, date);
      if (!pv?.position) continue;
      const gmst = satellite.gstime(date);
      const { elevationDeg, azimuthDeg } = computeElevation(pv.position, gmst);

      if (!inPass && elevationDeg >= minElevationDeg) {
        inPass   = true;
        riseTime = date;
        maxElev  = elevationDeg;
        maxAz    = azimuthDeg;
      } else if (inPass) {
        if (elevationDeg > maxElev) { maxElev = elevationDeg; maxAz = azimuthDeg; }
        if (elevationDeg < minElevationDeg) {
          passes.push({
            risetime: riseTime.toISOString(),
            settime:  date.toISOString(),
            maxElevDeg: +maxElev.toFixed(1),
            maxAzDeg:   +maxAz.toFixed(1),
            durationMin: +((date - riseTime) / 60_000).toFixed(1),
          });
          inPass = false;
          if (passes.length >= maxPasses) break;
        }
      }
    }
    return passes;
  };

  console.log('[overflight] SGP4 overhead module ready');
};

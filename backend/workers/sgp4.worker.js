'use strict';
const { parentPort, workerData } = require('worker_threads');
const satellite = require('satellite.js');
const { computeThreatScore } = require('../../lib/threat-matrix');

const R_EARTH_KM = 6378.137;

// Satrec cache: keyed by line1 (unique per TLE epoch)
const _satrecCache = new Map();

// Parse TLE epoch from line1 (cols 18-32) → Unix ms
function computeEpochMs(line1) {
  const yr  = parseInt(line1.substring(18, 20), 10);
  const day = parseFloat(line1.substring(20, 32));
  const year = yr < 57 ? 2000 + yr : 1900 + yr;
  return Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dL = (lat2-lat1)*Math.PI/180, dO=(lon2-lon1)*Math.PI/180;
  const a = Math.sin(dL/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dO/2)**2;
  return 2*R*Math.asin(Math.sqrt(a));
}

function observerECI(obsLatRad, obsLonRad, obsAltKm, gmst) {
  const lst = gmst + obsLonRad;
  const r   = R_EARTH_KM + obsAltKm;
  return { x: r*Math.cos(obsLatRad)*Math.cos(lst), y: r*Math.cos(obsLatRad)*Math.sin(lst), z: r*Math.sin(obsLatRad) };
}

function computeElevation(posEci, obsLatRad, obsLonRad, obsAltKm, gmst) {
  const obs = observerECI(obsLatRad, obsLonRad, obsAltKm, gmst);
  const rx = posEci.x-obs.x, ry = posEci.y-obs.y, rz = posEci.z-obs.z;
  const rng = Math.sqrt(rx*rx+ry*ry+rz*rz);
  const lst = gmst+obsLonRad;
  const cosL=Math.cos(obsLatRad), sinL=Math.sin(obsLatRad), cosT=Math.cos(lst), sinT=Math.sin(lst);
  const S = sinL*cosT*rx+sinL*sinT*ry-cosL*rz;
  const E = -sinT*rx+cosT*ry;
  const Z = cosL*cosT*rx+cosL*sinT*ry+sinL*rz;
  const elRad = Math.atan2(Z, Math.sqrt(S*S+E*E));
  const azRad = Math.atan2(-E, -S);
  return { elevationDeg: elRad*180/Math.PI, azimuthDeg: ((azRad*180/Math.PI)+360)%360, rangekm: rng };
}


function compute({ tles, observer, visibility, maneuverSummary }) {
  const { lat, lon, alt_m=0 } = observer;
  const { minElevationDeg=5, maxGroundDistKm=2500 } = visibility;
  const obsLatRad = lat*Math.PI/180, obsLonRad = lon*Math.PI/180, obsAltKm = alt_m/1000;

  const now  = new Date();
  const gmst = satellite.gstime(now);
  const results = [];

  for (const s of tles) {
    try {
      // Cache satrec by line1 to avoid re-parsing unchanged TLEs each tick
      let satrec = _satrecCache.get(s.line1);
      if (!satrec) {
        satrec = satellite.twoline2satrec(s.line1, s.line2);
        _satrecCache.set(s.line1, satrec);
        // Evict cache when it grows too large (>40k entries)
        if (_satrecCache.size > 40_000) {
          const firstKey = _satrecCache.keys().next().value;
          _satrecCache.delete(firstKey);
        }
      }
      const pv = satellite.propagate(satrec, now);
      if (!pv?.position || typeof pv.position !== 'object') continue;
      const posEci = pv.position;
      const gd  = satellite.eciToGeodetic(posEci, gmst);
      const lat2= gd.latitude*180/Math.PI, lon2=satellite.degreesLong(gd.longitude), altKm=gd.height;
      const dist= haversineKm(lat, lon, lat2, lon2);
      if (dist > maxGroundDistKm*1.5) continue;
      const { elevationDeg, azimuthDeg, rangekm } = computeElevation(posEci, obsLatRad, obsLonRad, obsAltKm, gmst);
      if (elevationDeg < minElevationDeg || dist > maxGroundDistKm) continue;
      // Build enriched sat object for threat scoring
      const satForThreat = {
        ...s,
        elevationDeg: +elevationDeg.toFixed(1),
        altKm: +altKm.toFixed(1),
        groundDistKm: +dist.toFixed(0),
      };
      const threat = computeThreatScore(satForThreat, maneuverSummary);
      results.push({
        satnum: s.satnum, name: s.name,
        lat: +lat2.toFixed(4), lon: +lon2.toFixed(4), altKm: +altKm.toFixed(1),
        elevationDeg: +elevationDeg.toFixed(1), azimuthDeg: +azimuthDeg.toFixed(1),
        rangekm: +rangekm.toFixed(0), groundDistKm: +dist.toFixed(0),
        country: s.country||'UNK', sensorType: s.sensorType||'UNK',
        userClass: s.userClass||null, ucsPurpose: s.ucsPurpose||null, ucsDetailed: s.ucsDetailed||null,
        threatScore: threat.score, threatBand: threat.level, threatLevel: threat.level,
        threatBreakdown: threat.breakdown,
        tleAgeHours: s.line1 ? +((Date.now() - computeEpochMs(s.line1)) / 3_600_000).toFixed(1) : null,
        source: s.source||'local',
      });
    } catch (_) {}
  }
  results.sort((a,b) => b.threatScore-a.threatScore);
  return { sats: results, lastUpdated: now.toISOString(), error: null };
}

// Worker can be used in two ways:
// 1. workerData mode (one-shot): compute on init, post result, exit
// 2. message mode (persistent): receive messages, post results
if (workerData) {
  const result = compute(workerData);
  parentPort.postMessage(result);
} else {
  parentPort.on('message', (data) => {
    try {
      const result = compute(data);
      parentPort.postMessage({ ok: true, ...result });
    } catch (e) {
      parentPort.postMessage({ ok: false, error: e.message, sats: [], lastUpdated: new Date().toISOString() });
    }
  });
}

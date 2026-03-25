'use strict';
const { Worker } = require('worker_threads');
const path = require('path');
const satellite = require('satellite.js');

const WORKER_PATH = path.join(__dirname, '../workers/sgp4.worker.js');

class OverflightService {
  constructor(ctx) {
    this.ctx = ctx;
    this._worker = null;
    this._busy   = false;
    this._initWorker();
  }

  _initWorker() {
    try {
      this._worker = new Worker(WORKER_PATH);
      this._worker.on('message', (result) => {
        this._busy = false;
        this.ctx.state.overhead.sats        = result.sats || [];
        this.ctx.state.overhead.lastUpdated = result.lastUpdated;
        this.ctx.state.overhead.error       = result.error || null;
      });
      this._worker.on('error', (err) => {
        this._busy = false;
        console.warn('[overflight] Worker error:', err.message);
        this._worker = null;
        // Retry worker creation after 10s
        setTimeout(() => this._initWorker(), 10_000);
      });
      this._worker.on('exit', (code) => {
        this._busy = false;
        if (code !== 0) {
          console.warn('[overflight] Worker exited with code', code);
          this._worker = null;
          setTimeout(() => this._initWorker(), 5_000);
        }
      });
      console.log('[overflight] SGP4 Worker Thread started');
    } catch (err) {
      console.warn('[overflight] Could not start Worker Thread, falling back to main thread:', err.message);
      this._worker = null;
    }
  }

  updateOverhead() {
    const { state, config } = this.ctx;
    if (!state.imagingTLEs || state.imagingTLEs.length === 0) return;

    if (this._worker && !this._busy) {
      // Send minimal data to worker (satrec is not transferable, send line1/line2)
      this._busy = true;
      // Geo-filter: skip satellites that can never reach observer latitude
      // maxReachableLat = inc for prograde, 180-inc for retrograde (inc>90)
      const obsLat = Math.abs(config.observer.lat);
      const LAT_MARGIN = 5; // degrees slack for near-polar and edge cases
      const tles = state.imagingTLEs
        .filter(s => {
          if (!s.line2) return true; // keep if no TLE data available
          const inc = parseFloat(s.line2.substring(8, 16));
          if (isNaN(inc)) return true;
          const maxLat = inc > 90 ? 180 - inc : inc;
          return maxLat + LAT_MARGIN >= obsLat;
        })
        .map(s => ({
          satnum: s.satnum, name: s.name, line1: s.line1, line2: s.line2,
          country: s.country, sensorType: s.sensorType, userClass: s.userClass,
          ucsPurpose: s.ucsPurpose, ucsDetailed: s.ucsDetailed, source: s.source,
          _threatCap: s._threatCap, _threatOrg: s._threatOrg,
        }));
      // Build lightweight maneuver summary dict (activates S_behavior 15% weight)
      const recentManeuvers = this.ctx.services?.maneuver?.getRecent(200) || [];
      const maneuverSummary = {};
      for (const m of recentManeuvers) {
        if (!maneuverSummary[m.norad]) {
          maneuverSummary[m.norad] = { severity: m.severity, ts: m.ts, type: m.type, isInspector: false };
        }
      }
      // Mark known inspector/surveillance satellites (isInspector boosts S_behavior score)
      const survPatterns = config.maneuvers?.surveillancePatterns || [];
      if (survPatterns.length > 0) {
        for (const s of tles) {
          const norad = String(s.satnum);
          if (maneuverSummary[norad] && survPatterns.some(p => s.name.includes(p))) {
            maneuverSummary[norad].isInspector = true;
          }
        }
      }
      this._worker.postMessage({ tles, observer: config.observer, visibility: config.visibility, maneuverSummary });
    } else if (!this._worker) {
      // Fallback: run on main thread
      this._computeMainThread();
    }
    // If _busy: skip this tick (previous result still valid)
  }

  _computeMainThread() {
    // Direct computation without worker
    const { state, config } = this.ctx;
    if (!state.imagingTLEs?.length) return;
    const { observer, visibility } = config;
    const { minElevationDeg=5, maxGroundDistKm=2500 } = visibility;
    const obsLatRad = observer.lat*Math.PI/180, obsLonRad=observer.lon*Math.PI/180, obsAltKm=(observer.alt_m||0)/1000;
    const R_EARTH_KM = 6378.137;

    function haversineKm(lat1,lon1,lat2,lon2){
      const R=6371,dL=(lat2-lat1)*Math.PI/180,dO=(lon2-lon1)*Math.PI/180;
      const a=Math.sin(dL/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dO/2)**2;
      return 2*R*Math.asin(Math.sqrt(a));
    }

    const now  = new Date();
    const gmst = satellite.gstime(now);
    const results = [];

    for (const s of state.imagingTLEs) {
      try {
        const pv = satellite.propagate(s.satrec, now);
        if (!pv?.position || typeof pv.position !== 'object') continue;
        const posEci=pv.position, gd=satellite.eciToGeodetic(posEci,gmst);
        const lat2=gd.latitude*180/Math.PI, lon2=satellite.degreesLong(gd.longitude), altKm=gd.height;
        const dist=haversineKm(observer.lat,observer.lon,lat2,lon2);
        if (dist>maxGroundDistKm*1.5) continue;
        // SEZ elevation
        const lst=gmst+obsLonRad, cosL=Math.cos(obsLatRad), sinL=Math.sin(obsLatRad), cosT=Math.cos(lst), sinT=Math.sin(lst);
        const obs={x:(R_EARTH_KM+obsAltKm)*cosL*Math.cos(lst),y:(R_EARTH_KM+obsAltKm)*cosL*Math.sin(lst),z:(R_EARTH_KM+obsAltKm)*sinL};
        const rx=posEci.x-obs.x, ry=posEci.y-obs.y, rz=posEci.z-obs.z, rng=Math.sqrt(rx*rx+ry*ry+rz*rz);
        const S=sinL*cosT*rx+sinL*sinT*ry-cosL*rz, E=-sinT*rx+cosT*ry, Z=cosL*cosT*rx+cosL*sinT*ry+sinL*rz;
        const elDeg=Math.atan2(Z,Math.sqrt(S*S+E*E))*180/Math.PI;
        const azDeg=(Math.atan2(-E,-S)*180/Math.PI+360)%360;
        if (elDeg<minElevationDeg||dist>maxGroundDistKm) continue;
        results.push({ satnum:s.satnum, name:s.name, lat:+lat2.toFixed(4), lon:+lon2.toFixed(4), altKm:+altKm.toFixed(1),
          elevationDeg:+elDeg.toFixed(1), azimuthDeg:+azDeg.toFixed(1), rangekm:+rng.toFixed(0), groundDistKm:+dist.toFixed(0),
          country:s.country||'UNK', sensorType:s.sensorType||'UNK', userClass:s.userClass||null,
          ucsPurpose:s.ucsPurpose||null, ucsDetailed:s.ucsDetailed||null,
          threatScore:0, threatBand:'ROUTINE', tleAgeHours:null, source:s.source||'local' });
      } catch (_) {}
    }
    results.sort((a,b)=>b.threatScore-a.threatScore);
    state.overhead = { sats:results, lastUpdated:new Date().toISOString(), error:null };
  }

  computeNextPasses(sat, hoursAhead=24, maxPasses=4) {
    const { config } = this.ctx;
    const { observer, visibility } = config;
    const { minElevationDeg=5 } = visibility;
    const obsLatRad=observer.lat*Math.PI/180, obsLonRad=observer.lon*Math.PI/180, obsAltKm=(observer.alt_m||0)/1000;
    const R_EARTH_KM=6378.137;
    const stepSec=30, endMs=Date.now()+hoursAhead*3_600_000;
    const passes=[];
    let inPass=false, riseTime=null, maxElev=-Infinity, maxAz=0;
    for (let ms=Date.now(); ms<endMs; ms+=stepSec*1000) {
      const date=new Date(ms);
      const pv=satellite.propagate(sat.satrec, date);
      if (!pv?.position) continue;
      const gmst=satellite.gstime(date), posEci=pv.position;
      const lst=gmst+obsLonRad, cosL=Math.cos(obsLatRad), sinL=Math.sin(obsLatRad), cosT=Math.cos(lst), sinT=Math.sin(lst);
      const obs={x:(R_EARTH_KM+obsAltKm)*cosL*Math.cos(lst),y:(R_EARTH_KM+obsAltKm)*cosL*Math.sin(lst),z:(R_EARTH_KM+obsAltKm)*sinL};
      const rx=posEci.x-obs.x, ry=posEci.y-obs.y, rz=posEci.z-obs.z;
      const S=sinL*cosT*rx+sinL*sinT*ry-cosL*rz, E=-sinT*rx+cosT*ry, Z=cosL*cosT*rx+cosL*sinT*ry+sinL*rz;
      const elevDeg=Math.atan2(Z,Math.sqrt(S*S+E*E))*180/Math.PI;
      const azDeg=(Math.atan2(-E,-S)*180/Math.PI+360)%360;
      if (!inPass && elevDeg>=minElevationDeg) { inPass=true; riseTime=date; maxElev=elevDeg; maxAz=azDeg; }
      else if (inPass) {
        if (elevDeg>maxElev){maxElev=elevDeg; maxAz=azDeg;}
        if (elevDeg<minElevationDeg){
          passes.push({ risetime:riseTime.toISOString(), settime:date.toISOString(), maxElevDeg:+maxElev.toFixed(1), maxAzDeg:+maxAz.toFixed(1), durationMin:+((date-riseTime)/60_000).toFixed(1) });
          inPass=false; if (passes.length>=maxPasses) break;
        }
      }
    }
    return passes;
  }

  terminate() {
    if (this._worker) { this._worker.terminate(); this._worker = null; }
  }
}

module.exports = { OverflightService };

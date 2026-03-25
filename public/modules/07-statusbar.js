'use strict';

// ── Status bar: UTC clock + provider health ─────────────────────────────────
(function () {

  // UTC clock — updates every second
  function tickClock() {
    if (DOM.sbUtc) {
      const now = new Date();
      DOM.sbUtc.textContent = now.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    }
  }
  tickClock();
  setInterval(tickClock, 1000);

  // Data freshness bar — shows age of each key data source
  // Normal refresh intervals (ms): TLE=6h, WX=10min, LL2=15min, CDM=8h
  const FRESHNESS_INTERVALS = {
    spacetrack: 6 * 3_600_000,
    celestrak:  6 * 3_600_000,
    noaa:       600_000,
    ll2:        900_000,
    socrates:   8 * 3_600_000,
  };
  const FRESHNESS_LABELS = { spacetrack: 'TLE', celestrak: 'CT', noaa: 'WX', ll2: 'LL2', socrates: 'CDM' };

  UI.updateFreshness = function (health) {
    const bar = document.getElementById('sb-freshness');
    if (!bar || !health) return;
    const now = Date.now();
    const parts = [];
    for (const [key, label] of Object.entries(FRESHNESS_LABELS)) {
      const p = health[key];
      if (!p || !p.lastSuccess) continue;
      const ageMs   = now - new Date(p.lastSuccess).getTime();
      const norm    = FRESHNESS_INTERVALS[key] || 3_600_000;
      const ratio   = ageMs / norm;
      const color   = ratio > 4 ? '#f05353' : ratio > 2 ? '#fb8a30' : '#64748b';
      parts.push(`<span style="color:${color};margin-left:6px;font-size:10px" title="${label}: ${new Date(p.lastSuccess).toUTCString()}">[${label} ${formatAge(ageMs)}]</span>`);
    }
    bar.innerHTML = parts.join('');
  };

  // Provider health chips
  UI.renderProviders = function (health) {
    if (!health) return;

    const MAP = {
      spacetrack: DOM.providers.spacetrack,
      celestrak:  DOM.providers.celestrak,
      noaa:       DOM.providers.noaa,
      ll2:        DOM.providers.ll2,
      socrates:   DOM.providers.socrates,
    };

    for (const [name, el] of Object.entries(MAP)) {
      if (!el) continue;
      const p = health[name] || {};
      const status = p.status || 'unknown';
      el.className = 'sb-provider ' + (status === 'ok' ? 'ok' : status === 'warn' ? 'warn' : status === 'error' ? 'error' : '');

      // Tooltip: age + last error
      let tip = name.toUpperCase() + ': ' + status.toUpperCase();
      if (p.ageMs != null) tip += ` (${formatAge(p.ageMs)})`;
      if (p.errorMsg) tip += `\n${p.errorMsg}`;
      el.title = tip;
    }
  };

  function formatAge(ms) {
    if (ms < 60_000)       return `${Math.floor(ms/1000)}s`;
    if (ms < 3_600_000)    return `${Math.floor(ms/60_000)}min`;
    if (ms < 86_400_000)   return `${Math.floor(ms/3_600_000)}h`;
    return `${Math.floor(ms/86_400_000)}j`;
  }

  // Constellation health badge — uses c.health (set by constellation.service.js)
  UI.renderConstellationBadge = function (constellations) {
    const el = document.getElementById('sb-const');
    if (!el || !constellations) return;
    const nom  = constellations.filter(c => c.health === 'NOMINAL').length;
    const deg  = constellations.filter(c => c.health === 'DEGRADED').length;
    const crit = constellations.filter(c => c.health === 'CRITICAL').length;
    el.textContent = `CONST ✓${nom}${deg ? ' △' + deg : ''}${crit ? ' ✕' + crit : ''}`;
    const color = crit > 0 ? '#f05353' : deg > 0 ? '#fb8a30' : '#22d464';
    el.style.borderColor = color;
    el.style.color       = color;
  };

  // SITREP threat-level badge color + reason tooltip
  UI.renderSitrepBadge = function (threatLevel, reasons) {
    const el = document.getElementById('sb-sitrep-btn');
    if (!el) return;
    const colors = { HIGH: '#f05353', ELEVATED: '#fb8a30', NOMINAL: '#22d464' };
    const c = colors[threatLevel] || '#94a3b8';
    el.style.borderColor = c;
    el.style.color       = c;
    el.style.animation   = threatLevel === 'HIGH' ? 'sdaPulse 1.5s infinite' : 'none';
    // Tooltip shows why the threat level was triggered
    if (reasons && reasons.length) {
      el.title = reasons.map(r => `[${r.source}] ${r.text}`).join('\n');
    } else {
      el.title = `Threat level: ${threatLevel}`;
    }
  };

  console.log('[07-statusbar] Status bar ready');
})();

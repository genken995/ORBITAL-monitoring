'use strict';

// ── Satellite detail panel ───────────────────────────────────────────────────
(function () {
  const panel  = document.getElementById('sat-detail');
  const nameEl = document.getElementById('satd-name');
  const metaEl = document.getElementById('satd-header-meta');
  const bodyEl = document.getElementById('satd-body');

  let _currentSatnum = null;

  UI.openDetail = async function (sat) {
    if (!panel || !nameEl || !bodyEl) return;
    _currentSatnum = sat.satnum;

    // Populate header
    nameEl.textContent = sat.name || sat.satnum;
    if (metaEl) metaEl.innerHTML = buildHeaderMeta(sat);
    panel.dataset.threat = sat.threatBand || 'ROUTINE';

    bodyEl.innerHTML = renderSkeleton(sat);
    panel.classList.remove('hidden');
    if (window.MAP_API) MAP_API.invalidateSize();

    // Fetch next passes asynchronously
    try {
      const res  = await fetch(`/api/passes/${sat.satnum}`);
      if (!res.ok) throw new Error('no data');
      const data = await res.json();
      if (_currentSatnum === sat.satnum) {
        bodyEl.innerHTML = renderFull(sat, data.passes || []);
      }
    } catch (_) {
      // passes unavailable — keep skeleton
      if (_currentSatnum === sat.satnum) {
        bodyEl.innerHTML = renderFull(sat, []);
      }
    }
  };

  UI.closeDetail = function () {
    if (panel) panel.classList.add('hidden');
    _currentSatnum = null;
    if (window.MAP_API) setTimeout(function () { MAP_API.invalidateSize(); }, 300);
  };

  // ── Header meta line ────────────────────────────────────────────────────────
  function buildHeaderMeta(sat) {
    const band   = (sat.threatBand || 'ROUTINE').toLowerCase();
    const sensor = sat.sensorType || 'UNK';
    const sensorTag = sensor !== 'UNK'
      ? `<span class="satd-sensor-tag satd-sensor-${sensor}">${esc(sensor)}</span>` : '';
    return `
      <span class="satd-threat-badge satd-band ${band}">${esc(sat.threatBand || 'ROUTINE')}</span>
      ${sensorTag}
      <span class="satd-norad-tag">NORAD&nbsp;${esc(String(sat.satnum))}</span>
      ${sat.country ? `<span class="satd-country-tag">${esc(sat.country)}</span>` : ''}
    `;
  }

  // ── Collapsible section title helper ─────────────────────────────────────────
  function secTitle(icon, label, collapsed) {
    const cls = collapsed ? ' class="satd-section-title"' : ' class="satd-section-title"';
    return `<div${cls} onclick="this.closest('.satd-section').classList.toggle('collapsed')">
      <span class="satd-section-icon">${icon}</span>${label}<span class="satd-section-caret">▾</span>
    </div>`;
  }

  // ── Skeleton (before passes load) ───────────────────────────────────────────
  function renderSkeleton(sat) {
    return `
      ${sectionIdent(sat)}
      ${sectionPosition(sat)}
      ${sectionObserver(sat)}

      <div class="satd-section">
        ${secTitle('🕐', ' Prochains passages')}
        <div class="satd-loading">
          <span class="satd-loading-dot"></span>
          <span class="satd-loading-dot"></span>
          <span class="satd-loading-dot"></span>
          <span class="satd-loading-label">Propagation SGP4…</span>
        </div>
      </div>

      ${sectionActions(sat)}
      ${section3D(sat)}
    `;
  }

  // ── Full render with passes ──────────────────────────────────────────────────
  function renderFull(sat, passes) {
    return `
      ${sectionIdent(sat)}
      ${sectionPosition(sat)}
      ${sectionSparkline(sat)}
      ${sectionObserver(sat)}
      ${sectionPasses(passes)}
      ${sectionManeuvers(sat)}
      ${sectionActions(sat)}
      ${section3D(sat)}
    `;
  }

  // ── Section builders ────────────────────────────────────────────────────────

  function sectionIdent(sat) {
    const ageClass = sat.tleAgeHours > 48 ? 'risk-3' : sat.tleAgeHours > 24 ? 'risk-2' : '';
    const ageLabel = sat.tleAgeHours != null ? `${sat.tleAgeHours}h` : '—';
    return `
      <div class="satd-section">
        ${secTitle('🔍', ' Identification')}
        <div class="satd-kv-grid">
          <div class="satd-kv">
            <span class="satd-kv-label">Capteur</span>
            <span class="satd-kv-value">${esc(sat.sensorType || '—')}</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Source TLE</span>
            <span class="satd-kv-value">${esc(sat.source || '—')}</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Âge TLE</span>
            <span class="satd-kv-value ${ageClass}">${ageLabel}</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Pays</span>
            <span class="satd-kv-value">${esc(sat.country || '—')}</span>
          </div>
        </div>
      </div>
      ${sectionThreat(sat)}
    `;
  }

  function sectionThreat(sat) {
    const level = sat.threatBand || sat.threatLevel || 'ROUTINE';
    const score = sat.threatScore ?? '—';
    const bd    = sat.threatBreakdown;
    const levelClass = level.toLowerCase();

    const barRow = (label, icon, comp) => {
      if (!comp) return '';
      const w = Math.max(2, Math.min(100, Math.round(comp.score)));
      return `
        <div style="display:flex;align-items:center;gap:6px;margin:3px 0">
          <span style="width:68px;font-size:9px;color:#64748b;letter-spacing:.06em;text-transform:uppercase;flex-shrink:0">${icon} ${label}</span>
          <div style="flex:1;height:4px;background:rgba(255,255,255,0.06);border-radius:2px;overflow:hidden">
            <div style="width:${w}%;height:100%;background:currentColor;border-radius:2px;opacity:.6"></div>
          </div>
          <span style="width:44px;text-align:right;font-size:10px;font-family:var(--mono);color:inherit">${comp.score} × ${comp.weight} = <b>${comp.weighted}</b></span>
        </div>`;
    };

    const breakdown = bd ? `
      <div style="margin-top:8px;padding:8px;background:rgba(0,0,0,.25);border-radius:4px;border:1px solid rgba(255,255,255,.06);color:${_threatColor(level)}">
        ${barRow('Capteur', '📡', bd.capability)}
        ${barRow('Origine', '🌍', bd.origin)}
        ${barRow('Géomét.', '📐', bd.geometry)}
        ${barRow('Comport.','⚡', bd.behavior)}
      </div>` : '';

    return `
      <div class="satd-section">
        ${secTitle('⚠', ' Évaluation de menace')}
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="satd-band ${levelClass}" style="font-size:12px;padding:4px 12px">${level}</span>
          <span style="font-family:var(--mono);font-size:20px;font-weight:700;color:${_threatColor(level)}">${score}<span style="font-size:11px;color:#64748b">/100</span></span>
        </div>
        ${breakdown}
      </div>
    `;
  }

  function _threatColor(level) {
    return { CRITICAL:'#f05353', HIGH:'#fb6b3c', ELEVATED:'#fb8a30', LOW:'#eab308', ROUTINE:'#64748b', WATCH:'#fb8a30' }[level] || '#94a3b8';
  }

  function sectionPosition(sat) {
    return `
      <div class="satd-section">
        ${secTitle('📍', ' Position actuelle')}
        <div class="satd-kv-grid">
          <div class="satd-kv">
            <span class="satd-kv-label">Latitude</span>
            <span class="satd-kv-value">${sat.lat}°</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Longitude</span>
            <span class="satd-kv-value">${sat.lon}°</span>
          </div>
          <div class="satd-kv satd-kv-full">
            <span class="satd-kv-label">Altitude</span>
            <span class="satd-kv-value">${sat.altKm} km</span>
          </div>
        </div>
      </div>
    `;
  }

  // ── Altitude sparkline (O5) ──────────────────────────────────────────────────
  function sectionSparkline(sat) {
    const id = `satd-spark-${sat.satnum}`;
    setTimeout(() => _drawSparkline(sat.satnum, id), 0);
    return `
      <div class="satd-section">
        ${secTitle('📈', ' Historique altitude')}
        <div class="satd-sparkline-wrap" id="${id}">
          <canvas class="satd-sparkline-canvas" height="52"></canvas>
          <button class="satd-sparkline-btn"
            onclick="PLOTS_STUDIO.open('${esc(String(sat.satnum))}','${esc(String(sat.name||sat.satnum)).replace(/'/g,"\\'")}','altitude')"
            title="Ouvrir dans Plots Studio">📊 Plots</button>
        </div>
      </div>
    `;
  }

  async function _drawSparkline(satnum, containerId) {
    const wrap = document.getElementById(containerId);
    if (!wrap || _currentSatnum !== satnum) return;
    const canvas = wrap.querySelector('canvas');
    if (!canvas) return;

    try {
      const res = await fetch(`/api/tle-history/${satnum}`);
      if (!res.ok) throw new Error('no data');
      const data = await res.json();
      if (_currentSatnum !== satnum) return;

      const history = Array.isArray(data) ? data : (data.history || []);
      if (history.length < 2) {
        canvas.style.display = 'none';
        return;
      }

      // Resize canvas to actual pixel width
      canvas.width  = canvas.offsetWidth || 240;
      canvas.height = 52;
      const ctx = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height;

      // Use altKm or derive from semi-major axis (a_km - 6378)
      const alts = history.map(p => {
        if (p.altKm != null) return p.altKm;
        const a = p.sma_km || p.a_km;
        return a ? a - 6378 : null;
      }).filter(v => v != null);

      if (alts.length < 2) { canvas.style.display = 'none'; return; }

      const minAlt = Math.min(...alts);
      const maxAlt = Math.max(...alts);
      const range  = maxAlt - minAlt || 1;
      const pad    = { t: 6, b: 14, l: 4, r: 4 };

      const xOf = (i) => pad.l + (i / (alts.length - 1)) * (W - pad.l - pad.r);
      const yOf = (v) => pad.t + (1 - (v - minAlt) / range) * (H - pad.t - pad.b);

      // Fill gradient
      const grad = ctx.createLinearGradient(0, pad.t, 0, H - pad.b);
      grad.addColorStop(0, 'rgba(79,143,248,.30)');
      grad.addColorStop(1, 'rgba(79,143,248,.02)');

      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(alts[0]));
      for (let i = 1; i < alts.length; i++) ctx.lineTo(xOf(i), yOf(alts[i]));
      ctx.lineTo(xOf(alts.length - 1), H - pad.b);
      ctx.lineTo(xOf(0), H - pad.b);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Line
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(alts[0]));
      for (let i = 1; i < alts.length; i++) ctx.lineTo(xOf(i), yOf(alts[i]));
      ctx.strokeStyle = 'rgba(79,143,248,.85)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Min/max labels
      ctx.fillStyle = '#64748b';
      ctx.font = '9px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`${Math.round(minAlt)} km`, pad.l, H - 3);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(maxAlt)} km`, W - pad.r, pad.t + 8);

    } catch (_) {
      if (wrap) wrap.style.display = 'none';
    }
  }

  function sectionObserver(sat) {
    return `
      <div class="satd-section">
        ${secTitle('🔭', ' Depuis l\'observateur')}
        <div class="satd-kv-grid">
          <div class="satd-kv">
            <span class="satd-kv-label">Élévation</span>
            <span class="satd-kv-value satd-elev-val">${sat.elevationDeg}°</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Azimut</span>
            <span class="satd-kv-value">${sat.azimuthDeg}°</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Dist. sol</span>
            <span class="satd-kv-value">${sat.groundDistKm} km</span>
          </div>
          <div class="satd-kv">
            <span class="satd-kv-label">Dist. slant</span>
            <span class="satd-kv-value">${sat.rangekm} km</span>
          </div>
        </div>
      </div>
    `;
  }

  function sectionPasses(passes) {
    if (passes.length === 0) {
      return `
        <div class="satd-section">
          ${secTitle('🕐', ' Prochains passages')}
          <div class="empty-state" style="text-align:left;padding:6px 0">Aucun passage dans les 24h</div>
        </div>
      `;
    }
    const rows = passes.map(p => {
      const elevCls = p.maxElevDeg >= 60 ? 'pass-elev-high'
                    : p.maxElevDeg >= 30 ? 'pass-elev-mid' : '';
      return `
        <div class="pass-row">
          <div class="pass-time-row">
            <span class="pass-arrow">↑</span><span class="pass-time">${fmtTime(p.risetime)}</span>
            <span class="pass-arrow pass-arrow-down">↓</span><span class="pass-time">${fmtTime(p.settime)}</span>
            <span class="pass-duration">${p.durationMin} min</span>
          </div>
          <div class="pass-meta">
            Élév max <span class="pass-elev ${elevCls}">${p.maxElevDeg}°</span>
            · Az&nbsp;${p.maxAzDeg}°
          </div>
        </div>
      `;
    }).join('');
    return `
      <div class="satd-section">
        ${secTitle('🕐', ` Prochains passages (24h) <span style="color:#475569;font-weight:400">${passes.length}</span>`)}
        ${rows}
      </div>
    `;
  }

  // ── Maneuvers (fetched inline from /api/maneuvers/:norad) ───────────────────
  function sectionManeuvers(sat) {
    const id = `satd-maneuvers-${sat.satnum}`;
    // Trigger async load after render
    setTimeout(() => _loadManeuvers(sat.satnum, id), 0);
    return `
      <div class="satd-section" id="${id}">
        ${secTitle('🔀', ' Manœuvres récentes')}
        <div class="satd-loading" style="padding:4px 0">
          <span class="satd-loading-dot"></span><span class="satd-loading-dot"></span><span class="satd-loading-dot"></span>
        </div>
      </div>
    `;
  }

  async function _loadManeuvers(satnum, containerId) {
    try {
      const res = await fetch(`/api/maneuvers/${satnum}`);
      if (!res.ok) throw new Error('no data');
      const data = await res.json();
      const el = document.getElementById(containerId);
      if (!el || _currentSatnum !== satnum) return;
      const maneuvers = Array.isArray(data) ? data : (data.maneuvers || []);
      if (!maneuvers.length) {
        el.querySelector('.satd-loading').innerHTML = '<span style="color:#64748b;font-size:11px">Aucune manœuvre détectée</span>';
        return;
      }
      const rows = maneuvers.slice(0, 5).map(m => {
        const dt = m.ts ? new Date(m.ts) : null;
        const dateStr = dt ? dt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '—';
        const sevColor = m.severity === 'HIGH' ? '#f05353' : m.severity === 'MEDIUM' ? '#fb8a30' : '#eab308';
        return `<div class="satd-kv" style="grid-column:1/-1;flex-direction:column;gap:2px">
          <span style="font-size:10px;color:#64748b">${esc(dateStr)}</span>
          <span style="font-size:11px"><b style="color:${sevColor}">${esc(m.severity||'?')}</b> ${esc(m.type||'manœuvre')}${m.deltav_ms != null ? ` · ΔV ${m.deltav_ms.toFixed(1)} m/s` : ''}</span>
        </div>`;
      }).join('');
      el.querySelector('.satd-loading').outerHTML = `<div class="satd-kv-grid">${rows}</div>`;
    } catch (_) {
      const el = document.getElementById(containerId);
      if (el) el.querySelector('.satd-loading').innerHTML = '<span style="color:#64748b;font-size:11px">Données indisponibles</span>';
    }
  }

  // ── Actions rapides ──────────────────────────────────────────────────────────
  function sectionActions(sat) {
    const sn   = esc(String(sat.satnum));
    const name = esc(String(sat.name || sat.satnum)).replace(/'/g, "\\'");
    return `
      <div class="satd-section">
        ${secTitle('⚡', ' Actions rapides <span style="color:#475569;font-size:9px;font-weight:400;margin-left:6px">[G] 3D · [P] Plots · [Echap] Fermer</span>')}
        <div style="display:flex;flex-wrap:wrap;gap:6px;padding:4px 0">
          <button class="btn-3d" style="padding:5px 10px;font-size:11px" onclick="UI.open3D('${sn}')" title="[G]">🌐 3D</button>
          <button class="btn-3d" style="padding:5px 10px;font-size:11px" onclick="PLOTS_STUDIO.open('${sn}','${name}')" title="[P]">📊 Plots</button>
          <button class="btn-3d" style="padding:5px 10px;font-size:11px" onclick="navigator.clipboard?.writeText('${sn}')" title="Copier NORAD">📋 NORAD</button>
        </div>
      </div>
    `;
  }

  function section3D(sat) {
    const sn   = esc(String(sat.satnum));
    const name = esc(String(sat.name || sat.satnum)).replace(/'/g, '\\\'');
    return `
      <div class="satd-section satd-section-footer">
        <button class="btn-3d" onclick="UI.open3D('${sn}')">
          🌐 Voir dans Orbital Mechanics Explorer
        </button>
        <button class="btn-3d" style="margin-top:6px"
          onclick="PLOTS_STUDIO.open('${sn}','${name}')">
          📊 Plots Studio — Évolution orbitale
        </button>
      </div>
    `;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────
  function fmtTime(iso) {
    try { return new Date(iso).toISOString().slice(11, 16) + ' UTC'; }
    catch (_) { return iso; }
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ── Map click bridge ─────────────────────────────────────────────────────────
  let _lastSats = [];

  if (window.MAP_API) {
    const orig = MAP_API.update.bind(MAP_API);
    MAP_API.update = function (sats) {
      orig(sats);
      setTimeout(() => { _lastSats = sats; }, 0);
    };
  }

  UI.openDetailBySatnum = function (satnum) {
    const sat = _lastSats.find(s => s.satnum === satnum);
    if (sat) UI.openDetail(sat);
  };

  UI.handleMapClick = function (satnum) {
    const sat = _lastSats.find(s => s.satnum === satnum);
    if (sat) UI.openDetail(sat);
  };

  // ── Keyboard shortcuts (active when detail panel is open) ───────────────────
  document.addEventListener('keydown', (e) => {
    if (!panel || panel.classList.contains('hidden')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    const sat = _lastSats.find(s => s.satnum === _currentSatnum);
    switch (e.key.toUpperCase()) {
      case 'G': if (sat) UI.open3D?.(String(sat.satnum)); break;
      case 'P': if (sat) window.PLOTS_STUDIO?.open(String(sat.satnum), sat.name); break;
      case 'ESCAPE': UI.closeDetail(); break;
    }
  });

  console.log('[09-detail] Detail panel ready');
})();

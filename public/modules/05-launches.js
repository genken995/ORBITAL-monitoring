'use strict';

// ── Launch list renderer + detail modal ─────────────────────────────────────
(function () {

  let _launches = [];
  let _cdInterval = null;
  let _activeLaunch = null;

  // ── List rendering ─────────────────────────────────────────────────────────

  UI.renderLaunches = function (launches) {
    if (!launches) return;
    const items = launches.upcoming || [];
    _launches = items;
    if (DOM.launchesCount) DOM.launchesCount.textContent = items.length;
    if (!DOM.launchesList) return;

    if (items.length === 0) {
      DOM.launchesList.innerHTML = '<div class="empty-state">Aucun lancement prévu</div>';
      return;
    }

    DOM.launchesList.innerHTML = items.slice(0, 12).map((l, i) => {
      const { label, cls } = formatCountdown(l.net);
      const status  = l.status || 'TBD';
      const dotCls  = status.toLowerCase().includes('go') || status.toLowerCase().includes('success') ? 'go'
                    : status.toLowerCase().includes('hold') ? 'hold'
                    : status.toLowerCase().includes('fail') ? 'fail' : 'tbd';
      const orbitBadge = l.orbit
        ? `<span class="launch-orbit-badge">${esc(l.orbit)}</span>` : '';
      return `<div class="launch-row" onclick="UI.openLaunchDetail(${i})"
        title="${esc(l.orbit||'')} · ${esc(l.missionType||'')}">
        <div class="launch-row-inner">
          <span class="launch-status-dot ${dotCls}" title="Statut: ${esc(status)}"></span>
          <div class="launch-row-body">
            <div class="launch-name-row">
              <span class="launch-name">${esc(l.name)}</span>
              ${orbitBadge}
            </div>
            <div class="launch-meta">
              <span class="launch-provider">${esc(l.provider||'')}</span>
              <span class="launch-countdown ${cls}">${label}</span>
            </div>
          </div>
        </div>
      </div>`;
    }).join('');

    updateLaunchBanner(launches);
  };

  // ── Detail modal ───────────────────────────────────────────────────────────

  UI.openLaunchDetail = function (idx) {
    const l = _launches[idx];
    if (!l) return;
    _activeLaunch = l;

    const modal = document.getElementById('launch-modal');
    if (!modal) return;

    // Populate fields
    setText('lm-title',    '🚀 ' + esc(l.name));
    setText('lm-mission',  l.missionName || l.name);
    setText('lm-vehicle',  l.vehicle || '—');
    setText('lm-provider', l.provider || '—');
    setText('lm-orbit',    l.orbit || '—');
    setText('lm-location', l.location || '—');
    setStatusBadge('lm-status', l.status || 'TBD');
    setNet('lm-net', l.net);

    // Webcast button
    const wcBtn = document.getElementById('lm-webcast');
    if (wcBtn) {
      if (l.webcastUrl) {
        wcBtn.href = l.webcastUrl;
        wcBtn.style.display = '';
      } else {
        wcBtn.style.display = 'none';
      }
    }

    // Map button — only if we have coords
    const mapBtn = document.getElementById('lm-map-btn');
    if (mapBtn) mapBtn.style.display = l.ll ? '' : 'none';

    // Timeline
    buildTimeline(l);

    modal.classList.remove('hidden');

    // Start live countdown
    if (_cdInterval) clearInterval(_cdInterval);
    tickCountdown(l);
    _cdInterval = setInterval(() => tickCountdown(l), 1000);
  };

  UI.closeLaunchModal = function () {
    document.getElementById('launch-modal')?.classList.add('hidden');
    if (_cdInterval) { clearInterval(_cdInterval); _cdInterval = null; }
    _activeLaunch = null;
  };

  UI.launchShowOnMap = function () {
    if (!_activeLaunch) return;
    if (window.MAP_API) MAP_API.showLaunchCorridor(_activeLaunch);
    // Enable corridor layer toggle button
    const btn = document.getElementById('btn-layer-launches');
    if (btn) btn.classList.add('active');
    if (STORE.mapLayers) STORE.mapLayers.launches = true;
    UI.closeLaunchModal();
  };

  // ── Live countdown ─────────────────────────────────────────────────────────

  function tickCountdown(l) {
    const el = document.getElementById('lm-countdown');
    if (!el) return;
    const { label, cls } = formatCountdown(l.net);
    el.textContent = label;
    el.className = 'lm-countdown-value ' + cls;
  }

  // ── Timeline builder ───────────────────────────────────────────────────────

  function buildTimeline(l) {
    const container = document.getElementById('lm-timeline');
    if (!container) return;
    const phases = l.phases || [];
    if (phases.length === 0) {
      container.innerHTML = '<div class="empty-state">Données de timeline indisponibles</div>';
      return;
    }
    const netMs  = l.net ? new Date(l.net).getTime() : null;
    const nowMs  = Date.now();

    container.innerHTML = phases.map(ph => {
      const phaseMs   = netMs ? netMs + (ph.t || 0) * 1000 : null;
      const isPast    = phaseMs && phaseMs < nowMs;
      const isActive  = phaseMs && Math.abs(phaseMs - nowMs) < 120_000; // ±2 min
      const tLabel    = ph.t != null ? (ph.t === 0 ? 'T+00:00' : formatPhaseT(ph.t)) : '—';
      const dotCls    = isActive ? 'active' : isPast ? 'past' : '';
      const tCls      = isPast ? 'past' : '';
      return `<div class="launch-phase">
        <div class="phase-dot ${dotCls}"></div>
        <div class="phase-content">
          <div class="phase-name">${esc(ph.name)}</div>
          <div class="phase-t ${tCls}">${tLabel}</div>
          ${ph.description ? `<div class="phase-desc">${esc(ph.description)}</div>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  function formatCountdown(net) {
    if (!net) return { label: '—', cls: 'future' };
    const diff = new Date(net).getTime() - Date.now();
    const abs  = Math.abs(diff);
    const sign = diff < 0 ? 'T+' : 'T-';
    const h    = Math.floor(abs / 3_600_000);
    const m    = Math.floor((abs % 3_600_000) / 60_000);
    const s    = Math.floor((abs % 60_000) / 1000);
    if (abs < 3_600_000) {
      return { label: `${sign}${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`, cls: diff < 0 ? 'active' : 'soon' };
    }
    if (abs < 86_400_000) return { label: `${sign}${h}h${String(m).padStart(2,'0')}`, cls: 'soon' };
    const d = Math.floor(abs / 86_400_000);
    return { label: `${sign}${d}j ${h%24}h`, cls: 'future' };
  }

  function formatPhaseT(sec) {
    const s = Math.abs(sec);
    const m = Math.floor(s / 60);
    const ss = s % 60;
    const sign = sec < 0 ? '-' : '+';
    return `T${sign}${String(m).padStart(2,'0')}:${String(ss).padStart(2,'0')}`;
  }

  function setStatusBadge(id, status) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = status;
    const s = status.toLowerCase();
    if (s.includes('go') || s.includes('success'))    el.style.color = 'var(--ok)';
    else if (s.includes('hold') || s.includes('tbd')) el.style.color = 'var(--warn)';
    else if (s.includes('fail'))                      el.style.color = 'var(--critical)';
    else el.style.color = 'var(--text-dim)';
  }

  function setNet(id, net) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = net ? new Date(net).toUTCString().replace(' GMT', ' UTC') : '—';
  }

  function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val || '—';
  }

  function esc(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  function updateLaunchBanner(launches) {
    const banner = document.getElementById('launch-banner');
    const nameEl = document.getElementById('lbanner-name');
    const cdEl   = document.getElementById('lbanner-countdown');
    if (!banner) return;

    const active = launches.active;
    if (!active) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    if (nameEl) nameEl.textContent = active.name;
    if (cdEl) {
      const { label } = formatCountdown(active.net);
      cdEl.textContent = label;
    }
    // Open modal on click
    banner.onclick = () => {
      const idx = _launches.findIndex(l => l.id === active.id);
      if (idx >= 0) UI.openLaunchDetail(idx);
    };
  }

  // Refresh list countdowns every 10s
  setInterval(() => {
    if (STORE.status?.launches) UI.renderLaunches(STORE.status.launches);
  }, 10_000);

  // Refresh banner countdown every 1s
  setInterval(() => {
    if (STORE.status?.launches) updateLaunchBanner(STORE.status.launches);
  }, 1_000);

  // Close modal on backdrop click
  document.getElementById('launch-modal')?.addEventListener('click', e => {
    if (e.target.id === 'launch-modal') UI.closeLaunchModal();
  });

  console.log('[05-launches] Launches renderer ready');
})();

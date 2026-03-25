'use strict';

// ── Settings panel: SpaceTrack credentials + observer config ─────────────────
(function () {
  const modal  = document.getElementById('settings-modal');
  const stUser = document.getElementById('st-user');
  const stPass = document.getElementById('st-pass');
  const stStatus = document.getElementById('st-status');

  function _applyCredStatus(d) {
    if (!stStatus) return;
    const st = d.spacetrack || {};
    if (st.ready) {
      const loc = st.persisted
        ? `✓ Connecté · sauvegardé localement`
        : `✓ Connecté · session uniquement`;
      stStatus.innerHTML = `${loc} <button class="st-forget-btn" onclick="UI.forgetCredentials()" title="Supprimer les identifiants sauvegardés">🗑 Supprimer</button>`;
      stStatus.className = 'settings-status ok';
    } else if (st.persisted) {
      stStatus.textContent = '⚠ Identifiants sauvegardés mais connexion non vérifiée';
      stStatus.className   = 'settings-status info';
    } else {
      stStatus.textContent = '';
      stStatus.className   = 'settings-status';
    }
    // Grey out fields if already configured (don't expose stored values)
    if (stUser && st.ready) stUser.placeholder = '(configuré — laisser vide pour conserver)';
    if (stPass && st.ready) stPass.placeholder  = '(configuré — laisser vide pour conserver)';
  }

  UI.openSettings = function () {
    if (!modal) return;
    modal.classList.remove('hidden');
    // Load existing credentials status
    fetch('/api/credentials').then(r => r.json()).then(d => {
      _applyCredStatus(d);
    }).catch(() => {});

    // Load observer from config
    fetch('/api/config').then(r => r.json()).then(cfg => {
      if (cfg?.observer) {
        const lat = document.getElementById('obs-lat');
        const lon = document.getElementById('obs-lon');
        const alt = document.getElementById('obs-alt');
        if (lat) lat.value = cfg.observer.lat;
        if (lon) lon.value = cfg.observer.lon;
        if (alt) alt.value = cfg.observer.alt_m || 0;
      }
    }).catch(() => {});
  };

  UI.closeSettings = function () {
    if (modal) modal.classList.add('hidden');
  };

  // Close on backdrop click
  modal?.addEventListener('click', e => {
    if (e.target === modal) UI.closeSettings();
  });

  UI.saveCredentials = async function () {
    if (!stStatus) return;
    const user = stUser?.value?.trim();
    const pass = stPass?.value;
    if (!user || !pass) {
      stStatus.textContent = '⚠ Identifiant et mot de passe requis';
      stStatus.className   = 'settings-status error';
      return;
    }
    stStatus.textContent = 'Enregistrement…';
    stStatus.className   = 'settings-status info';
    try {
      const res = await fetch('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spacetrack: { user, pass } }),
      });
      const data = await res.json();
      if (data.ok) {
        stStatus.innerHTML = `✓ Enregistré localement · TLE refresh en cours… <button class="st-forget-btn" onclick="UI.forgetCredentials()">🗑 Supprimer</button>`;
        stStatus.className = 'settings-status ok';
        if (stUser) stUser.value = '';
        if (stPass) stPass.value = '';
        setTimeout(() => {
          fetch('/api/health').then(r => r.json()).then(h => UI.renderProviders(h)).catch(() => {});
        }, 3000);
      }
    } catch (e) {
      stStatus.textContent = '✗ Erreur: ' + e.message;
      stStatus.className   = 'settings-status error';
    }
  };

  UI.forgetCredentials = async function () {
    if (!confirm('Supprimer les identifiants SpaceTrack sauvegardés ?')) return;
    try {
      await fetch('/api/credentials', { method: 'DELETE' });
      if (stStatus) {
        stStatus.textContent = '✓ Identifiants supprimés';
        stStatus.className   = 'settings-status info';
      }
      if (stUser) { stUser.value = ''; stUser.placeholder = 'user@example.com'; }
      if (stPass) { stPass.value = ''; stPass.placeholder = '••••••••'; }
    } catch (e) {
      if (stStatus) { stStatus.textContent = '✗ ' + e.message; stStatus.className = 'settings-status error'; }
    }
  };

  UI.testSpaceTrack = async function () {
    if (!stStatus) return;
    stStatus.textContent = 'Test de connexion…';
    stStatus.className   = 'settings-status info';
    try {
      const res = await fetch('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spacetrack: { user: stUser?.value?.trim(), pass: stPass?.value } }),
      });
      const data = await res.json();
      stStatus.textContent = data.ready ? '✓ Connexion SpaceTrack OK' : '⚠ Credentials non configurés';
      stStatus.className   = 'settings-status ' + (data.ready ? 'ok' : 'error');
    } catch (e) {
      stStatus.textContent = '✗ ' + e.message;
      stStatus.className   = 'settings-status error';
    }
  };

  UI.saveObserver = async function () {
    const obsStatus = document.getElementById('obs-status');
    const lat = parseFloat(document.getElementById('obs-lat')?.value);
    const lon = parseFloat(document.getElementById('obs-lon')?.value);
    const alt = parseFloat(document.getElementById('obs-alt')?.value) || 0;
    if (isNaN(lat) || isNaN(lon)) {
      if (obsStatus) { obsStatus.textContent = '⚠ Latitude/longitude invalides'; obsStatus.className = 'settings-status error'; }
      return;
    }
    // Update map immediately
    if (window.MAP_API) MAP_API.setObserver(lat, lon);
    // Persist to config.json via API
    try {
      const res = await fetch('/api/config/observer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lon, alt_m: alt }),
      });
      if (obsStatus) {
        obsStatus.textContent = res.ok ? '✓ Observateur mis à jour' : '⚠ Enregistrement local seulement (redémarrage requis pour persister)';
        obsStatus.className   = 'settings-status ' + (res.ok ? 'ok' : 'info');
      }
    } catch (_) {
      if (obsStatus) { obsStatus.textContent = '⚠ Carte mise à jour (redémarrage pour persister)'; obsStatus.className = 'settings-status info'; }
    }
  };

  console.log('[10-settings] Settings panel ready');
})();

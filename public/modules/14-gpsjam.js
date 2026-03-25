'use strict';

// ── GPSJAM interference layer ────────────────────────────────────────────────
// Renders daily GPS-jamming H3 hex cells on the Leaflet map.
// Backend serves pre-computed GeoJSON polygons via /api/gpsjam/data/:date.
// Color: transparent(0) → yellow(0.2) → orange(0.5) → red(1)
(function () {

  let _currentDate = null;
  let _loading     = false;

  // ── Color scale — matches gpsjam.org thresholds ────────────────────────────
  // Low < 2%: not displayed  |  Medium 2-10%: yellow  |  High > 10%: orange→red
  function probToStyle(prob) {
    prob = Math.max(0, Math.min(1, prob || 0));
    if (prob < 0.02) return { fillOpacity: 0, opacity: 0, weight: 0, interactive: false };

    let r, g, b, opacity;
    if (prob < 0.10) {
      // Medium: yellow (2 → 10%)
      const t = (prob - 0.02) / 0.08;   // 0→1 across medium range
      r = 255; g = 210; b = 0;
      opacity = 0.30 + t * 0.22;        // 0.30→0.52
    } else {
      // High: orange → red (> 10%)
      const t = Math.min(1, (prob - 0.10) / 0.40);  // saturates at 50%
      r = 255; g = Math.round(160 - t * 160); b = 0;
      opacity = 0.55 + t * 0.30;        // 0.55→0.85
    }
    return {
      color:       `rgba(${r},${g},${b},0.35)`,
      weight:      0.5,
      fillColor:   `rgba(${r},${g},${b},${opacity.toFixed(2)})`,
      fillOpacity: 1,
      interactive: false,
    };
  }

  // ── Status display ─────────────────────────────────────────────────────────
  function status(msg, state) {
    const el  = document.getElementById('gpsjam-status');
    const dot = document.getElementById('gpsjam-status-dot');
    if (el) el.textContent = msg;
    if (dot) {
      dot.className = 'gpsjam-status-dot';
      if (state === 'ok')      dot.classList.add('ok');
      else if (state === 'loading') dot.classList.add('loading');
      else if (state === 'error')   dot.classList.add('error');
    }
  }

  // ── Render GeoJSON onto the map ────────────────────────────────────────────
  function renderGeoJSON(payload) {
    const layer = MAP_API.getGPSJamLayer();
    layer.clearLayers();

    if (!payload?.geojson?.features?.length) {
      status('Aucune donnée pour cette date', 'error');
      return;
    }

    L.geoJSON(payload.geojson, {
      style: f => probToStyle(f.properties?.prob || 0),
    }).addTo(layer);

    MAP_API.setGPSJamLayerVisible(true);
    _currentDate = payload.date;

    // Update legend
    const dateEl = document.getElementById('gpsjam-date');
    if (dateEl) dateEl.textContent = payload.date;
    document.querySelector('.leg-gpsjam')?.classList.remove('hidden');

    status(`${payload.date} · ${payload.hexCount} cellules`, 'ok');
    console.log(`[14-gpsjam] ${payload.hexCount} hexes rendered for ${payload.date}`);
  }

  // ── Load a date (from cache; if 404 → trigger backend fetch) ──────────────
  async function loadDate(date) {
    if (!date || _loading) return;
    _loading = true;
    status(`Chargement ${date}…`, 'loading');

    try {
      let r = await fetch(`/api/gpsjam/data/${date}`);

      if (r.status === 404) {
        // Not cached → ask backend to download from gpsjam.org
        status(`Téléchargement depuis gpsjam.org…`, 'loading');
        const fr = await fetch('/api/gpsjam/fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date }),
        });
        if (!fr.ok) {
          const e = await fr.json().catch(() => ({}));
          status(`Erreur: ${e.error || fr.status}`, 'error');
          return;
        }
        // Re-fetch the now-cached data
        r = await fetch(`/api/gpsjam/data/${date}`);
        // Refresh dropdown to show new cached date
        await populateDateList();
      }

      if (!r.ok) {
        status(`Erreur serveur: ${r.status}`, 'error');
        return;
      }
      renderGeoJSON(await r.json());
    } catch (e) {
      status(`Erreur réseau: ${e.message}`, 'error');
      console.warn('[14-gpsjam]', e);
    } finally {
      _loading = false;
    }
  }

  // ── Populate dropdown with cached dates ────────────────────────────────────
  async function populateDateList() {
    const sel = document.getElementById('gpsjam-date-sel');
    if (!sel) return;
    try {
      const r = await fetch('/api/gpsjam/list');
      if (!r.ok) { sel.innerHTML = '<option value="">— liste indisponible —</option>'; return; }
      const dates = await r.json();  // [{date, count}, ...]
      if (dates.length === 0) {
        sel.innerHTML = '<option value="">— aucune donnée en cache —</option>';
        return;
      }
      sel.innerHTML = dates.map(d =>
        `<option value="${d.date}">${d.date}  (${d.count} hex)</option>`
      ).join('');
    } catch (e) {
      sel.innerHTML = '<option value="">— erreur liste —</option>';
      console.warn('[14-gpsjam] list fetch failed:', e.message);
    }
  }

  // ── Close panel only — layer stays active on the map ─────────────────────
  UI.closeGPSJamPanel = function () {
    const panel = document.getElementById('gpsjam-panel');
    if (panel) panel.classList.add('hidden');
    // STORE.mapLayers.gpsjam stays true — button stays active, layer stays visible
  };

  // ── Layer visibility toggle (called from UI.toggleLayer) ──────────────────
  UI.setGPSJamVisible = function (vis) {
    STORE.mapLayers.gpsjam = vis;
    const panel = document.getElementById('gpsjam-panel');

    if (vis) {
      if (panel) panel.classList.remove('hidden');
      populateDateList();            // always refresh the list
      if (_currentDate) {
        MAP_API.setGPSJamLayerVisible(true);  // re-show already-loaded data
      }
      // Set date input to today
      const inp = document.getElementById('gpsjam-date-input');
      if (inp && !inp.value) inp.value = new Date().toISOString().slice(0, 10);
    } else {
      if (panel) panel.classList.add('hidden');
      MAP_API.setGPSJamLayerVisible(false);
      document.querySelector('.leg-gpsjam')?.classList.add('hidden');
    }
  };

  // ── Wire up buttons (after DOM is ready) ──────────────────────────────────
  document.addEventListener('DOMContentLoaded', wireButtons);
  // Also try immediately in case DOMContentLoaded already fired
  if (document.readyState !== 'loading') wireButtons();

  function wireButtons() {
    // "Charger" — load selected cached date
    document.getElementById('gpsjam-load-btn')?.addEventListener('click', () => {
      const sel  = document.getElementById('gpsjam-date-sel');
      const date = sel?.value;
      if (date) loadDate(date);
      else status('Sélectionnez une date dans la liste');
    });

    // "↓ Fetch" — download a specific date from gpsjam.org
    document.getElementById('gpsjam-fetch-btn')?.addEventListener('click', () => {
      const inp  = document.getElementById('gpsjam-date-input');
      const date = inp?.value;
      if (date) loadDate(date);
      else status('Entrez une date à télécharger');
    });
  }

  console.log('[14-gpsjam] GPSJAM layer ready');
})();

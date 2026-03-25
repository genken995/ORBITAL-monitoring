'use strict';

// ── Conjunction alerts renderer + RPO badges ─────────────────────────────────
(function () {

  UI.renderConjunctions = function (conjunctions) {
    if (!conjunctions) return;
    const alerts = (conjunctions.alerts || []).slice(0, 40);
    const high   = alerts.filter(a => (a.riskLevel || 0) >= 3).length;

    if (DOM.conjCount) {
      DOM.conjCount.textContent = alerts.length;
      DOM.conjCount.className   = 'panel-badge' + (high > 0 ? ' danger' : '');
    }

    if (!DOM.conjList) return;

    if (alerts.length === 0) {
      // If no CDM data, show proximity alerts from RPO scan
      const rpo = STORE.rpo?.proximityAlerts || [];
      if (rpo.length > 0) {
        DOM.conjList.innerHTML = `
          <div class="empty-state" style="color:var(--blue);font-style:normal">
            ⊘ Pas de données CDM — ${rpo.length} alertes de proximité locales disponibles
          </div>` +
          rpo.slice(0, 15).map(a => renderProximityRow(a)).join('');
      } else {
        DOM.conjList.innerHTML = '<div class="empty-state">Aucune conjonction détectée</div>';
      }
      return;
    }

    DOM.conjList.innerHTML = alerts.map(a => renderCDMRow(a)).join('');
  };

  function renderCDMRow(a) {
    const lvl  = a.riskLevel || 0;
    const dist = a.rangekm != null ? `${a.rangekm.toFixed(1)} km` : '—';
    const tca  = a.tca ? formatTCA(a.tca) : '—';
    const obj1 = truncate(a.name1 || a.norad1, 18);
    const obj2 = truncate(a.name2 || a.norad2, 18);
    const rpoBadge = a.rpoFlag ? `<span class="rpo-badge ${a.rpoFlag}">${a.rpoFlag}</span>` : '';
    const prob = a.probability != null ? `p=${a.probability.toExponential(0)}` : '';
    return `<div class="conj-row" title="${esc(a.name1)} ↔ ${esc(a.name2)} · ${a.label || ''}${prob ? ' · ' + prob : ''}">
      <div class="conj-objects risk-${lvl}" style="display:flex;align-items:center;gap:4px">
        <span>⚡ ${esc(obj1)} ↔ ${esc(obj2)}</span>${rpoBadge}
      </div>
      <div class="conj-meta">
        <span class="conj-dist risk-${lvl}">${dist}${prob ? ' · ' + prob : ''}</span>
        <span class="conj-tca">${tca}</span>
      </div>
    </div>`;
  }

  function renderProximityRow(a) {
    const lvl  = a.riskLevel || 0;
    const dist = `${a.distKm} km`;
    const obj1 = truncate(a.name1 || a.norad1, 18);
    const obj2 = truncate(a.name2 || a.norad2, 18);
    const badge = `<span class="rpo-badge ${a.rpoFlag || 'PROXIMITY'}">${a.rpoFlag || 'PROX'}</span>`;
    return `<div class="conj-row" title="Scan local · ${esc(a.name1)} ↔ ${esc(a.name2)}">
      <div class="conj-objects risk-${lvl}" style="display:flex;align-items:center;gap:4px">
        <span>🔭 ${esc(obj1)} ↔ ${esc(obj2)}</span>${badge}
      </div>
      <div class="conj-meta">
        <span class="conj-dist risk-${lvl}">${dist}</span>
        <span class="conj-tca" style="color:var(--text-dim);font-size:9px">OVERHEAD</span>
      </div>
    </div>`;
  }

  // Also render RPO suspects section if present
  UI.renderRPO = function (rpoData) {
    if (!rpoData) return;
    STORE.rpo = rpoData;
    // Trigger ticker refresh if available
    if (typeof window.TICKER_REFRESH === 'function') window.TICKER_REFRESH();
    // Re-render conjunctions to show proximity alerts when no CDM
    const conj = STORE.status?.conjunctions;
    if (conj && (!conj.alerts || conj.alerts.length === 0)) {
      UI.renderConjunctions(conj);
    }
  };

  // ── Helpers ────────────────────────────────────────────────────────────────

  function formatTCA(tcaStr) {
    try {
      const d = new Date(tcaStr);
      if (isNaN(d)) return tcaStr.slice(0, 16);
      const diff = d.getTime() - Date.now();
      const days = diff / 86_400_000;
      return `TCA ${days > 0 ? '+' : ''}${days.toFixed(1)}j`;
    } catch (_) { return tcaStr?.slice(0, 16) || '—'; }
  }

  function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
  function esc(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  console.log('[06-conjunctions] Conjunction renderer ready');
})();

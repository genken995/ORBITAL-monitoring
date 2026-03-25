'use strict';

// ── Alert ticker: scrolling live feed ───────────────────────────────────────
(function () {
  const inner  = document.getElementById('ticker-inner');
  if (!inner) return;

  const SCROLL_PX_PER_FRAME = 0.5;
  let _offset   = 0;
  let _halfWidth = 0;
  let _paused   = false;
  let _rafId    = null;
  let _items    = [];

  // ── Scroll engine ──────────────────────────────────────────────────────────

  function tick() {
    if (!_paused && _halfWidth > 0) {
      _offset += SCROLL_PX_PER_FRAME;
      if (_offset >= _halfWidth) _offset = 0;
      inner.style.transform = `translateX(-${_offset}px)`;
    }
    _rafId = requestAnimationFrame(tick);
  }

  // Pause on hover so user can read
  inner.addEventListener('mouseenter', () => { _paused = true; });
  inner.addEventListener('mouseleave', () => { _paused = false; });

  // ── Build ticker content ───────────────────────────────────────────────────

  function buildItems() {
    const items = [];

    // 1. Conjunction alerts (real CDM / SOCRATES)
    const conjAlerts = STORE.status?.conjunctions?.alerts || [];
    for (const a of conjAlerts.slice(0, 20)) {
      if ((a.riskLevel || 0) < 2) continue;
      const rpo = a.rpoFlag ? `<span class="rpo-badge ${a.rpoFlag}">${a.rpoFlag}</span>` : '';
      const dist = a.rangekm != null ? `${a.rangekm.toFixed(1)} km` : '';
      const tca  = a.tca ? formatTCA(a.tca) : '';
      items.push({
        cls:  `risk-${a.riskLevel || 0}`,
        html: `<span class="ticker-sep">⚡</span>${esc(shorten(a.name1))} ↔ ${esc(shorten(a.name2))} ${dist ? '· ' + dist : ''} ${tca ? '· ' + tca : ''} ${rpo}`,
      });
    }

    // 2. RPO proximity alerts (local scan)
    const rpoData = STORE.rpo || {};
    const proximity = rpoData.proximityAlerts || [];
    for (const a of proximity.slice(0, 15)) {
      if ((a.riskLevel || 0) < 2) continue;
      const badge = a.rpoFlag === 'INSPECTOR'
        ? `<span class="rpo-badge INSPECTOR">INSPECTOR</span>`
        : `<span class="rpo-badge PROXIMITY">PROX</span>`;
      items.push({
        cls:  `rpo`,
        html: `<span class="ticker-sep">🔭</span>${esc(shorten(a.name1))} ↔ ${esc(shorten(a.name2))} · ${a.distKm} km ${badge}`,
      });
    }

    // 3. RPO suspects from CDM
    const suspects = rpoData.suspects || [];
    for (const s of suspects.slice(0, 5)) {
      items.push({
        cls:  `rpo`,
        html: `<span class="ticker-sep">⚠</span>${esc(shorten(s.name1))} NEAR ${esc(shorten(s.name2))} <span class="rpo-badge ${s.rpoFlag}">${s.rpoFlag}</span>`,
      });
    }

    // 4. Upcoming launches (T < 48h)
    const launches = STORE.status?.launches?.upcoming || [];
    for (const l of launches.slice(0, 6)) {
      if (!l.net) continue;
      const diff = new Date(l.net).getTime() - Date.now();
      if (diff < 0 || diff > 48 * 3_600_000) continue;
      const cd = formatCountdown(diff);
      items.push({
        cls:  'launch',
        html: `<span class="ticker-sep">🚀</span>${esc(shorten(l.name, 30))} · <b>${cd}</b>`,
      });
    }

    // 5. Fallback: overhead count
    if (items.length === 0) {
      const n = STORE.status?.overhead?.sats?.length || 0;
      if (n > 0) {
        items.push({ cls: 'risk-0', html: `<span class="ticker-sep">🛰</span>${n} satellites surveillés` });
      } else {
        items.push({ cls: 'ticker-idle', html: 'En attente de données…' });
      }
    }

    return items;
  }

  function render(items) {
    if (items.length === 0) return;
    const html = items.map(it =>
      `<span class="ticker-item ${it.cls}">${it.html}</span>`
    ).join('');
    // Duplicate for seamless infinite loop
    inner.innerHTML = html + html;
    inner.style.transform = 'translateX(0)';
    _offset = 0;
    // Measure after paint
    requestAnimationFrame(() => {
      _halfWidth = inner.scrollWidth / 2;
    });
  }

  // ── Refresh loop ───────────────────────────────────────────────────────────

  function refresh() {
    const items = buildItems();
    const hashNew = items.map(i => i.html).join('|');
    if (hashNew !== _lastHash) {
      _lastHash = hashNew;
      render(items);
    }
    _items = items;
  }

  let _lastHash = '';

  // SSE/polling-driven updates
  function onStatusUpdate() { refresh(); }
  window.addEventListener('orbital:status', onStatusUpdate);

  // Also expose to STORE for manual trigger
  window.TICKER_REFRESH = refresh;

  // Fallback polling every 15s
  setInterval(refresh, 15_000);
  setTimeout(refresh, 2_000); // first pass after status loads

  // Start scroll animation
  _rafId = requestAnimationFrame(tick);

  // ── Helpers ────────────────────────────────────────────────────────────────

  function formatTCA(tcaStr) {
    try {
      const diff = new Date(tcaStr).getTime() - Date.now();
      const d    = diff / 86_400_000;
      return `TCA${d >= 0 ? '+' : ''}${d.toFixed(1)}j`;
    } catch (_) { return ''; }
  }

  function formatCountdown(diffMs) {
    const h = Math.floor(diffMs / 3_600_000);
    const m = Math.floor((diffMs % 3_600_000) / 60_000);
    if (h < 1)  return `T-${String(m).padStart(2,'0')}min`;
    if (h < 24) return `T-${h}h${String(m).padStart(2,'0')}`;
    const d = Math.floor(diffMs / 86_400_000);
    return `T-${d}j`;
  }

  function shorten(s, n = 22) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function esc(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  console.log('[12-ticker] Alert ticker ready');
})();

'use strict';

// ── Confidence score widget ──────────────────────────────────────────────────
(function () {

  const BLOCK_NAMES = {
    overflight:   'SURVEILLANCE ORBITALE',
    launches:     'DONNÉES LANCEMENT',
    conjunctions: 'ALERTES CONJONCTION',
    providers:    'SANTÉ FOURNISSEURS',
  };

  let _lastData = null;

  // ── Fetch & update ─────────────────────────────────────────────────────────

  async function refresh() {
    try {
      const data = await fetch('/api/confidence').then(r => r.json());
      _lastData = data;
      updateBadge(data);
      UI.renderConfidenceSidebar(data);
    } catch (_) {}
  }

  function updateBadge(d) {
    const el = document.getElementById('sb-confidence');
    if (!el) return;
    el.textContent = `OPS ${d.grade}  ${d.score}`;
    el.className = `sb-confidence sb-badge grade-${d.grade}`;
    el.title = `Score OPS: ${d.score}/100 (Grade ${d.grade})`;
  }

  // ── Sidebar mini-panel ─────────────────────────────────────────────────────

  UI.renderConfidenceSidebar = function (d) {
    const gradeEl = document.getElementById('sidebar-grade');
    if (gradeEl) {
      gradeEl.textContent = `${d.grade} · ${d.score}`;
      gradeEl.className = `conf-sidebar-grade grade-${d.grade}`;
    }
    for (const [key, val] of Object.entries(d.blocks || {})) {
      const bar   = document.getElementById(`csb-bar-${key}`);
      const score = document.getElementById(`csb-score-${key}`);
      if (bar)   { bar.style.width = val + '%'; bar.style.background = scoreToColor(val); }
      if (score) score.textContent = val;
    }
  };

  // ── Modal ──────────────────────────────────────────────────────────────────

  UI.openConfidenceModal = function () {
    const modal = document.getElementById('confidence-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    if (_lastData) renderModal(_lastData);
    refresh().then(() => { if (_lastData) renderModal(_lastData); });
  };

  UI.closeConfidenceModal = function () {
    document.getElementById('confidence-modal')?.classList.add('hidden');
  };

  document.getElementById('confidence-modal')?.addEventListener('click', e => {
    if (e.target.id === 'confidence-modal') UI.closeConfidenceModal();
  });

  function renderModal(d) {
    const gradeEl = document.getElementById('cm-grade');
    const scoreEl = document.getElementById('cm-score');
    const blocksEl = document.getElementById('cm-blocks');
    if (!gradeEl || !scoreEl || !blocksEl) return;

    gradeEl.textContent = d.grade;
    gradeEl.style.color = gradeColor(d.grade);
    scoreEl.textContent = `${d.score}/100`;

    blocksEl.innerHTML = Object.entries(d.blocks || {}).map(([key, val]) => {
      const w   = d.weights?.[key] || 0;
      const col = scoreToColor(val);
      return `<div class="conf-block">
        <div class="conf-block-header">
          <span class="conf-block-name">${BLOCK_NAMES[key] || key.toUpperCase()}</span>
          <span class="conf-block-score">${val}/100</span>
        </div>
        <div class="conf-block-bar-wrap">
          <div class="conf-block-bar" style="width:${val}%;background:${col}"></div>
        </div>
        <span class="conf-block-weight">Poids : ${Math.round(w*100)}%</span>
      </div>`;
    }).join('');
  }

  function gradeColor(g) {
    return { A:'#22c55e', B:'#86efac', C:'#eab308', D:'#f97316', F:'#ef4444' }[g] || '#94a3b8';
  }

  function scoreToColor(v) {
    if (v >= 80) return '#22c55e';
    if (v >= 60) return '#86efac';
    if (v >= 40) return '#eab308';
    if (v >= 20) return '#f97316';
    return '#ef4444';
  }

  // ── Startup ────────────────────────────────────────────────────────────────

  refresh();
  setInterval(refresh, 30_000);

  console.log('[11-confidence] Confidence widget ready');
})();

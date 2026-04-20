/* ============================================================
   21-reports.js  —  Force Protection Wizard
   ORBITAL · Vanilla JS (IIFE)

   6-step wizard inside the existing #reports-overlay:
     1  Mission Setup      (primary sats + time range)
     2  Screening Config   (screen against + filters + params)
     3  Conjunction Detect (compute / load / use DB)
     4  Results Review     (sortable table + select/deselect)
     5  Report Chapters    (sidebar S1–S6 preview)
     6  Generate PDF       (options + compile + download)
   ============================================================ */
(function () {
  'use strict';

  /* ── colour tokens ── */
  const C = {
    bg:      '#0a0e1a',
    surface: '#0f1629',
    surface2:'#151d33',
    border:  'rgba(255,255,255,0.06)',
    border2: 'rgba(255,255,255,0.10)',
    text:    '#e2e8f0',
    text2:   '#94a3b8',
    dim:     '#475569',
    blue:    '#4f8ff8',
    green:   '#22d464',
    orange:  '#fb8a30',
    red:     '#f05353',
    yellow:  '#eab308',
    purple:  '#a78bfa',
  };

  /* ── step definitions ── */
  const STEPS = [
    { id: 'setup',    title: 'Mission Setup',         num: 1 },
    { id: 'config',   title: 'Screening Config',      num: 2 },
    { id: 'compute',  title: 'Conjunction Detection', num: 3 },
    { id: 'review',   title: 'Results Review',        num: 4 },
    { id: 'chapters', title: 'Report Chapters',       num: 5 },
    { id: 'generate', title: 'Generate PDF',          num: 6 },
  ];

  /* ── wizard state ── */
  const _now = new Date();
  const WSTATE = {
    step: 1,
    primarySats: [],        // [{satnum, name, country, type, alt, inc, operator, line1, line2}]
    timeRange: {
      start: _toDateLocal(_now),
      end:   _toDateLocal(new Date(_now.getTime() + 7 * 864e5)),
      days:  7,
    },
    screenConfig: {
      mode:               'all',
      watchlist:          '',
      pattern:            '',
      manualIds:          '',
      includePayloads:    true,
      includeDebris:      true,
      includeRocketBodies:true,
      manoeuvrableOnly:   false,
      minDistKm:          10,
      method:             'foster-akella',
    },
    results:        [],          // raw conjunction objects from screening
    saveFolder:     'collisions', // folder for JSON auto-save (relative to project root)
    selectedIds:    new Set(),   // Set of event key strings
    sortCol:        'riskLevel',
    sortDir:        -1,
    filterText:     '',
    activeChapter:  'S1',
    reportOptions: {
      executive: true, riskRef: true, threats: true,
      plots: true, rawData: false,
    },
    showHistory:    false,
    currentJobId:   null,
    pollTimer:      null,
    watchlists:     [],
    computing:      false,
    computeErr:     null,
    generating:     false,
    genErr:         null,
    _searchTimer:   null,
    _searchCache:   {},
  };

  /* ── DOM helpers ── */
  const $ = sel => document.querySelector(sel);
  const h = (tag, attrs, ...children) => {
    const el = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'className') el.className = v;
      else if (k === 'html')      el.innerHTML = v;
      else if (v != null) el.setAttribute(k, v);
    });
    children.flat(9).forEach(c => {
      if (c == null) return;
      if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean')
        el.appendChild(document.createTextNode(String(c)));
      else
        el.appendChild(c);
    });
    return el;
  };

  async function api(path, opts) {
    try {
      const r = await fetch(path, opts);
      return r.ok ? r.json() : null;
    } catch { return null; }
  }

  function _toDateLocal(d) {
    // Returns "YYYY-MM-DDTHH:MM" for datetime-local inputs (local time)
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T00:00`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('fr-FR') + ' ' +
           d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  const inp = extra => ({
    background: C.surface2, border: `1px solid ${C.border2}`,
    borderRadius: '4px', color: C.text,
    fontFamily: "'IBM Plex Mono', monospace", fontSize: '11px',
    padding: '4px 8px', outline: 'none', ...extra,
  });

  function label(txt, sub) {
    return h('div', { style: { fontWeight: '700', color: C.text, fontSize: '11px',
                                marginTop: '12px', marginBottom: sub ? '2px' : '6px' } }, txt);
  }
  function sublabel(txt) {
    return h('div', { style: { color: C.dim, fontSize: '10px', marginBottom: '6px',
                                letterSpacing: '.06em' } }, txt);
  }

  function btn(text, color, opts = {}) {
    return h('button', {
      style: {
        padding: '6px 16px', background: color || C.blue, border: 'none',
        borderRadius: '4px', color: '#fff', fontFamily: 'inherit', fontSize: '11px',
        fontWeight: '700', cursor: 'pointer', letterSpacing: '.05em',
        opacity: opts.disabled ? '.45' : '1',
        pointerEvents: opts.disabled ? 'none' : 'auto',
        ...opts.style,
      },
      ...opts,
    }, text);
  }

  function riskBadge(level) {
    const map = {
      5: { bg: '#FF9999', fg: '#5c0000', tx: 'Risk 5' },
      4: { bg: '#FFD6CC', fg: '#5c1a00', tx: 'Risk 4' },
      3: { bg: '#FFF3CC', fg: '#5c4a00', tx: 'Risk 3' },
      2: { bg: '#D5F0D5', fg: '#1a5c1a', tx: 'Risk 2' },
      1: { bg: '#DDEEFF', fg: '#1a3a5c', tx: 'Risk 1' },
    };
    const m = map[level] || map[1];
    return h('span', {
      style: { background: m.bg, color: m.fg, padding: '1px 6px', borderRadius: '3px',
               fontSize: '10px', fontWeight: '700', whiteSpace: 'nowrap' },
    }, m.tx);
  }

  function _eventKey(e) {
    return `${e.norad1}_${e.norad2}_${e.tcaMs || e.tca}`;
  }

  function _conjNature(e) {
    if (e.riskLevel >= 4 || (e.pc && e.pc >= 1e-5)) return { label: 'PotentialCollision', color: C.red };
    if (e.riskLevel === 3 || (e.missDistKm && e.missDistKm < 5)) return { label: 'CloseConjunction', color: C.orange };
    if (e.riskLevel === 2) return { label: 'PassingConjunction', color: C.yellow };
    return { label: 'PassingConjunction', color: C.dim };
  }

  /* ── overlay construction (once) ── */
  function buildOverlay() {
    if ($('#reports-overlay')) return;

    const overlay = h('div', {
      id: 'reports-overlay',
      style: {
        position: 'fixed', inset: '0', background: C.bg,
        zIndex: '5000', display: 'none', flexDirection: 'column',
        fontFamily: "'IBM Plex Mono', monospace", color: C.text, fontSize: '12px',
      },
    });

    /* header */
    overlay.appendChild(h('div', {
      id: 'fp-header',
      style: {
        display: 'flex', alignItems: 'center', gap: '12px',
        padding: '0 20px', height: '46px', flexShrink: '0',
        borderBottom: `1px solid ${C.border2}`,
        background: 'rgba(15,22,41,0.98)',
      },
    },
      h('span', { style: { color: C.blue, fontWeight: '700', letterSpacing: '.1em' } },
        '🛡 FORCE PROTECTION'),
      h('span', { id: 'fp-header-sub',
        style: { color: C.dim, fontSize: '10px' } }, ''),
      h('div', { style: { flex: '1' } }),
      h('button', {
        id: 'fp-history-btn',
        style: {
          background: 'none', border: `1px solid ${C.border2}`,
          color: C.text2, cursor: 'pointer', padding: '3px 12px',
          borderRadius: '4px', fontFamily: 'inherit', fontSize: '11px',
          marginRight: '8px',
        },
        onclick: () => _toggleHistory(),
      }, '📋 Historique'),
      h('button', {
        style: {
          background: 'none', border: `1px solid ${C.border2}`,
          color: C.text2, cursor: 'pointer', padding: '3px 12px',
          borderRadius: '4px', fontFamily: 'inherit', fontSize: '11px',
        },
        onclick: () => REPORTS.close(),
      }, '✕ Fermer'),
    ));

    /* main content area */
    overlay.appendChild(h('div', {
      id: 'fp-content',
      style: { flex: '1', overflow: 'hidden', display: 'flex', flexDirection: 'column' },
    }));

    document.body.appendChild(overlay);
  }

  /* ── main render ── */
  function renderWizard() {
    const content = $('#fp-content');
    if (!content) return;
    content.innerHTML = '';

    if (WSTATE.showHistory) {
      _renderHistory(content);
      const sub = $('#fp-header-sub');
      if (sub) sub.textContent = '— Historique des rapports';
      return;
    }

    const stepDef = STEPS[WSTATE.step - 1];
    const sub = $('#fp-header-sub');
    if (sub) sub.textContent = `— Étape ${WSTATE.step}/6 : ${stepDef.title}`;

    /* step bar */
    const bar = h('div', {
      className: 'fp-stepbar',
      style: {
        display: 'flex', flexShrink: '0',
        borderBottom: `1px solid ${C.border}`,
        background: C.surface,
      },
    });
    STEPS.forEach(s => {
      const done = s.num < WSTATE.step;
      const active = s.num === WSTATE.step;
      const item = h('div', {
        className: `fp-step${done?' done':''}${active?' active':''}`,
        style: {
          flex: '1', textAlign: 'center', padding: '8px 4px',
          fontSize: '10px', letterSpacing: '.05em',
          color:  active ? C.blue : done ? C.green : C.dim,
          borderBottom: `3px solid ${active ? C.blue : done ? C.green : C.border}`,
          cursor: done ? 'pointer' : 'default',
          fontWeight: active ? '700' : '400',
          transition: 'border-color .2s',
        },
        onclick: done ? () => { WSTATE.step = s.num; renderWizard(); } : null,
      },
        h('div', {}, s.num === 1 ? '①' : s.num === 2 ? '②' : s.num === 3 ? '③' :
                       s.num === 4 ? '④' : s.num === 5 ? '⑤' : '⑥'),
        s.title,
      );
      bar.appendChild(item);
    });
    content.appendChild(bar);

    /* step content */
    const area = h('div', {
      id: 'fp-step-area',
      style: { flex: '1', overflow: 'hidden', display: 'flex', flexDirection: 'column' },
    });
    content.appendChild(area);

    switch (stepDef.id) {
      case 'setup':    _renderSetup(area);    break;
      case 'config':   _renderConfig(area);   break;
      case 'compute':  _renderCompute(area);  break;
      case 'review':   _renderReview(area);   break;
      case 'chapters': _renderChapters(area); break;
      case 'generate': _renderGenerate(area); break;
    }
  }

  function _navBar(canNext, onNext, skipNext) {
    return h('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '10px',
        padding: '12px 20px', flexShrink: '0',
        borderTop: `1px solid ${C.border}`, background: C.surface,
      },
    },
      WSTATE.step > 1
        ? btn('← Retour', C.surface2, { style: { border: `1px solid ${C.border2}`, color: C.text2 },
            onclick: () => { WSTATE.step--; renderWizard(); } })
        : h('span'),
      h('div', { style: { flex: '1' } }),
      btn('Annuler', C.surface2, { style: { border: `1px solid ${C.border2}`, color: C.text2 },
        onclick: () => REPORTS.close() }),
      !skipNext ? btn(WSTATE.step < 6 ? 'Suivant →' : 'Terminer', C.blue, {
        ...(canNext ? {} : { disabled: true }),
        onclick: canNext ? onNext : null,
      }) : null,
    );
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 1 — Mission Setup
  ════════════════════════════════════════════════════════════════ */
  function _renderSetup(area) {
    const wrap = h('div', { style: { flex: '1', overflowY: 'auto', padding: '20px' } });
    area.appendChild(wrap);

    /* satellite search */
    wrap.appendChild(label('SATELLITE À PROTÉGER'));
    wrap.appendChild(sublabel('Recherchez par nom ou NORAD ID'));

    const searchWrap = h('div', { style: { position: 'relative', marginBottom: '10px' } });
    const searchInp  = h('input', {
      id: 'fp-sat-search', type: 'text',
      placeholder: '🔍 Rechercher un satellite…',
      style: { ...inp({ width: '100%', maxWidth: '480px', boxSizing: 'border-box', padding: '7px 10px' }) },
    });
    const dropdown = h('div', {
      id: 'fp-sat-dropdown',
      style: {
        position: 'absolute', top: '100%', left: '0', right: '0', maxWidth: '480px',
        background: C.surface, border: `1px solid ${C.border2}`, borderRadius: '0 0 6px 6px',
        zIndex: '100', display: 'none', maxHeight: '220px', overflowY: 'auto',
      },
    });
    searchWrap.appendChild(searchInp);
    searchWrap.appendChild(dropdown);
    wrap.appendChild(searchWrap);

    searchInp.addEventListener('input', () => {
      clearTimeout(WSTATE._searchTimer);
      WSTATE._searchTimer = setTimeout(() => _doSearch(searchInp.value, dropdown), 200);
    });
    searchInp.addEventListener('blur', () => {
      setTimeout(() => { dropdown.style.display = 'none'; }, 150);
    });

    /* selected satellites */
    const satList = h('div', { id: 'fp-satlist',
      style: { display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' } });
    wrap.appendChild(satList);

    function renderSatList() {
      satList.innerHTML = '';
      if (!WSTATE.primarySats.length) {
        satList.appendChild(h('div', { style: { color: C.dim, fontSize: '11px', fontStyle: 'italic' } },
          'Aucun satellite sélectionné.'));
        return;
      }
      WSTATE.primarySats.forEach((sat, idx) => {
        const card = h('div', {
          style: {
            background: C.surface, border: `1px solid ${C.border2}`,
            borderLeft: `3px solid ${C.blue}`, borderRadius: '6px',
            padding: '10px 14px', display: 'flex', gap: '12px', alignItems: 'flex-start',
          },
        },
          h('div', { style: { flex: '1' } },
            h('div', { style: { fontWeight: '700', color: C.text } }, sat.name),
            h('div', { style: { color: C.text2, fontSize: '10px', marginTop: '3px' } },
              `NORAD: ${sat.satnum}` +
              (sat.country  ? `  ·  ${sat.country}`  : '') +
              (sat.type     ? `  ·  ${sat.type}`     : '') +
              (sat.alt      ? `  ·  Alt: ~${sat.alt} km` : '') +
              (sat.operator ? `  ·  Op: ${sat.operator}` : ''),
            ),
          ),
          btn('✕ Retirer', C.surface2, {
            style: { border: `1px solid ${C.border2}`, color: C.red, padding: '3px 8px',
                     fontSize: '10px', flexShrink: '0' },
            onclick: () => {
              WSTATE.primarySats.splice(idx, 1);
              renderSatList();
            },
          }),
        );
        satList.appendChild(card);
      });
    }
    renderSatList();

    /* time range */
    wrap.appendChild(label('FENÊTRE TEMPORELLE'));
    const trRow = h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px',
                                       flexWrap: 'wrap' } });
    const startInp = h('input', { type: 'datetime-local', value: WSTATE.timeRange.start,
      style: { ...inp({ padding: '5px 8px' }) } });
    const endInp   = h('input', { type: 'datetime-local', value: WSTATE.timeRange.end,
      style: { ...inp({ padding: '5px 8px' }) } });
    startInp.addEventListener('change', () => { WSTATE.timeRange.start = startInp.value; });
    endInp.addEventListener('change',   () => { WSTATE.timeRange.end   = endInp.value; });

    function setDays(d) {
      const s = new Date(startInp.value);
      const e = new Date(s.getTime() + d * 864e5);
      endInp.value = _toDateLocal(e);
      WSTATE.timeRange.end = endInp.value;
      WSTATE.timeRange.days = d;
    }

    trRow.appendChild(startInp);
    trRow.appendChild(h('span', { style: { color: C.dim } }, '→'));
    trRow.appendChild(endInp);
    trRow.appendChild(btn('7j', C.surface2, { style: { border: `1px solid ${C.border2}`,
        color: C.text2, padding: '4px 10px' }, onclick: () => setDays(7)  }));
    trRow.appendChild(btn('14j', C.surface2, { style: { border: `1px solid ${C.border2}`,
        color: C.text2, padding: '4px 10px' }, onclick: () => setDays(14) }));
    wrap.appendChild(trRow);

    area.appendChild(_navBar(
      WSTATE.primarySats.length > 0,
      () => { WSTATE.timeRange.start = startInp.value; WSTATE.timeRange.end = endInp.value;
              WSTATE.step = 2; renderWizard(); },
    ));
  }

  async function _doSearch(q, dropdown) {
    if (!q || q.trim().length < 2) { dropdown.style.display = 'none'; return; }
    const key = q.trim().toLowerCase();
    let results = WSTATE._searchCache[key];
    if (!results) {
      results = await api(`/api/tles/search?q=${encodeURIComponent(key)}&limit=12`);
      if (results) WSTATE._searchCache[key] = results;
    }
    if (!results || !results.length) { dropdown.style.display = 'none'; return; }

    dropdown.innerHTML = '';
    results.forEach(sat => {
      const alreadyAdded = WSTATE.primarySats.some(s => s.satnum === sat.satnum);
      const row = h('div', {
        style: {
          padding: '7px 12px', cursor: alreadyAdded ? 'default' : 'pointer',
          borderBottom: `1px solid ${C.border}`,
          opacity: alreadyAdded ? '0.45' : '1',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        },
        onclick: alreadyAdded ? null : async () => {
          dropdown.style.display = 'none';
          const searchEl = $('#fp-sat-search');
          if (searchEl) searchEl.value = '';
          await _addSatellite(sat);
        },
      },
        h('span', { style: { color: C.text, fontWeight: '600' } }, sat.name),
        h('span', { style: { color: C.dim, fontSize: '10px' } },
          `${sat.satnum}${alreadyAdded ? ' ✓' : ''}`),
      );
      row.addEventListener('mouseenter', () => { if (!alreadyAdded) row.style.background = C.surface2; });
      row.addEventListener('mouseleave', () => { row.style.background = ''; });
      dropdown.appendChild(row);
    });
    dropdown.style.display = 'block';
  }

  async function _addSatellite(sat) {
    // Enrich with UCS metadata
    const ucs   = await api(`/api/ucs/${sat.satnum}`).catch(() => null);
    const entry = {
      satnum:   sat.satnum,
      name:     sat.name,
      country:  ucs?.['Country of Operator/Owner'] || ucs?.country  || '',
      type:     ucs?.['Class of Orbit'] || ucs?.sensorType || sat.sensorType || '',
      alt:      null,
      inc:      null,
      operator: ucs?.['Operator/Owner'] || ucs?.operator || '',
    };
    // Compute rough altitude from TLE if available
    if (sat.line2) {
      try {
        const mm = parseFloat(sat.line2.slice(52, 63));
        const MU = 398600.4418;
        const sma = Math.cbrt(MU / ((mm * 2 * Math.PI / 86400) ** 2));
        entry.alt = Math.round(sma - 6378.137);
        entry.inc = parseFloat(sat.line2.slice(8, 16)).toFixed(1);
      } catch (_) {}
    }
    WSTATE.primarySats.push(entry);
    const satList = $('#fp-satlist');
    if (satList) {
      // Re-render sat list
      WSTATE.step = 1;
      renderWizard();
    }
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 2 — Screening Configuration
  ════════════════════════════════════════════════════════════════ */
  function _renderConfig(area) {
    const wrap = h('div', { style: { flex: '1', overflowY: 'auto', padding: '20px',
                                      display: 'flex', gap: '24px' } });
    area.appendChild(wrap);

    const left  = h('div', { style: { flex: '1', maxWidth: '420px' } });
    const right = h('div', { style: { width: '240px', flexShrink: '0' } });
    wrap.appendChild(left);
    wrap.appendChild(right);

    /* Screen against */
    left.appendChild(label('SCREEN AGAINST'));
    const cfg = WSTATE.screenConfig;

    const radioWrap = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px',
                                           marginBottom: '10px' } });
    const modeSubWrap = h('div', { id: 'fp-screen-sub',
      style: { marginLeft: '20px', marginTop: '6px' } });

    function setMode(mode) {
      cfg.mode = mode;
      modeSubWrap.innerHTML = '';
      if (mode === 'watchlist') {
        const sel = h('select', { style: { ...inp({ width: '240px' }) } });
        sel.appendChild(h('option', { value: '' }, '— watchlist —'));
        WSTATE.watchlists.forEach(wl => {
          const o = h('option', { value: wl.name }, wl.name);
          if (wl.name === cfg.watchlist) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', () => { cfg.watchlist = sel.value; updateSummary(); });
        modeSubWrap.appendChild(sel);
      } else if (mode === 'pattern') {
        const ip = h('input', { type: 'text', placeholder: 'ex: STARLINK, YAOGAN…',
          value: cfg.pattern, style: { ...inp({ width: '240px' }) } });
        ip.addEventListener('input', () => { cfg.pattern = ip.value; updateSummary(); });
        modeSubWrap.appendChild(ip);
      } else if (mode === 'manual') {
        const ip = h('input', { type: 'text', placeholder: 'NORAD IDs, virgule',
          value: cfg.manualIds, style: { ...inp({ width: '240px' }) } });
        ip.addEventListener('input', () => { cfg.manualIds = ip.value; updateSummary(); });
        modeSubWrap.appendChild(ip);
      }
      updateSummary();
    }

    [
      { val: 'all',       lab: 'Catalogue complet' },
      { val: 'watchlist', lab: 'Watchlist' },
      { val: 'pattern',   lab: 'Pattern (nom)' },
      { val: 'manual',    lab: 'IDs manuels' },
    ].forEach(({ val, lab }) => {
      const id  = `fp_sm_${val}`;
      const inp2 = h('input', { type: 'radio', name: 'fp_screen_mode', id, value: val });
      if (val === cfg.mode) inp2.checked = true;
      inp2.addEventListener('change', () => { if (inp2.checked) setMode(val); });
      radioWrap.appendChild(h('label', {
        for: id,
        style: { display: 'flex', alignItems: 'center', gap: '8px',
                 cursor: 'pointer', color: C.text2, fontSize: '11px' },
      }, inp2, lab));
    });

    left.appendChild(radioWrap);
    left.appendChild(modeSubWrap);

    /* Filters */
    left.appendChild(label('FILTRES OBJETS'));
    const filters = [
      { key: 'includePayloads',     lab: 'Charges utiles' },
      { key: 'includeDebris',       lab: 'Débris' },
      { key: 'includeRocketBodies', lab: 'Corps de fusée' },
      { key: 'manoeuvrableOnly',    lab: 'Manœuvrables seulement' },
    ];
    filters.forEach(f => {
      const id  = `fp_f_${f.key}`;
      const cb  = h('input', { type: 'checkbox', id });
      cb.checked = cfg[f.key];
      cb.addEventListener('change', () => { cfg[f.key] = cb.checked; });
      left.appendChild(h('label', {
        for: id,
        style: { display: 'flex', alignItems: 'center', gap: '8px',
                 cursor: 'pointer', color: C.text2, fontSize: '11px',
                 marginBottom: '4px' },
      }, cb, f.lab));
    });

    /* Conjunction params */
    left.appendChild(label('PARAMÈTRES'));
    const paramRow = (lbl, inputEl) => h('div', {
      style: { display: 'flex', alignItems: 'center', gap: '10px',
               marginBottom: '6px' },
    }, h('span', { style: { color: C.text2, fontSize: '11px', width: '140px' } }, lbl), inputEl);

    const distInp = h('input', { type: 'number', value: cfg.minDistKm, min: '1', max: '100',
      style: { ...inp({ width: '70px' }) } });
    distInp.addEventListener('change', () => { cfg.minDistKm = parseFloat(distInp.value) || 10; });
    left.appendChild(paramRow('Distance min (km) :', distInp));

    const meth1 = h('input', { type: 'radio', name: 'fp_method', id: 'fp_m1', value: 'foster-akella' });
    const meth2 = h('input', { type: 'radio', name: 'fp_method', id: 'fp_m2', value: 'miss-distance' });
    meth1.checked = cfg.method === 'foster-akella';
    meth2.checked = cfg.method !== 'foster-akella';
    meth1.addEventListener('change', () => { if (meth1.checked) cfg.method = 'foster-akella'; });
    meth2.addEventListener('change', () => { if (meth2.checked) cfg.method = 'miss-distance'; });
    left.appendChild(paramRow('Méthode :', h('div', { style: { display: 'flex', gap: '12px' } },
      h('label', { for: 'fp_m1', style: { display: 'flex', gap: '6px', cursor: 'pointer',
                    color: C.text2, fontSize: '11px' } }, meth1, 'Foster-Akella'),
      h('label', { for: 'fp_m2', style: { display: 'flex', gap: '6px', cursor: 'pointer',
                    color: C.text2, fontSize: '11px' } }, meth2, 'Miss distance'),
    )));

    /* right: summary */
    right.appendChild(label('RÉSUMÉ'));
    const summaryEl = h('div', {
      id: 'fp-config-summary',
      style: {
        background: C.surface, border: `1px solid ${C.border2}`, borderRadius: '6px',
        padding: '12px', fontSize: '11px', color: C.text2, lineHeight: '1.8',
      },
    });
    right.appendChild(summaryEl);

    function updateSummary() {
      const satStr = WSTATE.primarySats.map(s => s.name).join(', ') || '—';
      let vs = '—';
      if (cfg.mode === 'all')       vs = 'Catalogue complet';
      else if (cfg.mode === 'watchlist') vs = cfg.watchlist ? `Watchlist "${cfg.watchlist}"` : '(non défini)';
      else if (cfg.mode === 'pattern')   vs = cfg.pattern  ? `Pattern "${cfg.pattern}"`  : '(non défini)';
      else if (cfg.mode === 'manual')    vs = cfg.manualIds ? `${cfg.manualIds.split(',').length} satellite(s)` : '(non défini)';
      const d = Math.round(
        (new Date(WSTATE.timeRange.end) - new Date(WSTATE.timeRange.start)) / 864e5
      ) || 7;
      summaryEl.innerHTML = '';
      [
        ['Protéger :', satStr],
        ['Contre :', vs],
        ['Fenêtre :', `${d} jours`],
        ['Méthode :', cfg.method === 'foster-akella' ? 'Foster-Akella Pc' : 'Miss distance'],
      ].forEach(([k, v]) => {
        summaryEl.appendChild(h('div', {},
          h('span', { style: { color: C.dim } }, k + ' '),
          h('span', { style: { color: C.text, fontWeight: '600' } }, v),
        ));
      });
    }
    setMode(cfg.mode);   // appelé ici, après que summaryEl est initialisé

    area.appendChild(_navBar(
      true,
      () => { WSTATE.step = 3; renderWizard(); },
    ));
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 3 — Conjunction Detection
  ════════════════════════════════════════════════════════════════ */
  function _renderCompute(area) {
    const wrap = h('div', { style: { flex: '1', overflowY: 'auto', padding: '20px' } });
    area.appendChild(wrap);

    /* ── Dossier de sauvegarde ── */
    wrap.appendChild(label('DOSSIER DE SAUVEGARDE'));
    const folderRow = h('div', {
      style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '18px' },
    });
    const folderInp = h('input', {
      type: 'text', value: WSTATE.saveFolder,
      placeholder: 'collisions',
      style: { ...inp({ width: '280px' }) },
    });
    folderInp.addEventListener('input', () => { WSTATE.saveFolder = folderInp.value.trim() || 'collisions'; });
    folderRow.appendChild(h('span', { style: { fontSize: '14px' } }, '📁'));
    folderRow.appendChild(folderInp);
    folderRow.appendChild(h('span', { style: { color: C.dim, fontSize: '10px' } },
      '— relatif à la racine du projet ORBITAL'));
    wrap.appendChild(folderRow);

    /* ── Status area (updated in-place, no full re-render during compute) ── */
    const statusEl = h('div', { style: { marginBottom: '12px' } });

    function setStatus(node) {
      statusEl.innerHTML = '';
      if (typeof node === 'string') {
        statusEl.appendChild(h('div', { style: { color: C.text2, fontSize: '11px' } }, node));
      } else if (node) {
        statusEl.appendChild(node);
      }
    }

    /* ── Option cards ── */
    const cards = h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap' } });

    function makeCard(icon, title, desc, actionEl) {
      return h('div', {
        style: {
          width: '200px', background: C.surface, border: `1px solid ${C.border2}`,
          borderRadius: '8px', padding: '16px',
          display: 'flex', flexDirection: 'column', gap: '8px',
        },
      },
        h('div', { style: { fontSize: '22px' } }, icon),
        h('div', { style: { fontWeight: '700', color: C.text } }, title),
        h('div', { style: { color: C.text2, fontSize: '10px', lineHeight: '1.5', flex: '1' } }, desc),
        actionEl,
      );
    }

    /* Card 1 — Calculer */
    let _sseSource    = null;
    let _sseCount     = 0;
    let _computing    = false;
    let _timerHandle  = null;

    const computeBtn = btn('▶ Calculer', C.blue, { onclick: doCompute });

    async function doCompute() {
      if (_computing) return;
      _computing = true;
      computeBtn.disabled    = true;
      computeBtn.style.opacity = '.45';

      _sseCount = 0;
      const t0  = Date.now();

      /* Live progress box */
      const progLine = h('div', { style: { color: C.text2, fontSize: '11px', marginTop: '4px' } },
        'Conjonctions trouvées : 0  ·  0s');
      const barFill  = h('div', { style: {
        height: '4px', borderRadius: '3px', background: C.blue, width: '4%',
        transition: 'width .6s ease',
      } });
      const progBox  = h('div', {
        style: {
          background: C.surface, border: `1px solid ${C.border2}`,
          borderRadius: '6px', padding: '12px 16px',
        },
      },
        h('div', { style: { color: C.yellow, fontWeight: '700', marginBottom: '6px' } },
          '⏳ Calcul Foster-Akella en cours…'),
        progLine,
        h('div', { style: { background: C.surface2, borderRadius: '3px', height: '4px',
                             marginTop: '8px' } }, barFill),
      );
      setStatus(progBox);

      /* SSE — count incoming screening_alert events */
      try {
        _sseSource = new EventSource('/api/events');
        _sseSource.addEventListener('screening_alert', () => {
          _sseCount++;
          _tick();
        });
        _sseSource.onerror = () => {};
      } catch (_) {}

      function _tick() {
        const elapsed = Math.round((Date.now() - t0) / 1000);
        progLine.textContent = `Conjonctions trouvées : ${_sseCount}  ·  ${elapsed}s écoulées`;
        const pct = Math.min(88, 4 + elapsed * 1.8);
        barFill.style.width = pct + '%';
      }
      _timerHandle = setInterval(_tick, 600);

      /* Fire request */
      const cfg  = WSTATE.screenConfig;
      const days = Math.max(1, Math.round(
        (new Date(WSTATE.timeRange.end) - new Date(WSTATE.timeRange.start)) / 864e5
      )) || 7;

      let data = null;
      try {
        const resp = await fetch('/api/screening/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            primarySatnums: WSTATE.primarySats.map(s => s.satnum),
            watchlist:      cfg.mode === 'watchlist' ? (cfg.watchlist || null) : null,
            hours:          Math.min(days * 24, 168),
            screenCatalog:  cfg.mode !== 'watchlist',
          }),
        });
        data = resp.ok ? await resp.json() : null;
      } catch (_) {}

      /* Cleanup */
      clearInterval(_timerHandle); _timerHandle = null;
      if (_sseSource) { _sseSource.close(); _sseSource = null; }
      _computing = false;
      computeBtn.disabled     = false;
      computeBtn.style.opacity = '1';
      barFill.style.width = '100%';

      const elapsed = Math.round((Date.now() - t0) / 1000);

      if (!data) {
        setStatus(h('div', { style: { color: C.red, fontSize: '11px' } },
          '✗ Erreur réseau — vérifiez la connexion et réessayez.'));
        return;
      }
      if (data.error) {
        setStatus(h('div', { style: { color: C.red, fontSize: '11px' } },
          `✗ ${data.error}`));
        return;
      }

      const results = data.results || [];

      if (results.length === 0) {
        setStatus(h('div', {
          style: {
            background: C.surface, border: `1px solid ${C.yellow}44`,
            borderLeft: `3px solid ${C.yellow}`, borderRadius: '6px',
            padding: '12px 16px', fontSize: '11px',
          },
        },
          h('div', { style: { color: C.yellow, fontWeight: '700', marginBottom: '4px' } },
            '⚠ Aucun événement détecté'),
          h('div', { style: { color: C.text2 } },
            `${elapsed}s — ${data.pairsScreened || 0} paires analysées.`),
          h('div', { style: { color: C.dim, fontSize: '10px', marginTop: '6px' } },
            'Conseils : élargissez la fenêtre, réduisez les filtres, ou utilisez "Catalogue complet" en étape 2.'),
        ));
        WSTATE.results = [];
        return;
      }

      WSTATE.results = results;

      /* Auto-save JSON */
      const ts       = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `conjunctions_${ts}.json`;
      let savedPath  = null;
      try {
        const saveResp = await api('/api/reports/save-json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            folder:   WSTATE.saveFolder,
            filename,
            data:     { generatedAt: new Date().toISOString(), elapsed, results },
          }),
        });
        if (saveResp?.ok) savedPath = saveResp.saved;
      } catch (_) {}

      /* Result summary */
      setStatus(h('div', {
        style: {
          background: C.surface, border: `1px solid ${C.green}44`,
          borderLeft: `3px solid ${C.green}`, borderRadius: '6px',
          padding: '12px 16px', fontSize: '11px',
        },
      },
        h('div', { style: { color: C.green, fontWeight: '700', marginBottom: '6px' } },
          `✓ ${results.length} événement(s) trouvé(s) — ${elapsed}s`),
        h('div', { style: { color: C.text2, marginBottom: '4px' } },
          `Risk 5+: ${results.filter(e=>e.riskLevel>=5).length}  ·  ` +
          `Risk 4: ${results.filter(e=>e.riskLevel===4).length}  ·  ` +
          `Risk 3: ${results.filter(e=>e.riskLevel===3).length}  ·  ` +
          `Risk ≤2: ${results.filter(e=>e.riskLevel<=2).length}`),
        savedPath
          ? h('div', { style: { color: C.dim, fontSize: '10px', marginTop: '4px' } },
              `💾 Sauvegardé → ${savedPath}`)
          : null,
      ));

      renderWizard();  // re-render to unlock "Suivant"
    }

    cards.appendChild(makeCard('▶', 'Calculer',
      'Lance le screening Foster-Akella contre le catalogue sélectionné.',
      computeBtn));

    /* Card 2 — Charger fichier */
    const fileInp = h('input', { type: 'file', accept: '.json', style: { display: 'none' } });
    fileInp.addEventListener('change', () => {
      const file = fileInp.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        try {
          const parsed = JSON.parse(ev.target.result);
          const arr    = Array.isArray(parsed) ? parsed : (parsed.results || []);
          if (!arr.length) { setStatus('✗ Fichier vide ou format invalide.'); return; }
          WSTATE.results = arr;
          setStatus(`✓ ${arr.length} événements chargés depuis "${file.name}"`);
          renderWizard();
        } catch { setStatus('✗ JSON invalide.'); }
      };
      reader.readAsText(file);
    });
    document.body.appendChild(fileInp);
    cards.appendChild(makeCard('📂', 'Charger',
      'Importe un fichier .json de résultats (sauvegarde précédente).',
      btn('Parcourir…', C.surface2, {
        style: { border: `1px solid ${C.border2}`, color: C.text2 },
        onclick: () => fileInp.click(),
      })));

    /* Card 3 — Base de données */
    cards.appendChild(makeCard('🗄', 'Base de données',
      'Charge les derniers résultats du screening automatique.',
      btn('Charger', '#2a5298', {
        onclick: async () => {
          setStatus('⏳ Chargement depuis la base…');
          const data = await api('/api/screening/results?limit=500');
          if (!data || !data.length) {
            setStatus(h('div', { style: { color: C.yellow, fontSize: '11px' } },
              '⚠ Aucun résultat en base. Lancez d\'abord un calcul.'));
            return;
          }
          WSTATE.results = data;
          setStatus(`✓ ${data.length} événements chargés depuis la base.`);
          renderWizard();
        },
      })));

    wrap.appendChild(statusEl);
    wrap.appendChild(cards);

    /* Existing results summary (if returning to this step) */
    if (WSTATE.results.length) {
      wrap.appendChild(h('div', {
        style: {
          background: C.surface, border: `1px solid ${C.green}44`,
          borderLeft: `3px solid ${C.green}`, borderRadius: '6px',
          padding: '10px 14px', marginTop: '14px', fontSize: '11px',
        },
      },
        h('div', { style: { color: C.green, fontWeight: '700', marginBottom: '4px' } },
          `✓ ${WSTATE.results.length} événements en mémoire`),
        h('div', { style: { color: C.text2 } },
          `Risk 5+: ${WSTATE.results.filter(e=>e.riskLevel>=5).length}  ·  ` +
          `Risk 4: ${WSTATE.results.filter(e=>e.riskLevel===4).length}  ·  ` +
          `Risk 3: ${WSTATE.results.filter(e=>e.riskLevel===3).length}`),
      ));
    }

    area.appendChild(_navBar(
      WSTATE.results.length > 0,
      () => {
        WSTATE.selectedIds.clear();
        WSTATE.results.filter(e => e.riskLevel >= 3).forEach(e => {
          WSTATE.selectedIds.add(_eventKey(e));
        });
        WSTATE.step = 4;
        renderWizard();
      },
    ));
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 4 — Results Review
  ════════════════════════════════════════════════════════════════ */
  function _renderReview(area) {
    const sortedResults = () => {
      let r = WSTATE.results.filter(e => {
        if (!WSTATE.filterText) return true;
        const q = WSTATE.filterText.toLowerCase();
        return (e.name2||'').toLowerCase().includes(q) ||
               String(e.norad2||'').includes(q);
      });
      r = [...r].sort((a, b) => {
        const col = WSTATE.sortCol;
        let av = a[col], bv = b[col];
        if (col === 'tca') { av = a.tcaMs || 0; bv = b.tcaMs || 0; }
        if (typeof av === 'string') av = av.toLowerCase();
        if (typeof bv === 'string') bv = bv.toLowerCase();
        return WSTATE.sortDir * (av < bv ? -1 : av > bv ? 1 : 0);
      });
      return r;
    };

    /* toolbar */
    const toolbar = h('div', {
      style: { display: 'flex', alignItems: 'center', gap: '8px',
               padding: '10px 20px', flexShrink: '0', flexWrap: 'wrap',
               borderBottom: `1px solid ${C.border}`, background: C.surface },
    });

    const selCount = h('span', { style: { color: C.text2, fontSize: '11px', marginRight: '4px' } },
      `${WSTATE.results.length} événements — ${WSTATE.selectedIds.size} sélectionnés`);
    toolbar.appendChild(selCount);

    toolbar.appendChild(btn('Tout sélect.', C.surface2, {
      style: { border: `1px solid ${C.border2}`, color: C.text2, padding: '4px 10px' },
      onclick: () => {
        WSTATE.results.forEach(e => WSTATE.selectedIds.add(_eventKey(e)));
        renderWizard();
      },
    }));
    toolbar.appendChild(btn('Tout désélect.', C.surface2, {
      style: { border: `1px solid ${C.border2}`, color: C.text2, padding: '4px 10px' },
      onclick: () => { WSTATE.selectedIds.clear(); renderWizard(); },
    }));
    toolbar.appendChild(btn('Sélect. Risk ≥ 3', C.surface2, {
      style: { border: `1px solid ${C.border2}`, color: C.orange, padding: '4px 10px' },
      onclick: () => {
        WSTATE.selectedIds.clear();
        WSTATE.results.filter(e => e.riskLevel >= 3).forEach(e => {
          WSTATE.selectedIds.add(_eventKey(e));
        });
        renderWizard();
      },
    }));
    toolbar.appendChild(btn('⬇ CSV', C.surface2, {
      style: { border: `1px solid ${C.border2}`, color: C.blue, padding: '4px 10px' },
      onclick: () => _exportCSV(),
    }));

    const filterInp = h('input', {
      type: 'text', placeholder: '🔍 Filtrer par nom ou NORAD…',
      value: WSTATE.filterText,
      style: { ...inp({ padding: '4px 10px', marginLeft: 'auto', width: '220px' }) },
    });
    filterInp.addEventListener('input', () => {
      WSTATE.filterText = filterInp.value;
      renderWizard();
    });
    toolbar.appendChild(filterInp);
    area.appendChild(toolbar);

    /* table */
    const tableWrap = h('div', { style: { flex: '1', overflow: 'auto', padding: '0' } });

    const table = h('table', {
      style: { width: '100%', borderCollapse: 'collapse', fontSize: '11px' },
    });

    const colDefs = [
      { key: '',          lab: '☑',         w: '32px',  sortable: false },
      { key: 'riskLevel', lab: 'Risk',       w: '80px',  sortable: true  },
      { key: 'name2',     lab: 'Objet',      w: '200px', sortable: true  },
      { key: 'tca',       lab: 'TCA',        w: '130px', sortable: true  },
      { key: 'missDistKm',lab: 'Miss (km)',  w: '90px',  sortable: true,  align: 'right' },
      { key: 'relVelKms', lab: 'Vel (km/s)', w: '80px',  sortable: false, align: 'right' },
      { key: 'pc',        lab: 'Pc',         w: '90px',  sortable: true,  align: 'right' },
    ];

    const thead = h('thead');
    const hrow  = h('tr', { style: { background: C.surface2, position: 'sticky', top: '0' } });
    colDefs.forEach(col => {
      const th = h('th', {
        style: {
          padding: '7px 8px', textAlign: col.align || 'left', color: C.dim,
          borderBottom: `1px solid ${C.border}`, whiteSpace: 'nowrap',
          cursor: col.sortable ? 'pointer' : 'default', width: col.w, minWidth: col.w,
          userSelect: 'none',
        },
        onclick: col.sortable ? () => {
          if (WSTATE.sortCol === col.key) WSTATE.sortDir *= -1;
          else { WSTATE.sortCol = col.key; WSTATE.sortDir = col.key === 'missDistKm' ? 1 : -1; }
          renderWizard();
        } : null,
      }, col.lab + (col.sortable && WSTATE.sortCol === col.key ?
        (WSTATE.sortDir < 0 ? ' ▼' : ' ▲') : ''));
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = h('tbody');
    const rows = sortedResults();
    if (!rows.length) {
      tbody.appendChild(h('tr', {}, h('td', {
        colspan: '7',
        style: { padding: '20px', color: C.dim, textAlign: 'center' },
      }, WSTATE.filterText ? 'Aucun résultat correspondant.' : 'Aucun événement chargé.')));
    }

    rows.forEach(e => {
      const key    = _eventKey(e);
      const sel    = WSTATE.selectedIds.has(key);
      const nature = _conjNature(e);

      const tr = h('tr', {
        style: {
          background: sel ? 'rgba(79,143,248,0.08)' : '',
          borderBottom: `1px solid ${C.border}`,
          cursor: 'pointer',
        },
        onclick: () => {
          if (sel) WSTATE.selectedIds.delete(key);
          else     WSTATE.selectedIds.add(key);
          renderWizard();
        },
      });

      // checkbox
      tr.appendChild(h('td', { style: { padding: '6px 8px' } },
        h('input', { type: 'checkbox', checked: sel ? 'checked' : null,
          style: { cursor: 'pointer', accentColor: C.blue },
          onclick: ev => ev.stopPropagation(),
          onchange: () => {
            if (WSTATE.selectedIds.has(key)) WSTATE.selectedIds.delete(key);
            else WSTATE.selectedIds.add(key);
            renderWizard();
          },
        }),
      ));

      // risk
      tr.appendChild(h('td', { style: { padding: '6px 8px' } }, riskBadge(e.riskLevel)));

      // object
      tr.appendChild(h('td', { style: { padding: '6px 8px' } },
        h('div', { style: { fontWeight: '600', color: C.text } }, e.name2 || e.norad2 || '—'),
        h('div', { style: { color: nature.color, fontSize: '10px' } }, nature.label),
      ));

      // TCA
      tr.appendChild(h('td', { style: { padding: '6px 8px', color: C.text2 } },
        e.tca ? new Date(e.tca).toLocaleString('fr-FR', {
          day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'));

      // miss distance
      tr.appendChild(h('td', { style: { padding: '6px 8px', color: C.text,
                                          fontWeight: '600', textAlign: 'right' } },
        e.missDistKm != null ? e.missDistKm.toFixed(2) : '—'));

      // velocity
      tr.appendChild(h('td', { style: { padding: '6px 8px', color: C.text2, textAlign: 'right' } },
        e.relVelKms != null ? e.relVelKms.toFixed(2) : '—'));

      // Pc
      tr.appendChild(h('td', { style: { padding: '6px 8px', color: C.text2, textAlign: 'right' } },
        e.pc ? e.pc.toExponential(1) : '—'));

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    tableWrap.appendChild(table);
    area.appendChild(tableWrap);

    // update count
    selCount.textContent = `${WSTATE.results.length} événements — ${WSTATE.selectedIds.size} sélectionnés`;

    area.appendChild(_navBar(
      WSTATE.selectedIds.size > 0,
      () => { WSTATE.step = 5; renderWizard(); },
    ));
  }

  function _exportCSV() {
    const hdr = 'Norad1,Name1,Norad2,Name2,TCA,MissDistKm,RelVelKms,Pc,RiskLevel,Severity\n';
    const rows = WSTATE.results.map(e =>
      [e.norad1,e.name1,e.norad2,e.name2,e.tca,e.missDistKm,e.relVelKms,e.pc,e.riskLevel,e.severity]
        .join(',')
    ).join('\n');
    const blob = new Blob([hdr + rows], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'conjunctions.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 5 — Report Chapters
  ════════════════════════════════════════════════════════════════ */
  const CHAPTERS = [
    { id: 'S1', lab: 'S1 — Général' },
    { id: 'S2', lab: 'S2 — Satellites' },
    { id: 'S3', lab: 'S3 — Collisions' },
    { id: 'S4', lab: 'S4 — Conjonctions' },
    { id: 'S5', lab: 'S5 — Menaces' },
    { id: 'S6', lab: 'S6 — Plots' },
  ];

  function _renderChapters(area) {
    const layout = h('div', { style: { flex: '1', display: 'flex', overflow: 'hidden' } });

    /* sidebar */
    const sidebar = h('div', {
      style: {
        width: '160px', flexShrink: '0', borderRight: `1px solid ${C.border}`,
        background: C.surface, display: 'flex', flexDirection: 'column', overflowY: 'auto',
      },
    });
    CHAPTERS.forEach(ch => {
      const active = WSTATE.activeChapter === ch.id;
      const item = h('div', {
        style: {
          padding: '12px', cursor: 'pointer', fontSize: '11px',
          borderLeft: `3px solid ${active ? C.blue : 'transparent'}`,
          background: active ? 'rgba(79,143,248,0.08)' : '',
          color: active ? C.blue : C.text2,
          fontWeight: active ? '700' : '400',
          transition: 'all .15s',
        },
        onclick: () => { WSTATE.activeChapter = ch.id; renderWizard(); },
      }, ch.lab);
      item.addEventListener('mouseenter', () => {
        if (!active) item.style.background = 'rgba(255,255,255,0.03)';
      });
      item.addEventListener('mouseleave', () => {
        if (!active) item.style.background = '';
      });
      sidebar.appendChild(item);
    });

    /* content */
    const content = h('div', {
      style: { flex: '1', overflowY: 'auto', padding: '20px' },
    });
    _renderChapterContent(content, WSTATE.activeChapter);

    layout.appendChild(sidebar);
    layout.appendChild(content);
    area.appendChild(layout);

    area.appendChild(_navBar(
      true,
      () => { WSTATE.step = 6; renderWizard(); },
    ));
  }

  function _renderChapterContent(el, chId) {
    el.innerHTML = '';
    const selected = WSTATE.results.filter(e => WSTATE.selectedIds.has(_eventKey(e)));

    switch (chId) {
      case 'S1': {
        el.appendChild(label('S1 — INFORMATIONS GÉNÉRALES'));
        const start = WSTATE.timeRange.start || '—';
        const end   = WSTATE.timeRange.end   || '—';
        [
          ['Satellites primaires', WSTATE.primarySats.map(s => s.name).join(', ') || '—'],
          ['Fenêtre', `${start.replace('T',' ')} → ${end.replace('T',' ')}`],
          ['Contre', WSTATE.screenConfig.mode === 'all' ? 'Catalogue complet' : WSTATE.screenConfig.mode],
          ['Événements sélectionnés', `${WSTATE.selectedIds.size}`],
        ].forEach(([k, v]) => {
          el.appendChild(h('div', {
            style: { display: 'flex', gap: '12px', marginBottom: '6px', fontSize: '11px' },
          },
            h('span', { style: { color: C.dim, width: '160px', flexShrink: '0' } }, k),
            h('span', { style: { color: C.text } }, v),
          ));
        });
        break;
      }
      case 'S2': {
        el.appendChild(label('S2 — SATELLITES À PROTÉGER'));
        if (!WSTATE.primarySats.length) {
          el.appendChild(h('div', { style: { color: C.dim, fontSize: '11px' } }, 'Aucun satellite.'));
          break;
        }
        WSTATE.primarySats.forEach(sat => {
          el.appendChild(h('div', {
            style: {
              background: C.surface, border: `1px solid ${C.border2}`,
              borderLeft: `3px solid ${C.blue}`, borderRadius: '6px',
              padding: '12px', marginBottom: '10px',
            },
          },
            h('div', { style: { fontWeight: '700', color: C.text, marginBottom: '6px' } }, sat.name),
            h('div', { style: { color: C.text2, fontSize: '10px', lineHeight: '1.8' } },
              `NORAD : ${sat.satnum}` +
              (sat.country  ? `  ·  Pays : ${sat.country}` : '') +
              (sat.type     ? `  ·  Type : ${sat.type}` : '') + '\n' +
              (sat.alt      ? `Altitude : ~${sat.alt} km` : '') +
              (sat.inc      ? `  ·  Incl. : ${sat.inc}°` : '') +
              (sat.operator ? `  ·  Opérateur : ${sat.operator}` : ''),
            ),
          ));
          // Altitude sparkline placeholder
          const sparkCanvas = h('canvas', {
            id: `fp-spark-${sat.satnum}`,
            style: { width: '100%', height: '60px', display: 'block',
                     borderRadius: '4px', marginTop: '8px', background: C.surface2 },
          });
          sparkCanvas.width  = 600;
          sparkCanvas.height = 60;
          el.appendChild(sparkCanvas);
          _drawSparkline(sparkCanvas, sat.satnum);
        });
        break;
      }
      case 'S3': {
        el.appendChild(label('S3 — COLLISIONS POTENTIELLES'));
        const colls = selected.filter(e => e.riskLevel >= 4 || (e.pc && e.pc >= 1e-5));
        if (!colls.length) {
          el.appendChild(h('div', { style: { color: C.dim, fontSize: '11px' } },
            'Aucune collision sélectionnée (Risk ≥ 4 / Pc ≥ 1e-5).'));
          break;
        }
        colls.forEach(e => _eventRow(el, e));
        break;
      }
      case 'S4': {
        el.appendChild(label('S4 — CONJONCTIONS'));
        const conjs = selected.filter(e => !(e.riskLevel >= 4 || (e.pc && e.pc >= 1e-5)));
        if (!conjs.length) {
          el.appendChild(h('div', { style: { color: C.dim, fontSize: '11px' } },
            'Aucune conjonction sélectionnée.'));
          break;
        }
        conjs.forEach(e => _eventRow(el, e));
        break;
      }
      case 'S5': {
        el.appendChild(label('S5 — APPRÉCIATION MENACE'));
        el.appendChild(h('div', { style: { color: C.text2, fontSize: '11px', lineHeight: '1.7' } },
          'Matrice de menace automatique basée sur le score capability × origin. ' +
          'Calculée lors de la génération PDF depuis les métadonnées de la DB.'));
        break;
      }
      case 'S6': {
        el.appendChild(label('S6 — PLOTS'));
        el.appendChild(h('div', { style: { color: C.text2, fontSize: '11px' } },
          'Les plots matplotlib (altitude, delta-V) sont générés lors de la compilation PDF. '));
        WSTATE.primarySats.forEach(sat => {
          el.appendChild(h('div', {
            style: { color: C.text2, fontSize: '11px', marginTop: '6px' },
          }, `• ${sat.name} — altitude_${sat.satnum}.png`));
        });
        break;
      }
    }
  }

  function _eventRow(el, e) {
    el.appendChild(h('div', {
      style: {
        background: C.surface, border: `1px solid ${C.border2}`,
        borderRadius: '6px', padding: '10px 14px', marginBottom: '8px',
        display: 'flex', gap: '12px', alignItems: 'center',
      },
    },
      riskBadge(e.riskLevel),
      h('div', { style: { flex: '1' } },
        h('div', { style: { fontWeight: '600', color: C.text } }, e.name2 || e.norad2 || '—'),
        h('div', { style: { color: C.text2, fontSize: '10px', marginTop: '2px' } },
          (e.tca ? `TCA: ${new Date(e.tca).toLocaleString('fr-FR', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}` : '') +
          (e.missDistKm != null ? `  ·  Miss: ${e.missDistKm.toFixed(2)} km` : '') +
          (e.pc ? `  ·  Pc: ${e.pc.toExponential(1)}` : ''),
        ),
      ),
    ));
  }

  async function _drawSparkline(canvas, satnum) {
    const hist = await api(`/api/tle-history/${satnum}`);
    if (!hist || !hist.length) return;
    const valid = hist.filter(h => h.sma).map(h => h.sma - 6378.137);
    if (valid.length < 2) return;
    const ctx2 = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const mn = Math.min(...valid), mx = Math.max(...valid);
    const pad = 6;
    ctx2.strokeStyle = C.blue;
    ctx2.lineWidth   = 1.5;
    ctx2.beginPath();
    valid.forEach((alt, i) => {
      const x = pad + (i / (valid.length - 1)) * (W - 2 * pad);
      const y = H - pad - ((alt - mn) / (mx - mn + 0.001)) * (H - 2 * pad);
      i === 0 ? ctx2.moveTo(x, y) : ctx2.lineTo(x, y);
    });
    ctx2.stroke();
    ctx2.fillStyle = C.text2;
    ctx2.font = '9px monospace';
    ctx2.fillText(`${mn.toFixed(0)} km`, pad, H - 2);
    ctx2.fillText(`${mx.toFixed(0)} km`, pad, 10);
  }

  /* ════════════════════════════════════════════════════════════════
     STEP 6 — Generate PDF
  ════════════════════════════════════════════════════════════════ */
  function _renderGenerate(area) {
    const wrap = h('div', { style: { flex: '1', overflowY: 'auto', padding: '20px',
                                      display: 'flex', gap: '24px' } });
    area.appendChild(wrap);

    const left  = h('div', { style: { flex: '1', maxWidth: '420px' } });
    const right = h('div', { style: { width: '260px', flexShrink: '0' } });
    wrap.appendChild(left);
    wrap.appendChild(right);

    const selected = WSTATE.results.filter(e => WSTATE.selectedIds.has(_eventKey(e)));
    const nColl    = selected.filter(e => e.riskLevel >= 4).length;
    const nConj    = selected.length - nColl;

    /* summary box */
    left.appendChild(label('RÉSUMÉ DU RAPPORT'));
    const summaryBox = h('div', {
      style: {
        background: C.surface, border: `1px solid ${C.border2}`,
        borderRadius: '6px', padding: '14px', fontSize: '11px',
        lineHeight: '1.8', marginBottom: '16px',
      },
    });
    [
      ['Satellites',           WSTATE.primarySats.map(s=>s.name).join(', ') || '—'],
      ['Fenêtre',              `${WSTATE.timeRange.days || 7} jours`],
      ['Événements collis.',   `${nColl}`],
      ['Événements conjonct.', `${nConj}`],
    ].forEach(([k, v]) => {
      summaryBox.appendChild(h('div', {},
        h('span', { style: { color: C.dim } }, k + ': '),
        h('span', { style: { color: C.text, fontWeight: '600' } }, v),
      ));
    });
    left.appendChild(summaryBox);

    /* options */
    left.appendChild(label('OPTIONS'));
    const opts = [
      { key: 'executive', lab: 'Synthèse exécutive' },
      { key: 'riskRef',   lab: 'Référence catégorisation risque' },
      { key: 'threats',   lab: 'Appréciation menace' },
      { key: 'plots',     lab: 'Plots matplotlib' },
      { key: 'rawData',   lab: 'Annexe données brutes' },
    ];
    opts.forEach(o => {
      const id = `fp_opt_${o.key}`;
      const cb = h('input', { type: 'checkbox', id });
      cb.checked = WSTATE.reportOptions[o.key];
      cb.addEventListener('change', () => { WSTATE.reportOptions[o.key] = cb.checked; });
      left.appendChild(h('label', {
        for: id,
        style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer',
                 color: C.text2, fontSize: '11px', marginBottom: '6px' },
      }, cb, o.lab));
    });

    /* generate button + status */
    const statusEl = h('div', { id: 'fp-gen-status',
      style: { display: 'none', marginTop: '12px' } });

    left.appendChild(h('div', { style: { marginTop: '16px' } },
      btn('▶ Générer le PDF', C.blue, {
        id: 'fp-gen-btn',
        style: { width: '100%', padding: '9px' },
        ...(WSTATE.generating ? { disabled: true } : {}),
        onclick: () => _doGenerate(statusEl),
      }),
      statusEl,
    ));

    /* right: job status if running */
    right.appendChild(label('STATUT'));
    const jobStatus = h('div', { id: 'fp-job-status',
      style: { color: C.dim, fontSize: '11px' } },
      WSTATE.currentJobId ? '⏳ Rapport en cours de compilation…' : 'Aucun rapport en cours.',
    );
    right.appendChild(jobStatus);

    if (WSTATE.currentJobId) {
      _pollJobStatus(WSTATE.currentJobId, right);
    }

    area.appendChild(_navBar(false, null, true));
  }

  async function _doGenerate(statusEl) {
    if (WSTATE.generating) return;
    WSTATE.generating = true;

    statusEl.style.display = 'block';
    statusEl.innerHTML = '';
    statusEl.appendChild(h('div', { style: { color: C.yellow, fontSize: '11px' } },
      '⏳ Compilation LaTeX en cours…'));

    const selected = WSTATE.results.filter(e => WSTATE.selectedIds.has(_eventKey(e)));
    const cfg      = WSTATE.screenConfig;
    const days     = Math.round(
      (new Date(WSTATE.timeRange.end) - new Date(WSTATE.timeRange.start)) / 864e5
    ) || 7;

    const body = {
      reportId: 'force-protection',
      params: {
        primarySatnums:          WSTATE.primarySats.map(s => s.satnum),
        primaryWatchlist:        cfg.mode === 'watchlist' ? cfg.watchlist : undefined,
        primaryPattern:          cfg.mode === 'pattern'  ? cfg.pattern   : undefined,
        screenAgainst:           cfg.mode === 'all' ? 'all' : undefined,
        screenWatchlist:         cfg.mode === 'watchlist' ? cfg.watchlist : undefined,
        screenPattern:           cfg.mode === 'pattern'  ? cfg.pattern   : undefined,
        windowDays:              days,
        includeExecutiveSummary: WSTATE.reportOptions.executive,
        includeRiskReference:    WSTATE.reportOptions.riskRef,
        includeThreatAssessment: WSTATE.reportOptions.threats,
        includePlots:            WSTATE.reportOptions.plots,
        includeRawData:          WSTATE.reportOptions.rawData,
        selectedEvents:          selected.slice(0, 100),
      },
    };

    const job = await api('/api/reports/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    WSTATE.generating = false;

    if (!job) {
      statusEl.innerHTML = '';
      statusEl.appendChild(h('div', { style: { color: C.red, fontSize: '11px' } },
        '✗ Erreur de connexion.'));
      return;
    }

    WSTATE.currentJobId = job.id;
    renderWizard();
  }

  function _pollJobStatus(jobId, container) {
    let tries = 0;
    const status = container.querySelector('#fp-job-status') || container;

    function check() {
      fetch(`/api/reports/jobs/${jobId}`)
        .then(r => r.json())
        .then(job => {
          if (!job) return;
          if (job.status === 'running') {
            tries++;
            if (tries < 60) setTimeout(check, 2000);
            return;
          }
          // done or error
          status.innerHTML = '';
          if (job.status === 'done') {
            status.appendChild(h('div', { style: { color: C.green, fontWeight: '700',
                                                    marginBottom: '8px' } },
              '✓ Rapport généré avec succès'));
            status.appendChild(h('a', {
              href: `/api/reports/jobs/${job.id}/pdf`,
              download: '',
              style: {
                display: 'block', padding: '7px 14px', background: C.blue,
                borderRadius: '4px', color: '#fff', fontWeight: '700',
                textDecoration: 'none', fontSize: '12px', textAlign: 'center',
              },
            }, '⬇ Télécharger le PDF'));
          } else {
            status.appendChild(h('div', { style: { color: C.red, fontSize: '11px' } },
              '✗ Erreur : ' + (job.error || 'inconnu')));
          }
        })
        .catch(() => {});
    }
    setTimeout(check, 2000);
  }

  /* ════════════════════════════════════════════════════════════════
     HISTORY PANEL
  ════════════════════════════════════════════════════════════════ */
  function _toggleHistory() {
    WSTATE.showHistory = !WSTATE.showHistory;
    const btn2 = $('#fp-history-btn');
    if (btn2) btn2.textContent = WSTATE.showHistory ? '← Wizard' : '📋 Historique';
    renderWizard();
  }

  async function _renderHistory(container) {
    const jobs = await api('/api/reports/jobs') || [];
    container.innerHTML = '';

    if (!jobs.length) {
      container.appendChild(h('div', { style: { padding: '20px', color: C.dim } },
        'Aucun rapport généré.'));
      return;
    }

    const list = h('div', { style: { padding: '16px', display: 'flex',
                                      flexDirection: 'column', gap: '8px',
                                      overflowY: 'auto', flex: '1' } });

    jobs.forEach(job => {
      const scol = job.status === 'done' ? C.green : job.status === 'error' ? C.red : C.yellow;
      list.appendChild(h('div', {
        style: {
          background: C.surface, border: `1px solid ${C.border2}`,
          borderRadius: '6px', padding: '10px 14px',
          display: 'flex', alignItems: 'center', gap: '12px',
        },
      },
        h('span', { style: { width: '8px', height: '8px', borderRadius: '50%',
                              background: scol, flexShrink: '0' } }),
        h('div', { style: { flex: '1', minWidth: '0' } },
          h('div', { style: { fontWeight: '600', color: C.text } },
            job.label ? `${job.name} — ${job.label}` : job.name),
          h('div', { style: { color: C.text2, fontSize: '10px' } },
            `Démarré: ${fmtDate(job.startedAt)}` +
            (job.finishedAt ? `  ·  Terminé: ${fmtDate(job.finishedAt)}` : '')),
          job.error ? h('div', { style: { color: C.red, fontSize: '10px', marginTop: '2px' } },
            job.error) : null,
        ),
        h('span', { style: { padding: '2px 8px', borderRadius: '3px', fontSize: '10px',
                              fontWeight: '700', flexShrink: '0',
                              background: scol + '22', color: scol, border: `1px solid ${scol}44` } },
          job.status === 'done' ? 'DONE' : job.status === 'error' ? 'ERROR' : 'RUNNING…'),
        job.hasPdf ? h('a', {
          href: `/api/reports/jobs/${job.id}/pdf`, download: '',
          style: { padding: '4px 12px', background: C.surface2, border: `1px solid ${C.border2}`,
                   borderRadius: '4px', color: C.blue, fontSize: '11px', fontWeight: '700',
                   textDecoration: 'none', flexShrink: '0' },
        }, '⬇ PDF') : null,
      ));
    });
    container.appendChild(list);
  }

  /* ════════════════════════════════════════════════════════════════
     PUBLIC API
  ════════════════════════════════════════════════════════════════ */
  window.REPORTS = {
    open: async function () {
      buildOverlay();
      const ov = $('#reports-overlay');
      ov.style.display = 'flex';

      // Load watchlists for Step 2 dropdowns
      const wls = await api('/api/watchlists');
      if (wls) WSTATE.watchlists = wls;

      renderWizard();
    },

    close: function () {
      const ov = $('#reports-overlay');
      if (ov) ov.style.display = 'none';
      // clean up polling
      if (WSTATE.pollTimer) { clearInterval(WSTATE.pollTimer); WSTATE.pollTimer = null; }
    },
  };

  /* ── Escape closes ── */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const ov = $('#reports-overlay');
      if (ov && ov.style.display !== 'none') REPORTS.close();
    }
  });

  /* ── CSS ── */
  const style = document.createElement('style');
  style.textContent = `
    #fp-content { display: flex; flex-direction: column; }
    #fp-step-area { flex: 1; overflow: hidden; display: flex; flex-direction: column; }

    .fp-stepbar .fp-step:hover { opacity: .9; }

    #reports-overlay select,
    #reports-overlay input[type="text"],
    #reports-overlay input[type="number"],
    #reports-overlay input[type="datetime-local"],
    #reports-overlay textarea {
      outline: none;
    }
    #reports-overlay select:focus,
    #reports-overlay input:focus {
      border-color: rgba(79,143,248,.45) !important;
      box-shadow: 0 0 0 2px rgba(79,143,248,.12);
    }
    #reports-overlay input[type="radio"] { accent-color: #4f8ff8; }
    #reports-overlay input[type="checkbox"] { accent-color: #4f8ff8; }

    #fp-sat-dropdown::-webkit-scrollbar { width: 4px; }
    #fp-sat-dropdown::-webkit-scrollbar-track { background: transparent; }
    #fp-sat-dropdown::-webkit-scrollbar-thumb { background: rgba(255,255,255,.15); border-radius: 2px; }

    .fp-step.done:hover { opacity: .85; }

    @keyframes fpPulse { 0%,100% { opacity:1; } 50% { opacity:.3; } }
  `;
  document.head.appendChild(style);

})();

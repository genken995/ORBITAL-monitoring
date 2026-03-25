/* ============================================================
   15-sda.js — Space Domain Awareness Command Module
   ORBITAL · Phase 1–4 · Vanilla JS (IIFE)

   Surfaces: Watchlists, Maneuvers, Constellations, Screening, SITREP
   Pattern: fullscreen overlay built dynamically (no static HTML dependency)
   Dependencies: none (fetches backend API directly)
   ============================================================ */
(function () {
  'use strict';

  /* ── colour tokens ── */
  const C = {
    bg:        '#0a0e1a',
    surface:   '#0f1629',
    surface2:  '#151d33',
    border:    'rgba(255,255,255,0.06)',
    border2:   'rgba(255,255,255,0.10)',
    text:      '#e2e8f0',
    text2:     '#94a3b8',
    dim:       '#475569',
    muted:     '#334155',
    blue:      '#4f8ff8',
    green:     '#22d464',
    orange:    '#fb8a30',
    red:       '#f05353',
    yellow:    '#eab308',
    cyan:      '#06b6d4',
  };
  const PRIORITY_C = { CRITICAL: C.red, HIGH: C.orange, MEDIUM: C.blue, LOW: '#6b7280' };
  const HEALTH_C   = { NOMINAL: C.green, DEGRADED: C.orange, CRITICAL: C.red };
  const RISK_C     = ['#334155','#475569','#6b7280',C.yellow,C.orange,C.red];

  /* ── state ── */
  const STATE = {
    tab: 'watchlists',
    watchlists: null,
    maneuvers: null,
    constellations: null,
    screening: null,
    sitrep: null,
    selectedWL: null,
    wlDetail: null,
    tickerItems: [],
    _maneuverFilter: { severity: 'ALL', type: 'ALL', watchlistOnly: false },
    _maneuverView: 'cards',   // 'cards' | 'table'
    _sacmRunning: false,      // true while POST /api/maneuvers/run is in progress
  };

  /* ── helpers ── */
  const $ = (sel, ctx) => (ctx || document).querySelector(sel);
  const $$ = (sel, ctx) => [...(ctx || document).querySelectorAll(sel)];
  const h = (tag, attrs, ...children) => {
    const el = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'className') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v);
    });
    children.flat(9).forEach(c => {
      if (c == null) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  };
  const badge = (text, color, pulse) => h('span', {
    style: { background: color, color: '#fff', padding: '2px 8px', borderRadius: '3px',
      fontSize: '10px', fontWeight: '700', letterSpacing: '0.5px', textTransform: 'uppercase',
      display: 'inline-block', lineHeight: '16px', whiteSpace: 'nowrap',
      animation: pulse ? 'sdaPulse 1.5s infinite' : 'none' }
  }, text);

  function timeAgo(ts) {
    if (!ts) return '—';
    const d = Date.now() - (typeof ts === 'string' ? new Date(ts).getTime() : ts);
    if (d < 0) return 'future';
    if (d < 60000) return `${Math.round(d / 1000)}s`;
    if (d < 3600000) return `${Math.round(d / 60000)}min`;
    if (d < 86400000) return `${Math.round(d / 3600000)}h`;
    return `${Math.round(d / 86400000)}d`;
  }

  async function api(path) {
    try { const r = await fetch(path); return r.ok ? r.json() : null; }
    catch { return null; }
  }

  /* ── toast notification ── */
  function toast(text, color, durationMs) {
    const el = document.createElement('div');
    Object.assign(el.style, {
      position: 'fixed', bottom: '80px', left: '50%', transform: 'translateX(-50%)',
      background: color || C.surface2, border: `1px solid ${C.border2}`, color: C.text,
      padding: '8px 20px', borderRadius: '6px', fontSize: '12px', fontFamily: 'inherit',
      zIndex: 9999, boxShadow: '0 4px 16px rgba(0,0,0,0.5)', whiteSpace: 'nowrap',
      transition: 'opacity 0.4s', opacity: 1,
    });
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 400);
    }, durationMs || 3000);
  }

  /* ── ticker ── */
  function pushTicker(icon, text, level) {
    STATE.tickerItems.unshift({ icon, text, level, ts: Date.now() });
    if (STATE.tickerItems.length > 20) STATE.tickerItems.length = 20;
    renderTicker();
  }
  function renderTicker() {
    const el = $('#sda-ticker-content');
    if (!el) return;
    el.textContent = '';
    STATE.tickerItems.forEach((t, i) => {
      if (i > 0) el.appendChild(h('span', { style: { margin: '0 12px', opacity: 0.2 } }, '│'));
      const color = t.level === 'critical' ? C.red : t.level === 'warn' ? C.orange : C.text2;
      el.appendChild(h('span', { style: { color } }, `${t.icon} ${t.text}`));
    });
  }

  /* ── tab definitions ── */
  const TABS = [
    { id: 'watchlists',     icon: '🎯', label: 'Watchlists' },
    { id: 'maneuvers',      icon: '↕',  label: 'Maneuvers' },
    { id: 'constellations', icon: '◎',  label: 'Constellations' },
    { id: 'screening',      icon: '⚡', label: 'Screening' },
    { id: 'sitrep',         icon: '⬡',  label: 'SITREP' },
  ];

  /* ─────────────────────────────────────────────────────────
     RENDER: overlay structure
     ───────────────────────────────────────────────────────── */
  function buildOverlay() {
    if ($('#sda-overlay')) return;

    const overlay = h('div', { id: 'sda-overlay', style: {
      position: 'fixed', inset: 0, zIndex: 950, background: 'rgba(0,0,0,0.75)',
      backdropFilter: 'blur(6px)', display: 'none', fontFamily: "'JetBrains Mono','SF Mono','Fira Code',monospace",
      fontSize: '12px', color: C.text
    }});

    const panel = h('div', { className: 'sda-panel', style: {
      maxWidth: '1440px', width: '96vw', height: '92vh', margin: '4vh auto',
      background: C.bg, border: `1px solid ${C.border2}`, borderRadius: '8px',
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      boxShadow: '0 32px 64px rgba(0,0,0,0.6)'
    }});

    /* header */
    const header = h('div', { style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '12px 20px', borderBottom: `1px solid ${C.border}`, flexShrink: 0
    }},
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px' } },
        h('span', { style: { fontSize: '14px', fontWeight: 700, color: C.blue, letterSpacing: '2px' } }, 'ORBITAL'),
        h('span', { style: { fontSize: '13px', fontWeight: 700, color: C.text, letterSpacing: '1px' } }, 'SDA COMMAND'),
        h('span', { id: 'sda-threat-badge' }),
        h('span', { id: 'sda-utc', style: { color: C.dim, fontSize: '11px' } }),
      ),
      h('button', { onClick: () => closeOverlay(), style: {
        background: 'none', border: 'none', color: C.dim, fontSize: '20px', cursor: 'pointer',
        padding: '4px 8px', lineHeight: 1
      } }, '✕')
    );

    /* ticker */
    const ticker = h('div', { style: {
      padding: '5px 20px', background: `${C.red}0a`, borderBottom: `1px solid ${C.red}18`,
      overflow: 'hidden', whiteSpace: 'nowrap', fontSize: '11px', flexShrink: 0, minHeight: '26px'
    }},
      h('div', { id: 'sda-ticker-content', style: { display: 'inline-block' } })
    );

    /* body = tabs + content + detail */
    const body = h('div', { style: {
      flex: 1, display: 'flex', overflow: 'hidden'
    }});

    /* vertical tabs */
    const tabNav = h('nav', { id: 'sda-tab-nav', style: {
      width: '160px', flexShrink: 0, borderRight: `1px solid ${C.border}`,
      padding: '8px 0', display: 'flex', flexDirection: 'column', gap: '2px'
    }});
    TABS.forEach(t => {
      const btn = h('button', {
        'data-tab': t.id,
        onClick: () => switchTab(t.id),
        style: {
          display: 'flex', alignItems: 'center', gap: '8px',
          padding: '10px 16px', background: 'none', border: 'none',
          color: C.text2, fontSize: '12px', fontWeight: 600, cursor: 'pointer',
          borderLeft: '3px solid transparent', fontFamily: 'inherit',
          transition: 'all 0.15s', textAlign: 'left', width: '100%'
        }
      }, h('span', { style: { fontSize: '14px', width: '20px', textAlign: 'center' } }, t.icon), t.label);
      tabNav.appendChild(btn);
    });

    const content = h('div', { id: 'sda-content', style: {
      flex: 1, overflow: 'auto', padding: '16px 20px'
    }});

    const detail = h('div', { id: 'sda-detail', style: {
      width: '380px', flexShrink: 0, borderLeft: `1px solid ${C.border}`,
      overflow: 'auto', padding: '16px', display: 'none'
    }});

    body.append(tabNav, content, detail);
    panel.append(header, ticker, body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    /* close on backdrop click */
    overlay.addEventListener('click', e => { if (e.target === overlay) closeOverlay(); });

    /* UTC clock */
    setInterval(() => {
      const el = $('#sda-utc');
      if (el) el.textContent = new Date().toISOString().replace('T',' ').slice(0,19) + ' UTC';
    }, 1000);
  }

  function openOverlay(tab) {
    buildOverlay();
    const el = $('#sda-overlay');
    el.style.display = 'block';
    document.body.style.overflow = 'hidden';
    if (tab) switchTab(tab);
    else switchTab(STATE.tab);
  }

  function closeOverlay() {
    const el = $('#sda-overlay');
    if (el) el.style.display = 'none';
    document.body.style.overflow = '';
  }

  function switchTab(id) {
    STATE.tab = id;
    STATE.selectedWL = null;

    /* highlight active tab */
    $$('#sda-tab-nav button').forEach(btn => {
      const active = btn.getAttribute('data-tab') === id;
      btn.style.background = active ? `${C.blue}15` : 'transparent';
      btn.style.borderLeftColor = active ? C.blue : 'transparent';
      btn.style.color = active ? '#93c5fd' : C.text2;
    });

    /* hide detail */
    const det = $('#sda-detail');
    if (det) det.style.display = 'none';

    /* render content */
    const renderers = {
      watchlists:     renderWatchlists,
      maneuvers:      renderManeuvers,
      constellations: renderConstellations,
      screening:      renderScreening,
      sitrep:         renderSitrep,
    };
    (renderers[id] || (() => {}))();
  }

  /* ─────────────────────────────────────────────────────────
     TAB: WATCHLISTS
     ───────────────────────────────────────────────────────── */
  async function renderWatchlists() {
    const el = $('#sda-content');
    el.innerHTML = '<div style="color:' + C.dim + '">Loading watchlists...</div>';
    if (!STATE.watchlists) STATE.watchlists = await api('/api/watchlists');
    const wls = STATE.watchlists || [];
    el.textContent = '';

    if (wls.length === 0) {
      el.innerHTML = `<div style="text-align:center;padding:60px 0;color:${C.dim}">No watchlists configured.<br><br>Create one via <code>POST /api/watchlists</code></div>`;
      return;
    }

    wls.forEach(wl => {
      const pc = PRIORITY_C[wl.priority] || C.dim;
      const row = h('div', { onClick: () => selectWatchlist(wl), style: {
        padding: '12px 14px', marginBottom: '4px', background: C.surface,
        borderRadius: '4px', cursor: 'pointer', borderLeft: `3px solid ${pc}`,
        transition: 'background 0.15s'
      }},
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          h('span', { style: { fontWeight: 600, fontSize: '13px' } }, wl.name),
          badge(wl.priority, pc)
        ),
        h('div', { style: { display: 'flex', gap: '16px', marginTop: '5px', fontSize: '11px', color: C.text2 } },
          h('span', null, `${(wl.satellites || wl.resolvedSats || []).length} sats`),
          wl.alertCount > 0 ? h('span', { style: { color: C.red } }, `⚠ ${wl.alertCount} alert${wl.alertCount > 1 ? 's' : ''}`) : null,
          wl.lastManeuver ? h('span', null, `Last maneuver: ${timeAgo(wl.lastManeuver)}`) : null,
        )
      );
      row.addEventListener('mouseenter', () => row.style.background = C.surface2);
      row.addEventListener('mouseleave', () => row.style.background = C.surface);
      el.appendChild(row);
    });
  }

  async function selectWatchlist(wl) {
    STATE.selectedWL = wl;
    const det = $('#sda-detail');
    det.style.display = 'block';
    det.innerHTML = `<div style="color:${C.dim}">Loading ${wl.name}...</div>`;

    const name = encodeURIComponent(wl.name);
    const [passes, vulns] = await Promise.all([
      api(`/api/passes?watchlist=${name}&hours=24`),
      api(`/api/vulnerabilities?watchlist=${name}&hours=24`),
    ]);

    det.textContent = '';

    /* header */
    det.appendChild(h('div', { style: { marginBottom: '16px' } },
      h('div', { style: { fontSize: '14px', fontWeight: 700 } }, wl.name),
      h('div', { style: { fontSize: '11px', color: C.text2, marginTop: '2px' } },
        `${(wl.satellites || []).length} satellites · Priority: ${wl.priority}`),
      h('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } },
        exportBtn('↓ KML', `/api/export/kml?watchlist=${name}`),
        exportBtn('↓ OEM', `/api/export/oem?watchlist=${name}`),
      )
    ));

    /* passes gantt */
    det.appendChild(sectionHeader('PASSES — 24H'));
    if (passes && passes.length) {
      const gantt = h('div', { style: { marginBottom: '16px' } });
      passes.forEach(p => {
        const row = h('div', { style: { display: 'flex', alignItems: 'center', marginBottom: '3px' } });
        row.appendChild(h('div', { style: {
          width: '110px', flexShrink: 0, fontSize: '10px', color: C.text2,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        } }, `${p.norad} ${p.name || ''}`));

        const track = h('div', { style: {
          flex: 1, height: '14px', background: C.surface, borderRadius: '2px', position: 'relative'
        }});
        (p.passes || []).forEach(pass => {
          const left = (pass.aos / 24) * 100;
          const width = Math.max((pass.dur / (24 * 60)) * 100, 1.2);
          const color = pass.maxEl >= 50 ? C.green : pass.maxEl >= 25 ? C.orange : '#475569';
          track.appendChild(h('div', {
            title: `AOS +${pass.aos}h · ${pass.dur}min · max ${pass.maxEl}°`,
            style: { position: 'absolute', left: left+'%', width: width+'%', height: '100%',
              background: color, borderRadius: '2px', opacity: '0.8' }
          }));
        });
        row.appendChild(track);
        gantt.appendChild(row);
      });
      /* time axis */
      gantt.appendChild(h('div', { style: {
        display: 'flex', justifyContent: 'space-between', fontSize: '9px',
        color: C.dim, marginTop: '3px', paddingLeft: '110px'
      }}, h('span',null,'0h'), h('span',null,'6h'), h('span',null,'12h'), h('span',null,'18h'), h('span',null,'24h')));
      det.appendChild(gantt);
    } else {
      det.appendChild(h('div', { style: { color: C.dim, fontSize: '11px', marginBottom: '12px' } }, 'No passes data available'));
    }

    /* vulnerability */
    det.appendChild(sectionHeader('VULNERABILITY'));
    if (vulns) {
      const pctColor = vulns.coveragePct >= 90 ? C.green : vulns.coveragePct >= 70 ? C.orange : C.red;
      det.appendChild(h('div', { style: { display: 'flex', gap: '20px', marginBottom: '8px', fontSize: '12px' } },
        h('span', null, h('span', { style: { color: C.dim } }, 'Coverage '), h('b', { style: { color: pctColor } }, `${vulns.coveragePct}%`)),
        h('span', null, h('span', { style: { color: C.dim } }, 'Max gap '), h('b', { style: { color: vulns.maxGapMin > 120 ? C.red : C.text2 } },
          `${Math.floor(vulns.maxGapMin / 60)}h ${vulns.maxGapMin % 60}min`)),
      ));
      /* progress bar */
      det.appendChild(h('div', { style: { height: '8px', background: C.surface, borderRadius: '3px', marginBottom: '10px', overflow: 'hidden' } },
        h('div', { style: { width: vulns.coveragePct+'%', height: '100%', background: pctColor + '88', borderRadius: '3px' } })
      ));
      (vulns.gaps || []).forEach(g => {
        det.appendChild(h('div', { style: {
          padding: '6px 10px', marginBottom: '3px', background: C.surface, borderRadius: '3px',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          borderLeft: `3px solid ${g.level === 'CRITICAL' ? C.red : C.dim}`, fontSize: '11px'
        }},
          h('span', { style: { color: C.text } }, `${g.start} → ${g.end}`),
          h('span', { style: { color: C.text2 } }, `${Math.floor(g.min/60)}h ${g.min%60}min`),
          g.level === 'CRITICAL' ? badge('CRIT', C.red) : null,
        ));
      });
    } else {
      det.appendChild(h('div', { style: { color: C.dim, fontSize: '11px' } }, 'No vulnerability data'));
    }
  }

  /* ─────────────────────────────────────────────────────────
     TAB: MANEUVERS
     ───────────────────────────────────────────────────────── */
  async function renderManeuvers() {
    const el = $('#sda-content');
    el.innerHTML = `<div style="color:${C.dim}">Loading maneuvers...</div>`;
    if (!STATE.maneuvers) STATE.maneuvers = await api('/api/maneuvers?limit=200');
    el.textContent = '';

    /* filter bar */
    el.appendChild(_buildManeuverFilterBar());

    /* stats bar */
    const list = STATE.maneuvers || [];
    const high    = list.filter(m => m.severity === 'HIGH').length;
    const medium  = list.filter(m => m.severity === 'MEDIUM').length;
    const last24  = list.filter(m => Date.now() - new Date(m.ts || m.detectedAt).getTime() < 86400000).length;
    const inPlane = list.filter(m => m.type === 'IN_PLANE').length;
    const outPlane = list.filter(m => m.type === 'OUT_OF_PLANE' || m.type === 'COMBINED').length;

    el.appendChild(h('div', { style: { display: 'flex', gap: '16px', marginBottom: '14px', fontSize: '11px', flexWrap: 'wrap' } },
      h('span', { style: { color: C.text2 } }, `${list.length} total`),
      h('span', { style: { color: C.red } }, `${high} HIGH`),
      h('span', { style: { color: C.orange } }, `${medium} MEDIUM`),
      h('span', { style: { color: C.text2 } }, `${last24} / 24h`),
      inPlane > 0  ? h('span', { style: { color: C.dim } }, `↕ ${inPlane} in-plane`) : null,
      outPlane > 0 ? h('span', { style: { color: C.cyan } }, `↗ ${outPlane} out-of-plane`) : null,
    ));

    /* SACM progress bar — hidden by default, shown during analysis */
    el.appendChild(h('div', { id: 'sda-sacm-progress', style: { display: 'none', marginBottom: '10px' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: C.text2, marginBottom: '3px' } },
        h('span', { id: 'sda-sacm-label' }, 'Analyse SACM en cours…'),
        h('span', { id: 'sda-sacm-pct' }, '0%'),
      ),
      h('div', { style: { height: '4px', background: C.surface2, borderRadius: '2px', overflow: 'hidden' } },
        h('div', { id: 'sda-sacm-bar', style: { height: '100%', width: '0%', background: C.blue, transition: 'width 0.3s' } })
      )
    ));

    if (list.length === 0) {
      el.appendChild(h('div', { style: { textAlign: 'center', padding: '60px 0', color: C.dim } },
        'Aucune manœuvre détectée.', h('br'),
        h('span', { style: { color: C.text2 } }, 'Cliquer sur ▶ Analyser pour lancer le SACM.')));
      return;
    }

    /* list */
    const listEl = h('div', { id: 'sda-maneuver-list' });
    el.appendChild(listEl);
    _buildManeuverList(listEl);
  }

  function _buildManeuverFilterBar() {
    const f = STATE._maneuverFilter;
    const bar = h('div', { style: { display: 'flex', gap: '6px', marginBottom: '12px', flexWrap: 'wrap', alignItems: 'center' } });

    /* ── Bouton Analyser ── */
    const analyseBtn = h('button', {
      id: 'sda-sacm-btn',
      onClick: _startSACM,
      style: {
        padding: '3px 12px', background: `${C.blue}22`, border: `1px solid ${C.blue}`,
        borderRadius: '3px', color: C.blue, fontSize: '11px', cursor: 'pointer',
        fontFamily: 'inherit', fontWeight: 700, marginRight: '4px',
      }
    }, '▶ Analyser');
    bar.appendChild(analyseBtn);

    const cancelBtn = h('button', {
      id: 'sda-sacm-cancel',
      onClick: async () => { await fetch('/api/maneuvers/cancel', { method: 'POST' }); },
      style: {
        display: 'none', padding: '3px 10px', background: `${C.red}22`, border: `1px solid ${C.red}`,
        borderRadius: '3px', color: C.red, fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit',
      }
    }, '✕ Annuler');
    bar.appendChild(cancelBtn);

    /* separator */
    bar.appendChild(h('span', { style: { color: C.border2, margin: '0 2px' } }, '│'));

    /* severity buttons */
    ['ALL','HIGH','MEDIUM','LOW'].forEach(sev => {
      const active = f.severity === sev;
      const color = sev === 'HIGH' ? C.red : sev === 'MEDIUM' ? C.orange : sev === 'LOW' ? C.dim : C.text2;
      const btn = h('button', {
        onClick: () => { f.severity = sev; _refreshManeuverList(); },
        style: {
          padding: '3px 10px', background: active ? color + '22' : 'transparent',
          border: `1px solid ${active ? color : C.border2}`, borderRadius: '3px',
          color: active ? color : C.text2, fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit',
          fontWeight: active ? 700 : 400
        }
      }, sev);
      bar.appendChild(btn);
    });

    /* type dropdown */
    const typeSelect = h('select', {
      style: { padding: '3px 8px', background: C.surface, border: `1px solid ${C.border2}`,
        borderRadius: '3px', color: C.text2, fontSize: '11px', fontFamily: 'inherit', cursor: 'pointer' },
    });
    [['ALL','All types'],['IN_PLANE','In-plane'],['OUT_OF_PLANE','Out-of-plane'],['COMBINED','Combined']].forEach(([val, label]) => {
      const opt = h('option', { value: val }, label);
      if (f.type === val) opt.selected = true;
      typeSelect.appendChild(opt);
    });
    typeSelect.addEventListener('change', e => { f.type = e.target.value; _refreshManeuverList(); });
    bar.appendChild(typeSelect);

    /* watchlist-only toggle */
    const wlLabel = h('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', color: C.text2, cursor: 'pointer' } });
    const wlCheck = document.createElement('input');
    wlCheck.type = 'checkbox';
    wlCheck.checked = f.watchlistOnly;
    wlCheck.addEventListener('change', e => { f.watchlistOnly = e.target.checked; _refreshManeuverList(); });
    wlLabel.append(wlCheck, 'Watchlist only');
    bar.appendChild(wlLabel);

    /* view toggle */
    const viewToggle = h('div', { style: { display: 'flex', gap: '2px', marginLeft: 'auto' } });
    ['cards', 'table'].forEach(v => {
      const active = STATE._maneuverView === v;
      viewToggle.appendChild(h('button', {
        onClick: () => { STATE._maneuverView = v; _refreshManeuverList(); },
        title: v === 'cards' ? 'Vue cartes' : 'Vue tableau compact',
        style: {
          padding: '3px 8px', background: active ? `${C.blue}22` : 'transparent',
          border: `1px solid ${active ? C.blue : C.border2}`, borderRadius: '3px',
          color: active ? C.blue : C.text2, fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit'
        }
      }, v === 'cards' ? '▤' : '☰'));
    });
    bar.appendChild(viewToggle);

    /* refresh */
    bar.appendChild(h('button', {
      onClick: async () => { STATE.maneuvers = null; await renderManeuvers(); },
      style: { ...btnStyle(), padding: '3px 10px', fontSize: '11px' }
    }, '⟳'));

    return bar;
  }

  /* ── SACM run helpers ──────────────────────────────────────────────────────── */
  async function _startSACM() {
    if (STATE._sacmRunning) return;
    const btn    = document.getElementById('sda-sacm-btn');
    const cancel = document.getElementById('sda-sacm-cancel');
    const prog   = document.getElementById('sda-sacm-progress');
    if (btn) { btn.disabled = true; btn.textContent = '⟳ Analyse…'; }
    if (cancel) cancel.style.display = 'inline-block';
    if (prog) prog.style.display = 'block';
    STATE._sacmRunning = true;

    try {
      await fetch('/api/maneuvers/run', { method: 'POST' });
    } catch (e) {
      toast('Erreur de démarrage SACM', C.red);
      _sacmDone(false);
    }
  }

  function _sacmDone(aborted) {
    const btn    = document.getElementById('sda-sacm-btn');
    const cancel = document.getElementById('sda-sacm-cancel');
    const prog   = document.getElementById('sda-sacm-progress');
    STATE._sacmRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = '▶ Analyser'; }
    if (cancel) cancel.style.display = 'none';
    if (prog) prog.style.display = 'none';
  }

  // UI hook called by 08-startup.js when SSE 'sacm_progress' arrives
  UI.sdaOnSacmProgress = function(d) {

    const bar   = document.getElementById('sda-sacm-bar');
    const pct   = document.getElementById('sda-sacm-pct');
    const label = document.getElementById('sda-sacm-label');
    const prog  = document.getElementById('sda-sacm-progress');

    if (prog) prog.style.display = 'block';

    const percent = d.total > 0 ? Math.round(d.processed / d.total * 100) : 0;
    if (bar)   bar.style.width  = `${percent}%`;
    if (pct)   pct.textContent  = `${percent}%`;
    if (label) label.textContent = `SACM — ${d.processed}/${d.total} analysés · ${d.found} manœuvre(s)`;

    if (d.done) {
      _sacmDone(d.aborted);
      const msg = d.aborted
        ? `Analyse annulée — ${d.found} manœuvre(s)`
        : `Analyse terminée — ${d.found} manœuvre(s) détectée(s)`;
      toast(msg, d.found > 0 ? C.orange : C.surface2, 4000);
      // Reload maneuver list
      STATE.maneuvers = null;
      if (STATE.tab === 'maneuvers') renderManeuvers();
    }
  };

  function _buildManeuverList(container) {
    const f = STATE._maneuverFilter;
    let list = STATE.maneuvers || [];

    if (f.severity !== 'ALL') list = list.filter(m => m.severity === f.severity);
    if (f.type !== 'ALL')     list = list.filter(m => m.type === f.type);
    if (f.watchlistOnly)      list = list.filter(m => m.watchlists && m.watchlists.length > 0);

    if (list.length === 0) {
      container.appendChild(h('div', { style: { color: C.dim, textAlign: 'center', padding: '30px 0' } },
        'No maneuvers match current filters.'));
      return;
    }

    if (STATE._maneuverView === 'table') {
      _buildManeuverTable(container, list);
      return;
    }

    list.forEach(m => {
      const sc = m.severity === 'HIGH' ? C.red : m.severity === 'MEDIUM' ? C.orange : C.dim;
      const card = h('div', {
        onClick: () => showManeuverDetail(m),
        style: {
          padding: '10px 14px', marginBottom: '4px', background: C.surface,
          borderRadius: '4px', borderLeft: `3px solid ${sc}`, cursor: 'pointer',
          transition: 'background 0.15s'
        }
      },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          h('div', null,
            h('span', { style: { fontWeight: 600, fontSize: '13px' } }, m.name || `NORAD ${m.norad}`),
            h('span', { style: { color: C.dim, fontSize: '11px', marginLeft: '8px' } }, `#${m.norad}`),
          ),
          badge(m.severity, sc),
        ),
        h('div', { style: { display: 'flex', gap: '16px', marginTop: '5px', fontSize: '11px', flexWrap: 'wrap' } },
          h('span', { style: { color: m.deltaA_km > 0 ? C.green : '#f87171' } },
            `Δa = ${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km} km`),
          m.dvEst_ms != null ? h('span', { style: { color: C.text2 } }, `ΔV ≈ ${m.dvEst_ms} m/s`) : null,
          m.type ? h('span', { style: { color: C.dim } }, m.type.replace(/_/g, ' ')) : null,
          h('span', { style: { color: C.dim } }, timeAgo(m.ts || m.detectedAt)),
        ),
        (m.watchlists && m.watchlists.length) ?
          h('div', { style: { marginTop: '4px', fontSize: '10px', color: C.dim } },
            `Watchlists: ${m.watchlists.join(' · ')}`) : null,
      );
      card.addEventListener('mouseenter', () => card.style.background = C.surface2);
      card.addEventListener('mouseleave', () => card.style.background = C.surface);
      container.appendChild(card);
    });
  }

  function _buildManeuverTable(container, list) {
    const cols = ['NORAD', 'Nom', 'Type', 'Δa', 'ΔV', 'z', 'Sév', 'Age'];
    const table = h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: '11px' } });

    const thead = h('thead');
    const hr    = h('tr', { style: { borderBottom: `1px solid ${C.border2}` } });
    cols.forEach(c => hr.appendChild(h('th', { style: {
      padding: '5px 8px', textAlign: 'left', color: C.dim,
      fontWeight: 700, fontSize: '10px', letterSpacing: '0.5px', whiteSpace: 'nowrap'
    } }, c)));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = h('tbody');
    list.forEach(m => {
      const sc = m.severity === 'HIGH' ? C.red : m.severity === 'MEDIUM' ? C.orange : C.dim;
      const tr = h('tr', {
        onClick: () => showManeuverDetail(m),
        style: { borderBottom: `1px solid ${C.border}`, cursor: 'pointer', transition: 'background 0.1s' }
      });
      tr.addEventListener('mouseenter', () => tr.style.background = C.surface2);
      tr.addEventListener('mouseleave', () => tr.style.background = '');

      const td = (content, style) => h('td', { style: { padding: '5px 8px', whiteSpace: 'nowrap', ...style } }, content);
      tr.appendChild(td(String(m.norad), { color: C.dim }));
      tr.appendChild(td(m.name || '—', { color: C.text, fontWeight: 600, maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis' }));
      tr.appendChild(td(m.type ? m.type.replace(/_/g, ' ') : '—', { color: C.text2 }));
      tr.appendChild(td(`${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km} km`, { color: m.deltaA_km > 0 ? C.green : '#f87171' }));
      tr.appendChild(td(m.dvEst_ms != null ? `${m.dvEst_ms} m/s` : '—', { color: C.text2 }));
      tr.appendChild(td(m.zScore != null ? Number(m.zScore).toFixed(1) : '—', { color: C.text2 }));
      tr.appendChild(td(h('span', { style: { background: sc, color: '#fff', padding: '1px 6px', borderRadius: '2px', fontSize: '9px', fontWeight: 700 } }, m.severity)));
      tr.appendChild(td(timeAgo(m.ts || m.detectedAt), { color: C.dim }));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function _refreshManeuverList() {
    const container = $('#sda-maneuver-list');
    if (!container) return;
    container.textContent = '';
    _buildManeuverList(container);
  }

  function showManeuverDetail(m) {
    const det = $('#sda-detail');
    det.style.display = 'block';
    det.textContent = '';

    const sc = m.severity === 'HIGH' ? C.red : m.severity === 'MEDIUM' ? C.orange : C.dim;

    /* header */
    det.appendChild(h('div', { style: { marginBottom: '14px' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' } },
        h('div', null,
          h('div', { style: { fontSize: '14px', fontWeight: 700 } }, m.name || `NORAD ${m.norad}`),
          h('div', { style: { fontSize: '11px', color: C.dim, marginTop: '2px' } }, `NORAD #${m.norad}`),
        ),
        badge(m.severity, sc, m.severity === 'HIGH'),
      ),
      (m.watchlists && m.watchlists.length) ? h('div', { style: { marginTop: '6px', display: 'flex', gap: '4px', flexWrap: 'wrap' } },
        ...m.watchlists.map(wl => badge(wl, C.blue))) : null,
    ));

    /* maneuver parameters */
    det.appendChild(sectionHeader('MANEUVER PARAMETERS'));
    const params = [
      ['Type',          m.type ? m.type.replace(/_/g, ' ') : '—'],
      ['Δa (SMA)',      m.deltaA_km != null ? `${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km} km` : '—'],
      ['ΔV estimate',   m.dvEst_ms  != null ? `${m.dvEst_ms} m/s` : '—'],
      ['z-score',       m.zScore    != null ? Number(m.zScore).toFixed(2) : '—'],
      ['ΔI (incl.)',    m.deltaI_deg   != null ? `${m.deltaI_deg > 0 ? '+' : ''}${m.deltaI_deg}°` : '—'],
      ['ΔRAAN',         m.deltaRaan_deg != null ? `${m.deltaRaan_deg > 0 ? '+' : ''}${m.deltaRaan_deg}°` : '—'],
      ['TLE Epoch',     m.tleEpoch   ? new Date(m.tleEpoch).toUTCString() : '—'],
      ['Detected',      (m.detectedAt || m.ts) ? new Date(m.detectedAt || m.ts).toUTCString() : '—'],
    ];
    params.forEach(([k, v]) => det.appendChild(h('div', { style: {
      display: 'flex', justifyContent: 'space-between', padding: '4px 0',
      borderBottom: `1px solid ${C.border}`, fontSize: '11px'
    }}, h('span', { style: { color: C.dim } }, k), h('span', { style: { color: C.text } }, v))));

    /* orbital context */
    if (m.sma_km || m.inc_deg) {
      det.appendChild(sectionHeader('ORBITAL CONTEXT'));
      const alt = m.alt_km ?? (m.sma_km ? (m.sma_km - 6378).toFixed(0) : null);
      const orb = [
        ['SMA',        m.sma_km ? `${m.sma_km} km` : '—'],
        ['Altitude',   alt ? `${alt} km` : '—'],
        ['Inclination', m.inc_deg ? `${m.inc_deg}°` : '—'],
      ];
      orb.forEach(([k, v]) => det.appendChild(h('div', { style: {
        display: 'flex', justifyContent: 'space-between', padding: '4px 0',
        borderBottom: `1px solid ${C.border}`, fontSize: '11px'
      }}, h('span', { style: { color: C.dim } }, k), h('span', { style: { color: C.text2 } }, v))));
    }

    /* actions */
    det.appendChild(h('div', { style: { marginTop: '14px', display: 'flex', gap: '6px', flexWrap: 'wrap' } },
      h('button', {
        onClick: () => {
          if (typeof window.UI.openPlotsStudio === 'function') window.UI.openPlotsStudio(m.norad);
          else window.open(`/api/tle-history/${m.norad}`, '_blank');
        },
        style: btnStyle()
      }, '📊 Plots Studio'),
      h('a', {
        href: `/api/tle-history/${m.norad}`, target: '_blank',
        style: { ...btnStyle(), textDecoration: 'none', display: 'inline-block' }
      }, '📈 TLE History'),
    ));
  }

  /* ─────────────────────────────────────────────────────────
     TAB: CONSTELLATIONS
     ───────────────────────────────────────────────────────── */
  async function renderConstellations() {
    const el = $('#sda-content');
    el.innerHTML = `<div style="color:${C.dim}">Loading constellations...</div>`;
    if (!STATE.constellations) STATE.constellations = await api('/api/constellations');
    const list = STATE.constellations || [];
    el.textContent = '';

    if (list.length === 0) {
      el.innerHTML = `<div style="text-align:center;padding:60px 0;color:${C.dim}">No constellations detected.<br>Scan runs after each TLE refresh.</div>`;
      return;
    }

    const cols = ['Name','Sats','Alt (km)','Inc (°)','Health','RAAN CV','Stale %'];
    const table = h('table', { style: { width: '100%', borderCollapse: 'collapse' } });
    const thead = h('thead');
    const hrow = h('tr', { style: { borderBottom: `1px solid ${C.border}` } });
    cols.forEach(c => hrow.appendChild(h('th', { style: {
      padding: '8px 10px', textAlign: 'left', color: C.dim, fontWeight: 600,
      fontSize: '10px', letterSpacing: '0.8px', textTransform: 'uppercase'
    }}, c)));
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = h('tbody');
    list.forEach(c => {
      const tr = h('tr', { style: { borderBottom: `1px solid ${C.border}` } });
      const td = (content, style) => h('td', { style: { padding: '8px 10px', fontSize: '12px', ...style } },
        typeof content === 'string' ? document.createTextNode(content) : content);

      tr.appendChild(td(c.name, { color: C.text, fontWeight: 600 }));
      tr.appendChild(td(String(c.count || c.members?.length || 0), { color: C.text2 }));
      tr.appendChild(td(String(c.alt || '—'), { color: C.text2 }));
      tr.appendChild(td(`${c.inc || '—'}°`, { color: C.text2 }));
      tr.appendChild(td(badge(c.health, HEALTH_C[c.health] || C.dim), {}));
      const cv = c.raanCV != null ? c.raanCV.toFixed(2) : '—';
      tr.appendChild(td(cv, { color: c.raanCV >= 0.25 ? C.red : c.raanCV >= 0.1 ? C.orange : C.green }));
      const sp = c.stalePct != null ? `${c.stalePct}%` : '—';
      tr.appendChild(td(sp, { color: c.stalePct > 5 ? C.orange : C.text2 }));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    el.appendChild(table);
  }

  /* ─────────────────────────────────────────────────────────
     TAB: SCREENING
     ───────────────────────────────────────────────────────── */
  async function renderScreening() {
    const el = $('#sda-content');
    el.textContent = '';

    /* controls */
    const controls = h('div', { style: { display: 'flex', gap: '8px', marginBottom: '14px', alignItems: 'center', flexWrap: 'wrap' } });

    const select = h('select', { id: 'sda-screening-wl', style: {
      padding: '6px 10px', background: C.surface, border: `1px solid ${C.border2}`,
      borderRadius: '4px', color: C.text2, fontSize: '12px', fontFamily: 'inherit'
    }});
    if (!STATE.watchlists) STATE.watchlists = await api('/api/watchlists');
    (STATE.watchlists || []).forEach(wl => select.appendChild(h('option', { value: wl.name }, wl.name)));
    select.appendChild(h('option', { value: '__catalog__' }, 'Full Catalog'));

    const runBtn = h('button', { id: 'sda-screening-run', style: {
      padding: '6px 14px', background: C.blue, border: 'none', borderRadius: '4px',
      color: '#fff', fontSize: '12px', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit'
    }}, '▶ Run Screening');

    const status = h('span', { id: 'sda-screening-status', style: { fontSize: '11px', color: C.dim } });

    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      runBtn.textContent = '⏳ Analyzing...';
      runBtn.style.opacity = '0.6';
      const wl = select.value;
      const body = wl === '__catalog__'
        ? { hours: 24, screenCatalog: true }
        : { watchlist: wl, hours: 24 };
      try {
        const r = await fetch('/api/screening/run', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        STATE.screening = await r.json();
      } catch { STATE.screening = null; }
      runBtn.disabled = false;
      runBtn.textContent = '▶ Run Screening';
      runBtn.style.opacity = '1';
      renderScreeningResults();
    });

    controls.append(runBtn, select, status);
    el.appendChild(controls);

    /* results container */
    el.appendChild(h('div', { id: 'sda-screening-results' }));

    /* load existing results */
    if (!STATE.screening) STATE.screening = await api('/api/screening/results?limit=50');
    renderScreeningResults();
  }

  function renderScreeningResults() {
    const el = $('#sda-screening-results');
    if (!el) return;
    el.textContent = '';
    const results = (STATE.screening?.results || STATE.screening || []);
    const status = $('#sda-screening-status');
    if (status) status.textContent = `${results.length} pairs found`;

    if (!results.length) {
      el.appendChild(h('div', { style: { color: C.dim, padding: '30px 0', textAlign: 'center' } }, 'No screening results. Click "▶ Run Screening" to analyze.'));
      return;
    }

    results.forEach(s => {
      const rc = RISK_C[Math.min(s.risk || s.riskLevel || 0, 5)];
      const row = h('div', { style: {
        padding: '10px 14px', marginBottom: '4px', background: C.surface,
        borderRadius: '4px', borderLeft: `3px solid ${rc}`, cursor: 'pointer'
      }},
        h('div', { style: { display: 'flex', justifyContent: 'space-between' } },
          h('div', { style: { fontSize: '13px' } },
            h('span', { style: { fontWeight: 600 } }, s.name1 || s.norad1),
            h('span', { style: { color: C.dim, margin: '0 6px' } }, 'vs'),
            h('span', { style: { fontWeight: 600 } }, s.name2 || s.norad2),
          ),
          badge(`RISK ${s.risk || s.riskLevel || 0}`, rc),
        ),
        h('div', { style: { display: 'flex', gap: '20px', marginTop: '5px', fontSize: '11px', color: C.text2 } },
          h('span', null, 'Miss: ', h('b', { style: { color: (s.missKm || s.missDistKm) < 1 ? C.red : C.text2 } }, `${s.missKm || s.missDistKm || '—'} km`)),
          h('span', null, `TCA: ${s.tca || '—'}`),
          h('span', null, 'Pc: ', h('b', { style: { color: s.pc > 1e-5 ? C.red : C.text2 } }, s.pc ? s.pc.toExponential(1) : '—')),
        ),
      );
      row.addEventListener('click', () => showScreeningDetail(s));
      el.appendChild(row);
    });
  }

  function showScreeningDetail(s) {
    const det = $('#sda-detail');
    det.style.display = 'block';
    det.textContent = '';

    det.appendChild(h('div', { style: { fontSize: '14px', fontWeight: 700, marginBottom: '12px' } },
      `${s.name1 || s.norad1} → ${s.name2 || s.norad2}`));

    /* conjunction params */
    det.appendChild(sectionHeader('CONJUNCTION'));
    const params = [
      ['Miss distance', `${s.missKm || s.missDistKm || '—'} km`],
      ['TCA', s.tca || '—'],
      ['Pc', s.pc ? s.pc.toExponential(2) : '—'],
      ['Relative velocity', s.relVelKms ? `${s.relVelKms} km/s` : '—'],
    ];
    params.forEach(([k, v]) => det.appendChild(h('div', { style: {
      display: 'flex', justifyContent: 'space-between', padding: '4px 0',
      borderBottom: `1px solid ${C.border}`, fontSize: '11px'
    }}, h('span', { style: { color: C.dim } }, k), h('span', { style: { color: C.text } }, v))));

    /* RIC frame */
    if (s.ric) {
      det.appendChild(h('div', { style: { height: '12px' } }));
      det.appendChild(sectionHeader('RIC FRAME'));
      const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '8px', marginTop: '8px' } });
      [
        { label: 'Radial', val: s.ric.r, vel: s.ric.vr, approach: s.ric.vr < -0.5 },
        { label: 'In-track', val: s.ric.i, vel: s.ric.vi },
        { label: 'Cross-track', val: s.ric.c, vel: s.ric.vc },
      ].forEach(comp => {
        grid.appendChild(h('div', { style: {
          padding: '10px', background: C.surface, borderRadius: '4px',
          borderTop: `2px solid ${comp.approach ? C.red : C.blue}`
        }},
          h('div', { style: { fontSize: '9px', color: C.dim, letterSpacing: '0.5px', marginBottom: '4px', textTransform: 'uppercase' } }, comp.label),
          h('div', { style: { fontSize: '15px', fontWeight: 700 } }, `${comp.val} km`),
          h('div', { style: { fontSize: '10px', color: C.text2, marginTop: '2px' } }, `${comp.vel} m/s`),
          comp.approach ? badge('APPROACH', C.red) : null,
        ));
      });
      det.appendChild(grid);
    }

    /* export */
    det.appendChild(h('div', { style: { marginTop: '14px' } },
      exportBtn('↓ CDM', `/api/export/cdm/${s.norad1}/${s.norad2}`)));
  }

  /* ─────────────────────────────────────────────────────────
     TAB: SITREP
     ───────────────────────────────────────────────────────── */
  async function renderSitrep() {
    const el = $('#sda-content');
    el.innerHTML = `<div style="color:${C.dim}">Loading SITREP...</div>`;
    STATE.sitrep = await api('/api/sitrep');
    const s = STATE.sitrep;
    el.textContent = '';

    if (!s) {
      el.innerHTML = `<div style="text-align:center;padding:60px 0;color:${C.dim}">No SITREP available.<br>Next generation at 06:00 UTC.</div>`;
      return;
    }

    /* header */
    el.appendChild(h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' } },
      h('div', null,
        h('span', { style: { fontSize: '14px', fontWeight: 700 } }, 'SITREP ORBITAL'),
        h('span', { style: { color: C.dim, fontSize: '11px', marginLeft: '12px' } },
          s.generatedAt ? new Date(s.generatedAt).toUTCString() : (s.date ? new Date(s.date).toUTCString() : '')),
      ),
      s.threatLevel ? badge(s.threatLevel, HEALTH_C[s.threatLevel] || C.orange) : null,
    ));

    /* threat justification banner */
    if (s.reasons && s.reasons.length) {
      const levelColor = s.threatLevel === 'HIGH' ? C.red : s.threatLevel === 'ELEVATED' ? C.orange : C.green;
      const banner = h('div', { style: {
        marginBottom: '14px', padding: '10px 14px', borderRadius: '4px',
        background: levelColor + '12', border: `1px solid ${levelColor}33`,
      }},
        h('div', { style: { fontSize: '9px', fontWeight: 700, color: C.dim, letterSpacing: '1.2px', marginBottom: '6px', textTransform: 'uppercase' } },
          'Threat Justification'),
      );
      for (const r of s.reasons) {
        const rc = r.level === 'HIGH' ? C.red : r.level === 'ELEVATED' ? C.orange : C.green;
        const row = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '3px 0' } },
          badge(r.source, rc),
          h('div', null,
            h('div', { style: { fontSize: '12px', color: C.text } }, r.text),
            r.details && r.details.length
              ? h('div', { style: { fontSize: '11px', color: C.text2, marginTop: '2px' } }, r.details.join(' · '))
              : null,
          ),
        );
        banner.appendChild(row);
      }
      el.appendChild(banner);
    }

    /* sections as cards grid */
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(280px,1fr))', gap: '8px' } });

    const tl = s.tleCatalog;
    const mn = s.maneuvers;
    const rp = s.rpo;
    const co = s.constellations;
    const we = s.weather;
    const fr = s.fragmentation;
    const sc = s.screening;
    const la = s.launches;

    const sections = [
      { title: 'CATALOGUE TLE', lines: tl ? [
        `${(tl.total||0).toLocaleString()} satellites`,
        `${tl.fresh7d||0} fresh (<7d) · ${tl.staleCount||0} stale`,
        tl.lastRefresh ? `Refresh: ${new Date(tl.lastRefresh).toUTCString()}` : 'No refresh yet',
      ] : ['—'] },
      { title: 'MANŒUVRES 24H', alert: (mn?.highSeverity||0) > 0, lines: mn ? [
        `${mn.last24h||0} detected · ${mn.highSeverity||0} HIGH severity`,
        ...(mn.events||[]).slice(0, 3).map(e => `${e.name||e.norad}: Δa=${e.deltaA_km}km`),
      ] : ['—'] },
      { title: 'RPO', alert: (rp?.inspectorAlerts||0) > 0, lines: rp ? [
        `${rp.suspects||0} suspects · ${rp.inspectorAlerts||0} inspector`,
        ...(rp.inspectorNames||[]).slice(0, 2),
      ] : ['—'] },
      { title: 'CONSTELLATIONS', alert: (co?.degraded||0) > 1, lines: co ? [
        `${co.total||0} tracked · ${co.nominal||0} nominal · ${co.degraded||0} degraded`,
        (co.degradedNames||[]).length ? co.degradedNames.join(', ') : '',
      ] : ['—'] },
      { title: 'SPACE WEATHER', alert: we?.alert, lines: we ? [
        `Kp ${we.kpIndex||0} · G${we.scales?.G||0} · S${we.scales?.S||0} · R${we.scales?.R||0}`,
        we.alert ? '⚠ Space weather alert active' : 'Conditions nominales',
      ] : ['—'] },
      { title: 'FRAGMENTATIONS 7J', alert: (fr?.last48h||0) > 0, lines: fr ? [
        `${fr.last7d||0} total · ${fr.last48h||0} in last 48h`,
        ...(fr.events||[]).slice(0, 2).map(e =>
          `${e.parent?.name||'Unknown'}: ${e.debrisCount} debris @ ${e.altMeanKm}km`),
      ] : ['—'] },
      { title: 'SCREENING (Pc)', alert: sc ? (sc.maxPc||0) > 1e-4 : false, lines: sc ? [
        `${sc.pairsScreened||0} pairs screened · ${sc.activeAlerts||0} alert(s)`,
        sc.maxPc > 0 ? `Max Pc: ${sc.maxPc.toExponential(1)}` : 'No critical pairs',
        ...(sc.topPairs||[]).map(p => `${p.name1}/${p.name2}: ${p.pc.toExponential(1)}`),
      ] : ['No screening data'] },
      { title: 'LAUNCHES 48H', lines: la ? [
        `${la.next48h||0} launch(es) planned`,
        ...(la.events||[]).slice(0, 2).map(e => e.name || ''),
      ] : ['—'] },
    ];

    sections.forEach(sec => {
      grid.appendChild(h('div', { style: {
        padding: '12px 14px', background: C.surface, borderRadius: '4px',
        borderLeft: sec.alert ? `3px solid ${C.red}` : `3px solid ${C.border2}`
      }},
        h('div', { style: { fontSize: '10px', fontWeight: 700, color: C.dim, letterSpacing: '1px', marginBottom: '6px' } }, sec.title),
        ...sec.lines.filter(Boolean).map(l => h('div', { style: { fontSize: '12px', color: sec.alert ? C.text : C.text2, lineHeight: '1.6' } }, l)),
      ));
    });
    el.appendChild(grid);

    /* actions */
    el.appendChild(h('div', { style: { display: 'flex', gap: '8px', marginTop: '16px' } },
      h('button', { onClick: async () => {
        await fetch('/api/sitrep/generate', { method: 'POST' });
        renderSitrep();
      }, style: btnStyle() }, '⟳ Force Generate'),
      exportBtn('↓ JSON', '/api/sitrep'),
      h('button', { onClick: () => loadSitrepArchive(), style: btnStyle() }, '📁 Archives (30d)'),
    ));
  }

  async function loadSitrepArchive() {
    const det = $('#sda-detail');
    det.style.display = 'block';
    det.textContent = '';
    det.appendChild(sectionHeader('SITREP ARCHIVE'));
    const data = await api('/api/sitrep/archive');
    if (!data || !data.length) {
      det.appendChild(h('div', { style: { color: C.dim } }, 'No archives'));
      return;
    }
    data.forEach(f => {
      det.appendChild(h('a', {
        href: `/api/sitrep/archive/${f}`, download: f,
        style: { display: 'block', padding: '6px 0', color: C.blue, fontSize: '11px', textDecoration: 'none' }
      }, `📄 ${f}`));
    });
  }

  /* ── shared UI helpers ── */
  function sectionHeader(text) {
    return h('div', { style: {
      fontSize: '10px', fontWeight: 700, color: C.dim, letterSpacing: '1.2px',
      textTransform: 'uppercase', marginBottom: '8px', marginTop: '12px',
      paddingBottom: '4px', borderBottom: `1px solid ${C.border}`
    }}, text);
  }
  function exportBtn(label, href) {
    return h('a', { href, download: '', style: {
      display: 'inline-block', padding: '5px 12px', background: C.surface,
      border: `1px solid ${C.border2}`, borderRadius: '4px', color: C.text2,
      fontSize: '11px', textDecoration: 'none', cursor: 'pointer', fontFamily: 'inherit'
    }}, label);
  }
  function btnStyle() {
    return { padding: '6px 14px', background: C.surface, border: `1px solid ${C.border2}`,
      borderRadius: '4px', color: C.text2, fontSize: '11px', cursor: 'pointer', fontFamily: 'inherit' };
  }

  /* ─────────────────────────────────────────────────────────
     SSE callbacks — called from 08-startup.js
     ───────────────────────────────────────────────────────── */
  function sdaOnManeuver(m) {
    if (!STATE.maneuvers) STATE.maneuvers = [];
    // Dedup: skip if maneuver_alert already added this event (same norad + ts within 1h)
    const exists = STATE.maneuvers.some(
      x => x.norad === m.norad && Math.abs(new Date(x.ts).getTime() - new Date(m.ts).getTime()) < 3_600_000
    );
    if (exists) return;
    STATE.maneuvers.unshift(m);
    // Discrete ticker for non-watchlist maneuvers (info level, not critical)
    if (!m.watchlists?.length) {
      pushTicker('↕', `MANEUVER — ${m.name || m.norad} · Δa=${m.deltaA_km > 0 ? '+' : ''}${m.deltaA_km}km [${m.severity}]`, 'info');
    }
    if (STATE.tab === 'maneuvers') renderManeuvers();
  }

  function sdaOnManeuverAlert(m) {
    if (!STATE.maneuvers) STATE.maneuvers = [];
    STATE.maneuvers.unshift(m);
    pushTicker('⚡', `MANEUVER — ${m.name || m.norad} · Δa=${m.deltaA_km>0?'+':''}${m.deltaA_km}km [${m.severity}]`,
      m.severity === 'HIGH' ? 'critical' : 'warn');
    if (STATE.tab === 'maneuvers') renderManeuvers();
  }

  function sdaOnConstellationUpdate(data) {
    STATE.constellations = data?.constellations || data;
    if (typeof UI.renderConstellationBadge === 'function') UI.renderConstellationBadge(STATE.constellations);
    if (STATE.tab === 'constellations') renderConstellations();
  }

  function sdaOnFragmentation(evt) {
    const who = evt.parent ? evt.parent.name : 'unknown parent';
    pushTicker('💥', `FRAGMENTATION — ${who}, ${evt.debrisCount} debris, alt ~${evt.altMeanKm}km`, 'critical');
  }

  function sdaOnScreeningAlert(conj) {
    pushTicker('📡', `SCREENING — ${conj.name1}/${conj.name2} · Miss ${conj.missDistKm||conj.missKm}km · Risk ${conj.riskLevel||conj.risk}`,
      (conj.riskLevel||conj.risk) >= 4 ? 'critical' : 'warn');
    if (STATE.tab === 'screening') {
      if (!STATE.screening) STATE.screening = { results: [] };
      (STATE.screening.results || []).unshift(conj);
      renderScreeningResults();
    }
  }

  function sdaOnSitrep(sitrep) {
    STATE.sitrep = sitrep;
    if (typeof UI.renderSitrepBadge === 'function') UI.renderSitrepBadge(sitrep.threatLevel, sitrep.reasons);
    const topReason = (sitrep.reasons || []).find(r => r.level === sitrep.threatLevel);
    const reasonText = topReason ? ` — ${topReason.source}: ${topReason.text}` : ` · maneuvers 24h: ${sitrep.maneuvers?.last24h||0}`;
    pushTicker('⬡', `SITREP ${sitrep.threatLevel}${reasonText}`,
      sitrep.threatLevel === 'HIGH' ? 'critical' : 'warn');
    /* update threat badge in header */
    const tb = $('#sda-threat-badge');
    if (tb) { tb.textContent = ''; tb.appendChild(badge(sitrep.threatLevel, HEALTH_C[sitrep.threatLevel] || C.orange)); }
    if (STATE.tab === 'sitrep') renderSitrep();
  }

  /* ── inject CSS ── */
  function injectStyles() {
    if ($('#sda-styles')) return;
    const style = document.createElement('style');
    style.id = 'sda-styles';
    style.textContent = `
      @keyframes sdaPulse { 0%,100%{opacity:1} 50%{opacity:0.5} }
      #sda-overlay * { box-sizing: border-box; }
      #sda-overlay ::-webkit-scrollbar { width: 5px; }
      #sda-overlay ::-webkit-scrollbar-track { background: transparent; }
      #sda-overlay ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.08); border-radius: 3px; }
      #sda-overlay table tr:hover { background: rgba(255,255,255,0.03); }
    `;
    document.head.appendChild(style);
  }

  /* ─────────────────────────────────────────────────────────
     PUBLIC API — exposed on window.UI
     ───────────────────────────────────────────────────────── */
  injectStyles();

  window.UI = window.UI || {};
  window.UI.openSDA = openOverlay;
  window.UI.closeSDA = closeOverlay;
  window.UI.sdaOnManeuver = sdaOnManeuver;
  window.UI.sdaOnManeuverAlert = sdaOnManeuverAlert;
  window.UI.sdaOnConstellationUpdate = sdaOnConstellationUpdate;
  window.UI.sdaOnFragmentation = sdaOnFragmentation;
  window.UI.sdaOnScreeningAlert = sdaOnScreeningAlert;
  window.UI.sdaOnSitrep = sdaOnSitrep;

})();

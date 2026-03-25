'use strict';

// ── UCS Satellite Catalog Browser ────────────────────────────────────────────
(function () {

  // ── State ─────────────────────────────────────────────────────────────────
  let _catalog     = null;  // full array from /api/ucs/catalog (loaded once)
  let _filtered    = [];    // after all active filters
  let _searchIndex = null;  // pre-built _search strings, rebuilt on catalog load
  let _searchTimer = null;  // debounce handle
  let _page        = 0;
  let _sortCol     = 'name';
  let _sortAsc     = true;
  let _detail      = null;  // currently shown entry

  const PAGE_SIZE = 100;
  const LS_KEY = 'orbital_ucs_filters';

  let _f = loadFilters();

  function loadFilters() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { types: [], users: [], orbits: [], q: '', country: '' };
  }
  function saveFilters() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(_f)); } catch (_) {}
  }

  // ── Type & colour config ───────────────────────────────────────────────────
  const TYPE_CFG = [
    { v: 'OPT',    label: 'IMINT OPT',  color: '#4f8ff8' },
    { v: 'SAR',    label: 'IMINT SAR',  color: '#c084fc' },
    { v: 'ELINT',  label: 'ELINT',      color: '#f05353' },
    { v: 'SIGINT', label: 'SIGINT',     color: '#f0bb0e' },
    { v: 'RECON',  label: 'RECON',      color: '#fb8a30' },
    { v: 'MET',    label: 'MET',        color: '#7ee8fa' },
    { v: 'COMM',   label: 'COMM',       color: '#6882a4' },
    { v: 'UNK',    label: 'UNK',        color: '#3d5070' },
  ];
  const TYPE_COLOR = Object.fromEntries(TYPE_CFG.map(t => [t.v, t.color]));

  const USER_CFG = [
    { v: 'MIL',     label: 'Militaire',          color: '#f05353' },
    { v: 'MIL_GOV', label: 'Mil+Gov',             color: '#fb8a30' },
    { v: 'GOV',     label: 'Gouvernement',         color: '#f0bb0e' },
    { v: 'COM',     label: 'Commercial',           color: '#4f8ff8' },
    { v: 'CIV',     label: 'Civil',                color: '#22d464' },
    { v: 'UNK',     label: '?',                    color: '#3d5070' },
  ];
  const USER_COLOR = Object.fromEntries(USER_CFG.map(u => [u.v, u.color]));

  const ORBIT_CFG = ['LEO', 'MEO', 'GEO', 'HEO', 'Elliptical'];

  // ── Modal init ─────────────────────────────────────────────────────────────
  function buildModal() {
    const existing = document.getElementById('ucs-catalog-modal');
    if (existing) return;

    const div = document.createElement('div');
    div.id = 'ucs-catalog-modal';
    div.className = 'ucs-modal hidden';
    div.innerHTML = `
      <div class="ucs-modal-inner">

        <!-- HEADER -->
        <div class="ucs-header">
          <div class="ucs-header-left">
            <span class="ucs-header-icon">📊</span>
            <span class="ucs-header-title">CATALOGUE UCS</span>
            <span class="ucs-count-badge" id="ucs-count">—</span>
          </div>
          <div class="ucs-header-center">
            <div class="ucs-search-wrap">
              <span class="ucs-search-icon">🔍</span>
              <input id="ucs-search" class="ucs-search-input" type="text"
                placeholder="Rechercher nom, pays, mission…"
                oninput="UCS_CAT._onSearch(this.value)" autocomplete="off">
              <button class="ucs-search-clear hidden" id="ucs-search-clear"
                onclick="UCS_CAT._clearSearch()" title="Effacer">✕</button>
            </div>
          </div>
          <div class="ucs-header-right">
            <button class="ucs-close-btn" onclick="UI.closeUCSCatalog()" title="Fermer">✕</button>
          </div>
        </div>

        <!-- STATS BAR -->
        <div class="ucs-stats-bar" id="ucs-stats-bar">
          <div class="ucs-stats-loading">Chargement du catalogue…</div>
        </div>

        <!-- BODY: filters + table + detail -->
        <div class="ucs-body">

          <!-- LEFT: filter panel -->
          <aside class="ucs-filters">

            <div class="ucs-filter-section">
              <div class="ucs-filter-label">TYPE</div>
              <div class="ucs-chips" id="ucs-chips-type"></div>
            </div>

            <div class="ucs-filter-section">
              <div class="ucs-filter-label">UTILISATEURS</div>
              <div class="ucs-chips" id="ucs-chips-users"></div>
            </div>

            <div class="ucs-filter-section">
              <div class="ucs-filter-label">ORBITE</div>
              <div class="ucs-chips" id="ucs-chips-orbit"></div>
            </div>

            <div class="ucs-filter-section">
              <div class="ucs-filter-label">PAYS</div>
              <input id="ucs-country-search" class="ucs-country-input"
                type="text" placeholder="Filtrer pays…"
                oninput="UCS_CAT._onCountrySearch(this.value)">
              <div class="ucs-country-list" id="ucs-country-list"></div>
            </div>

            <button class="ucs-reset-btn" onclick="UCS_CAT._resetFilters()">↺ Réinitialiser</button>

          </aside>

          <!-- CENTER: table -->
          <div class="ucs-table-wrap">
            <table class="ucs-table">
              <thead>
                <tr id="ucs-thead">
                  <th onclick="UCS_CAT._sort('name')"      data-col="name">Satellite <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('country')"   data-col="country">Pays <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('sensorType')"data-col="sensorType">Type <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('userClass')" data-col="userClass">Utilisateurs <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('orbitClass')"data-col="orbitClass">Orbite <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('detailedPurpose')" data-col="detailedPurpose">Mission détaillée <span class="sort-arrow"></span></th>
                  <th onclick="UCS_CAT._sort('launchDate')"data-col="launchDate">Lancement <span class="sort-arrow"></span></th>
                </tr>
              </thead>
              <tbody id="ucs-tbody">
                <tr><td colspan="7" class="ucs-loading">Chargement…</td></tr>
              </tbody>
            </table>
            <div class="ucs-pagination" id="ucs-pagination"></div>
          </div>

          <!-- RIGHT: detail panel -->
          <div class="ucs-detail-panel hidden" id="ucs-detail-panel">
            <button class="ucs-detail-close" onclick="UCS_CAT._closeDetail()">✕</button>
            <div id="ucs-detail-body"></div>
          </div>

        </div>
      </div>`;
    document.body.appendChild(div);
  }

  // ── Search index ──────────────────────────────────────────────────────────
  function _buildSearchIndex(entries) {
    return entries.map(e => ({
      ...e,
      _search: [e.name || '', e.country || '', e.detailedPurpose || '', e.operator || '', e.norad || '']
        .join(' ').toLowerCase(),
    }));
  }

  // ── Data loading ───────────────────────────────────────────────────────────
  async function loadCatalog() {
    try {
      const resp = await fetch('/api/ucs/catalog');
      const json = await resp.json();
      _catalog     = json.entries || [];
      _searchIndex = _buildSearchIndex(_catalog);
      renderStatsBar();
      renderFilterChips();
      renderCountryList();
      applyFiltersAndRender();
    } catch (err) {
      const tb = document.getElementById('ucs-tbody');
      if (tb) tb.innerHTML = `<tr><td colspan="7" class="ucs-loading ucs-error">Erreur: ${err.message}</td></tr>`;
    }
  }

  // ── Filtering ──────────────────────────────────────────────────────────────
  function applyFiltersAndRender() {
    if (!_catalog) return;
    // Use index (has pre-built _search) if available; fall back to raw catalog
    let out = _searchIndex || _catalog;

    if (_f.q) {
      const q = _f.q.toLowerCase();
      out = out.filter(e => (e._search || '').includes(q));
    }
    if (_f.types.length)   out = out.filter(e => _f.types.includes(e.sensorType || 'UNK'));
    if (_f.users.length)   out = out.filter(e => _f.users.includes(e.userClass  || 'UNK'));
    if (_f.orbits.length)  out = out.filter(e => _f.orbits.some(o => (e.orbitClass || '').toUpperCase().includes(o.toUpperCase())));
    if (_f.country) {
      const c = _f.country.toLowerCase();
      out = out.filter(e => (e.country || '').toLowerCase().includes(c));
    }

    // Sort
    out = [...out].sort((a, b) => {
      const va = (a[_sortCol] || '').toLowerCase();
      const vb = (b[_sortCol] || '').toLowerCase();
      if (va < vb) return _sortAsc ? -1 : 1;
      if (va > vb) return _sortAsc ?  1 : -1;
      return 0;
    });

    _filtered = out;
    _page = 0;
    updateCount();
    renderTable();
    updateSortArrows();
    renderFilterChips();
    renderCountryList();
    saveFilters();
  }

  function updateCount() {
    const el = document.getElementById('ucs-count');
    if (el && _catalog) {
      const total = _catalog.length;
      const shown = _filtered.length;
      el.textContent = shown < total ? `${shown} / ${total}` : `${total} sats`;
    }
  }

  // ── Stats bar ──────────────────────────────────────────────────────────────
  function renderStatsBar() {
    const bar = document.getElementById('ucs-stats-bar');
    if (!bar || !_catalog) return;

    const typeCounts = {}, userCounts = {}, orbitCounts = {};
    _catalog.forEach(e => {
      const t = e.sensorType || 'UNK';
      typeCounts[t] = (typeCounts[t] || 0) + 1;
      const u = e.userClass || 'UNK';
      userCounts[u] = (userCounts[u] || 0) + 1;
      const o = (e.orbitClass || '').split('/')[0].trim().toUpperCase() || 'UNK';
      orbitCounts[o] = (orbitCounts[o] || 0) + 1;
    });

    const maxT = Math.max(...Object.values(typeCounts), 1);
    const maxU = Math.max(...Object.values(userCounts), 1);

    bar.innerHTML = `
      <div class="ucs-stats-group">
        <div class="ucs-stats-grouplabel">Type de capteur</div>
        <div class="ucs-stats-items">
          ${TYPE_CFG.map(t => {
            const n = typeCounts[t.v] || 0;
            const pct = Math.max(3, Math.round(n / maxT * 100));
            const active = _f.types.includes(t.v);
            return `<div class="ucs-stat-item${active ? ' active' : ''}"
              onclick="UCS_CAT._toggleType('${t.v}')" title="${t.label}: ${n} satellites">
              <div class="ucs-stat-bar-wrap">
                <div class="ucs-stat-bar" style="width:${pct}%;background:${t.color}${active ? '' : '66'}"></div>
              </div>
              <div class="ucs-stat-row">
                <span class="ucs-stat-label" style="color:${t.color}">${t.v}</span>
                <span class="ucs-stat-cnt">${n}</span>
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
      <div class="ucs-stats-sep"></div>
      <div class="ucs-stats-group">
        <div class="ucs-stats-grouplabel">Utilisateurs</div>
        <div class="ucs-stats-items">
          ${USER_CFG.map(u => {
            const n = userCounts[u.v] || 0;
            if (!n) return '';
            const pct = Math.max(3, Math.round(n / maxU * 100));
            const active = _f.users.includes(u.v);
            return `<div class="ucs-stat-item${active ? ' active' : ''}"
              onclick="UCS_CAT._toggleUser('${u.v}')" title="${u.label}: ${n}">
              <div class="ucs-stat-bar-wrap">
                <div class="ucs-stat-bar" style="width:${pct}%;background:${u.color}${active ? '' : '66'}"></div>
              </div>
              <div class="ucs-stat-row">
                <span class="ucs-stat-label" style="color:${u.color}">${u.label}</span>
                <span class="ucs-stat-cnt">${n}</span>
              </div>
            </div>`;
          }).filter(Boolean).join('')}
        </div>
      </div>
      <div class="ucs-stats-sep"></div>
      <div class="ucs-stats-group">
        <div class="ucs-stats-grouplabel">Orbite</div>
        <div class="ucs-stats-items">
          ${['LEO','MEO','GEO','HEO','ELLIPTICAL'].map(o => {
            const n = orbitCounts[o] || 0;
            if (!n) return '';
            const pct = Math.max(3, Math.round(n / _catalog.length * 100));
            const active = _f.orbits.includes(o);
            return `<div class="ucs-stat-item${active ? ' active' : ''}"
              onclick="UCS_CAT._toggleOrbit('${o}')" title="${o}: ${n}">
              <div class="ucs-stat-bar-wrap">
                <div class="ucs-stat-bar" style="width:${pct}%;background:var(--blue)${active ? '' : '66'}"></div>
              </div>
              <div class="ucs-stat-row">
                <span class="ucs-stat-label">${o}</span>
                <span class="ucs-stat-cnt">${n}</span>
              </div>
            </div>`;
          }).filter(Boolean).join('')}
        </div>
      </div>`;
  }

  // ── Filter chips ───────────────────────────────────────────────────────────
  function renderFilterChips() {
    if (!_catalog) return;

    // Count per type in filtered set (for chip badges)
    const typeCounts = {}, userCounts = {}, orbitCounts = {};
    _filtered.forEach(e => {
      const t = e.sensorType || 'UNK'; typeCounts[t] = (typeCounts[t] || 0) + 1;
      const u = e.userClass   || 'UNK'; userCounts[u] = (userCounts[u] || 0) + 1;
      const o = (e.orbitClass || '').split('/')[0].trim().toUpperCase() || 'UNK';
      orbitCounts[o] = (orbitCounts[o] || 0) + 1;
    });

    const typeEl = document.getElementById('ucs-chips-type');
    if (typeEl) typeEl.innerHTML = TYPE_CFG.map(t => {
      const active = _f.types.includes(t.v);
      const n = typeCounts[t.v] || 0;
      return `<button class="ucs-chip${active ? ' active' : ''}"
        style="--chip-color:${t.color}"
        onclick="UCS_CAT._toggleType('${t.v}')"
        title="${t.label}">
        ${t.label} <span class="ucs-chip-cnt">${n}</span>
      </button>`;
    }).join('');

    const userEl = document.getElementById('ucs-chips-users');
    if (userEl) userEl.innerHTML = USER_CFG.map(u => {
      const n = userCounts[u.v] || 0;
      if (!n && !_f.users.includes(u.v)) return '';
      const active = _f.users.includes(u.v);
      return `<button class="ucs-chip${active ? ' active' : ''}"
        style="--chip-color:${u.color}"
        onclick="UCS_CAT._toggleUser('${u.v}')"
        title="${u.label}">
        ${u.label} <span class="ucs-chip-cnt">${n}</span>
      </button>`;
    }).filter(Boolean).join('');

    const orbitEl = document.getElementById('ucs-chips-orbit');
    if (orbitEl) orbitEl.innerHTML = ['LEO','MEO','GEO','HEO','ELLIPTICAL'].map(o => {
      const n = orbitCounts[o] || 0;
      if (!n && !_f.orbits.includes(o)) return '';
      const active = _f.orbits.includes(o);
      return `<button class="ucs-chip${active ? ' active' : ''}"
        style="--chip-color:var(--blue)"
        onclick="UCS_CAT._toggleOrbit('${o}')">
        ${o} <span class="ucs-chip-cnt">${n}</span>
      </button>`;
    }).filter(Boolean).join('');
  }

  // ── Country list ───────────────────────────────────────────────────────────
  function renderCountryList() {
    const el = document.getElementById('ucs-country-list');
    if (!el || !_catalog) return;

    // Count countries in filtered set
    const countryCounts = {};
    _filtered.forEach(e => {
      if (e.country) countryCounts[e.country] = (countryCounts[e.country] || 0) + 1;
    });
    // Also count in full catalog for the list
    const allCounts = {};
    _catalog.forEach(e => {
      if (e.country) allCounts[e.country] = (allCounts[e.country] || 0) + 1;
    });

    const q = (_f.country || '').toLowerCase();
    const sorted = Object.entries(allCounts).sort((a, b) => b[1] - a[1]);
    const visible = q
      ? sorted.filter(([k]) => k.toLowerCase().includes(q))
      : sorted.slice(0, 20);

    el.innerHTML = visible.map(([country, totalN]) => {
      const n = countryCounts[country] || 0;
      const active = _f.country && _f.country.toLowerCase() === country.toLowerCase();
      return `<div class="ucs-country-row${active ? ' active' : ''}"
        onclick="UCS_CAT._selectCountry('${esc(country)}')">
        <span class="ucs-country-name">${esc(country)}</span>
        <span class="ucs-country-cnt">${n}/${totalN}</span>
      </div>`;
    }).join('') || '<div class="ucs-country-empty">Aucun résultat</div>';
  }

  // ── Table render ───────────────────────────────────────────────────────────
  function renderTable() {
    const tbody = document.getElementById('ucs-tbody');
    if (!tbody) return;

    if (!_catalog) {
      tbody.innerHTML = '<tr><td colspan="7" class="ucs-loading">Chargement…</td></tr>';
      return;
    }

    if (_filtered.length === 0) {
      const qHint = _f.q ? ` pour <em>${esc(_f.q)}</em>` : '';
      const tleLink = _f.q
        ? ` &mdash; <a href="#" style="color:var(--blue)"
            onclick="event.preventDefault();
              if(window.TLE_CAT){
                UI.closeUCSCatalog();
                TLE_CAT.open();
                var inp=document.getElementById('tlec-search');
                if(inp){inp.value='${esc(_f.q)}';inp.dispatchEvent(new Event('input'));}
              }">Rechercher dans le catalogue TLE →</a>`
        : '';
      tbody.innerHTML = `<tr><td colspan="7" class="ucs-loading">
        Aucun satellite UCS${qHint}.${tleLink}</td></tr>`;
      renderPagination();
      return;
    }

    const start = _page * PAGE_SIZE;
    const rows  = _filtered.slice(start, start + PAGE_SIZE);

    tbody.innerHTML = rows.map((e, idx) => {
      const clr = TYPE_COLOR[e.sensorType] || '#3d5070';
      const uClr = USER_COLOR[e.userClass] || '#3d5070';
      const isActive = _detail && _detail.norad === e.norad;
      return `<tr class="ucs-row${isActive ? ' ucs-row-active' : ''}"
        onclick="UCS_CAT._showDetail(${start + idx})">
        <td class="ucs-td-name" title="${esc(e.name)}">${esc(truncate(e.name, 30))}</td>
        <td class="ucs-td-country">${esc(e.country || '—')}</td>
        <td><span class="ucs-type-chip" style="color:${clr};border-color:${clr}40">${e.sensorType || '?'}</span></td>
        <td><span class="ucs-user-chip" style="color:${uClr}">${e.userClass || '—'}</span></td>
        <td>${e.orbitClass || '—'}</td>
        <td class="ucs-td-detail" title="${esc(e.detailedPurpose || '')}">${esc(truncate(e.detailedPurpose || '—', 32))}</td>
        <td class="ucs-td-date">${formatDate(e.launchDate)}</td>
      </tr>`;
    }).join('');

    renderPagination();
  }

  function renderPagination() {
    const el = document.getElementById('ucs-pagination');
    if (!el) return;
    const total = _filtered.length;
    const pages = Math.ceil(total / PAGE_SIZE);
    if (pages <= 1) { el.innerHTML = ''; return; }

    const start = _page * PAGE_SIZE + 1;
    const end   = Math.min((_page + 1) * PAGE_SIZE, total);

    let btns = '';
    if (_page > 0)        btns += `<button class="ucs-page-btn" onclick="UCS_CAT._goPage(${_page-1})">‹ Préc.</button>`;
    btns += `<span class="ucs-page-info">${start}–${end} sur ${total}</span>`;
    if (_page < pages-1) btns += `<button class="ucs-page-btn" onclick="UCS_CAT._goPage(${_page+1})">Suiv. ›</button>`;

    el.innerHTML = btns;
  }

  function updateSortArrows() {
    const ths = document.querySelectorAll('#ucs-thead th[data-col]');
    ths.forEach(th => {
      const col = th.dataset.col;
      const arrow = th.querySelector('.sort-arrow');
      if (!arrow) return;
      if (col === _sortCol) arrow.textContent = _sortAsc ? '▲' : '▼';
      else arrow.textContent = '';
    });
  }

  // ── Detail panel ───────────────────────────────────────────────────────────
  function _showDetail(idx) {
    const e = _filtered[idx];
    if (!e) return;
    _detail = e;
    if (window.SAT_BAR) SAT_BAR.show({ name: e.name, norad: e.norad, sensorType: e.sensorType, country: e.country });

    const panel = document.getElementById('ucs-detail-panel');
    const body  = document.getElementById('ucs-detail-body');
    if (!panel || !body) return;

    // Render immediately with bulk fields, then enrich with full detail (lazy fetch)
    _renderDetailBody(body, e, e);
    panel.classList.remove('hidden');
    renderTable();

    // Fetch full record (adds cospar, contractor, launchSite, comments)
    fetch('/api/ucs/' + encodeURIComponent(e.norad))
      .then(r => r.ok ? r.json() : null)
      .then(full => { if (full && _detail?.norad === e.norad) _renderDetailBody(body, e, full); })
      .catch(() => {});
  }

  function _renderDetailBody(body, e, full) {
    const clr  = TYPE_COLOR[e.sensorType] || '#3d5070';
    const uClr = USER_COLOR[e.userClass] || '#3d5070';
    const isOverhead = window.STATE_CACHE?.overhead?.sats?.some(s => s.satnum == e.norad);

    body.innerHTML = `
      <div class="ucsd-name">${esc(e.name)}</div>
      <div class="ucsd-badges">
        <span class="ucsd-badge" style="color:${clr};border-color:${clr}40">${e.sensorType || '?'}</span>
        <span class="ucsd-badge" style="color:${uClr};border-color:${uClr}40">${e.userClass || '—'}</span>
        ${isOverhead ? '<span class="ucsd-overhead-badge">🛰 OVERHEAD</span>' : ''}
      </div>

      <div class="ucsd-section">IDENTIFICATION</div>
      ${detailRow('NORAD', e.norad)}
      ${detailRow('COSPAR', full.cospar)}
      ${detailRow('Pays', e.country)}
      ${detailRow('Opérateur', e.operator)}
      ${detailRow('Contractant', full.contractor)}

      <div class="ucsd-section">MISSION</div>
      ${detailRow('Objet', e.purpose)}
      ${detailRow('Détail', e.detailedPurpose)}
      ${detailRow('Utilisateurs', e.users)}

      <div class="ucsd-section">ORBITE</div>
      ${detailRow('Classe', e.orbitClass)}
      ${detailRow('Périgée', e.perigee ? e.perigee + ' km' : null)}
      ${detailRow('Apogée', e.apogee ? e.apogee + ' km' : null)}
      ${detailRow('Inclinaison', e.inclination ? e.inclination + '°' : null)}

      <div class="ucsd-section">LANCEMENT</div>
      ${detailRow('Date', e.launchDate)}
      ${detailRow('Site', full.launchSite)}

      ${full.comments ? `
        <div class="ucsd-section">COMMENTAIRES</div>
        <div class="ucsd-comments">${esc(full.comments)}</div>
      ` : ''}

      <div class="ucsd-actions">
        ${e.norad ? `
        <button class="ucsd-action-btn ucsd-action-primary"
          onclick="if(window.PLOTS_STUDIO)PLOTS_STUDIO.open('${e.norad}','${esc(e.name)}')">
          📊 Plots Studio
        </button>
        <button class="ucsd-action-btn"
          onclick="window.open('/orbital?satnum=${e.norad}','_blank')">
          🌐 Voir en 3D
        </button>
        <button class="ucsd-action-btn"
          onclick="UCS_CAT._copyTLE('${e.norad}')">
          📋 Copier TLE
        </button>` : ''}
        <button class="ucsd-action-btn" onclick="UCS_CAT._applyTypeFilter('${e.sensorType}')">
          Filtrer ${e.sensorType} →
        </button>
        <button class="ucsd-action-btn" onclick="UCS_CAT._applyCountryFilter('${esc(e.country)}')">
          Filtrer ${esc(e.country)} →
        </button>
      </div>`;
  }

  function detailRow(label, val) {
    if (!val) return '';
    return `<div class="ucsd-row"><span class="ucsd-label">${esc(label)}</span><span class="ucsd-val">${esc(String(val))}</span></div>`;
  }

  function _closeDetail() {
    _detail = null;
    const panel = document.getElementById('ucs-detail-panel');
    if (panel) panel.classList.add('hidden');
    renderTable();
  }

  // ── Filter toggle handlers ────────────────────────────────────────────────
  function _toggleType(v) {
    const idx = _f.types.indexOf(v);
    if (idx >= 0) _f.types.splice(idx, 1);
    else          _f.types.push(v);
    applyFiltersAndRender();
    renderStatsBar();
  }

  function _toggleUser(v) {
    const idx = _f.users.indexOf(v);
    if (idx >= 0) _f.users.splice(idx, 1);
    else          _f.users.push(v);
    applyFiltersAndRender();
    renderStatsBar();
  }

  function _toggleOrbit(v) {
    const idx = _f.orbits.indexOf(v);
    if (idx >= 0) _f.orbits.splice(idx, 1);
    else          _f.orbits.push(v);
    applyFiltersAndRender();
    renderStatsBar();
  }

  function _onSearch(val) {
    const clearBtn = document.getElementById('ucs-search-clear');
    if (clearBtn) clearBtn.classList.toggle('hidden', !val);
    clearTimeout(_searchTimer);
    _searchTimer = setTimeout(() => {
      _f.q = val;
      applyFiltersAndRender();
    }, 150);
  }

  function _clearSearch() {
    _f.q = '';
    const inp = document.getElementById('ucs-search');
    if (inp) inp.value = '';
    const clearBtn = document.getElementById('ucs-search-clear');
    if (clearBtn) clearBtn.classList.add('hidden');
    applyFiltersAndRender();
  }

  function _onCountrySearch(val) {
    _f.country = val;
    renderCountryList();
    applyFiltersAndRender();
  }

  function _selectCountry(country) {
    if (_f.country && _f.country.toLowerCase() === country.toLowerCase()) {
      _f.country = '';
    } else {
      _f.country = country;
    }
    const inp = document.getElementById('ucs-country-search');
    if (inp) inp.value = _f.country;
    applyFiltersAndRender();
  }

  function _resetFilters() {
    _f = { types: [], users: [], orbits: [], q: '', country: '' };
    const si = document.getElementById('ucs-search');       if (si) si.value = '';
    const ci = document.getElementById('ucs-country-search');if (ci) ci.value = '';
    const cb = document.getElementById('ucs-search-clear'); if (cb) cb.classList.add('hidden');
    applyFiltersAndRender();
    renderStatsBar();
  }

  // Copy TLE for a NORAD ID (fetches from local catalog)
  async function _copyTLE(norad) {
    try {
      const res  = await fetch(`/api/tles/${norad}`);
      if (!res.ok) throw new Error('Not found');
      const sat  = await res.json();
      const text = `${sat.name}\n${sat.line1}\n${sat.line2}`;
      await navigator.clipboard.writeText(text);
    } catch (_) {}
  }

  function _applyTypeFilter(type) {
    if (!_f.types.includes(type)) _f.types.push(type);
    applyFiltersAndRender();
    renderStatsBar();
  }

  function _applyCountryFilter(country) {
    _f.country = country;
    const ci = document.getElementById('ucs-country-search');
    if (ci) ci.value = country;
    applyFiltersAndRender();
  }

  function _sort(col) {
    if (_sortCol === col) _sortAsc = !_sortAsc;
    else { _sortCol = col; _sortAsc = true; }
    applyFiltersAndRender();
  }

  function _goPage(p) {
    _page = p;
    renderTable();
    const wrap = document.querySelector('.ucs-table-wrap');
    if (wrap) wrap.scrollTop = 0;
  }

  // ── Utilities ──────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function truncate(s, n) {
    return s && s.length > n ? s.substring(0, n) + '…' : (s || '');
  }

  function formatDate(d) {
    if (!d) return '—';
    // UCS dates are like "1/1/2019" or "2019-01-01"
    const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return m[3];  // just show year
    const m2 = d.match(/^(\d{4})/);
    if (m2) return m2[1];
    return d.substring(0, 10);
  }

  // ── Public API ─────────────────────────────────────────────────────────────
  window.UCS_CAT = {
    _toggleType,
    _toggleUser,
    _toggleOrbit,
    _onSearch,
    _clearSearch,
    _onCountrySearch,
    _selectCountry,
    _resetFilters,
    _applyTypeFilter,
    _applyCountryFilter,
    _copyTLE,
    _sort,
    _goPage,
    _showDetail,
    _closeDetail,
  };

  UI.openUCSCatalog = function () {
    buildModal();
    const modal = document.getElementById('ucs-catalog-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    if (!_catalog) loadCatalog();
  };

  UI.closeUCSCatalog = function () {
    const modal = document.getElementById('ucs-catalog-modal');
    if (modal) modal.classList.add('hidden');
    if (window.SAT_BAR) SAT_BAR.hide();
  };

  console.log('[17-ucs-catalog] UCS catalog browser ready');
})();

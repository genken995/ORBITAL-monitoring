'use strict';

// ── TLE Catalog Browser ───────────────────────────────────────────────────────
(function () {

  // ── State ─────────────────────────────────────────────────────────────────
  let _catalog     = null;   // { sats:[], meta:{} } — loaded from /api/tles/catalog
  let _filtered    = [];
  let _searchIndex = null;   // pre-built _search strings, rebuilt on catalog load
  let _sortCache   = new Map(); // col_asc_len → sorted array
  let _rowPool     = [];     // reusable <tr> pool (POOL_SIZE rows, created once)
  let _page        = 0;
  let _sortCol     = 'ageHours';
  let _sortAsc     = true;
  let _detail      = null;   // currently shown sat index in _filtered
  let _refreshing  = false;
  let _searchTimer = null;   // debounce handle
  const PAGE_SIZE = 100;
  const LS_KEY    = 'orbital_tle_cat_filters';

  let _f = _loadFilters();
  function _loadFilters() {
    try { const r = localStorage.getItem(LS_KEY); if (r) return JSON.parse(r); } catch (_) {}
    return { types: [], q: '', staleOnly: false };
  }
  function _saveFilters() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(_f)); } catch (_) {}
  }

  // ── Sensor type colours (shared with overhead panel) ──────────────────────
  const TYPE_CFG = [
    { v: 'OPT',    label: 'OPT',    color: '#4f8ff8' },
    { v: 'SAR',    label: 'SAR',    color: '#c084fc' },
    { v: 'RECON',  label: 'RECON',  color: '#fb8a30' },
    { v: 'ELINT',  label: 'ELINT',  color: '#f05353' },
    { v: 'SIGINT', label: 'SIGINT', color: '#f0bb0e' },
    { v: 'NAV',    label: 'NAV',    color: '#22d464' },
    { v: 'MET',    label: 'MET',    color: '#7ee8fa' },
    { v: 'COMM',   label: 'COMM',   color: '#6882a4' },
    { v: 'UNK',    label: 'UNK',    color: '#3d5070' },
  ];
  const TYPE_MAP = Object.fromEntries(TYPE_CFG.map(t => [t.v, t]));

  function _typeColor(t) { return TYPE_MAP[t]?.color || '#3d5070'; }
  function _typeBadge(t) {
    const c = _typeColor(t);
    return `<span class="tlec-type-chip" style="--tc:${c}">${t}</span>`;
  }

  // ── Age display helpers ───────────────────────────────────────────────────
  function _ageLabel(h) {
    if (h === null || h === undefined) return '—';
    if (h < 1)    return `${Math.round(h * 60)}min`;
    if (h < 24)   return `${h.toFixed(1)}h`;
    return `${(h / 24).toFixed(1)}j`;
  }
  function _ageClass(h) {
    if (h === null || h === undefined) return 'tlec-age-unknown';
    if (h <= 24)   return 'tlec-age-fresh';
    if (h <= 48)   return 'tlec-age-ok';
    if (h <= 120)  return 'tlec-age-stale';
    return 'tlec-age-old';
  }

  // ── Quota bar helpers ─────────────────────────────────────────────────────
  function _quotaClass(q) {
    if (!q || q.used === 0) return '';
    if (q.atLimit)   return 'tlec-quota-danger';
    if (q.nearLimit) return 'tlec-quota-warn';
    return 'tlec-quota-ok';
  }

  // ── Modal DOM build ───────────────────────────────────────────────────────
  function _buildModal() {
    if (document.getElementById('tlec-modal')) return;
    const el = document.createElement('div');
    el.id        = 'tlec-modal';
    el.className = 'tlec-modal hidden';
    el.onclick   = e => { if (e.target === el) TLE_CAT.close(); };
    el.innerHTML = `
      <div class="tlec-inner">

        <!-- HEADER -->
        <div class="tlec-header">
          <div class="tlec-header-left">
            <span class="tlec-header-icon">🛰</span>
            <span class="tlec-header-title">CATALOGUE TLE</span>
            <span class="tlec-count-badge" id="tlec-count">—</span>
          </div>
          <div class="tlec-header-center">
            <div class="tlec-search-wrap">
              <span class="tlec-search-icon">🔍</span>
              <input id="tlec-search" class="tlec-search-input" type="text"
                placeholder="Nom, NORAD ID, pays…"
                oninput="TLE_CAT._onSearch(this.value)" autocomplete="off">
              <button class="tlec-search-clear hidden" id="tlec-search-clear"
                onclick="TLE_CAT._clearSearch()">✕</button>
            </div>
          </div>
          <div class="tlec-header-right">
            <button class="tlec-close-btn" onclick="TLE_CAT.close()" aria-label="Fermer">✕</button>
          </div>
        </div>

        <!-- QUOTA + REFRESH BAR -->
        <div class="tlec-toolbar">
          <div class="tlec-quota-wrap" id="tlec-quota-wrap" title="SpaceTrack: requêtes utilisées aujourd'hui">
            <span class="tlec-quota-label">ST</span>
            <div class="tlec-quota-track">
              <div class="tlec-quota-bar" id="tlec-quota-bar"></div>
            </div>
            <span class="tlec-quota-text" id="tlec-quota-text">0/300</span>
          </div>
          <div class="tlec-provider-pills" id="tlec-provider-pills"></div>
          <div class="tlec-refresh-area">
            <div class="tlec-progress-wrap hidden" id="tlec-progress-wrap">
              <div class="tlec-progress-label" id="tlec-progress-label">Chargement…</div>
              <div class="tlec-progress-track">
                <div class="tlec-progress-bar" id="tlec-progress-bar" style="width:0%"></div>
              </div>
            </div>
            <span class="tlec-updated" id="tlec-updated">—</span>
            <button class="tlec-refresh-btn tlec-refresh-ct-btn" id="tlec-refresh-ct-btn"
              onclick="TLE_CAT._refreshCelestrak()" title="Récupérer les TLEs actifs depuis CelesTrak (une fois par jour)">
              ↻ CelesTrak
            </button>
            <button class="tlec-refresh-btn" id="tlec-refresh-btn"
              onclick="TLE_CAT._refreshAll()" title="Forcer le rechargement depuis tous les providers (local + SpaceTrack)">
              ↻ SpaceTrack
            </button>
          </div>
        </div>

        <!-- WARNING (quota) -->
        <div class="tlec-warning hidden" id="tlec-warning">
          ⚠ SpaceTrack quota presque atteint — les requêtes automatiques seront limitées.
        </div>

        <!-- BODY -->
        <div class="tlec-body">

          <!-- LEFT: filters + table -->
          <div class="tlec-main">

            <!-- Filter chips -->
            <div class="tlec-filter-row">
              <div class="tlec-filter-chips" id="tlec-type-chips"></div>
              <label class="tlec-stale-toggle">
                <input type="checkbox" id="tlec-stale-only"
                  onchange="TLE_CAT._onStaleToggle(this.checked)">
                TLEs périmés (&gt;48h)
              </label>
            </div>

            <!-- Stats mini-bars -->
            <div class="tlec-stats-bar" id="tlec-stats-bar"></div>

            <!-- Table -->
            <div class="tlec-table-wrap">
              <table class="tlec-table" id="tlec-table">
                <thead>
                  <tr>
                    <th class="tlec-th sortable" onclick="TLE_CAT._sort('name')">
                      Nom <span class="tlec-sort-ind" id="tlec-si-name"></span></th>
                    <th class="tlec-th sortable" onclick="TLE_CAT._sort('satnum')">
                      NORAD <span class="tlec-sort-ind" id="tlec-si-satnum"></span></th>
                    <th class="tlec-th sortable" onclick="TLE_CAT._sort('sensorType')">
                      Type <span class="tlec-sort-ind" id="tlec-si-sensorType"></span></th>
                    <th class="tlec-th sortable" onclick="TLE_CAT._sort('country')">
                      Pays <span class="tlec-sort-ind" id="tlec-si-country"></span></th>
                    <th class="tlec-th sortable" onclick="TLE_CAT._sort('ageHours')">
                      Âge TLE <span class="tlec-sort-ind" id="tlec-si-ageHours"></span></th>
                    <th class="tlec-th">Màj</th>
                  </tr>
                </thead>
                <tbody id="tlec-tbody"></tbody>
              </table>
            </div>

            <!-- Pagination -->
            <div class="tlec-pagination" id="tlec-pagination"></div>

          </div>

          <!-- RIGHT: detail panel -->
          <div class="tlec-detail" id="tlec-detail">
            <div class="tlec-detail-empty">
              <span style="font-size:2rem">🛰</span><br>
              Cliquez sur un satellite pour voir ses détails
            </div>
          </div>

        </div>
      </div>
    `;
    document.body.appendChild(el);

    // Close on backdrop
    el.addEventListener('click', e => { if (e.target === el) TLE_CAT.close(); });
  }

  // ── Open / close ─────────────────────────────────────────────────────────
  function open() {
    _buildModal();
    document.getElementById('tlec-modal').classList.remove('hidden');
    _attachSSE();
    if (_catalog) {
      _applyFiltersAndRender();
    } else {
      _loadCatalog();
    }
  }

  function close() {
    const m = document.getElementById('tlec-modal');
    if (m) m.classList.add('hidden');
    _detachSSE();
    if (window.SAT_BAR) SAT_BAR.hide();
  }

  // ── SSE progress listener ─────────────────────────────────────────────────
  let _sseSource = null;

  function _attachSSE() {
    if (_sseSource) return;
    try {
      _sseSource = new EventSource('/api/events');
      _sseSource.addEventListener('tleProgress', e => {
        try { _applyProgress(JSON.parse(e.data)); } catch (_) {}
      });
      _sseSource.onerror = () => { _detachSSE(); };
    } catch (_) {}
  }

  function _detachSSE() {
    if (_sseSource) { _sseSource.close(); _sseSource = null; }
  }

  function _applyProgress(d) {
    // If status is stuck busy for >8 min, treat as idle (server may have crashed mid-refresh)
    const ageSec = d.ts ? (Date.now() - d.ts) / 1000 : 0;
    const busy  = ageSec < 480 && ['refreshing', 'fetching', 'parsing', 'saving'].includes(d.status);
    const wrap  = document.getElementById('tlec-progress-wrap');
    const bar   = document.getElementById('tlec-progress-bar');
    const lbl   = document.getElementById('tlec-progress-label');
    const btn   = document.getElementById('tlec-refresh-btn');

    if (wrap) wrap.classList.toggle('hidden', !busy);
    if (busy) {
      const labels = {
        refreshing: 'Initialisation…',
        fetching:   `↓ ${d.source || '…'}`,
        parsing:    '⚙ Analyse…',
        saving:     '💾 Sauvegarde…',
      };
      if (bar) bar.style.width = (d.pct || 0) + '%';
      if (lbl) lbl.textContent = labels[d.status] || '…';
      if (btn) { btn.disabled = true; btn.textContent = '⏳ En cours…'; }
      const ctBtn = document.getElementById('tlec-refresh-ct-btn');
      if (ctBtn) { ctBtn.disabled = true; ctBtn.textContent = '⏳ En cours…'; }
      _refreshing = true;
    } else {
      if (btn) { btn.disabled = false; btn.textContent = '↻ SpaceTrack'; }
      const ctBtn = document.getElementById('tlec-refresh-ct-btn');
      if (ctBtn) { ctBtn.disabled = false; ctBtn.textContent = '↻ CelesTrak'; }
      _refreshing = false;
      if (d.status === 'idle' && d.count > 0) {
        // Refresh completed — reload catalog data
        setTimeout(_loadCatalog, 500);
      }
    }
    if (d.quota) _renderQuota(d.quota);
  }

  // ── Load catalog from API ─────────────────────────────────────────────────
  async function _loadCatalog() {
    try {
      const res  = await fetch('/api/tles/catalog');
      const data = await res.json();
      _catalog     = data;
      _searchIndex = _buildSearchIndex(_catalog.sats || []);
      _sortCache.clear();
      _rowPool = [];  // pool is stale when catalog changes
      _applyFiltersAndRender();
    } catch (e) {
      console.warn('[TLE_CAT] Load failed:', e.message);
    }
  }

  // ── Filters ───────────────────────────────────────────────────────────────
  function _onSearch(q) {
    const clear = document.getElementById('tlec-search-clear');
    if (clear) clear.classList.toggle('hidden', !q.trim());
    clearTimeout(_searchTimer);
    _searchTimer = setTimeout(() => {
      _f.q = q.trim().toLowerCase();
      _page = 0;
      _saveFilters();
      _applyFiltersAndRender();
    }, 150);
  }

  function _clearSearch() {
    _f.q = '';
    const inp   = document.getElementById('tlec-search');
    const clear = document.getElementById('tlec-search-clear');
    if (inp)   inp.value = '';
    if (clear) clear.classList.add('hidden');
    _page = 0;
    _saveFilters();
    _applyFiltersAndRender();
  }

  function _onStaleToggle(v) {
    _f.staleOnly = v;
    _page = 0;
    _saveFilters();
    _applyFiltersAndRender();
  }

  function _toggleType(t) {
    const idx = _f.types.indexOf(t);
    if (idx >= 0) _f.types.splice(idx, 1);
    else          _f.types.push(t);
    _page = 0;
    _saveFilters();
    _applyFiltersAndRender();
  }

  function _sort(col) {
    if (_sortCol === col) _sortAsc = !_sortAsc;
    else { _sortCol = col; _sortAsc = (col === 'ageHours'); }
    _applyFiltersAndRender();
  }

  // ── Search index ──────────────────────────────────────────────────────────
  // Built once when catalog loads. Each sat gets a pre-lowercased _search string
  // covering name, NORAD, country, purpose, detail, operator — one .includes()
  // per satellite instead of 4–6 separate .toLowerCase() calls per keystroke.
  function _buildSearchIndex(sats) {
    return sats.map(s => ({
      ...s,
      _search: [s.name, s.satnum, s.country || '', s.ucsPurpose || '', s.ucsDetailed || '', s.operator || '']
        .join(' ').toLowerCase(),
    }));
  }

  // ── Stable sort with LRU cache ────────────────────────────────────────────
  // Avoids re-sorting the same (col, dir, length) combination on every render.
  function _sortedFiltered(arr, col, asc) {
    const key = `${col}_${asc ? 1 : 0}_${arr.length}`;
    if (_sortCache.has(key)) return _sortCache.get(key);
    const sorted = [...arr].sort((a, b) => {
      let va = a[col], vb = b[col];
      if (va === null || va === undefined) va = asc ? Infinity : -Infinity;
      if (vb === null || vb === undefined) vb = asc ? Infinity : -Infinity;
      if (typeof va === 'string') va = va.toLowerCase();
      if (typeof vb === 'string') vb = vb.toLowerCase();
      if (va < vb) return asc ? -1 :  1;
      if (va > vb) return asc ?  1 : -1;
      return 0;
    });
    _sortCache.set(key, sorted);
    if (_sortCache.size > 20) _sortCache.delete(_sortCache.keys().next().value);
    return sorted;
  }

  // ── Filter + render pipeline ──────────────────────────────────────────────
  function _applyFiltersAndRender() {
    if (!_catalog) return;
    const { meta } = _catalog;

    // Use pre-built search index when available (built in _loadCatalog)
    const pool = _searchIndex || _catalog.sats;

    // Filter — single .includes() on pre-lowercased _search string (zero allocs)
    _filtered = pool.filter(s => {
      if (_f.types.length && !_f.types.includes(s.sensorType)) return false;
      if (_f.staleOnly && (s.ageHours === null || s.ageHours <= 48)) return false;
      if (_f.q && !(s._search || '').includes(_f.q)) return false;
      return true;
    });

    // Sort — cached: same (col, dir, length) reuses previous result
    _filtered = _sortedFiltered(_filtered, _sortCol, _sortAsc);

    _renderHeader(meta);
    _renderStatsBar(_catalog.sats, meta);
    _renderTypeChips(_catalog.sats);
    _renderTable();
    _renderPagination();
    _renderProviderPills(meta);
    if (meta.quota) _renderQuota(meta.quota);
    _renderUpdated(meta.updatedAt);
    _applyProgress(meta.refresh || { status: 'idle' });
  }

  function _renderHeader(meta) {
    const el = document.getElementById('tlec-count');
    if (el) el.textContent = `${_filtered.length.toLocaleString()} / ${(meta?.count || 0).toLocaleString()} satellites`;
  }

  function _renderStatsBar(sats, meta) {
    const el = document.getElementById('tlec-stats-bar');
    if (!el || !meta?.typeDist) return;
    const total = meta.count || 1;
    const order = ['OPT','SAR','RECON','ELINT','SIGINT','NAV','MET','COMM','UNK'];
    el.innerHTML = order.map(t => {
      const cnt = meta.typeDist[t] || 0;
      if (!cnt) return '';
      const pct  = (cnt / total * 100).toFixed(1);
      const col  = _typeColor(t);
      const active = _f.types.includes(t) ? ' tlec-sb-active' : '';
      return `<div class="tlec-sb-item${active}" style="--tc:${col};--tw:${pct}%"
        onclick="TLE_CAT._toggleType('${t}')" title="${t}: ${cnt} (${pct}%)">
        <div class="tlec-sb-bar"></div>
        <span class="tlec-sb-label">${t}</span>
        <span class="tlec-sb-cnt">${cnt}</span>
      </div>`;
    }).join('');
  }

  function _renderTypeChips(sats) {
    const el = document.getElementById('tlec-type-chips');
    if (!el) return;
    const counts = {};
    for (const s of (sats || [])) counts[s.sensorType] = (counts[s.sensorType] || 0) + 1;
    const allActive = !_f.types.length;
    el.innerHTML = `<button class="tlec-chip${allActive ? ' active' : ''}"
      onclick="TLE_CAT._clearTypes()">ALL <span class="tlec-chip-cnt">${(sats||[]).length}</span></button>` +
      TYPE_CFG.map(({ v, label, color }) => {
        const cnt    = counts[v] || 0;
        const active = _f.types.includes(v) ? ' active' : '';
        const empty  = cnt === 0 ? ' empty' : '';
        return `<button class="tlec-chip${active}${empty}" style="--tc:${color}"
          onclick="TLE_CAT._toggleType('${v}')">
          ${label} <span class="tlec-chip-cnt">${cnt}</span>
        </button>`;
      }).join('');

    // Restore stale checkbox state
    const cb = document.getElementById('tlec-stale-only');
    if (cb) cb.checked = !!_f.staleOnly;
    // Restore search
    const si = document.getElementById('tlec-search');
    if (si && !si.value && _f.q) {
      si.value = _f.q;
      document.getElementById('tlec-search-clear')?.classList.toggle('hidden', !_f.q);
    }
  }

  function _clearTypes() {
    _f.types = [];
    _page    = 0;
    _saveFilters();
    _applyFiltersAndRender();
  }

  function _renderTable() {
    const tbody = document.getElementById('tlec-tbody');
    if (!tbody) return;

    // Sort indicators
    ['name','satnum','sensorType','country','ageHours'].forEach(col => {
      const el = document.getElementById(`tlec-si-${col}`);
      if (el) el.textContent = _sortCol === col ? (_sortAsc ? '↑' : '↓') : '';
    });

    const start = _page * PAGE_SIZE;
    const rows  = _filtered.slice(start, start + PAGE_SIZE);

    if (!rows.length) {
      _rowPool = [];  // pool is stale — will be rebuilt on next non-empty render
      const hasTypeFilter = _f.types.length > 0;
      const hint = hasTypeFilter
        ? ` — <a href="#" style="color:var(--blue)" onclick="event.preventDefault();TLE_CAT._clearTypes()">voir tous les types</a>`
        : (_f.staleOnly ? ' — <a href="#" style="color:var(--blue)" onclick="event.preventDefault();TLE_CAT._onStaleToggle(false)">désactiver filtre périmés</a>' : '');
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:24px;color:#4a5568">
        Aucun satellite trouvé${hint}</td></tr>`;
      return;
    }

    // Ensure row pool exists (rebuild if stale, e.g. after empty result cleared tbody)
    if (_rowPool.length !== PAGE_SIZE) {
      tbody.innerHTML = '';
      _rowPool = [];
      for (let i = 0; i < PAGE_SIZE; i++) {
        const tr = document.createElement('tr');
        tr.className = 'tlec-row';
        for (let j = 0; j < 6; j++) tr.appendChild(document.createElement('td'));
        tbody.appendChild(tr);
        _rowPool.push(tr);
      }
    }

    // Update existing rows in-place (textContent, no innerHTML allocation per row)
    for (let i = 0; i < PAGE_SIZE; i++) {
      const tr = _rowPool[i];
      if (i < rows.length) {
        const s      = rows[i];
        const selIdx = start + i;
        tr.style.display = '';
        tr.className = `tlec-row${_detail === selIdx ? ' tlec-row-sel' : ''}`;
        tr.onclick   = () => TLE_CAT._showDetail(selIdx);

        const tds = tr.children;
        tds[0].className = 'tlec-td tlec-td-name'; tds[0].title = s.name; tds[0].textContent = s.name;
        tds[1].className = 'tlec-td tlec-td-norad'; tds[1].textContent = s.satnum;
        tds[2].className = 'tlec-td'; tds[2].innerHTML = _typeBadge(s.sensorType);
        tds[3].className = 'tlec-td tlec-td-country'; tds[3].textContent = s.country || '—';
        tds[4].className = 'tlec-td tlec-td-age';
        tds[4].innerHTML = `<span class="${_ageClass(s.ageHours)}">${_ageLabel(s.ageHours)}</span>`;
        tds[5].className = 'tlec-td tlec-td-action';
        tds[5].innerHTML = '<button class="tlec-upd-btn" title="Mettre à jour depuis SpaceTrack">↻</button>';
        tds[5].querySelector('button').onclick = (e) => {
          e.stopPropagation();
          TLE_CAT._updateOne(s.satnum, s.name);
        };
      } else {
        tr.style.display = 'none';
      }
    }
  }

  function _renderPagination() {
    const el    = document.getElementById('tlec-pagination');
    if (!el) return;
    const total = _filtered.length;
    const pages = Math.ceil(total / PAGE_SIZE);
    if (pages <= 1) { el.innerHTML = ''; return; }

    let html = '';
    const range = 2;
    for (let p = 0; p < pages; p++) {
      if (p === 0 || p === pages - 1 || Math.abs(p - _page) <= range) {
        html += `<button class="tlec-page-btn${p === _page ? ' active' : ''}"
          onclick="TLE_CAT._goPage(${p})">${p + 1}</button>`;
      } else if (Math.abs(p - _page) === range + 1) {
        html += `<span class="tlec-page-dots">…</span>`;
      }
    }
    const start = _page * PAGE_SIZE + 1;
    const end   = Math.min((_page + 1) * PAGE_SIZE, total);
    el.innerHTML = `<span class="tlec-page-info">${start}–${end} sur ${total}</span>` + html;
  }

  function _goPage(p) {
    _page   = p;
    _detail = null;
    _renderTable();
    _renderPagination();
    document.getElementById('tlec-detail').innerHTML = `<div class="tlec-detail-empty">
      <span style="font-size:2rem">🛰</span><br>Cliquez sur un satellite</div>`;
    document.querySelector('.tlec-table-wrap')?.scrollTo(0, 0);
  }

  function _renderProviderPills(meta) {
    const el = document.getElementById('tlec-provider-pills');
    if (!el || !meta?.providers) return;
    el.innerHTML = meta.providers
      .filter(p => p.enabled)
      .map(p => `<span class="tlec-pill-provider">${p.key} ×${p.weight.toFixed(2)}</span>`)
      .join('');
  }

  function _renderQuota(q) {
    const bar  = document.getElementById('tlec-quota-bar');
    const txt  = document.getElementById('tlec-quota-text');
    const wrap = document.getElementById('tlec-quota-wrap');
    const warn = document.getElementById('tlec-warning');
    if (!q) return;
    if (bar)  {
      bar.style.width     = q.pct + '%';
      bar.className       = 'tlec-quota-bar ' + _quotaClass(q);
    }
    if (txt)  txt.textContent = `${q.used}/${q.limit}`;
    if (wrap) wrap.className  = 'tlec-quota-wrap ' + _quotaClass(q);
    if (warn) warn.classList.toggle('hidden', !(q.nearLimit && q.used > 0));
  }

  function _renderUpdated(at) {
    const el = document.getElementById('tlec-updated');
    if (!el || !at) return;
    const h = Math.round((Date.now() - new Date(at).getTime()) / 3_600_000 * 10) / 10;
    el.textContent = `Màj il y a ${h < 1 ? Math.round(h * 60) + 'min' : h + 'h'}`;
  }

  // ── Detail panel ─────────────────────────────────────────────────────────
  function _showDetail(idx) {
    _detail     = idx;
    const s     = _filtered[idx];
    if (!s) return;
    if (window.SAT_BAR) SAT_BAR.show(s);
    const el    = document.getElementById('tlec-detail');
    if (!el) return;

    const col   = _typeColor(s.sensorType);
    const ageH  = _ageLabel(s.ageHours);
    const ageC  = _ageClass(s.ageHours);

    el.innerHTML = `
      <div class="tlec-det-header" style="border-left: 4px solid ${col}">
        <div class="tlec-det-name">${s.name}</div>
        <div class="tlec-det-norad">NORAD ${s.satnum}</div>
        ${_typeBadge(s.sensorType)}
      </div>

      <div class="tlec-det-grid">
        <div class="tlec-det-row"><span>Pays</span><strong>${s.country || '—'}</strong></div>
        ${s.operator   ? `<div class="tlec-det-row"><span>Opérateur</span><strong>${s.operator}</strong></div>` : ''}
        <div class="tlec-det-row"><span>Âge TLE</span>
          <strong class="${ageC}">${ageH}</strong></div>
        ${s.epochMs    ? `<div class="tlec-det-row"><span>Époque</span>
          <strong>${new Date(s.epochMs).toISOString().replace('T',' ').slice(0,16)} UTC</strong></div>` : ''}
        ${s.ucsPurpose ? `<div class="tlec-det-row"><span>Mission UCS</span><strong>${s.ucsPurpose}</strong></div>` : ''}
        ${s.ucsDetailed? `<div class="tlec-det-row"><span>Détail</span><strong>${s.ucsDetailed}</strong></div>` : ''}
        ${s.userClass  ? `<div class="tlec-det-row"><span>Utilisateurs</span><strong>${s.userClass}</strong></div>` : ''}
      </div>

      <div class="tlec-det-tle-label">Éléments TLE</div>
      <div class="tlec-det-tle">
        <div class="tlec-tle-line">${s.name}</div>
        <div class="tlec-tle-line">${s.line1 || '—'}</div>
        <div class="tlec-tle-line">${s.line2 || '—'}</div>
      </div>

      <div class="tlec-det-actions">
        <button class="tlec-det-btn tlec-det-btn-primary" id="tlec-det-upd-btn"
          onclick="TLE_CAT._updateOne('${s.satnum}','${s.name.replace(/'/g,'\\\'')}')"
          title="Requête individuelle SpaceTrack (compte sur le quota)">
          ↻ Mettre à jour (SpaceTrack)
        </button>
        <button class="tlec-det-btn"
          onclick="TLE_CAT._copy3LE('${s.satnum}')"
          title="Copier TLE dans le presse-papiers">
          📋 Copier TLE
        </button>
        <button class="tlec-det-btn"
          onclick="window.open('/orbital?satnum=${s.satnum}','_blank')"
          title="Visualiser dans Orbital Mechanics Explorer">
          🌐 Voir en 3D
        </button>
        <button class="tlec-det-btn"
          onclick="ALT_PLOT.open('${s.satnum}','${s.name.replace(/'/g,'\\\'')}')"
          title="Évolution d'altitude (historique TLE)">
          📈 Évolution altitude
        </button>
        <button class="tlec-det-btn"
          onclick="PLOTS_STUDIO.open('${s.satnum}','${s.name.replace(/'/g,'\\\'')}')"
          title="Plots Studio — tous les paramètres orbitaux">
          📊 Plots Studio
        </button>
      </div>
      <div class="tlec-det-status" id="tlec-det-status"></div>
    `;

    // Highlight selected row
    document.querySelectorAll('.tlec-row').forEach((r, i) => {
      r.classList.toggle('tlec-row-sel', i === (idx % PAGE_SIZE));
    });
  }

  // ── Single-satellite update ───────────────────────────────────────────────
  async function _updateOne(satnum, name) {
    const statusEl = document.getElementById('tlec-det-status');
    const btn      = document.getElementById('tlec-det-upd-btn');

    // Check quota first
    const status = await fetch('/api/tles/status').then(r => r.json()).catch(() => null);
    if (status?.quota?.atLimit) {
      if (statusEl) {
        statusEl.textContent = `✗ Quota SpaceTrack atteint (${status.quota.used}/300 aujourd'hui)`;
        statusEl.className   = 'tlec-det-status error';
      }
      return;
    }
    if (status?.quota?.nearLimit) {
      // Show quota warning in detail status
      if (statusEl) {
        statusEl.textContent = `⚠ Quota proche : ${status.quota.used}/300 — Continuer quand même ?`;
        statusEl.className   = 'tlec-det-status warn';
        // Replace button with confirm
        if (btn) {
          btn.textContent = '⚠ Confirmer màj';
          btn.onclick = () => _doUpdateOne(satnum, name);
        }
        return;
      }
    }
    await _doUpdateOne(satnum, name);
  }

  async function _doUpdateOne(satnum, name) {
    const statusEl = document.getElementById('tlec-det-status');
    const btn      = document.getElementById('tlec-det-upd-btn');
    if (statusEl) { statusEl.textContent = `↓ Connexion SpaceTrack…`; statusEl.className = 'tlec-det-status info'; }
    if (btn)      { btn.disabled = true; }

    // Progress label cycles while waiting (session auth can take a few seconds)
    const _phases = ['↓ Connexion SpaceTrack…', '↓ Authentification…', `↓ NORAD ${satnum}…`];
    let _phaseIdx = 0;
    const _phaseTimer = setInterval(() => {
      _phaseIdx = Math.min(_phaseIdx + 1, _phases.length - 1);
      if (statusEl && statusEl.className === 'tlec-det-status info') {
        statusEl.textContent = _phases[_phaseIdx];
      }
    }, 3000);

    try {
      const res  = await fetch('/api/tles/fetch-norad', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ norad: satnum }),
      });
      clearInterval(_phaseTimer);
      const data = await res.json();
      if (data.ok) {
        if (statusEl) { statusEl.textContent = `✓ ${data.sat.name} mis à jour`; statusEl.className = 'tlec-det-status ok'; }
        setTimeout(_loadCatalog, 800);
      } else {
        if (statusEl) { statusEl.textContent = `✗ ${data.message}`; statusEl.className = 'tlec-det-status error'; }
      }
    } catch (e) {
      clearInterval(_phaseTimer);
      if (statusEl) { statusEl.textContent = `✗ ${e.message}`; statusEl.className = 'tlec-det-status error'; }
    } finally {
      clearInterval(_phaseTimer);
      if (btn) { btn.disabled = false; btn.textContent = '↻ Mettre à jour (SpaceTrack)'; btn.onclick = () => TLE_CAT._updateOne(satnum, name); }
    }
  }

  // ── Refresh from CelesTrak (manual force) ────────────────────────────────
  async function _refreshCelestrak() {
    if (_refreshing) return;
    const btn = document.getElementById('tlec-refresh-ct-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ CelesTrak…'; }
    _refreshing = true;
    try {
      const res  = await fetch('/api/tles/refresh-celestrak', { method: 'POST' });
      const data = await res.json();
      if (!data.ok) {
        if (btn) { btn.disabled = false; btn.textContent = '↻ CelesTrak'; }
        _refreshing = false;
        return;
      }
      _pollRefreshStatus();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = '↻ CelesTrak'; }
      _refreshing = false;
    }
  }

  // ── Refresh all ───────────────────────────────────────────────────────────
  async function _refreshAll() {
    if (_refreshing) return;
    const btn = document.getElementById('tlec-refresh-btn');

    // Immediate visual feedback before any async work
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Vérification…'; }

    try {
      const status = await fetch('/api/tles/status').then(r => r.json()).catch(() => null);
      if (status?.quota?.atLimit) {
        if (btn) { btn.disabled = false; btn.textContent = '↻ Refresh tous'; btn.title = `Quota atteint: ${status.quota.used}/300`; }
        _renderQuota(status.quota);
        document.getElementById('tlec-warning')?.classList.remove('hidden');
        return;
      }

      if (btn) btn.textContent = '⏳ En cours…';
      _refreshing = true;

      const res  = await fetch('/api/tles/refresh', { method: 'POST' });
      const data = await res.json();
      if (!data.ok) {
        if (btn) { btn.disabled = false; btn.textContent = '↻ Refresh tous'; btn.title = data.reason || data.message || 'Erreur'; }
        _refreshing = false;
        return;
      }
      // Server is doing work async — poll status every 1.5s until idle
      _pollRefreshStatus();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = '↻ SpaceTrack'; }
      _refreshing = false;
    }
  }

  // Poll /api/tles/status until the refresh completes (fallback when SSE drops)
  let _pollTimer = null;
  function _pollRefreshStatus() {
    if (_pollTimer) clearInterval(_pollTimer);
    let polls = 0;
    _pollTimer = setInterval(async () => {
      polls++;
      try {
        const st = await fetch('/api/tles/status').then(r => r.json());
        const d  = st.refresh || { status: 'idle' };
        _applyProgress(d);
        if (st.quota) _renderQuota(st.quota);
        const busy = ['refreshing', 'fetching', 'parsing', 'saving'].includes(d.status);
        if (!busy || polls >= 60) {       // 60 × 1.5s = 90s hard timeout
          clearInterval(_pollTimer);
          _pollTimer = null;
        }
      } catch (_) {
        clearInterval(_pollTimer);
        _pollTimer = null;
        const btn = document.getElementById('tlec-refresh-btn');
        if (btn) { btn.disabled = false; btn.textContent = '↻ SpaceTrack'; }
        const ctBtn = document.getElementById('tlec-refresh-ct-btn');
        if (ctBtn) { ctBtn.disabled = false; ctBtn.textContent = '↻ CelesTrak'; }
        _refreshing = false;
      }
    }, 1500);
  }

  // ── Copy TLE to clipboard ─────────────────────────────────────────────────
  async function _copy3LE(satnum) {
    const s = _catalog?.sats?.find(x => x.satnum === satnum);
    if (!s) return;
    const text = `${s.name}\n${s.line1}\n${s.line2}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {}
  }

  // ── Public API ────────────────────────────────────────────────────────────
  window.TLE_CAT = {
    open,
    close,
    _onSearch,
    _clearSearch,
    _onStaleToggle,
    _toggleType,
    _clearTypes,
    _sort,
    _goPage,
    _showDetail,
    _updateOne,
    _refreshAll,
    _refreshCelestrak,
    _copy3LE,
  };

  UI.openTLECatalog = open;

  console.log('[18-tle-catalog] TLE catalog ready');
})();

// ── Shared Satellite Action Bar ───────────────────────────────────────────────
// Shown at the bottom of any overlay when a satellite is selected.
// Call SAT_BAR.show(sat) from any module; SAT_BAR.hide() to dismiss.
(function () {
  const TYPE_COLORS = {
    OPT:'#4f8ff8',SAR:'#c084fc',RECON:'#fb8a30',ELINT:'#f05353',
    SIGINT:'#f0bb0e',NAV:'#22d464',MET:'#7ee8fa',COMM:'#6882a4',UNK:'#3d5070',
  };

  function _getOrCreate() {
    let bar = document.getElementById('sat-action-bar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'sat-action-bar';
    bar.style.cssText = `
      display:none;position:fixed;bottom:0;left:0;right:0;z-index:1100;
      background:#0a0e1a;border-top:1px solid rgba(255,255,255,0.10);
      padding:6px 16px;display:none;align-items:center;gap:10px;
      font-family:'JetBrains Mono','SF Mono',monospace;font-size:11px;
      color:#e2e8f0;flex-wrap:wrap;min-height:36px;`;
    document.body.appendChild(bar);
    return bar;
  }

  function show(sat) {
    const bar = _getOrCreate();
    const col  = TYPE_COLORS[sat.sensorType] || '#3d5070';
    const norad = sat.norad || sat.satnum || '';

    bar.innerHTML = `
      <span style="font-weight:700;color:#e2e8f0;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"
        title="${(sat.name||'').replace(/"/g,'&quot;')}">${sat.name || '—'}</span>
      <span style="color:#475569">#${norad}</span>
      ${sat.sensorType ? `<span style="color:${col};border:1px solid ${col}44;padding:1px 6px;border-radius:3px">${sat.sensorType}</span>` : ''}
      ${sat.country ? `<span style="color:#64748b">${sat.country}</span>` : ''}
      <span style="flex:1"></span>
      ${norad ? `
        <button id="satbar-plot-btn"  style="${_btnStyle('#4f8ff8')}">📊 Plots</button>
        <button id="satbar-3d-btn"    style="${_btnStyle('#22d464')}">🌐 3D</button>
        <button id="satbar-tle-btn"   style="${_btnStyle('#94a3b8')}">📋 TLE</button>
      ` : ''}
      <button id="satbar-close-btn" style="background:none;border:none;color:#475569;font-size:14px;cursor:pointer;padding:2px 6px">✕</button>
    `;

    if (norad) {
      bar.querySelector('#satbar-plot-btn')?.addEventListener('click', () => {
        if (window.PLOTS_STUDIO) PLOTS_STUDIO.open(norad, sat.name);
      });
      bar.querySelector('#satbar-3d-btn')?.addEventListener('click', () => {
        window.open(`/orbital?satnum=${norad}`, '_blank');
      });
      bar.querySelector('#satbar-tle-btn')?.addEventListener('click', async () => {
        try {
          const s = await fetch(`/api/tles/${norad}`).then(r => r.json());
          await navigator.clipboard.writeText(`${s.name}\n${s.line1}\n${s.line2}`);
        } catch (_) {}
      });
    }
    bar.querySelector('#satbar-close-btn')?.addEventListener('click', hide);

    bar.style.display = 'flex';
  }

  function hide() {
    const bar = document.getElementById('sat-action-bar');
    if (bar) bar.style.display = 'none';
  }

  function _btnStyle(color) {
    return `padding:3px 10px;background:${color}22;border:1px solid ${color}44;border-radius:3px;
      color:${color};font-size:10px;font-weight:600;cursor:pointer;
      font-family:inherit;white-space:nowrap;`;
  }

  window.SAT_BAR = { show, hide };
})();

'use strict';

// ── Operational history log ──────────────────────────────────────────────────
(function () {

  const TYPE_ICON = {
    provider_ok:     '✓',
    provider_error:  '✗',
    provider_warn:   '⚠',
    rpo_scan:        '🔭',
    tles_loaded:     '📡',
    overhead_start:  '🛰',
    overhead_update: '🛰',
    conjunction:     '⚡',
    launch_active:   '🚀',
    snapshot:        '📸',
    system:          '⬡',
  };

  let _lastEventTs = null;  // timestamp of most recent rendered event
  let _liveTimer   = null;

  // ── Fetch & render ─────────────────────────────────────────────────────────

  async function fetchAndRender() {
    try {
      const data  = await fetch('/api/history?limit=200').then(r => r.json());
      const events = (data.events || []).slice().reverse(); // newest first
      render(events);
      updateLiveIndicator(true);
    } catch (_) {
      updateLiveIndicator(false);
    }
  }

  function render(events) {
    const list = document.getElementById('opslog-list');
    const countEl = document.getElementById('opslog-count');
    if (!list) return;

    if (countEl) countEl.textContent = events.length;

    if (events.length === 0) {
      list.innerHTML = '<div class="empty-state">Aucun événement enregistré</div>';
      return;
    }

    list.innerHTML = events.map(ev => {
      const ts   = formatTs(ev.ts);
      const icon = TYPE_ICON[ev.type] || '·';
      const msg  = esc(String(ev.message || ev.type || ''));
      return `<div class="opslog-event" title="${ev.ts}">
        <span class="opslog-ts">${ts}</span>
        <span class="opslog-icon">${icon}</span>
        <span class="opslog-msg ${ev.type || ''}">${msg}</span>
      </div>`;
    }).join('');

    // Track last event for live indicator
    if (events.length > 0) _lastEventTs = events[0].ts;
  }

  // ── Live indicator ─────────────────────────────────────────────────────────

  function updateLiveIndicator(success) {
    const el = document.getElementById('opslog-live');
    if (!el) return;
    if (success) {
      el.textContent = 'LIVE';
      el.className = 'opslog-live';
    }
  }

  // Tick live indicator — stale if last fetch > 60s ago
  let _lastFetchTs = 0;
  function tickLive() {
    const el = document.getElementById('opslog-live');
    if (!el) return;
    const age = Date.now() - _lastFetchTs;
    if (age > 60_000) {
      el.className = 'opslog-live stale';
    }
  }

  // ── Time helpers ───────────────────────────────────────────────────────────

  function formatTs(ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toISOString().slice(11, 19); // HH:MM:SS
    } catch (_) { return ts.slice(0, 8); }
  }

  function esc(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  UI.exportOpsLog = function (format) {
    const url = `/api/history/export?format=${format}&limit=800`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';  // server sets Content-Disposition filename
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // ── Public API ─────────────────────────────────────────────────────────────

  UI.refreshOpsLog = function () {
    _lastFetchTs = Date.now();
    fetchAndRender();
  };

  // ── Startup ────────────────────────────────────────────────────────────────

  UI.refreshOpsLog();
  setInterval(UI.refreshOpsLog, 30_000);
  setInterval(tickLive, 10_000);

  // Refresh on status update (new events may have been added)
  window.addEventListener('orbital:status', () => {
    _lastFetchTs = Date.now();
    fetchAndRender();
  });

  console.log('[13-opslog] Ops log ready');
})();

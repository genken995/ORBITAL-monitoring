'use strict';

/**
 * public/orbital/js/backend-bridge.js
 * Integration layer between the Orbital Mechanics Explorer (main.js)
 * and the Space-Ops-Wall backend.
 *
 * Features:
 *  1. Loading overlay: shown until the orbit (or timeout) is ready
 *  2. URL param ?satnum=XXXXX → auto-load that TLE on page open
 *  3. URL param ?name=STRING  → search and auto-load first match
 *  4. URL param ?t=<unix_ms>  → jump the simulation to that UTC instant
 *     (so the satellite appears above the correct lat/lon right now)
 *  5. URL param ?realearth=1  → auto-activate the Real Earth texture
 *  6. Syncs observer position from /api/config so elevation rings match
 */
(function () {

  // ── Loading overlay control ────────────────────────────────────────────────
  const _ovl    = document.getElementById('orbital-loading');
  const _ovlSub = document.getElementById('orb-load-sub');
  let   _ovlDone = false;

  function _setStatus(text) {
    if (_ovlSub && !_ovlDone) _ovlSub.textContent = text;
  }

  function _hideOverlay() {
    if (_ovlDone) return;
    _ovlDone = true;
    clearTimeout(_ovlTimeoutId);
    if (_ovl) {
      _ovl.classList.add('orb-load-out');
      // Remove from DOM after fade so it never intercepts events
      setTimeout(() => { try { _ovl.parentNode.removeChild(_ovl); } catch (_) {} }, 600);
    }
  }

  // Hard fallback: always hide after 12 s even if something goes wrong
  const _ovlTimeoutId = setTimeout(_hideOverlay, 12_000);

  // Immediately show what we're loading based on URL params
  const _params  = new URLSearchParams(window.location.search);
  const _satnum  = _params.get('satnum');
  const _nameQ   = _params.get('name');
  if (_satnum) {
    _setStatus(`NORAD ${_satnum} — Chargement…`);
  } else if (_nameQ) {
    _setStatus(`${_nameQ} — Chargement…`);
  } else {
    _setStatus('Initialisation…');
  }

  // ── 1. Observer sync ───────────────────────────────────────────────────────
  window._OBS_CONFIG = null;
  fetch('/api/config')
    .then(r => r.json())
    .then(cfg => { if (cfg?.observer) window._OBS_CONFIG = cfg.observer; })
    .catch(() => {});

  // ── 2. TLE auto-load from URL params ───────────────────────────────────────
  function autoLoadFromURL() {
    const params   = new URLSearchParams(window.location.search);
    const satnum   = params.get('satnum');
    const nameQ    = params.get('name');
    const targetT  = parseInt(params.get('t') || '0', 10) || 0;
    const wantReal = params.get('realearth') === '1';

    if (satnum) {
      _setStatus(`NORAD ${satnum} — Récupération TLE…`);
      _loadBySatnum(satnum, targetT, wantReal);
    } else if (nameQ) {
      _setStatus(`${nameQ} — Recherche…`);
      _searchAndLoad(nameQ, targetT, wantReal);
    } else {
      _applyTimeAndEarth(targetT, wantReal);
      // No satellite to load — hide overlay quickly
      setTimeout(_hideOverlay, 250);
    }
  }

  // Apply time + Real Earth when no TLE is being loaded
  function _applyTimeAndEarth(targetT, wantReal) {
    if (wantReal) _activateRealEarth();
    if (targetT && typeof simEpochMs !== 'undefined' && typeof animTime !== 'undefined') {
      const offsetSec = (targetT - simEpochMs) / 1000;
      if (Math.abs(offsetSec) < 365 * 86400) {
        animTime = offsetSec;
        console.log('[bridge] Time set to', new Date(targetT).toISOString(), '(no TLE)');
      }
    }
  }

  function _activateRealEarth() {
    if (typeof toggleRealisticEarth === 'function'
        && typeof realisticEarth !== 'undefined' && !realisticEarth) {
      toggleRealisticEarth();
      console.log('[bridge] Real Earth texture activated');
    }
  }

  function _loadBySatnum(satnum, targetT, wantReal) {
    fetch('/api/tles/' + encodeURIComponent(satnum))
      .then(r => { if (!r.ok) throw new Error('Not found'); return r.json(); })
      .then(sat => _applyTLE(sat, targetT, wantReal))
      .catch(err => {
        console.warn('[bridge] satnum lookup failed:', err.message);
        _setStatus(`Introuvable — orbit par défaut`);
        setTimeout(_hideOverlay, 1000);
      });
  }

  function _searchAndLoad(q, targetT, wantReal) {
    fetch('/api/tles/search?q=' + encodeURIComponent(q) + '&limit=1')
      .then(r => r.json())
      .then(results => {
        if (results?.length > 0) _applyTLE(results[0], targetT, wantReal);
        else {
          console.warn('[bridge] No TLE match for:', q);
          _setStatus('Aucun résultat — orbit par défaut');
          setTimeout(_hideOverlay, 1000);
        }
      })
      .catch(err => {
        console.warn('[bridge] TLE search failed:', err.message);
        setTimeout(_hideOverlay, 500);
      });
  }

  // ── _applyTLE ──────────────────────────────────────────────────────────────
  function _applyTLE(sat, targetT, wantReal) {
    _setStatus(`${sat.name || 'NORAD ' + sat.satnum} — Application…`);
    const tleText = [sat.name, sat.line1, sat.line2].join('\n');

    if (typeof window.applyTLEFromModal === 'function') {
      const ta = document.getElementById('tle-textarea');
      if (ta) {
        ta.value = tleText;
        applyTLEFromModal();

        if (targetT && typeof simEpochMs !== 'undefined') {
          const offsetSec = (targetT - simEpochMs) / 1000;
          if (Math.abs(offsetSec) < 60 * 86400) {
            animTime = offsetSec;
            console.log('[bridge] Time-jumped to', new Date(targetT).toISOString(),
                        '(+' + Math.round(offsetSec / 3600 * 10) / 10 + 'h from TLE epoch)');
          }
        }

        if (wantReal) _activateRealEarth();

        // Let 2 animation frames render before revealing the scene
        requestAnimationFrame(() => requestAnimationFrame(_hideOverlay));
        return;
      }
    }

    // Fallback: fill textarea and dispatch event
    const ta = document.getElementById('tle-textarea');
    if (ta) {
      ta.value = tleText;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    requestAnimationFrame(() => requestAnimationFrame(_hideOverlay));
  }

  // ── 3. CelesTrak proxy placeholder ────────────────────────────────────────
  window._CELESTRAK_PROXY = '/api/proxy/celestrak';

  // ── 4. Expose TLE search to main.js ────────────────────────────────────────
  window.BRIDGE = {
    searchTLEs(q, limit = 20) {
      return fetch('/api/tles/search?q=' + encodeURIComponent(q) + '&limit=' + limit)
        .then(r => r.json());
    },
    loadBySatnum(satnum) {
      return fetch('/api/tles/' + encodeURIComponent(satnum)).then(r => r.json());
    },
  };

  // ── Boot — poll until the 3D engine globals are ready ─────────────────────
  function _waitEngineReady(fn, intervalMs, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 10_000);
    (function _check() {
      if (typeof animTime !== 'undefined' && typeof toggleRealisticEarth === 'function') {
        fn();
      } else if (Date.now() < deadline) {
        setTimeout(_check, intervalMs || 50);
      } else {
        console.warn('[bridge] 3D engine did not become ready — applying best-effort');
        fn();
      }
    })();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => _waitEngineReady(autoLoadFromURL));
  } else {
    _waitEngineReady(autoLoadFromURL);
  }

  console.log('[backend-bridge] loaded');
})();

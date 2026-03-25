'use strict';
// ── Altitude Evolution Plot ───────────────────────────────────────────────────
// Shows apogee / mean / perigee altitude over time using TLE history data.
// Opens as a fullscreen overlay. Data from GET /api/tle-history/:norad
(function () {

  const R_EARTH = 6378.137; // km

  // ── Colour tokens (matches app dark theme) ──────────────────────────────────
  const C = {
    bg:      '#0a0e1a',
    surface: '#0f1629',
    border:  'rgba(255,255,255,0.08)',
    grid:    'rgba(255,255,255,0.05)',
    axis:    '#334155',
    text:    '#94a3b8',
    text2:   '#475569',
    apogee:  '#f05353',
    mean:    '#4f8ff8',
    perigee: '#22d464',
    yellow:  '#eab308',
  };

  // ── State ────────────────────────────────────────────────────────────────────
  let _points     = null;   // computed altitude series
  let _satname    = '';
  let _norad      = '';
  let _hoverIdx   = -1;     // index of hovered point
  let _raf        = null;
  let _needRedraw = false;

  // Zoom / pan
  let _view = { tMin: null, tMax: null, altMin: null, altMax: null };
  let _dragging = false, _dragStartX = 0, _dragStartY = 0;
  let _dragTMin = 0, _dragTMax = 0, _dragAMin = null, _dragAMax = null;

  // ── Inject styles ────────────────────────────────────────────────────────────
  function _injectStyles() {
    if (document.getElementById('altplot-styles')) return;
    const s = document.createElement('style');
    s.id = 'altplot-styles';
    s.textContent = `
      #altplot-overlay {
        position: fixed; inset: 0; z-index: 960;
        background: rgba(0,0,0,0.80); backdrop-filter: blur(6px);
        display: none; font-family: 'JetBrains Mono','SF Mono','Fira Code',monospace;
      }
      #altplot-overlay.open { display: flex; align-items: center; justify-content: center; }
      .altplot-panel {
        width: 92vw; max-width: 1300px; height: 88vh;
        background: ${C.bg}; border: 1px solid ${C.border};
        border-radius: 8px; display: flex; flex-direction: column;
        overflow: hidden; box-shadow: 0 32px 64px rgba(0,0,0,0.6);
      }
      .altplot-header {
        display: flex; align-items: center; gap: 16px;
        padding: 12px 20px; border-bottom: 1px solid ${C.border}; flex-shrink: 0;
      }
      .altplot-icon { font-size: 18px; }
      .altplot-title { font-size: 13px; font-weight: 700; color: #e2e8f0; flex: 1;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .altplot-meta { font-size: 11px; color: ${C.text}; white-space: nowrap; }
      .altplot-close {
        background: none; border: none; color: ${C.text}; font-size: 18px;
        cursor: pointer; padding: 4px 8px; line-height: 1; margin-left: auto;
      }
      .altplot-close:hover { color: #e2e8f0; }
      #altplot-reset-zoom {
        padding: 3px 10px; background: rgba(234,179,8,0.12); border: 1px solid rgba(234,179,8,0.3);
        border-radius: 4px; color: ${C.yellow}; font-size: 10px; font-weight: 600;
        cursor: pointer; font-family: inherit; display: none;
      }
      #altplot-zoom-hint {
        position: absolute; bottom: 6px; right: 8px; color: ${C.text2};
        font-size: 9px; pointer-events: none; opacity: 0.5;
      }
      .altplot-body {
        flex: 1; position: relative; overflow: hidden;
      }
      #altplot-canvas { display: block; width: 100%; height: 100%; }
      .altplot-msg {
        position: absolute; inset: 0; display: flex; align-items: center;
        justify-content: center; flex-direction: column; gap: 12px;
        color: ${C.text}; font-size: 13px; text-align: center; padding: 40px;
        background: ${C.bg};
      }
      .altplot-msg.hidden { display: none; }
      .altplot-spinner {
        width: 28px; height: 28px; border: 2px solid ${C.border};
        border-top-color: ${C.mean}; border-radius: 50%;
        animation: altSpin 0.8s linear infinite;
      }
      @keyframes altSpin { to { transform: rotate(360deg); } }
      .altplot-tooltip {
        position: absolute; pointer-events: none; background: ${C.surface};
        border: 1px solid ${C.border}; border-radius: 5px; padding: 8px 12px;
        font-size: 11px; line-height: 1.7; white-space: nowrap;
        box-shadow: 0 4px 16px rgba(0,0,0,0.4); display: none;
      }
      .altplot-tooltip.visible { display: block; }
    `;
    document.head.appendChild(s);
  }

  // ── Build overlay (once) ─────────────────────────────────────────────────────
  function _build() {
    if (document.getElementById('altplot-overlay')) return;
    _injectStyles();

    const ov = document.createElement('div');
    ov.id = 'altplot-overlay';
    ov.innerHTML = `
      <div class="altplot-panel">
        <div class="altplot-header">
          <span class="altplot-icon">📈</span>
          <span class="altplot-title" id="altplot-title">Évolution d'altitude</span>
          <span class="altplot-meta" id="altplot-meta"></span>
          <button id="altplot-reset-zoom" onclick="altplotResetZoom()">⊘ Reset Zoom</button>
          <button class="altplot-close" onclick="ALT_PLOT.close()">✕</button>
        </div>
        <div class="altplot-body">
          <canvas id="altplot-canvas" style="cursor:crosshair"></canvas>
          <div class="altplot-msg hidden" id="altplot-msg">
            <div class="altplot-spinner"></div>
            <span id="altplot-msg-text">Chargement…</span>
          </div>
          <div class="altplot-tooltip" id="altplot-tooltip"></div>
          <div id="altplot-zoom-hint">🖱 wheel: zoom X · Ctrl+wheel: zoom Y · drag: pan · dblclick: reset</div>
        </div>
      </div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', e => { if (e.target === ov) ALT_PLOT.close(); });

    const canvas = document.getElementById('altplot-canvas');
    canvas.addEventListener('pointermove', _onPointerMove);
    canvas.addEventListener('pointerdown', _onPointerDown);
    canvas.addEventListener('pointerup', _onPointerUp);
    canvas.addEventListener('pointercancel', _onPointerUp);
    canvas.addEventListener('mouseleave', () => { if (!_dragging) { _hoverIdx = -1; _needRedraw = true; } });
    canvas.addEventListener('wheel', _onWheel, { passive: false });
    canvas.addEventListener('dblclick', altplotResetZoom);

    const ro = new ResizeObserver(() => { _needRedraw = true; });
    ro.observe(canvas.parentElement);
  }

  // ── Open ─────────────────────────────────────────────────────────────────────
  function open(satnum, name) {
    _build();
    _satname = name || `NORAD ${satnum}`;
    _norad   = String(satnum);
    _points  = null;
    _hoverIdx = -1;
    _view = { tMin: null, tMax: null, altMin: null, altMax: null };
    _updateZoomBtn();

    document.getElementById('altplot-overlay').classList.add('open');
    document.body.style.overflow = 'hidden';
    document.getElementById('altplot-title').textContent = `${_satname} — Évolution d'altitude`;
    document.getElementById('altplot-meta').textContent  = '';
    _showMsg('<div class="altplot-spinner"></div><span>Chargement historique TLE…</span>', false);

    if (!_raf) _raf = requestAnimationFrame(_loop);

    fetch(`/api/tle-history/${satnum}`)
      .then(r => r.json())
      .then(data => _onData(data, satnum))
      .catch(e => _showMsg(`Erreur réseau : ${e.message}`, true));
  }

  function close() {
    const ov = document.getElementById('altplot-overlay');
    if (ov) ov.classList.remove('open');
    document.body.style.overflow = '';
    _points = null;
    if (_raf) { cancelAnimationFrame(_raf); _raf = null; }
  }

  // ── Zoom / pan helpers ────────────────────────────────────────────────────────
  window.altplotResetZoom = function () {
    _view = { tMin: null, tMax: null, altMin: null, altMax: null };
    _updateZoomBtn();
    _needRedraw = true;
  };

  function _updateZoomBtn() {
    const btn = document.getElementById('altplot-reset-zoom');
    if (!btn) return;
    const zoomed = _view.tMin !== null || _view.tMax !== null || _view.altMin !== null || _view.altMax !== null;
    btn.style.display = zoomed ? 'inline-block' : 'none';
  }

  function _onPointerDown(e) {
    if (e.button !== 0 || !_points) return;
    _dragging = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.style.cursor = 'grabbing';
    const canvas = e.currentTarget;
    const P = _getPad(canvas.width, canvas.height);
    const CW = canvas.width - P.l - P.r;
    const CH = canvas.height - P.t - P.b;
    _dragStartX = e.clientX;
    _dragStartY = e.clientY;
    _dragTMin = _view.tMin !== null ? _view.tMin : _points[0].t;
    _dragTMax = _view.tMax !== null ? _view.tMax : _points[_points.length-1].t;
    const allAlts = _points.flatMap(p => [p.apogee, p.perigee]);
    const autoAMin = Math.floor((Math.min(...allAlts) - Math.max((Math.max(...allAlts) - Math.min(...allAlts)) * 0.12, 5)) / 5) * 5;
    const autoAMax = Math.ceil((Math.max(...allAlts) + Math.max((Math.max(...allAlts) - Math.min(...allAlts)) * 0.12, 5)) / 5) * 5;
    _dragAMin = _view.altMin !== null ? _view.altMin : autoAMin;
    _dragAMax = _view.altMax !== null ? _view.altMax : autoAMax;
  }

  function _onPointerMove(e) {
    const canvas = document.getElementById('altplot-canvas');
    if (_dragging && _points) {
      const P = _getPad(canvas.width, canvas.height);
      const CW = canvas.width - P.l - P.r;
      const CH = canvas.height - P.t - P.b;
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      const dx = (e.clientX - _dragStartX) * scaleX;
      const dy = (e.clientY - _dragStartY) * scaleY;
      const tSpan = _dragTMax - _dragTMin;
      _view.tMin = _dragTMin - dx / CW * tSpan;
      _view.tMax = _dragTMax - dx / CW * tSpan;
      if (_dragAMin !== null) {
        const aSpan = _dragAMax - _dragAMin;
        _view.altMin = _dragAMin + dy / CH * aSpan;
        _view.altMax = _dragAMax + dy / CH * aSpan;
      }
      _hoverIdx = -1;
      _needRedraw = true;
      _updateZoomBtn();
    } else {
      _onMouseMove(e);
    }
  }

  function _onPointerUp(e) {
    if (_dragging) {
      _dragging = false;
      const canvas = document.getElementById('altplot-canvas');
      if (canvas) canvas.style.cursor = 'crosshair';
      _hoverIdx = -1;
      _needRedraw = true;
    }
  }

  function _onWheel(e) {
    e.preventDefault();
    if (!_points || _points.length < 2) return;
    const canvas = document.getElementById('altplot-canvas');
    const rect = canvas.getBoundingClientRect();
    const P = _getPad(canvas.width, canvas.height);
    const CW = canvas.width - P.l - P.r;
    const CH = canvas.height - P.t - P.b;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const FACTOR = e.deltaY > 0 ? 1.18 : 1 / 1.18;

    const allAlts = _points.flatMap(p => [p.apogee, p.perigee]);
    const autoAltPad = Math.max((Math.max(...allAlts) - Math.min(...allAlts)) * 0.12, 5);
    const autoAMin = Math.floor((Math.min(...allAlts) - autoAltPad) / 5) * 5;
    const autoAMax = Math.ceil((Math.max(...allAlts) + autoAltPad) / 5) * 5;

    if (e.ctrlKey || e.shiftKey) {
      // Y axis zoom
      const my = (e.clientY - rect.top) * scaleY;
      const fy = (my - P.t) / CH;
      const curAMin = _view.altMin !== null ? _view.altMin : autoAMin;
      const curAMax = _view.altMax !== null ? _view.altMax : autoAMax;
      const aSpan = curAMax - curAMin;
      const mouseA = curAMax - fy * aSpan;
      const newSpan = aSpan * FACTOR;
      _view.altMin = mouseA - (1 - fy) * newSpan;
      _view.altMax = mouseA + fy * newSpan;
    } else {
      // X axis zoom
      const mx = (e.clientX - rect.left) * scaleX;
      const fx = Math.max(0, Math.min(1, (mx - P.l) / CW));
      const curTMin = _view.tMin !== null ? _view.tMin : _points[0].t;
      const curTMax = _view.tMax !== null ? _view.tMax : _points[_points.length-1].t;
      const tSpan = curTMax - curTMin;
      const mouseT = curTMin + fx * tSpan;
      const newSpan = tSpan * FACTOR;
      _view.tMin = mouseT - fx * newSpan;
      _view.tMax = mouseT + (1 - fx) * newSpan;
    }
    _hoverIdx = -1;
    _needRedraw = true;
    _updateZoomBtn();
  }

  // ── Handle fetched data ───────────────────────────────────────────────────────
  function _onData(data, satnum) {
    const history = data.history || [];

    // Server building the compiled cache — retry in 2.5s
    if (data.building) {
      _showMsg('Construction de l\'historique compilé…<br>Résultat disponible dans quelques secondes.', false);
      setTimeout(() => {
        if (_norad !== String(satnum)) return;
        fetch(`/api/tle-history/${satnum}`)
          .then(r => r.json())
          .then(d => _onData(d, satnum))
          .catch(e => _showMsg(`Erreur réseau : ${e.message}`, true));
      }, 2500);
      return;
    }

    if (history.length < 2) {
      _showMsg(
        `Historique insuffisant — ${history.length} point(s) disponible(s).<br>
         L'historique se constitue automatiquement à chaque mise à jour de TLE.`,
        true
      );
      return;
    }

    // Compute altitude series
    _points = history.map(e => {
      const sma = e.sma;
      const ecc = e.ecc;
      return {
        t:       e.epochMs,
        apogee:  +(sma * (1 + ecc) - R_EARTH).toFixed(1),
        mean:    +(sma - R_EARTH).toFixed(1),
        perigee: +(sma * (1 - ecc) - R_EARTH).toFixed(1),
      };
    });

    const spanDays = (_points[_points.length - 1].t - _points[0].t) / 86_400_000;
    document.getElementById('altplot-meta').textContent =
      `${_points.length} points · ${spanDays.toFixed(0)} j de données`;

    _hideMsg();
    _needRedraw = true;
  }

  // ── Render loop ───────────────────────────────────────────────────────────────
  function _loop() {
    _raf = requestAnimationFrame(_loop);
    if (!_needRedraw) return;
    _needRedraw = false;
    const canvas = document.getElementById('altplot-canvas');
    if (!canvas || !_points) return;

    // Sync canvas pixel size to CSS size
    const body = canvas.parentElement;
    if (canvas.width !== body.clientWidth || canvas.height !== body.clientHeight) {
      canvas.width  = body.clientWidth;
      canvas.height = body.clientHeight;
    }
    _draw(canvas, _points, _hoverIdx);
  }

  // ── Mouse hover ───────────────────────────────────────────────────────────────
  function _onMouseMove(e) {
    if (!_points || _points.length < 2) return;
    const canvas = document.getElementById('altplot-canvas');
    const rect   = canvas.getBoundingClientRect();
    const mx     = (e.clientX - rect.left) * (canvas.width / rect.width);

    const PAD  = _getPad(canvas.width, canvas.height);
    const tMin = _view.tMin !== null ? _view.tMin : _points[0].t;
    const tMax = _view.tMax !== null ? _view.tMax : _points[_points.length - 1].t;
    const xScale = t => PAD.l + (t - tMin) / (tMax - tMin) * (canvas.width - PAD.l - PAD.r);

    // Find nearest point by x distance
    let best = 0, bestDist = Infinity;
    _points.forEach((p, i) => {
      const d = Math.abs(xScale(p.t) - mx);
      if (d < bestDist) { bestDist = d; best = i; }
    });

    if (_hoverIdx !== best) {
      _hoverIdx  = best;
      _needRedraw = true;

      const tip = document.getElementById('altplot-tooltip');
      const p   = _points[best];
      const d   = new Date(p.t);
      const dtStr = d.toISOString().replace('T',' ').slice(0, 16) + ' UTC';
      tip.innerHTML = `
        <div style="color:${C.text};margin-bottom:3px">${dtStr}</div>
        <div style="color:${C.apogee}">Apogée&nbsp;&nbsp;&nbsp;: <b>${p.apogee} km</b></div>
        <div style="color:${C.mean}">Altitude moy: <b>${p.mean} km</b></div>
        <div style="color:${C.perigee}">Périgée&nbsp;&nbsp;: <b>${p.perigee} km</b></div>`;
      tip.classList.add('visible');

      // Position tooltip
      const px    = xScale(p.t);
      const panel = canvas.getBoundingClientRect();
      const tipW  = 220;
      const left  = px / (canvas.width / panel.width);
      tip.style.left = (left + 12 > panel.width - tipW ? left - tipW - 12 : left + 12) + 'px';
      tip.style.top  = '16px';
    }
  }

  // ── Draw ─────────────────────────────────────────────────────────────────────
  function _getPad(W, H) {
    return { l: Math.min(75, W * 0.07), r: 30, t: 48, b: 52 };
  }

  function _draw(canvas, points, hoverIdx) {
    const ctx = canvas.getContext('2d');
    const W   = canvas.width;
    const H   = canvas.height;
    const P   = _getPad(W, H);
    const CW  = W - P.l - P.r;
    const CH  = H - P.t - P.b;

    // Data extent (use view state if zoomed)
    const dataTMin = points[0].t;
    const dataTMax = points[points.length - 1].t;
    const tMin = _view.tMin !== null ? _view.tMin : dataTMin;
    const tMax = _view.tMax !== null ? _view.tMax : dataTMax;
    const allAlts = points.flatMap(p => [p.apogee, p.perigee]);
    const autoPad  = Math.max((Math.max(...allAlts) - Math.min(...allAlts)) * 0.12, 5);
    let altMin = _view.altMin !== null ? _view.altMin : Math.floor((Math.min(...allAlts) - autoPad) / 5) * 5;
    let altMax = _view.altMax !== null ? _view.altMax : Math.ceil((Math.max(...allAlts) + autoPad) / 5) * 5;
    const altRange = altMax - altMin || 1;

    const xS = t => P.l + (t - tMin) / (tMax - tMin || 1) * CW;
    const yS = a => P.t + CH - (a - altMin) / altRange * CH;

    // Background
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);

    // ── Grid ─────────────────────────────────────────────────────────────────
    ctx.font = `11px 'JetBrains Mono',monospace`;

    // Y grid + labels
    const yTicks = _niceTicks(altMin, altMax, Math.floor(CH / 40));
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    yTicks.forEach(alt => {
      const y = yS(alt);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(P.l, y); ctx.lineTo(W - P.r, y); ctx.stroke();
      ctx.fillStyle = C.text;
      ctx.fillText(alt + ' km', P.l - 8, y);
    });

    // X grid + labels
    const xTicks = _timeTicks(tMin, tMax, Math.floor(CW / 90));
    ctx.textAlign  = 'center';
    ctx.textBaseline = 'top';
    xTicks.forEach(({ t, label }) => {
      const x = xS(t);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, P.t); ctx.lineTo(x, H - P.b); ctx.stroke();
      ctx.fillStyle = C.text;
      ctx.fillText(label, x, H - P.b + 8);
    });

    // Axes
    ctx.strokeStyle = C.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(P.l, P.t); ctx.lineTo(P.l, H - P.b);
    ctx.lineTo(W - P.r, H - P.b);
    ctx.stroke();

    // ── Series ───────────────────────────────────────────────────────────────
    const SERIES = [
      { key: 'apogee',  color: C.apogee,  lw: 1.5, label: 'Apogée' },
      { key: 'mean',    color: C.mean,    lw: 2.0, label: 'Altitude moy.' },
      { key: 'perigee', color: C.perigee, lw: 1.5, label: 'Périgée' },
    ];

    SERIES.forEach(({ key, color, lw }) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach((p, i) => {
        const x = xS(p.t);
        const y = yS(p[key]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Filled area under mean (subtle)
      if (key === 'mean' && CH > 100) {
        ctx.save();
        ctx.beginPath();
        points.forEach((p, i) => {
          const x = xS(p.t);
          const y = yS(p[key]);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.lineTo(xS(points[points.length - 1].t), H - P.b);
        ctx.lineTo(P.l, H - P.b);
        ctx.closePath();
        ctx.fillStyle = color + '10';
        ctx.fill();
        ctx.restore();
      }

      // Points if few enough
      if (points.length <= 80) {
        ctx.fillStyle = color;
        points.forEach((p, i) => {
          if (i === hoverIdx) return;
          ctx.beginPath();
          ctx.arc(xS(p.t), yS(p[key]), 2.5, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    });

    // ── Hover crosshair ───────────────────────────────────────────────────────
    if (hoverIdx >= 0 && hoverIdx < points.length) {
      const p  = points[hoverIdx];
      const hx = xS(p.t);

      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(hx, P.t); ctx.lineTo(hx, H - P.b); ctx.stroke();
      ctx.setLineDash([]);

      SERIES.forEach(({ key, color }) => {
        const hy = yS(p[key]);
        ctx.fillStyle = C.bg;
        ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.stroke();
      });
    }

    // ── Legend ────────────────────────────────────────────────────────────────
    let lx = P.l + 8;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `11px 'JetBrains Mono',monospace`;
    SERIES.forEach(({ label, color }) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(lx, P.t - 14); ctx.lineTo(lx + 18, P.t - 14); ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillText(label, lx + 22, P.t - 14);
      lx += ctx.measureText(label).width + 48;
    });

    // ── Latest values (top-right) ─────────────────────────────────────────────
    const last = points[points.length - 1];
    const vals = [
      { label: `Apogée : ${last.apogee} km`,  color: C.apogee },
      { label: `Moy.   : ${last.mean} km`,    color: C.mean },
      { label: `Périgée: ${last.perigee} km`, color: C.perigee },
    ];
    ctx.textAlign = 'right';
    ctx.font = `10px 'JetBrains Mono',monospace`;
    vals.forEach(({ label, color }, i) => {
      ctx.fillStyle = color;
      ctx.fillText(label, W - P.r - 4, P.t + 6 + i * 15);
    });

    // ── Y-axis title ──────────────────────────────────────────────────────────
    ctx.save();
    ctx.translate(13, H / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = C.text2;
    ctx.font = `10px 'JetBrains Mono',monospace`;
    ctx.fillText('Altitude (km)', 0, 0);
    ctx.restore();
  }

  // ── Tick helpers ─────────────────────────────────────────────────────────────
  function _niceTicks(min, max, n) {
    n = Math.max(2, n);
    const range = max - min;
    const step = Math.pow(10, Math.floor(Math.log10(range / n)));
    const nice = [1, 2, 5, 10].map(f => f * step)
      .find(s => Math.ceil(range / s) <= n * 1.5) || step;
    const ticks = [];
    let t = Math.ceil(min / nice) * nice;
    while (t <= max) { ticks.push(Math.round(t)); t += nice; }
    return ticks;
  }

  function _timeTicks(tMin, tMax, n) {
    n = Math.max(2, n);
    const span = tMax - tMin;
    const steps = [
      86_400_000,          // 1 day
      2 * 86_400_000,      // 2 days
      7 * 86_400_000,      // 1 week
      14 * 86_400_000,     // 2 weeks
      30 * 86_400_000,     // 1 month
    ];
    const step = steps.find(s => Math.ceil(span / s) <= n) || steps[steps.length - 1];
    const ticks = [];
    let t = Math.ceil(tMin / step) * step;
    while (t <= tMax) {
      const d = new Date(t);
      const label = `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}`;
      ticks.push({ t, label });
      t += step;
    }
    return ticks;
  }

  // ── Msg helpers ───────────────────────────────────────────────────────────────
  function _showMsg(html, isErr) {
    const el  = document.getElementById('altplot-msg');
    const txt = document.getElementById('altplot-msg-text');
    if (!el) return;
    if (txt) txt.innerHTML = html;
    else el.innerHTML = html;
    el.classList.remove('hidden');
    if (isErr) el.style.color = C.apogee;
  }
  function _hideMsg() {
    const el = document.getElementById('altplot-msg');
    if (el) el.classList.add('hidden');
  }

  // ── Public API ────────────────────────────────────────────────────────────────
  window.ALT_PLOT = { open, close };
  window.UI = window.UI || {};
  window.UI.openAltPlot = open;

  console.log('[19-altitude-plot] Altitude evolution plot ready');
})();

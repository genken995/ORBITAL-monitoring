'use strict';

// ── Space weather widget ────────────────────────────────────────────────────
(function () {
  let _chartData = [];

  UI.renderWeather = function (weather) {
    if (!weather) return;
    const kp = weather.kpNow;
    const sc = weather.noaaScales || {};

    // Status bar badges
    if (DOM.sbKp) {
      DOM.sbKp.textContent = kp != null ? `Kp ${kp.toFixed(1)}` : 'Kp —';
      DOM.sbKp.className   = 'sb-badge' + (kp >= 5 ? ' active' : '');
    }
    const setScale = (el, val, prefix) => {
      if (!el) return;
      el.textContent = `${prefix}${val}`;
      el.className   = `sb-badge sb-${prefix}` + (val > 0 ? ` lvl${Math.min(val,5)}` : '');
    };
    setScale(DOM.sbR, sc.R || 0, 'R');
    setScale(DOM.sbS, sc.S || 0, 'S');
    setScale(DOM.sbG, sc.G || 0, 'G');

    // Kp bar (0-9)
    if (DOM.kpBar && kp != null) {
      const pct = Math.min(kp / 9, 1) * 100;
      DOM.kpBar.style.width = pct + '%';
      DOM.kpBar.style.background = kp < 4 ? '#22c55e' : kp < 6 ? '#eab308' : '#ef4444';
    }
    if (DOM.kpValue) DOM.kpValue.textContent = kp != null ? kp.toFixed(1) : '—';

    // NOAA scales chips
    const setChip = (el, label, val) => {
      if (!el) return;
      el.textContent = label + val;
      el.className   = 'scale-chip' + (val > 0 ? ` lvl${Math.min(val,5)}` : '');
    };
    setChip(DOM.scaleR, 'R', sc.R || 0);
    setChip(DOM.scaleS, 'S', sc.S || 0);
    setChip(DOM.scaleG, 'G', sc.G || 0);

    // Kp history sparkline
    if (weather.kpHistory?.length > 0) {
      _chartData = weather.kpHistory;
      drawKpChart(_chartData);
    }

    // Forecast
    if (DOM.weatherForecast && weather.forecast?.length > 0) {
      DOM.weatherForecast.innerHTML = weather.forecast.map((d, i) =>
        `<div class="forecast-day">
          <span class="fd-label">J+${d.day||i+1}</span>
          <span class="fd-val">R${d.R||0} G${d.G||0}</span>
        </div>`
      ).join('');
    }

    if (DOM.weatherUpdated && weather.lastUpdated) {
      DOM.weatherUpdated.textContent = 'MAJ: ' + new Date(weather.lastUpdated).toUTCString().slice(5, 22);
    }
  };

  function drawKpChart(history) {
    const canvas = DOM.kpChart;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.offsetWidth || 230;
    const H = canvas.offsetHeight || 44;
    canvas.width  = W;
    canvas.height = H;
    ctx.clearRect(0, 0, W, H);

    if (!history.length) return;
    const vals = history.map(h => typeof h === 'object' ? h.kp : parseFloat(h[1])).filter(v => !isNaN(v));
    if (!vals.length) return;

    // Grid lines at Kp 3, 5, 7
    ctx.strokeStyle = 'rgba(60,130,246,.1)';
    ctx.lineWidth = 1;
    [3, 5, 7].forEach(v => {
      const y = H - (v / 9) * H;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    });

    // Fill area
    const step = W / (vals.length - 1);
    ctx.beginPath();
    ctx.moveTo(0, H);
    vals.forEach((v, i) => ctx.lineTo(i * step, H - (Math.min(v, 9) / 9) * H));
    ctx.lineTo((vals.length - 1) * step, H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(60,130,246,.12)';
    ctx.fill();

    // Line
    ctx.beginPath();
    ctx.strokeStyle = '#3c82f6';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    vals.forEach((v, i) => {
      const x = i * step, y = H - (Math.min(v, 9) / 9) * H;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  console.log('[04-weather] Weather widget ready');
})();

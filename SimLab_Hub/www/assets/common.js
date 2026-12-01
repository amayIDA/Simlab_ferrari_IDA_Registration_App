/* LIWA 2027 - shared helpers: config, hub API, dune backdrop */
(function () {
  'use strict';

  const DEFAULTS = {
    event: 'LIWA 2027',
    modes: [
      { id: 'SINGLE', label: 'Single', hint: 'One car. One perfect lap.' },
      { id: 'COMPETITIVE', label: 'Competitive', hint: 'Wheel to wheel against the field.' },
      { id: 'PRACTICE', label: 'Practice', hint: 'Learn the dunes first.' }
    ],
    cities: ['Abu Dhabi', 'Dubai', 'Sharjah', 'Al Ain', 'Ajman', 'Ras Al Khaimah', 'Fujairah', 'Umm Al Quwain', 'Liwa'],
    kiosk: { pickSeat: true, idleSeconds: 60, doneSeconds: 30 },
    leaderboard: { boards: [{ mode: 'all', title: 'Fastest laps' }], rotateSeconds: 20, rows: 10, day: '' }
  };

  async function loadConfig() {
    try {
      const r = await fetch('config.json', { cache: 'no-store' });
      if (!r.ok) throw new Error();
      const c = await r.json();
      return Object.assign({}, DEFAULTS, c, {
        kiosk: Object.assign({}, DEFAULTS.kiosk, c.kiosk || {}),
        leaderboard: Object.assign({}, DEFAULTS.leaderboard, c.leaderboard || {})
      });
    } catch (e) { return DEFAULTS; }
  }

  // ---------- hub API (relative URLs: works whatever PC10's IP is)
  const PIN_KEY = 'liwa2027.pin';
  const api = {
    pin: (function () { try { return localStorage.getItem(PIN_KEY) || ''; } catch (e) { return ''; } })(),
    setPin(p) { this.pin = p; try { localStorage.setItem(PIN_KEY, p); } catch (e) { } },
    async call(method, path, body) {
      const headers = {};
      if (this.pin) headers['X-PIN'] = this.pin;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      let r;
      try {
        r = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
      } catch (e) {
        const err = new Error('The hub is not answering. Check the tablet is on the event Wi-Fi.');
        err.error = 'OFFLINE'; err.status = 0; throw err;
      }
      let data = null;
      try { data = await r.json(); } catch (e) { }
      if (!r.ok) {
        const err = new Error((data && data.message) || ('Hub error ' + r.status));
        err.status = r.status; err.error = data && data.error; err.data = data; throw err;
      }
      return data;
    },
    get(p) { return this.call('GET', p); },
    post(p, b) { return this.call('POST', p, b || {}); },
    put(p, b) { return this.call('PUT', p, b || {}); },
    del(p) { return this.call('DELETE', p); }
  };

  // ---------- formatting
  function fmtLap(ms) {
    if (!ms || ms <= 0) return '';
    const m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
    return m + ':' + s.toFixed(3).padStart(6, '0');
  }
  function fmtGap(ms) { return ms > 0 ? '+' + (ms / 1000).toFixed(3) : ''; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  // ---------- dune contour backdrop
  // Two canvases inside one wrapper:
  //   base: the sand contour lines, drawn ONCE; the wrapper drifts with a CSS transform (GPU only, no repaint)
  //   wind: a few short "blown sand" streaks travelling along the lines, redrawn at 30 fps
  function dunes(el, opts) {
    opts = opts || {};
    const LINES = opts.lines || 26, VW = 1600, VH = 1000;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.innerHTML = '<div class="dunes-in"><canvas class="d-base"></canvas><canvas class="d-wind"></canvas></div>';
    const base = el.querySelector('.d-base'), wind = el.querySelector('.d-wind');
    const bx = base.getContext('2d'), wx = wind.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    const SAND = (css.getPropertyValue('--sabbia') || '#D9B382').trim(), RED = (css.getPropertyValue('--rosso-hot') || '#FF1A0D').trim();

    // geometry in a 1600x1000 design space (deterministic per seed)
    let seed = opts.seed || 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const waves = [0, 1, 2].map(() => ({ f: 0.0015 + rnd() * 0.003, p: rnd() * 6.28, a: 30 + rnd() * 70 }));
    const lines = [];
    for (let i = 0; i < LINES; i++) {
      const pts = [], baseY = (VH / LINES) * i + 20;
      for (let x = -40; x <= VW + 40; x += 16) {
        let y = baseY;
        waves.forEach((w, k) => { y += Math.sin(x * w.f * (1 + i * 0.015) + w.p + i * 0.22 * (k + 1)) * w.a * (0.5 + 0.5 * Math.sin(i * 0.3 + k)); });
        pts.push([x, y]);
      }
      const alpha = 0.08 + 0.35 * Math.pow(Math.sin((i / LINES) * Math.PI), 2);
      const ln = { pts, alpha, wind: null };
      if (i % 3 === 1) ln.wind = { red: i % 12 === 4, dur: 10 + rnd() * 14, phase: rnd(), len: 0.05 + rnd() * 0.07, dir: i % 2 ? -1 : 1 };
      lines.push(ln);
    }

    let W = 0, H = 0, scaled = [];
    function layout() {
      const r = el.querySelector('.dunes-in').getBoundingClientRect();
      W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
      const s = Math.max(W / VW, H / VH), ox = (W - VW * s) / 2, oy = (H - VH * s) / 2;
      scaled = lines.map(l => {
        const p = l.pts.map(([x, y]) => [ox + x * s, oy + y * s]);
        const cum = [0];
        for (let k = 1; k < p.length; k++) cum.push(cum[k - 1] + Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]));
        return { p, cum, total: cum[cum.length - 1], alpha: l.alpha, wind: l.wind };
      });
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5), wdpr = 1;
      [[base, bx, dpr], [wind, wx, wdpr]].forEach(([c, g, d]) => {
        c.width = Math.round(W * d); c.height = Math.round(H * d); c.style.width = W + 'px'; c.style.height = H + 'px';
        g.setTransform(d, 0, 0, d, 0, 0);
      });
      dirty = [];
      drawBase();
    }
    function drawBase() {
      bx.clearRect(0, 0, W, H);
      bx.strokeStyle = SAND; bx.lineWidth = 1; bx.lineJoin = 'round';
      scaled.forEach(l => {
        bx.globalAlpha = l.alpha;
        bx.beginPath();
        l.p.forEach(([x, y], k) => k ? bx.lineTo(x, y) : bx.moveTo(x, y));
        bx.stroke();
      });
      bx.globalAlpha = 1;
    }
    function at(l, d) {             // point at distance d along a line
      let lo = 0, hi = l.cum.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (l.cum[m] < d) lo = m; else hi = m; }
      const seg = l.cum[hi] - l.cum[lo] || 1, t = (d - l.cum[lo]) / seg;
      return [l.p[lo][0] + (l.p[hi][0] - l.p[lo][0]) * t, l.p[lo][1] + (l.p[hi][1] - l.p[lo][1]) * t];
    }
    const STEPS = 10;
    let dirty = [];                 // areas drawn last frame: only those are cleared
    function drawWind(now) {
      dirty.forEach(r => wx.clearRect(r[0], r[1], r[2], r[3]));
      dirty = [];
      wx.lineCap = 'round'; wx.lineJoin = 'round'; wx.lineWidth = 2;
      scaled.forEach(l => {
        const w = l.wind; if (!w) return;
        let f = ((now / 1000) / w.dur + w.phase) % 1;
        if (w.dir < 0) f = 1 - f;
        const len = l.total * w.len, head = f * (l.total + len) - (w.dir < 0 ? len : 0);
        const pts = [];
        for (let k = 0; k <= STEPS; k++) {          // tail to head
          const d = head - w.dir * len * (1 - k / STEPS);
          if (d >= 0 && d <= l.total) pts.push(at(l, d));
        }
        if (pts.length < 2) return;
        const t = pts[0], h = pts[pts.length - 1];
        const g = wx.createLinearGradient(t[0], t[1], h[0], h[1]);   // one stroke, fading tail
        const c = w.red ? RED : SAND;
        g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, c);
        wx.strokeStyle = g;
        wx.globalAlpha = w.red ? 1 : 0.9;
        wx.beginPath();
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        pts.forEach(([x, y], k) => { k ? wx.lineTo(x, y) : wx.moveTo(x, y); if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; });
        wx.stroke();
        dirty.push([x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8]);
      });
      wx.globalAlpha = 1;
    }

    layout();
    let rt;
    addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(layout, 150); });

    // motion: 'drift'  lines drawn once, the layer drifts slowly on the GPU; no per-frame drawing (tablet default)
    //         'full'   drift + blown-sand streaks redrawn every frame (TV default)
    //         'auto'   like 'full', drops to 'drift' when the device can't keep 50 fps
    //         'still'  nothing moves
    const motion = opts.motion || 'drift';
    if (motion === 'drift' && !reduced) { wind.style.display = 'none'; return; }
    function still() { wind.style.display = 'none'; running = false; dirty.forEach(r => wx.clearRect(r[0], r[1], r[2], r[3])); dirty = []; }
    if (reduced || motion === 'still') { el.classList.add('still'); return; }
    let running = true, probeStart = 0, gaps = [], prevT = 0;
    (function frame(now) {
      if (!running) return;
      if (motion === 'auto' && gaps !== null && !document.hidden) {
        if (!probeStart) probeStart = now + 1500;             // let the page settle first
        else if (now > probeStart) {
          if (prevT) gaps.push(now - prevT);
          if (gaps.length >= 90) {
            gaps.sort((a, b) => a - b);
            if (gaps[45] > 20) { still(); return; }           // under ~50 fps: keep the lines and the drift, stop the streaks
            gaps = null;
          }
        }
        prevT = now;
      }
      drawWind(now);                                        // every frame: a streak stepping at 30 fps reads as stutter
      requestAnimationFrame(frame);
    })(0);
    document.addEventListener('visibilitychange', () => { prevT = 0; });
  }

  window.LIWA = { loadConfig, api, fmtLap, fmtGap, esc, dunes };
})();

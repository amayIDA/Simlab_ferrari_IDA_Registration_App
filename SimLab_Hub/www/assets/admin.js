/* LIWA 2027 admin analytics: registrations, matches, peak times, every driver with timestamps */
(async function () {
  'use strict';
  const { fmtLap, esc, dunes } = window.LIWA;
  const $ = s => document.querySelector(s);
  const cfg = await window.LIWA.loadConfig();
  dunes($('#dunes'), { seed: 41, motion: cfg.background });

  // race types: fixed colour per type (never by rank). Validated pair on the dark surface.
  const MODE_COLORS = ['#E5251B', '#4C8DF0'];
  const modeList = cfg.modes.slice(0, 2).map((m, i) => ({ id: m.id, label: m.label, color: MODE_COLORS[i] }));
  const OTHER = { id: '', label: 'Not set', color: '#6E6E73' };
  const modeOf = id => modeList.find(m => m.id === id) || OTHER;

  const KEY = 'liwa2027.adminpin';
  let pin = sessionStorage.getItem(KEY) || '';
  let day = '';
  let data = null;

  async function get(path) {
    const r = await fetch(path, { headers: { 'X-PIN': pin }, cache: 'no-store' });
    const j = await r.json().catch(() => null);
    if (!r.ok) { const e = new Error((j && j.message) || 'Hub error ' + r.status); e.error = j && j.error; throw e; }
    return j;
  }

  // ---------------- PIN gate
  $('#gateForm').addEventListener('submit', async e => {
    e.preventDefault();
    pin = $('#gatePin').value.trim();
    try { await load(); sessionStorage.setItem(KEY, pin); openDash(); }
    catch (err) { $('#gateErr').textContent = err.error === 'BAD_PIN' ? 'Wrong PIN' : err.message; $('#gatePin').select(); }
  });
  $('#lock').onclick = () => { sessionStorage.removeItem(KEY); pin = ''; $('#dash').hidden = true; $('#gate').hidden = false; $('#gatePin').value = ''; $('#gatePin').focus(); };
  function openDash() { $('#gate').hidden = true; $('#dash').hidden = false; }

  async function load() {
    data = await get('/api/x/stats' + (day ? '?day=' + day : ''));
    render();
  }

  // ---------------- tooltip
  const tip = $('#tip');
  function showTip(e, html) { tip.innerHTML = html; tip.classList.add('on'); moveTip(e); }
  function moveTip(e) {
    const x = Math.min(e.clientX + 16, innerWidth - tip.offsetWidth - 8), y = Math.max(8, e.clientY - tip.offsetHeight - 12);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  function hideTip() { tip.classList.remove('on'); }

  // ---------------- bar chart (stacked when several series). One y-axis, recessive grid, 4px data-end, 2px gaps.
  // whole-number ticks (counts): step of 1, 2 or 5 x 10^k
  function niceStep(v) {
    const raw = Math.max(1, v / 4), p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }
  function barChart(el, cats, series, opts) {
    opts = opts || {};
    const W = opts.w || 1000, H = opts.h || 260, L = 40, R = 8, T = 18, B = 30;
    const totals = cats.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
    const max = Math.max(...totals, 0);
    if (!max) { el.innerHTML = '<p class="empty">' + (opts.empty || 'Nothing yet') + '</p>'; return; }
    const step = niceStep(max), top = Math.ceil(max / step) * step, ticks = top / step;
    const cw = (W - L - R) / cats.length, bw = Math.max(4, Math.min(44, cw * 0.62));
    const y = v => T + (H - T - B) * (1 - v / top);
    let g = '<g class="grid">';
    for (let i = 0; i <= ticks; i++) {
      const v = top * i / ticks, yy = y(v);
      g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '"/>' +
           '<text x="' + (L - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + Math.round(v) + '</text>';
    }
    g += '</g>';
    let bars = '', hits = '', labels = '';
    const peak = totals.indexOf(max);
    cats.forEach((c, i) => {
      const cx = L + cw * i + cw / 2, x = cx - bw / 2;
      let acc = 0;
      const segs = series.map(s => ({ s, v: s.values[i] || 0 })).filter(o => o.v > 0);
      segs.forEach((o, k) => {
        const y0 = y(acc), y1 = y(acc + o.v);
        const h = Math.max(1, y0 - y1 - (k > 0 ? 2 : 0));        // 2px surface gap between stacked segments
        const yt = y0 - (k > 0 ? 2 : 0) - h;
        const last = k === segs.length - 1, r = last ? Math.min(4, h, bw / 2) : 0;
        bars += r ? '<path fill="' + o.s.color + '" d="M' + x + ',' + (yt + h) + 'V' + (yt + r) + 'Q' + x + ',' + yt + ' ' + (x + r) + ',' + yt +
                    'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + yt + ' ' + (x + bw) + ',' + (yt + r) + 'V' + (yt + h) + 'Z"/>'
                  : '<rect fill="' + o.s.color + '" x="' + x + '" y="' + yt + '" width="' + bw + '" height="' + h + '"/>';
        acc += o.v;
      });
      if (opts.every ? i % opts.every === 0 : true) labels += '<text x="' + cx + '" y="' + (H - 10) + '" text-anchor="middle">' + esc(opts.fmtCat ? opts.fmtCat(c) : c) + '</text>';
      if (i === peak && opts.markPeak) labels += '<text class="val" x="' + cx + '" y="' + (y(totals[i]) - 6) + '" text-anchor="middle">Peak</text>';
      hits += '<rect class="hit" data-i="' + i + '" x="' + (L + cw * i) + '" y="' + T + '" width="' + cw + '" height="' + (H - T - B) + '"/>';
    });
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(opts.label || '') + '">' + g +
      '<line class="base" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>' + bars + labels + hits + '</svg>';
    el.querySelectorAll('.hit').forEach(h => {
      const i = +h.dataset.i;
      const html = '<b>' + esc(opts.tipCat ? opts.tipCat(cats[i]) : cats[i]) + '</b>' +
        (series.length > 1 ? series.map(s => '<div><i style="background:' + s.color + '"></i>' + esc(s.name) + '<span>' + (s.values[i] || 0) + '</span></div>').join('') +
          '<div>Total<span>' + totals[i] + '</span></div>' : '<div>' + esc(series[0].name) + '<span>' + totals[i] + '</span></div>');
      h.addEventListener('pointerenter', e => showTip(e, html));
      h.addEventListener('pointermove', moveTip);
      h.addEventListener('pointerleave', hideTip);
    });
  }
  function legend(el, series) {
    el.innerHTML = series.length > 1 ? series.map(s => '<span><i style="background:' + s.color + '"></i>' + esc(s.name) + '</span>').join('') : '';
  }
  // series per race type present in the data, in fixed order
  function modeSeries(rows, keyOf, cats) {
    const present = new Set(rows.map(r => r.mode || ''));
    return modeList.concat([OTHER]).filter(m => present.has(m.id)).map(m => ({
      name: m.label, color: m.color,
      values: cats.map(c => rows.filter(r => (r.mode || '') === m.id && keyOf(r) === c).reduce((a, r) => a + r.n, 0))
    }));
  }
  const hourLabel = h => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? 'am' : 'pm');
  const hourRange = h => hourLabel(h) + ' to ' + hourLabel((h + 1) % 24);
  const fmtTime = t => t ? t.replace('T', ' ').slice(0, 16) : '';

  // ---------------- render
  function render() {
    const d = data;
    // day filter
    const days = d.days.map(x => x.d);
    $('#days').innerHTML = '<button data-d="" class="' + (day ? '' : 'on') + '">All days</button>' +
      days.map(x => '<button data-d="' + x + '" class="' + (x === day ? 'on' : '') + '">' + esc(new Date(x + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })) + '</button>').join('');
    $('#updated').textContent = 'Updated ' + d.time.slice(11, 16);
    $('#csv').href = '/api/x/export.csv?pin=' + encodeURIComponent(pin);

    // hours
    const hours = Array.from({ length: 24 }, (_, i) => i);
    const hs = modeSeries(d.match_hours, r => r.h, hours);
    const tot = hours.map((_, i) => hs.reduce((a, s) => a + s.values[i], 0));
    const peakN = Math.max(0, ...tot), peakH = tot.indexOf(peakN);
    const t = d.totals;
    const kpi = (label, value, sub, hero) => '<div class="kpi' + (hero ? ' hero' : '') + '"><span>' + label + '</span><b>' + value + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</div>';
    $('#kpis').innerHTML =
      kpi('Registered drivers', t.registered, day ? t.all_registered + ' all days' : '', true) +
      kpi('Matches played', t.matches, t.drivers + ' drivers raced') +
      kpi('Raced more than once', t.repeat_drivers, t.drivers ? Math.round(t.repeat_drivers * 100 / t.drivers) + '% of drivers' : '') +
      kpi('Matches per driver', t.drivers ? (t.matches / t.drivers).toFixed(1) : '0', '') +
      kpi('Laps driven', t.laps, t.drivers ? (t.laps / t.drivers).toFixed(1) + ' per driver' : '') +
      kpi('Peak hour', peakN ? hourLabel(peakH) : '-', peakN ? peakN + ' matches' : 'no matches yet');

    legend($('#legHours'), hs);
    barChart($('#cHours'), hours, hs, { h: 280, fmtCat: hourLabel, every: 2, tipCat: hourRange, markPeak: true, label: 'Matches by hour of day', empty: 'No matches yet. They appear here once drivers are seated.' });
    $('#tHours').innerHTML = '<table><tr><th>Hour</th>' + hs.map(s => '<th>' + esc(s.name) + '</th>').join('') + '<th>Total</th></tr>' +
      hours.filter((_, i) => tot[i]).map(h => '<tr><td>' + hourRange(h) + '</td>' + hs.map(s => '<td>' + s.values[h] + '</td>').join('') + '<td>' + tot[h] + '</td></tr>').join('') + '</table>';

    barChart($('#cReg'), hours, [{ name: 'Registrations', color: '#E5251B', values: hours.map(h => (d.reg_hours.find(r => r.h === h) || {}).n || 0) }],
      { w: 600, h: 240, fmtCat: hourLabel, every: 3, tipCat: hourRange, label: 'Registrations by hour', empty: 'No registrations yet' });
    const seats = [1, 2, 3, 4, 5, 6, 7, 8];
    barChart($('#cSeats'), seats, [{ name: 'Matches', color: '#E5251B', values: seats.map(n => (d.seats.find(r => r.seat === n) || {}).n || 0) }],
      { w: 600, h: 240, fmtCat: n => 'Seat ' + n, tipCat: n => 'Seat ' + n, label: 'Matches by seat', empty: 'No matches yet' });

    const dayCats = Array.from(new Set(d.by_day.map(r => r.d)));
    const ds = modeSeries(d.by_day, r => r.d, dayCats);
    legend($('#legDays'), ds);
    barChart($('#cDays'), dayCats, ds, { w: 600, h: 240, fmtCat: x => x.slice(8) + '/' + x.slice(5, 7), tipCat: x => new Date(x + 'T12:00:00').toDateString(), label: 'Matches by day', empty: 'No matches yet' });

    $('#modes').innerHTML = modeList.map(m => {
      const r = d.by_mode.find(x => x.mode === m.id) || { matches: 0, drivers: 0 };
      const b = d.best.find(x => x.mode === m.id);
      return '<div class="mode" style="border-color:' + m.color + '"><h3>' + esc(m.label) + '</h3><dl>' +
        '<dt>Matches</dt><dd>' + r.matches + '</dd><dt>Drivers</dt><dd>' + r.drivers + '</dd><dt>Best lap</dt><dd>' + (b ? esc(b.best) : '-') + '</dd></dl></div>';
    }).join('');

    renderPeople();
  }

  function renderPeople() {
    const q = $('#q').value.trim().toLowerCase();
    const rows = data.people.filter(p => !q || (p.name + ' ' + p.display + ' ' + p.phone + ' ' + p.code + ' ' + p.phone.replace(/\D/g, '')).toLowerCase().includes(q));
    $('#people').innerHTML = rows.length ? '<table><tr><th>Registered</th><th>Code</th><th>Name</th><th>TV name</th><th>Mobile</th><th>Race</th><th>Matches</th><th>Last match</th><th>Laps</th><th>Best lap</th></tr>' +
      rows.map(p => {
        const m = modeOf(p.mode);
        return '<tr><td class="num">' + esc(fmtTime(p.registered_at)) + '</td><td class="code">' + esc(p.code) + '</td><td>' + esc(p.name) + '</td><td>' + esc(p.display) + '</td>' +
          '<td class="num">' + esc(p.phone) + '</td><td>' + (p.mode ? '<span class="tag"><i style="background:' + m.color + '"></i>' + esc(m.label) + '</span>' : '') + '</td>' +
          '<td class="num">' + p.matches + '</td><td class="num">' + esc(fmtTime(p.last_match)) + '</td><td class="num">' + p.laps + '</td><td class="num">' + esc(p.best || '') + '</td></tr>';
      }).join('') + '</table>' : '<p class="empty">' + (q ? 'No driver matches this search' : 'No drivers registered yet') + '</p>';
  }
  $('#q').addEventListener('input', renderPeople);
  $('#days').addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (b) { day = b.dataset.d; load().catch(err => alert(err.message)); } });

  setInterval(() => { if (!$('#dash').hidden) load().catch(() => { }); }, 15000);

  if (pin) { try { await load(); openDash(); return; } catch (e) { pin = ''; } }
  $('#gatePin').focus();
})();

/* LIWA 2027 leaderboard: live best laps from the hub's database, with a "new fastest lap" moment */
(async function () {
  'use strict';
  const { api, fmtGap, esc, dunes } = window.LIWA;
  const $ = s => document.querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const cfg = await window.LIWA.loadConfig();
  const L = cfg.leaderboard;
  const url = new URLSearchParams(location.search);

  dunes($('#dunes'), { seed: 23, lines: 30, motion: (cfg.leaderboard && cfg.leaderboard.background) || 'auto' });
  $('#event').textContent = cfg.event;
  document.title = cfg.event + ' Leaderboard';

  // ?mode=SINGLE pins one board; ?day=today limits to today; ?rows=12
  let boards = url.get('mode') ? [{ mode: url.get('mode'), title: (cfg.modes.find(m => m.id === url.get('mode')) || {}).label || url.get('mode') }] : L.boards;
  const day = url.get('day') || L.day || '';
  const ROWS = +(url.get('rows') || L.rows || 10);
  const ROT = Math.max(6, +(L.rotateSeconds || 20));
  document.documentElement.style.setProperty('--rot', ROT + 's');

  const S = { cur: 0, data: {}, prev: {}, shown: '', shownAt: 0, celebrating: false, queue: [], fallback: false, lastLapId: 0, ok: true, seen: new Set(), revSig: '' };
  const key = r => r.code || ('n:' + r.display);
  const city = c => (c && c !== cfg.defaultCity ? c : '');   // the default city adds nothing on screen
  const modeLabel = id => { const m = cfg.modes.find(x => x.id === id); return m ? m.label : (id || ''); };

  function drawSegs() {
    $('#pips').innerHTML = boards.length > 1 ? boards.map(b => '<i>' + esc(b.title) + '</i>').join('') : '';
    $('#title').classList.toggle('has-segs', boards.length > 1);
  }
  drawSegs();

  async function fetchBoard(b) {
    if (S.fallback) {
      const t = await api.get('/api/times?session=' + (b.session || 'practice') + (day && day !== 'today' ? '&day=' + day : ''));
      return { rows: t.rows.slice(0, ROWS + 1), last_lap: null, drivers: null };
    }
    const q = '/api/x/leaderboard?limit=' + (ROWS + 1) + '&mode=' + encodeURIComponent(b.mode || 'all') + (day ? '&day=' + encodeURIComponent(day) : '') + (b.session ? '&session=' + b.session : '');
    return api.get(q);
  }

  async function poll() {
    let results;
    try {
      results = await Promise.all(boards.map(fetchBoard));
      S.ok = true;
    } catch (e) {
      if (e.error === 'DB_OFF' || e.status === 404 || e.status === 503) {      // hub without the database: today's practice ranking
        if (!S.fallback) { S.fallback = true; boards = [{ title: 'Practice', session: 'practice' }, { title: 'Qualifying', session: 'qualify' }]; drawSegs(); }
        return;
      }
      S.ok = false; $('#live').classList.add('off'); $('#liveTxt').textContent = 'Reconnecting';
      return;
    }
    $('#live').classList.remove('off'); $('#liveTxt').textContent = 'Live';

    const changed = [];
    results.forEach((res, i) => {
      const prev = S.data[i];
      const rows = res.rows || [];
      const hot = new Set();
      if (prev) {
        const before = new Map(prev.rows.map(r => [key(r), r.best_ms]));
        rows.forEach(r => { const b = before.get(key(r)); if (b === undefined || r.best_ms < b) hot.add(key(r)); });
        const p1 = rows[0], o1 = prev.rows[0];
        if (p1 && (!o1 || p1.best_ms < o1.best_ms)) {
          const id = key(p1) + ':' + p1.best_ms;          // one lap can top several boards: celebrate it once
          if (!S.seen.has(id)) { S.seen.add(id); S.queue.push({ board: i, row: p1 }); }
        }
      }
      if (hot.size && prev) changed.push(i);
      S.data[i] = { rows, hot: hot.size ? hot : (prev && prev.hot) || new Set(), hotAt: hot.size ? Date.now() : (prev && prev.hotAt) || 0, sig: rows.map(r => key(r) + r.best_ms).join('|') };
    });

    const first = results[0] || {};
    if (first.drivers != null) $('#count').textContent = first.drivers + ' drivers';
    const ll = first.last_lap;
    if (ll && ll.id !== S.lastLapId) {
      S.lastLapId = ll.id;
      const el = $('#last');
      el.innerHTML = 'Last lap <b>' + esc(ll.display) + '</b><em class="num">' + esc(ll.lap_time) + '</em>' + esc(modeLabel(ll.mode));
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    }

    if (S.queue.length && !S.celebrating) celebrate(S.queue.shift());
    else if (!S.celebrating) {
      // a lap just changed another board: go and show it (not more often than every 8 s)
      const other = changed.find(i => i !== S.cur);
      if (other !== undefined && !changed.includes(S.cur) && Date.now() - S.shownAt > 8000) {
        S.cur = other; render(true); restartRotation();
      } else render(false);
    }
  }

  // every second: has a lap arrived (or the board been reset)? then fetch the boards straight away
  async function watch() {
    if (S.fallback) return;
    try {
      const r = await api.get('/api/x/rev');
      const sig = r.last_lap + ':' + r.board_rev + ':' + r.board_since;
      if (sig !== S.revSig) { S.revSig = sig; await poll(); }
    } catch (e) { }
  }

  function render(swap) {
    const b = boards[S.cur], d = S.data[S.cur];
    if (!d) return;
    const sig = S.cur + ':' + d.sig;
    if (!swap && sig === S.shown) return;
    const changedBoard = !S.shown.startsWith(S.cur + ':');
    S.shown = sig;
    if (changedBoard || swap) S.shownAt = Date.now();

    $('#title').textContent = b.title;
    $$pips();
    const rows = d.rows;
    document.body.classList.toggle('is-empty', rows.length === 0);
    $('#empty').hidden = rows.length !== 0;
    const fresh = Date.now() - d.hotAt < 20000;

    const p1 = rows[0];
    if (p1) {
      $('#lName').textContent = p1.display;
      fit($('#lName'), 6.6);
      $('#lCity').textContent = city(p1.city);
      $('#lTime').textContent = p1.best;
      fit($('#lTime'), 6);
      $('#lMeta').textContent = [b.mode === 'all' || !b.mode ? modeLabel(p1.mode) : '', p1.laps ? p1.laps + (p1.laps === 1 ? ' lap' : ' laps') : ''].filter(Boolean).join('  /  ');
    }
    $('#rows').innerHTML = rows.slice(1, ROWS).map(r =>
      '<li class="row' + (fresh && d.hot.has(key(r)) ? ' hot' : '') + '">' +
      '<span class="pos num">' + r.rank + '</span>' +
      '<span class="nm"><b>' + esc(r.display) + '</b><small>' + esc(city(r.city)) + '</small></span>' +
      '<span class="tm num">' + esc(r.best) + '</span><span class="gp num">' + fmtGap(r.gap_ms) + '</span></li>').join('');

    if (swap || changedBoard) {
      ['#lead', '#rows'].forEach(s => { const el = $(s); el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap'); });
      const t = $('#title'); t.classList.remove('swap'); void t.offsetWidth; t.classList.add('swap');
    }
  }

  // shrink a one-line text until it fits its column (measured on the text itself; italics lean, so keep 4 % spare)
  function fit(el, maxRem) {
    let size = maxRem;
    el.style.fontSize = size + 'rem';
    const r = document.createRange(); r.selectNodeContents(el);
    const room = el.clientWidth * 0.96;
    while (r.getBoundingClientRect().width > room && size > 2.4) { size -= 0.2; el.style.fontSize = size + 'rem'; }
  }

  function $$pips() {
    const pips = document.querySelectorAll('#pips i');
    pips.forEach((p, i) => { if (i === S.cur) { if (!p.classList.contains('on')) { p.classList.add('on'); } } else p.classList.remove('on'); });
  }

  async function celebrate(ev) {
    S.celebrating = true;
    const b = boards[ev.board];
    $('#recName').textContent = ev.row.display;
    $('#recName').style.fontSize = ev.row.display.length > 12 ? '6.4rem' : '';
    $('#recTime').textContent = ev.row.best;
    $('#recSub').textContent = [b.title, city(ev.row.city)].filter(Boolean).join('  /  ');
    const r = $('#record');
    r.classList.remove('on'); void r.offsetWidth; r.classList.add('on');
    await sleep(700);
    S.cur = ev.board; S.shown = '';
    render(true);
    restartRotation();
    await sleep(5400);
    r.classList.remove('on');
    S.celebrating = false;
    if (S.queue.length) celebrate(S.queue.shift());
  }

  let rotT;
  function restartRotation() {
    clearInterval(rotT);
    const pips = document.querySelectorAll('#pips i');
    pips.forEach(p => p.classList.remove('on'));
    $$pips();
    if (boards.length < 2) return;
    rotT = setInterval(() => {
      if (S.celebrating) return;
      S.cur = (S.cur + 1) % boards.length;
      document.querySelectorAll('#pips i').forEach(p => p.classList.remove('on'));
      render(true);
    }, ROT * 1000);
  }

  await poll();
  render(true);
  restartRotation();
  setInterval(watch, 1000);                                   // new lap on the board within about a second
  setInterval(() => { if (!S.celebrating) poll(); }, 15000);  // full refresh now and then (and the no-database fallback)
})();

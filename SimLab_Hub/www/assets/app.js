/* LIWA 2027 tablet app: driver registration kiosk + staff console for the SimLab Hub */
(async function () {
  'use strict';
  const { api, fmtLap, fmtGap, esc, dunes } = window.LIWA;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const LATIN = /^[A-Za-z0-9 .'\-]+$/;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const cfg = await window.LIWA.loadConfig();
  dunes($('#dunes'), { seed: 11, motion: cfg.background });
  document.title = cfg.event;
  $('#eventName').textContent = cfg.event;

  // ------------------------------------------------------------ shared state
  const st = {
    screen: '', status: null, hubOk: null, draft: null, lastTouch: Date.now(),
    tab: 'seats', bc: null, pending: null, peopleRev: -1, dbPeople: {}, timesSeg: 'practice', dragging: false
  };

  // ------------------------------------------------------------ shift lights (progress)
  const SHIFT = 'gggggrrrrrbbbbb';
  $('#shift').innerHTML = SHIFT.split('').map(c => '<i class="' + c + '"></i>').join('');
  function shift(n) {
    $$('#shift i').forEach((el, i) => setTimeout(() => el.classList.toggle('on', i < n), reduced ? 0 : Math.abs(i - n) * 18));
    $('#shift').classList.toggle('idle', n === 0);
  }

  // ------------------------------------------------------------ screens
  async function show(name, wipe) {
    if (wipe !== false && st.screen && !reduced) {
      const w = $('#wipe');
      w.classList.remove('run'); void w.offsetWidth; w.classList.add('run');
      clearTimeout(st.wipeT); st.wipeT = setTimeout(() => w.classList.remove('run'), 900);
      await sleep(260);
    }
    $$('.screen').forEach(s => s.classList.remove('on', 'enter'));
    const el = $('[data-screen="' + name + '"]');
    el.classList.add('on', 'enter');
    st.screen = name;
    document.body.dataset.screen = name;
    shift(st.draft && name !== 'home' && name !== 'staff' && name !== 'pin' ? flowStep(name) : 0);
    if (name === 'phone') phoneLabel();
    if (name === 'home') setRace(race);
    const f = $('input.big', el);
    if (f) setTimeout(() => f.focus(), 350);
    else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (name === 'home') refreshFastest();
    if (name === 'seat') renderKioskSeats();
    if (name === 'staff') openTab(st.tab);
  }

  let toastT;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), bad ? 5200 : 3200);
  }

  function busy(btn, on) { if (btn) { btn.classList.toggle('busy', on); btn.disabled = on; } }

  // ------------------------------------------------------------ sheet (dialogs)
  function sheet(html, bind) {
    const s = $('#sheet');
    $('#sheetCard').innerHTML = html;
    s.hidden = false;
    if (bind) bind($('#sheetCard'));
    return s;
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheetCard').innerHTML = ''; }
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
  function confirmBox(title, text, okLabel, warn) {
    return new Promise(res => {
      sheet('<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><div class="sheet-actions"><button class="pill" data-x="0">Cancel</button><button class="pill ' + (warn ? 'warn' : 'red') + '" data-x="1">' + esc(okLabel) + '</button></div>', c => {
        $$('[data-x]', c).forEach(b => b.onclick = () => { closeSheet(); res(b.dataset.x === '1'); });
      });
    });
  }

  // race lock: offer the override, then resend with force
  async function withForce(fn) {
    try { return await fn(false); } catch (e) {
      if (e.error !== 'SEAT_LOCKED') throw e;
      const ok = await confirmBox('Race running', 'Cars are locked during the race. Change the driver anyway?', 'Override', true);
      if (!ok) return null;
      return await fn(true);
    }
  }

  // ------------------------------------------------------------ hub status (every 2 s)
  async function pollStatus() {
    try {
      st.status = await api.get('/api/status');
      setSignal(true);
    } catch (e) { setSignal(false); }
    if (st.screen === 'seat') renderKioskSeats();
    if (st.screen === 'done') updateReady();
    if (seatsPanelOpen) renderSeatsPanel();
    if (st.screen === 'staff') {
      renderStaffStatus();
      if (st.tab === 'seats') renderStaffSeats();
      if (st.tab === 'people' && st.status && st.status.rev !== st.peopleRev) loadPeople();
    }
  }
  function setSignal(ok) {
    if (st.hubOk === ok) return;
    st.hubOk = ok;
    $('#signal').className = 'signal ' + (ok ? 'ok' : 'bad');
    $('#signal').title = ok ? 'Hub connected' : 'Hub not answering';
    if (!ok) toast('The hub is not answering. Check the tablet is on the event Wi-Fi.', true);
  }
  setInterval(pollStatus, 2000);
  // last lap the hub received (staff console): proves the racing PCs are reporting laps
  async function pollLastLap() {
    if (st.screen !== 'staff') return;
    try {
      const b = await api.get('/api/x/leaderboard?limit=1');
      const l = b.last_lap;
      st.lastLap = l ? (l.at || '').slice(11, 16) + '  ' + l.display + '  ' + l.lap_time : '';
      renderStaffStatus();
    } catch (e) { }
  }
  setInterval(pollLastLap, 5000);

  // ------------------------------------------------------------ PIN pad
  let pinMode = 'setup', pinVal = '';
  $('#pad').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Enter']
    .map(k => '<button class="' + (k.length > 1 ? 'fn' : '') + '" data-k="' + k + '">' + k + '</button>').join('');
  function drawPin() {
    const n = Math.max(4, pinVal.length);
    $('#pinDots').innerHTML = Array.from({ length: n }, (_, i) => '<i class="' + (i < pinVal.length ? 'on' : '') + '"></i>').join('');
  }
  $('#pad').addEventListener('click', async e => {
    const k = e.target.dataset && e.target.dataset.k;
    if (!k) return;
    if (k === 'Clear') pinVal = '';
    else if (k === 'Enter') return tryPin();
    else if (pinVal.length < 8) pinVal += k;
    drawPin();
  });
  async function tryPin() {
    const prev = api.pin;
    api.pin = pinVal;
    try {
      await api.get('/api/seats');
      if (pinMode === 'setup') { api.setPin(pinVal); show('home'); }
      else { api.pin = prev; if (prev !== pinVal) api.setPin(pinVal); show('staff'); }
    } catch (e) {
      api.pin = prev;
      if (e.error === 'BAD_PIN') {
        const d = $('#pinDots'); d.classList.remove('err'); void d.offsetWidth; d.classList.add('err');
      } else toast(e.message, true);
    }
    pinVal = ''; drawPin();
  }
  function askPin(mode) {
    pinMode = mode; pinVal = ''; drawPin();
    $('#pinTitle').textContent = mode === 'setup' ? 'Staff PIN' : 'Staff';
    $('#pinCancel').hidden = mode === 'setup';
    show('pin');
  }
  $('#pinCancel').onclick = () => show('home');

  // ------------------------------------------------------------ hidden staff gestures (a bar at the top fills while holding)
  //   invisible button, top left of every screen (and the big logo on the start screen):
  //     let go after 1.2 s = staff console; keep holding to 3 s = seats panel (kick a player out of a seat)
  //   LIWA logo (top right): hold 5 s = clear the leaderboard (laps and drivers stay in the database)
  const holdBar = document.createElement('div');
  holdBar.className = 'holdbar'; holdBar.innerHTML = '<i></i><span></span>';
  document.body.appendChild(holdBar);
  function holdGesture(el, steps) {          // steps: [{ at: ms, label, release?: fn, fire?: fn }]
    let t0 = 0, raf = 0, reached = -1, done = false;
    const total = steps[steps.length - 1].at;
    function tick() {
      const ms = performance.now() - t0;
      holdBar.firstChild.style.transform = 'scaleX(' + Math.min(1, ms / total) + ')';
      for (let i = steps.length - 1; i >= 0; i--) if (ms >= steps[i].at) { if (i !== reached) { reached = i; holdBar.className = 'holdbar on s' + i + (steps[i].fire ? ' danger' : ''); holdBar.lastChild.textContent = steps[i].label; } break; }
      const last = steps[steps.length - 1];
      if (ms >= last.at && last.fire) { done = true; end(); last.fire(); return; }
      raf = requestAnimationFrame(tick);
    }
    function start(e) {
      if (st.screen === 'pin') return;
      e.preventDefault();
      t0 = performance.now(); reached = -1; done = false;
      holdBar.className = 'holdbar on'; holdBar.lastChild.textContent = steps[0].hint || '';
      raf = requestAnimationFrame(tick);
    }
    function end() { cancelAnimationFrame(raf); holdBar.className = 'holdbar'; holdBar.firstChild.style.transform = 'scaleX(0)'; }
    function release() {
      if (!t0) return;
      const r = reached; t0 = 0; end();
      if (!done && r >= 0 && steps[r].release) steps[r].release();
    }
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', release);
    ['pointerleave', 'pointercancel'].forEach(ev => el.addEventListener(ev, () => { t0 = 0; end(); }));
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('dragstart', e => e.preventDefault());
  }
  [$('#hotspot'), $('#heroTitle')].forEach(el => holdGesture(el, [
    { at: 1200, label: 'Let go for staff. Keep holding for the seats', release: () => askPin('staff') },
    { at: 3000, label: 'Seats', fire: openSeatsPanel }
  ]));

  // ---------- seats panel: who is in which PC, kick anyone out (live while open)
  let seatsPanelOpen = false;
  function openSeatsPanel() {
    seatsPanelOpen = true;
    sheet('<div class="sp-head"><h3>Seats</h3><span class="sp-note">Kick sends that PC back to "enter your code". Registrations and lap times are kept.</span></div>' +
      '<div class="kick-grid" id="kickGrid"></div><div class="sheet-actions"><button class="pill" id="kAll">Clear all seats</button><span style="flex:1"></span><button class="pill red" id="kClose">Close</button></div>', c => {
      $('#kClose', c).onclick = () => { seatsPanelOpen = false; closeSheet(); };
      $('#kAll', c).onclick = () => { seatsPanelOpen = false; clearAllSeats(); };
      $('#kickGrid', c).addEventListener('click', onKick);
    });
    renderSeatsPanel();
    pollStatus();
  }
  const kickArm = {};   // seat -> 'armed' | 'force' (first tap arms, second tap kicks)
  function renderSeatsPanel() {
    const g = $('#kickGrid'); if (!g || $('#sheet').hidden) { seatsPanelOpen = false; return; }
    const seats = (st.status && st.status.seats) || [];
    g.innerHTML = seats.map(s => {
      const arm = kickArm[s.seat];
      const state = !s.pc_online ? '<span class="off">PC offline</span>' : s.pc_in_server ? '<span class="srv">In session</span>' : '<span>PC on</span>';
      return '<div class="kseat ' + (s.code ? 'taken' : 'free') + '"><div class="kn">' + s.seat + '</div>' +
        '<div class="kwho">' + (s.code ? '<b>' + esc(s.display) + '</b><small>' + esc(s.code) + '</small>' : '<b class="none">Free</b>') + '</div>' +
        '<div class="kst">' + state + '</div>' +
        (s.code ? '<button class="kick ' + (arm ? 'armed' : '') + '" data-k="' + s.seat + '">' + (arm === 'force' ? 'Race on: tap to force' : arm ? 'Tap again to kick' : 'Kick') + '</button>' : '<span class="kick-none"></span>') + '</div>';
    }).join('') || '<p class="empty-note">Waiting for the hub</p>';
  }
  async function onKick(e) {
    const b = e.target.closest('[data-k]'); if (!b) return;
    const n = +b.dataset.k, arm = kickArm[n];
    if (!arm) { kickArm[n] = 'armed'; renderSeatsPanel(); setTimeout(() => { if (kickArm[n] === 'armed') { delete kickArm[n]; renderSeatsPanel(); } }, 3500); return; }
    b.disabled = true;
    try {
      await api.del('/api/seats/' + n + (arm === 'force' ? '?force=1' : ''));
      delete kickArm[n]; toast('Seat ' + n + ' cleared'); await pollStatus();
    } catch (err) {
      if (err.error === 'SEAT_LOCKED') { kickArm[n] = 'force'; renderSeatsPanel(); }
      else { delete kickArm[n]; toast(err.message, true); renderSeatsPanel(); }
    }
  }
  holdGesture($('.liwa-logo'), [{ at: 5000, label: 'Clear the leaderboard', fire: resetBoard }]);

  async function clearAllSeats() {
    const taken = ((st.status && st.status.seats) || []).filter(s => s.code);
    if (!taken.length) return toast('All seats are already free');
    const ok = await confirmBox('Clear all seats?', taken.length + (taken.length === 1 ? ' driver leaves their seat' : ' drivers leave their seats') +
      '. Each car goes back to "enter your code". Registrations and lap times are kept.', 'Clear seats');
    if (!ok) return;
    try {
      const run = async force => { for (const s of taken) await api.del('/api/seats/' + s.seat + (force ? '?force=1' : '')); return true; };
      if (await withForce(run)) { toast('All seats cleared'); pollStatus(); }
    } catch (e) { toast(e.message, true); pollStatus(); }
  }
  async function resetBoard() {
    const ok = await confirmBox('Clear the leaderboard?', 'The screens start again from empty with the next lap. No data is deleted: every driver, lap and time stays saved and in Analytics.', 'Clear leaderboard');
    if (!ok) return;
    try {
      await api.post('/api/x/board/reset', {});
      sheet('<h3>Leaderboard cleared</h3><p>New laps from now on fill the board.</p><div class="sheet-actions"><button class="pill" id="bUndo">Undo</button><button class="pill red" id="bOk">Done</button></div>', c => {
        $('#bOk', c).onclick = closeSheet;
        $('#bUndo', c).onclick = async () => { try { await api.post('/api/x/board/restore', {}); toast('Leaderboard restored'); } catch (e) { toast(e.message, true); } closeSheet(); refreshFastest(); };
      });
      refreshFastest();
    } catch (e) { toast(e.message, true); }
  }

  // ------------------------------------------------------------ race type tabs (Hot lap is the default)
  //   Hot lap:    name > mobile > seat > lights
  //   Tournament: seat > name > mobile > lights
  const FLOWS = { HOTLAP: ['name', 'phone', 'seat', 'done'], TOURNAMENT: ['seat', 'name', 'phone', 'done'] };
  const modes = cfg.modes.slice(0, 2);
  let race = cfg.defaultMode && modes.find(m => m.id === cfg.defaultMode) ? cfg.defaultMode : modes[0].id;
  const RETURNING = ['verify', 'seat', 'done'];   // raced before: mobile > seat > lights
  const flow = () => (st.draft && st.draft.returning) ? RETURNING : (FLOWS[race] || FLOWS[race === modes[0].id ? 'HOTLAP' : 'TOURNAMENT'] || FLOWS.HOTLAP);

  $('#raceTabs').innerHTML = modes.map(m => '<button role="tab" data-r="' + esc(m.id) + '">' + esc(m.label) + '</button>').join('') + '<i class="tab-ink"></i>';
  function setRace(id) {
    race = id;
    $$('#raceTabs [data-r]').forEach((b, i) => {
      const on = b.dataset.r === id;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
      if (on) { const ink = $('#raceTabs .tab-ink'); ink.style.width = b.offsetWidth + 'px'; ink.style.transform = 'translateX(' + b.offsetLeft + 'px) skewX(-12deg)'; }
    });
    document.body.dataset.race = id;
  }
  $('#raceTabs').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) setRace(b.dataset.r); });
  addEventListener('resize', () => setRace(race));

  // shift lights fill across the steps of the current flow
  function flowStep(name) {
    const f = flow(), i = f.indexOf(name);
    return i < 0 ? 0 : Math.round(((i + 1) / f.length) * 15);
  }

  async function refreshFastest() {
    const el = $('#heroFast');
    try {
      let row = null;
      try { const b = await api.get('/api/x/leaderboard?limit=1&mode=' + encodeURIComponent(race)); row = b.rows[0]; }
      catch (e) { const t = await api.get('/api/times?session=practice'); row = t.rows[0]; }
      if (row) { el.innerHTML = 'To beat <b class="num">' + esc(row.best) + '</b> ' + esc(row.display); el.hidden = false; }
      else el.hidden = true;
    } catch (e) { el.hidden = true; }
  }
  setInterval(() => { if (st.screen === 'home') refreshFastest(); }, 15000);
  $('#raceTabs').addEventListener('click', () => refreshFastest());

  function next() { const f = flow(); show(f[f.indexOf(st.screen) + 1] || 'home'); }
  $$('.back').forEach(b => b.onclick = () => { const f = flow(), i = f.indexOf(st.screen); show(i > 0 ? f[i - 1] : 'home'); });

  function newDraft(returning) {
    st.draft = { race, returning, name: '', phone: '', consent: false, person: null, seat: 0, back: false };
    $('#iName').value = ''; $('#iPhone').value = ''; $('#iVerify').value = '';
    setConsent(false);
    ['#hName', '#hPhone', '#hSeat', '#hVerify'].forEach(h => { $(h).textContent = ''; $(h).classList.remove('err'); });
    $('#hName').textContent = 'English letters, please';
    $('#hVerify').textContent = 'The number you registered with';
    $('#seatHello').hidden = true; $('#verifyNew').hidden = true;
  }
  $('#start').onclick = () => { newDraft(false); show(flow()[0]); };
  $('#again').onclick = () => { newDraft(true); show('verify'); };

  // ------------------------------------------------------------ returning driver: verify by mobile
  $('#iVerify').addEventListener('input', () => { $('#iVerify').value = $('#iVerify').value.replace(/[^\d+\s-]/g, ''); $('#verifyNew').hidden = true; });
  $('#fVerify').addEventListener('submit', async e => {
    e.preventDefault();
    const v = $('#iVerify').value.trim();
    if (v.replace(/\D/g, '').length < 9) return fieldErr($('#iVerify'), '#hVerify', 'Type the full mobile number');
    const btn = $('#verifyGo');
    busy(btn, true);
    try {
      const r = await api.post('/api/x/lookup', { phone: v });
      const d = st.draft;
      d.person = r.person; d.back = true; d.phone = v;
      $('#seatHello').textContent = 'Welcome back, ' + (r.person.display || r.person.name);
      $('#seatHello').hidden = false;
      busy(btn, false);
      show('seat');
    } catch (err) {
      busy(btn, false);
      if (err.error === 'NOT_FOUND') { fieldErr($('#iVerify'), '#hVerify', 'This number is not registered yet'); $('#verifyNew').hidden = false; }
      else if (err.error === 'BAD_PIN') askPin('setup');
      else toast(err.message, true);
    }
  });
  $('#verifyNew').onclick = () => {
    const phone = $('#iVerify').value;
    newDraft(false);
    $('#iPhone').value = phone;
    show(flow()[0]);
  };

  function fieldErr(input, hint, msg) {
    $(hint).textContent = msg; $(hint).classList.add('err');
    if (input) { input.classList.remove('err'); void input.offsetWidth; input.classList.add('err'); input.focus(); }
  }

  // ------------------------------------------------------------ name
  $('#fName').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#iName').value.trim().replace(/\s+/g, ' ');
    if (!v) return fieldErr($('#iName'), '#hName', 'Type your name');
    if (!LATIN.test(v)) return fieldErr($('#iName'), '#hName', 'English letters only, please');
    st.draft.name = v;
    $('#hName').classList.remove('err');
    next();
  });
  $('#iName').addEventListener('input', () => {
    const v = $('#iName').value;
    if (v && !LATIN.test(v.trim() || 'a')) { $('#hName').textContent = 'English letters only, please'; $('#hName').classList.add('err'); }
    else { $('#hName').textContent = 'English letters, please'; $('#hName').classList.remove('err'); }
  });

  // ------------------------------------------------------------ mobile + consent, then register
  function setConsent(on) { $('#consent').setAttribute('aria-checked', on ? 'true' : 'false'); if (st.draft) st.draft.consent = on; $('#consent').classList.remove('err'); }
  $('#consent').onclick = () => setConsent($('#consent').getAttribute('aria-checked') !== 'true');
  $('#iPhone').addEventListener('input', () => { $('#iPhone').value = $('#iPhone').value.replace(/[^\d+\s-]/g, ''); });

  function displayName(n) {
    const parts = n.toUpperCase().split(' ').filter(Boolean);
    const d = parts.length > 1 ? parts[0] + ' ' + parts[parts.length - 1][0] : parts[0] || '';
    return d.slice(0, 18).trim();
  }

  $('#fPhone').addEventListener('submit', async e => {
    e.preventDefault();
    const d = st.draft;
    const v = $('#iPhone').value.trim();
    if (v.replace(/\D/g, '').length < 9) return fieldErr($('#iPhone'), '#hPhone', 'Type the full mobile number');
    if (!d.consent) { $('#consent').classList.add('err'); return fieldErr(null, '#hPhone', 'Tap the switch to agree'); }
    d.phone = v;
    $('#hPhone').textContent = ''; $('#hPhone').classList.remove('err');
    const btn = $('#phoneGo');
    busy(btn, true);
    if (d.person && d.registered === d.name + '|' + d.phone) { /* came back with Back: already registered */ }
    else try {
      const r = await api.post('/api/people', { name: d.name, display: displayName(d.name), city: cfg.defaultCity || 'UAE', phone: d.phone, consent: true });
      d.person = r.person; d.registered = d.name + '|' + d.phone;
    } catch (err) {
      if (err.error === 'PHONE_EXISTS' && err.data && err.data.person) { d.person = err.data.person; d.back = true; d.registered = d.name + '|' + d.phone; toast('Welcome back, ' + (d.person.display || d.person.name)); }
      else { busy(btn, false); if (err.error === 'BAD_PIN') return askPin('setup'); return toast(err.message, true); }
    }
    if (flow().indexOf('seat') > flow().indexOf('phone')) { busy(btn, false); return next(); }   // Hot lap: choose the seat now
    const ok = await takeSeat(d.seat);                                                           // Tournament: seat chosen first
    busy(btn, false);
    if (ok) finish(d.seat);
  });
  function phoneLabel() { $('#phoneGo span').textContent = flow().indexOf('seat') > flow().indexOf('phone') ? 'Next' : 'Start'; }

  // ------------------------------------------------------------ seat
  function renderKioskSeats() {
    const seats = (st.status && st.status.seats) || [];
    const d = st.draft || {};
    const mine = d.person && d.person.code;
    $('#kSeats').innerHTML = seats.map(s => {
      const me = (s.code && s.code === mine) || (!d.person && d.seat === s.seat && !s.code);
      const free = !s.code;
      return '<button class="seat ' + (me ? 'pick' : free ? 'free' : 'taken') + '" data-n="' + s.seat + '" ' + (free || me ? '' : 'disabled') + '>' +
        '<i class="dot ' + (s.pc_online ? 'on' : '') + '"></i><span class="n">' + s.seat + '</span>' +
        '<span class="who">' + (me ? 'You' : free ? (s.pc_online ? 'Ready' : 'Free') : esc(s.display)) + '</span></button>';
    }).join('') || '<p class="hint">Waiting for the hub</p>';
    $('#seatSkip').hidden = flow()[0] === 'seat';
  }
  async function takeSeat(n) {
    const s = st.status && st.status.seats && st.status.seats[n - 1];
    if (s && s.code && s.code !== st.draft.person.code) {
      toast('Seat ' + n + ' was just taken. Pick another one.', true);
      st.draft.seat = 0; show('seat'); return false;
    }
    try { await api.put('/api/seats/' + n, { code: st.draft.person.code }); return true; }
    catch (err) {
      if (err.error === 'SEAT_LOCKED') toast('Race running. Staff will seat you after it.', true);
      else toast(err.message, true);
      show('seat'); return false;
    }
  }
  $('#kSeats').addEventListener('click', async e => {
    const b = e.target.closest('.seat'); if (!b || b.disabled) return;
    const n = +b.dataset.n;
    $$('#kSeats .seat').forEach(x => x.classList.toggle('pick', x === b));
    st.draft.seat = n;
    if (!st.draft.person) { await sleep(reduced ? 0 : 350); return next(); }   // Tournament: seat first, details next
    if (await takeSeat(n)) finish(n);                                           // Hot lap: details done, go
  });
  $('#seatSkip').onclick = () => finish(0);

  // ------------------------------------------------------------ lights out
  async function finish(seat) {
    const d = st.draft;
    d.seat = seat;
    try { await api.post('/api/x/entry', { code: d.person.code, mode: d.race, seat }); }
    catch (e) { if (e.error !== 'DB_OFF') toast(e.message, true); }
    const mode = cfg.modes.find(m => m.id === d.race);
    $('#dWho').textContent = d.person.display || d.person.name;
    $('#dMode').textContent = mode ? mode.label : d.race;
    $('#dCode').textContent = d.person.code;
    if (seat) {           // the tablet already put them in the car: no code to type
      $('#dBigLabel').textContent = 'Seat';
      $('#dBig').textContent = seat;
      $('#dCodeBox').hidden = false;
    } else {              // not seated yet: the code is how staff (or the car) finds them
      $('#dBigLabel').textContent = 'Your code';
      $('#dBig').textContent = d.person.code;
      $('#dCodeBox').hidden = true;
    }
    updateReady();
    const L = $('#lights'), R = $('#reveal');
    L.classList.remove('out'); R.classList.remove('on');
    $$('i', L).forEach(i => i.classList.remove('on'));
    await show('done');
    if (!reduced) {
      for (const i of $$('i', L)) { await sleep(620); i.classList.add('on'); }
      await sleep(500 + Math.random() * 900);
    }
    $$('i', L).forEach(i => i.classList.remove('on'));
    const sh = $('#shift'); sh.classList.remove('flash'); void sh.offsetWidth; sh.classList.add('flash');
    L.classList.add('out');
    R.classList.add('on');
    clearTimeout(st.doneT);
    st.doneT = setTimeout(() => { if (st.screen === 'done') show('home'); }, cfg.kiosk.doneSeconds * 1000);
  }
  $('#doneBtn').onclick = () => { clearTimeout(st.doneT); show('home'); };

  // the car picks up its driver by itself within ~2 s; show it on the final screen
  function updateReady() {
    const d = st.draft, el = $('#dReady');
    if (!d || !d.person) return;
    if (!d.seat) { el.className = 'ready'; el.textContent = 'Staff will seat you'; return; }
    const s = st.status && st.status.seats && st.status.seats[d.seat - 1];
    if (s && s.pc_online && s.pc_code === d.person.code) { el.className = 'ready ok'; el.textContent = 'Your car is ready. Get in.'; }
    else if (s && !s.pc_online) { el.className = 'ready ok'; el.textContent = 'Head to seat ' + d.seat; }
    else { el.className = 'ready'; el.textContent = 'Getting your car ready'; }
  }

  // idle kiosk goes back to the start
  document.addEventListener('pointerdown', () => { st.lastTouch = Date.now(); }, true);
  document.addEventListener('keydown', () => { st.lastTouch = Date.now(); }, true);
  setInterval(() => {
    if (['name', 'phone', 'seat', 'verify'].includes(st.screen) && Date.now() - st.lastTouch > cfg.kiosk.idleSeconds * 1000) show('home');
  }, 2000);

  // ================================================================ STAFF
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) openTab(b.dataset.tab); });
  $('#exitStaff').onclick = () => show('home');
  function openTab(t) {
    st.tab = t;
    $$('#tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    $$('.pane').forEach(p => p.classList.toggle('on', p.dataset.pane === t));
    renderStaffStatus(); pollLastLap();
    if (t === 'seats') renderStaffSeats();
    if (t === 'people') { st.peopleRev = -1; loadPeople(); }
    if (t === 'director') pollBroadcast();
    if (t === 'times') { loadTimes(); boardLink(); }
  }
  function renderStaffStatus() {
    const s = st.status;
    if (!s) { $('#sStatus').innerHTML = '<span class="live">Hub offline</span>'; return; }
    $('#sStatus').innerHTML =
      (s.session ? '<span><b>' + esc(s.session) + '</b></span>' : '') +
      (s.locked ? '<span class="live">Locked</span>' : '') +
      '<span>TV <b>' + (s.broadcast_online ? 'online' : 'offline') + '</b></span>' +
      '<span><b>' + s.people_count + '</b> drivers</span>' +
      '<span id="lapInfo">' + (st.lastLap ? 'Last lap <b>' + esc(st.lastLap) + '</b>' : '<span class="live">No laps received yet</span>') + '</span>';
  }

  // ---------- cars
  function renderStaffSeats() {
    const s = st.status; if (!s) return;
    $('#lockBar').hidden = !s.locked;
    $('#sSeats').innerHTML = s.seats.map(x => {
      const mism = x.code && x.pc_online && x.pc_code && x.pc_code !== x.code && x.assigned_at && (Date.now() - new Date(x.assigned_at).getTime() > 6000);
      return '<div class="seat ' + (x.code ? '' : 'empty') + '">' +
        '<i class="dot ' + (x.pc_online ? 'on' : '') + '"></i>' +
        '<span class="n">' + x.seat + '</span>' +
        '<div><div class="name">' + (x.code ? esc(x.display) : '&nbsp;') + '</div>' +
        '<div class="meta">' + (x.code ? '<span>' + esc(x.code) + '</span><span>' + esc(x.city || '') + '</span>' : '') +
        '<span class="' + (x.pc_in_server ? 'srv' : '') + '">' + (!x.pc_online ? 'PC offline' : x.pc_in_server ? 'On server' : 'Solo') + '</span></div>' +
        (mism ? '<div class="warn">PC is still on ' + esc(x.pc_code) + '</div>' : '') + '</div>' +
        '<div class="acts"><button data-a="assign" data-n="' + x.seat + '">' + (x.code ? 'Change' : 'Assign') + '</button>' +
        (x.code ? '<button data-a="move" data-n="' + x.seat + '" data-c="' + x.code + '">Move</button><button data-a="clear" data-n="' + x.seat + '">Clear</button>' : '') +
        '</div></div>';
    }).join('');
  }
  $('#sSeats').addEventListener('click', async e => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const n = +b.dataset.n;
    if (b.dataset.a === 'assign') pickPerson(n);
    if (b.dataset.a === 'move') pickSeat(b.dataset.c, n);
    if (b.dataset.a === 'clear') {
      try {
        const r = await withForce(f => api.del('/api/seats/' + n + (f ? '?force=1' : '')));
        if (r) { toast('PC ' + n + ' cleared'); pollStatus(); }
      } catch (err) { toast(err.message, true); }
    }
  });

  async function assign(n, code) {
    try {
      const r = await withForce(f => api.put('/api/seats/' + n, f ? { code, force: true } : { code }));
      if (r) { toast(r.seat.display + ' on PC ' + n + (r.moved_from ? ' (moved from PC ' + r.moved_from + ')' : '')); closeSheet(); pollStatus(); }
    } catch (err) { toast(err.message, true); }
  }

  function pickPerson(n) {
    sheet('<h3>PC ' + n + '</h3><p>Choose the driver</p><input class="field" id="ppQ" type="search" placeholder="Search name, code, phone"><div class="plist" id="ppList" style="margin-top:12px"></div>', c => {
      const q = $('#ppQ', c);
      let t;
      const load = async () => {
        try {
          const r = await api.get('/api/people?q=' + encodeURIComponent(q.value.trim()));
          const list = r.people.slice(-60).reverse();
          $('#ppList', c).innerHTML = list.map(p =>
            '<button class="prow" data-c="' + p.code + '" style="grid-template-columns:90px 1fr 120px"><span class="c">' + p.code + '</span>' +
            '<span class="nm"><b>' + esc(p.display) + '</b><small>' + esc(p.name) + ' / ' + esc(p.city) + '</small></span>' +
            '<span class="st">' + (p.seat ? 'PC ' + p.seat : '') + '</span></button>').join('') || '<p class="empty-note">No driver found</p>';
        } catch (e) { toast(e.message, true); }
      };
      q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
      $('#ppList', c).addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) assign(n, b.dataset.c); });
      load();
    });
  }

  function pickSeat(code, from) {
    const seats = (st.status && st.status.seats) || [];
    sheet('<h3>Move to</h3><p>The driver leaves PC ' + from + '</p><div class="seats kiosk-seats">' + seats.map(s =>
      '<button class="seat ' + (s.code ? 'taken' : 'free') + '" data-n="' + s.seat + '" ' + (s.seat === from ? 'disabled' : '') + ' style="opacity:' + (s.seat === from ? .3 : 1) + '">' +
      '<i class="dot ' + (s.pc_online ? 'on' : '') + '"></i><span class="n">' + s.seat + '</span><span class="who">' + (s.code ? esc(s.display) + ' (replace)' : 'Free') + '</span></button>').join('') + '</div>', c => {
      $$('[data-n]', c).forEach(b => b.onclick = () => assign(+b.dataset.n, code));
    });
  }

  // ---------- drivers
  let pTimer;
  $('#pSearch').addEventListener('input', () => { clearTimeout(pTimer); pTimer = setTimeout(() => { st.peopleRev = -1; loadPeople(); }, 250); });
  $('#pNew').onclick = () => { show('home').then(() => $('#start').click()); };
  function csvLinks() {
    $('#pCsv').href = '/api/people.csv?pin=' + encodeURIComponent(api.pin);
    $('#pCsv2').href = '/api/x/export.csv?pin=' + encodeURIComponent(api.pin);
  }
  async function loadPeople() {
    csvLinks();
    try {
      const r = await api.get('/api/people?q=' + encodeURIComponent($('#pSearch').value.trim()));
      st.peopleRev = r.rev;
      try { st.dbPeople = (await api.get('/api/x/people')).people || {}; } catch (e) { st.dbPeople = {}; }
      const list = r.people.slice().reverse();
      $('#pList').innerHTML = list.map(p => {
        const x = st.dbPeople[p.code] || {};
        const m = cfg.modes.find(mm => mm.id === x.mode);
        return '<button class="prow" data-c="' + p.code + '"><span class="c">' + p.code + '</span>' +
          '<span class="nm"><b>' + esc(p.display) + '</b><small>' + esc(p.name) + '</small></span>' +
          '<span class="mu hide-s">' + esc(p.city) + '</span><span class="mu num hide-s">' + esc(p.phone) + '</span>' +
          '<span class="md">' + esc(m ? m.label : (x.mode || '')) + '</span>' +
          '<span class="num">' + esc(x.best || '') + '</span><span class="st">' + (p.seat ? 'PC ' + p.seat : '') + '</span></button>';
      }).join('') || '<p class="empty-note">No drivers yet. Tap New driver to register the first.</p>';
      st.peopleList = r.people;
    } catch (e) { toast(e.message, true); }
  }
  $('#pList').addEventListener('click', e => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    const p = (st.peopleList || []).find(x => x.code === b.dataset.c); if (p) editPerson(p);
  });

  function editPerson(p) {
    const x = st.dbPeople[p.code] || {};
    const opts = cfg.modes.map(m => '<option value="' + esc(m.id) + '"' + (m.id === x.mode ? ' selected' : '') + '>' + esc(m.label) + '</option>').join('');
    sheet('<h3>' + esc(p.display) + ' <span class="num" style="color:var(--sabbia);font-style:italic">' + p.code + '</span></h3>' +
      '<p>Registered ' + esc((p.registered_at || '').replace('T', ' ')) + (x.laps ? ' / ' + x.laps + ' laps / best ' + esc(x.best) : '') + '</p>' +
      '<div class="form-grid">' +
      '<label>Name<input class="field" id="eName" maxlength="40" value="' + esc(p.name) + '"></label>' +
      '<label>TV name<input class="field" id="eDisp" maxlength="18" value="' + esc(p.display) + '"></label>' +
      '<label>City<input class="field" id="eCity" maxlength="30" value="' + esc(p.city) + '"></label>' +
      '<label>Mobile<input class="field num" id="ePhone" type="tel" value="' + esc(p.phone) + '"></label>' +
      '<label>Mode<select class="field" id="eMode"><option value="">-</option>' + opts + '</select></label>' +
      '</div><div class="sheet-actions">' +
      '<button class="pill" id="eDel">Delete</button><button class="pill" id="eSeat">Put in a car</button><span style="flex:1"></span>' +
      '<button class="pill" id="eCancel">Cancel</button><button class="pill red" id="eSave">Save</button></div>', c => {
      $('#eCancel', c).onclick = closeSheet;
      $('#eSeat', c).onclick = () => pickSeat(p.code, p.seat || 0);
      $('#eDel', c).onclick = async () => {
        if (!(await confirmBox('Delete ' + p.display + '?', 'Their code ' + p.code + ' stops working. Lap times already driven stay in the records.', 'Delete'))) return;
        try { await api.del('/api/people/' + p.code); toast('Deleted'); loadPeople(); } catch (e) { toast(e.message, true); }
      };
      $('#eSave', c).onclick = async () => {
        const body = { name: $('#eName', c).value.trim(), display: $('#eDisp', c).value.trim(), city: $('#eCity', c).value.trim(), phone: $('#ePhone', c).value.trim() };
        try {
          await api.put('/api/people/' + p.code, body);
          const m = $('#eMode', c).value;
          if (m && m !== x.mode) await api.post('/api/x/entry', { code: p.code, mode: m, seat: p.seat || 0 });
          closeSheet(); toast('Saved'); st.peopleRev = -1; loadPeople();
        } catch (e) { toast(e.message, true); }
      };
    });
  }

  // ---------- director (broadcast control)
  async function pollBroadcast() {
    try { st.bc = await api.get('/api/broadcast'); } catch (e) { st.bc = null; }
    const p = st.pending;
    if (p && st.bc && st.bc.status && st.bc.status.last_command >= p.id) { p.btn && p.btn.classList.remove('wait'); st.pending = null; }
    if (p && Date.now() - p.t > 10000) { p.btn && p.btn.classList.remove('wait'); st.pending = null; toast('The TV PC did not take the command', true); }
    renderDirector();
  }
  setInterval(() => { if (st.screen === 'staff' && st.tab === 'director') pollBroadcast(); }, 1000);

  async function cmd(action, fields, btn) {
    try {
      const r = await api.post('/api/broadcast/command', Object.assign({ action }, fields || {}));
      if (!r.broadcast_online) toast('TV PC offline: the command will be dropped in 10 s', true);
      if (st.pending && st.pending.btn) st.pending.btn.classList.remove('wait');
      if (btn) btn.classList.add('wait');
      st.pending = { id: r.id, btn, t: Date.now() };
    } catch (e) { toast(e.message, true); }
  }

  const CAMS = ['track', 'chase', 'bonnet', 'chase2', 'bumper', 'heli', 'cockpit'];
  const OVS = ['tower', 'racecontrol', 'caption', 'camlabel', 'minimap'];
  $('#posBtns').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8].map(i => '<button data-pos="' + i + '">P' + i + '</button>').join('');

  function renderDirector() {
    const bc = st.bc, s = bc && bc.status, off = !bc || !bc.online || !s;
    const d = (s && s.director) || {};
    const idle = !off && !d.active;
    $('#dir').classList.toggle('off', off);
    $('#dirOff').hidden = !off && !idle;
    $('#dirOff').textContent = off ? 'TV PC offline' : 'Director idle: turn on Auto director, or wait for the session';
    $$('.dir-grid > .blk:first-child, #cams').forEach(x => x.style.opacity = idle ? .35 : '');
    if (!s) { $('#onAir').innerHTML = '<span class="drv">No signal</span>'; return; }
    $('#onAir').innerHTML = '<span class="tag">On air</span><span class="drv">' + esc(d.car >= 0 ? d.driver : '-') + '</span>' +
      '<span class="cam">Camera<b>' + esc(d.camera_label || '-') + '</b></span>' +
      '<span class="mode-l">Director<b class="' + esc(d.mode) + '">' + (d.mode === 'manual' ? 'Manual' : 'Auto') + '</b></span>';
    const drivers = s.drivers || [];
    $$('#posBtns button').forEach(b => { const dr = drivers[+b.dataset.pos - 1]; b.classList.toggle('air', !!(dr && dr.on_air)); b.disabled = !dr; b.style.opacity = dr ? '' : .3; });
    $('#dList').innerHTML = drivers.map(x =>
      '<button class="drow ' + (x.on_air ? 'air ' : '') + (x.dnf || x.offline ? 'dnf' : '') + '" data-car="' + x.car + '"><b>P' + x.pos + '</b><span>' + esc(x.name) + '</span><span class="v num">' + esc(x.value || '') + '</span></button>').join('') ||
      '<p class="empty-note">No session running</p>';
    const cams = s.cameras || [];
    $('#cams').innerHTML = '<div class="cam-head"><span></span><span>Auto</span><span>By hand</span></div>' + cams.map(c =>
      '<div class="cam"><button class="put ' + (c.on_air ? 'air' : '') + '" data-cam="' + c.id + '">' + esc(c.label) + '</button>' +
      '<button class="' + (c.auto ? 'on' : '') + '" data-auto="' + c.id + '" data-v="' + (c.auto ? 1 : 0) + '">' + (c.auto ? 'On' : 'Off') + '</button>' +
      '<button class="' + (c.hand ? 'on' : '') + '" data-hand="' + c.id + '">' + (c.hand ? 'On' : 'Use') + '</button></div>').join('');
    $('#autoDir').setAttribute('aria-checked', d.auto_director ? 'true' : 'false');
    if (!st.dragging) {
      if (d.min_shot != null) { $('#minShot').value = d.min_shot; }
      if (d.auto_return != null) { $('#autoRet').value = d.auto_return; }
    }
    $('#minShotV').textContent = $('#minShot').value + ' s';
    $('#autoRetV').textContent = +$('#autoRet').value === 0 ? 'never' : $('#autoRet').value + ' s';
    const ovs = s.overlays || [];
    $('#ovs').innerHTML = ovs.map(o => '<button class="act ' + (o.on ? 'on' : '') + '" data-ov="' + o.id + '" data-v="' + (o.on ? 1 : 0) + '">' + esc(o.label) + '</button>').join('');
    const rv = !!(s.results && s.results.visible);
    $('#resToggle').classList.toggle('on', rv);
    $('#resToggle').dataset.v = rv ? 1 : 0;
  }

  $('#dir').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cmd) return cmd(b.dataset.cmd, null, b);
    if (b.dataset.pos) return cmd('position', { pos: +b.dataset.pos }, b);
    if (b.dataset.car != null) return cmd('driver', { car: +b.dataset.car }, b);
    if (b.dataset.cam) return cmd('camera', { camera: b.dataset.cam }, b);
    if (b.dataset.auto) return cmd('camera_auto', { camera: b.dataset.auto, on: b.dataset.v !== '1' }, b);
    if (b.dataset.hand) return cmd('camera_hand', { camera: b.dataset.hand }, b);
    if (b.dataset.ov) return cmd('overlay', { overlay: b.dataset.ov, on: b.dataset.v !== '1' }, b);
    if (b.id === 'resToggle') return cmd('results', { show: b.dataset.v !== '1' }, b);
    if (b.id === 'autoDir') return cmd('auto_director', { on: b.getAttribute('aria-checked') !== 'true' }, b);
  });
  [['#minShot', 'min_shot'], ['#autoRet', 'auto_return']].forEach(([sel, action]) => {
    const el = $(sel);
    el.addEventListener('pointerdown', () => { st.dragging = true; });
    el.addEventListener('input', () => { st.dragging = true; renderDirector(); });
    el.addEventListener('change', () => { st.dragging = false; cmd(action, { seconds: +el.value }); });   // send when the finger lifts
  });

  // ---------- times
  async function boardLink() {
    try {
      const i = await api.get('/api/x/info');
      if (i.board_port) $('#boardLink').href = location.protocol + '//' + location.hostname + ':' + i.board_port + '/';
    } catch (e) { }
  }
  st.timesSeg = 'm:' + cfg.modes[0].id;
  $('#tSeg').innerHTML = cfg.modes.map(m => '<button data-s="m:' + esc(m.id) + '">' + esc(m.label) + '</button>').join('') +
    '<button data-s="m:all">All</button><button data-s="s:practice">Today (server)</button>';
  $$('#tSeg button')[0].classList.add('on');
  $('#tSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    st.timesSeg = b.dataset.s;
    $$('#tSeg button').forEach(x => x.classList.toggle('on', x === b));
    loadTimes();
  });
  async function loadTimes() {
    try {
      let rows;
      const [kind, val] = st.timesSeg.split(':');
      if (kind === 'm') rows = (await api.get('/api/x/leaderboard?limit=100&mode=' + encodeURIComponent(val))).rows;
      else rows = (await api.get('/api/times?session=' + val)).rows;
      $('#tList').innerHTML = rows.map(r => {
        const m = cfg.modes.find(mm => mm.id === r.mode);
        return '<div class="trow"><span class="r num">' + r.rank + '</span><span><b>' + esc(r.display) + '</b></span>' +
          '<span class="mu hide-s">' + esc(r.city || '') + (m ? ' / ' + esc(m.label) : '') + '</span>' +
          '<span class="t num">' + esc(r.best) + '</span><span class="g num">' + fmtGap(r.gap_ms) + '</span><span class="mu num hide-s">' + r.laps + ' laps</span></div>';
      }).join('') || '<p class="empty-note">No laps yet</p>';
    } catch (e) { $('#tList').innerHTML = '<p class="empty-note">' + esc(e.message) + '</p>'; }
  }
  setInterval(() => { if (st.screen === 'staff' && st.tab === 'times') loadTimes(); }, 5000);

  // ------------------------------------------------------------ background music (tablet only, 20 %)
  // Browsers only allow sound after a touch, so it starts on the first tap (PIN pad or Start).
  // The level goes through Web Audio: iPads ignore audio.volume.
  const music = (function () {
    const m = cfg.music || {};
    if (!m.src) return { toggle() { }, on: false };
    const KEY = 'liwa2027.music';
    let on = (function () { try { return localStorage.getItem(KEY) !== 'off'; } catch (e) { return true; } })();
    const level = Math.max(0, Math.min(1, m.volume == null ? 0.2 : +m.volume));
    const el = new Audio(); el.src = m.src; el.loop = true; el.preload = 'auto';
    let ctx = null, gain = null, started = false;
    function fade(to, secs) {
      if (gain) { const t = ctx.currentTime; gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t); gain.gain.linearRampToValueAtTime(to, t + secs); }
      else el.volume = to;
    }
    function start() {
      if (!on) return;
      try {
        if (!ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) { ctx = new AC(); gain = ctx.createGain(); gain.gain.value = 0; ctx.createMediaElementSource(el).connect(gain).connect(ctx.destination); }
        }
        if (ctx && ctx.state === 'suspended') ctx.resume();
      } catch (e) { ctx = null; gain = null; }
      if (!gain) el.volume = level;
      const p = el.play(); if (p && p.catch) p.catch(() => { });
      fade(level, 2.5);
      started = true;
    }
    function stop() { fade(0, 0.6); setTimeout(() => { if (!on) el.pause(); }, 700); }
    ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { if (on && (!started || el.paused)) start(); }, true));
    document.addEventListener('visibilitychange', () => { if (document.hidden) el.pause(); else if (on && started) start(); });
    return {
      get on() { return on; },
      toggle() { on = !on; try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (e) { } if (on) start(); else stop(); return on; }
    };
  })();
  function musicLabel() { $('#musicBtn').textContent = music.on ? 'Music on' : 'Music off'; $('#musicBtn').classList.toggle('off', !music.on); }
  $('#musicBtn').onclick = () => { music.toggle(); musicLabel(); };
  musicLabel();

  // ------------------------------------------------------------ boot
  await pollStatus();
  if (!api.pin) return askPin('setup');
  try { await api.get('/api/seats'); show('home'); }
  catch (e) { if (e.error === 'BAD_PIN') askPin('setup'); else show('home'); }
})();

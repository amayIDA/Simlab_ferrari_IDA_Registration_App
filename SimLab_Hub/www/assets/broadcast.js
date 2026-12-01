/* LIWA 2027 broadcast remote: choose who the TV shows by PC number (SimLab Hub, HUB_API.md section 6) */
(async function () {
  'use strict';
  const { api, esc, dunes } = window.LIWA;
  const $ = s => document.querySelector(s);
  const cfg = await window.LIWA.loadConfig();
  dunes($('#dunes'), { seed: 57, motion: cfg.background });

  let bc = null, status = null, pending = null, toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 4000); }

  // ---------- PIN (the tablet app on this device may already have it)
  async function pinOk() { try { await api.get('/api/seats'); return true; } catch (e) { return e.error === 'BAD_PIN' ? false : true; } }
  $('#gateForm').addEventListener('submit', async e => {
    e.preventDefault();
    const prev = api.pin; api.pin = $('#gatePin').value.trim();
    if (await pinOk()) { api.setPin(api.pin); open(); }
    else { api.pin = prev; $('#gateErr').textContent = 'Wrong PIN'; $('#gatePin').select(); }
  });
  function open() { $('#gate').hidden = true; $('#bc').hidden = false; tick(); tickStatus(); }

  // ---------- commands, confirmed when the TV PC reports last_command >= id (section 6.3)
  async function cmd(action, fields, el) {
    try {
      const r = await api.post('/api/broadcast/command', Object.assign({ action }, fields || {}));
      if (!r.broadcast_online) toast('TV PC offline: the command is dropped after 10 s');
      if (pending && pending.el) pending.el.classList.remove('wait');
      if (el) el.classList.add('wait');
      pending = { id: r.id, el, t: Date.now() };
    } catch (e) {
      if (e.error === 'BAD_PIN') { $('#bc').hidden = true; $('#gate').hidden = false; return; }
      toast(e.message);
    }
  }

  // the driver running on PC n: matched by seat, then by code, then by TV name
  function driverOnPc(n) {
    const drivers = (bc && bc.status && bc.status.drivers) || [];
    const seat = status && status.seats ? status.seats[n - 1] : null;
    return drivers.find(d => d.seat === n) ||
      (seat && seat.code && drivers.find(d => d.code && d.code === seat.code)) ||
      (seat && seat.display && drivers.find(d => d.name === seat.display)) || null;
  }

  function render() {
    const s = bc && bc.status, online = !!(bc && bc.online && s);
    const dir = (s && s.director) || {};
    const idle = online && !dir.active;
    $('#sig').className = 'sig ' + (online ? 'ok' : 'bad');
    $('#sigTxt').textContent = online ? 'TV PC ' + (s.session_title || s.session || 'online') : 'TV PC offline';
    $('#bc').classList.toggle('off', !online);
    $('#bc').classList.toggle('idle', idle);
    const note = $('#note');
    note.hidden = online && !idle;
    note.textContent = !online ? 'TV PC offline. Start SimLab Broadcast on the TV PC.' : 'Director idle: no session running, or the auto director is off. Tap "Back to auto" to switch it on.';

    // on air
    const airDriver = (s && s.drivers || []).find(d => d.on_air || d.car === dir.car);
    let airPc = 0;
    for (let n = 1; n <= 8; n++) { const d = driverOnPc(n); if (d && airDriver && d.car === airDriver.car) { airPc = n; break; } }
    $('#airPc').textContent = airPc ? 'PC ' + airPc : '';
    $('#airName').textContent = dir.car >= 0 && dir.driver ? dir.driver : 'Nobody';
    $('#airCam').textContent = dir.camera_label || '-';
    $('#airMode').textContent = dir.mode === 'manual' ? 'Manual' : 'Auto';
    $('#airMode').className = dir.mode === 'manual' ? 'm-manual' : 'm-auto';

    // PC tiles
    const seats = (status && status.seats) || [];
    let html = '';
    for (let n = 1; n <= 8; n++) {
      const seat = seats[n - 1] || {}, d = driverOnPc(n);
      const onAir = !!(d && airDriver && d.car === airDriver.car);
      const who = d ? d.name : seat.code ? seat.display : 'Empty';
      const state = !seat.pc_online ? 'PC offline' : seat.pc_in_server ? 'In session' : 'Solo';
      const meta = d ? '<span class="p">P' + d.pos + '</span><span>' + esc(d.value || '') + '</span>' + (d.dnf ? '<span>DNF</span>' : '')
                     : seat.code ? '<span>Not in the session</span>' : '<span>No driver</span>';
      const keep = pending && pending.el && pending.el.dataset && +pending.el.dataset.pc === n ? ' wait' : '';
      html += '<button class="pc' + (onAir ? ' onair' : '') + (d ? '' : ' out') + keep + '" data-pc="' + n + '"' + (d ? ' data-car="' + d.car + '"' : ' disabled') + '>' +
        '<span class="n"><b>' + n + '</b><span>' + state + '</span></span>' +
        '<span class="who">' + esc(who) + '</span><span class="meta">' + meta + '</span></button>';
    }
    $('#pcs').innerHTML = html;
    if (pending && pending.el && pending.el.dataset && pending.el.dataset.pc) pending.el = $('[data-pc="' + pending.el.dataset.pc + '"]');

    // cameras
    const cams = (s && s.cameras) || [];
    const keepCam = pending && pending.el && pending.el.dataset && pending.el.dataset.cam;
    $('#cams').innerHTML = cams.map(c => '<button class="cam' + (c.on_air ? ' onair' : '') + (keepCam === c.id ? ' wait' : '') + '" data-cam="' + esc(c.id) + '">' + esc(c.label) + '</button>').join('');
    if (keepCam) pending.el = $('[data-cam="' + keepCam + '"]');
  }

  $('#pcs').addEventListener('click', e => { const b = e.target.closest('[data-car]'); if (b) cmd('driver', { car: +b.dataset.car }, b); });
  $('#cams').addEventListener('click', e => { const b = e.target.closest('[data-cam]'); if (b) cmd('camera', { camera: b.dataset.cam }, b); });
  $('#nextCam').onclick = e => cmd('next_camera', null, e.currentTarget);
  $('#autoBtn').onclick = e => {
    const s = bc && bc.status;
    if (s && s.director && !s.director.auto_director) cmd('auto_director', { on: true }, e.currentTarget);
    cmd('auto', null, e.currentTarget);
  };

  async function tick() {
    try { bc = await api.get('/api/broadcast'); } catch (e) { bc = null; }
    if (pending && bc && bc.status && bc.status.last_command >= pending.id) { if (pending.el) pending.el.classList.remove('wait'); pending = null; }
    if (pending && Date.now() - pending.t > 10000) { if (pending.el) pending.el.classList.remove('wait'); pending = null; toast('The TV PC did not take the command'); }
    render();
  }
  async function tickStatus() { try { status = await api.get('/api/status'); } catch (e) { } render(); }
  setInterval(() => { if (!$('#bc').hidden) tick(); }, 1000);
  setInterval(() => { if (!$('#bc').hidden) tickStatus(); }, 2000);

  if (api.pin && await pinOk()) open();
  else { $('#gate').hidden = false; $('#gatePin').focus(); }
})();

'use strict';
// Gio's Analog GA-2002 body: screens, mode switch, D-pads, playback grid.
const UI = (() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const body = document.body;
  let mode = 'camera';

  // ---------- screens ----------
  function go(m) {
    if (m === mode && body.classList.contains('m-' + m)) return;
    if (typeof rec !== 'undefined' && rec && m !== 'camera') return;          // never leave the camera mid-take
    body.classList.remove('m-camera', 'm-settings', 'm-playback');
    body.classList.add('m-' + m); mode = m;
    if (m !== 'playback') closePlayer();
    if (m === 'playback') refreshClips();
    if (m === 'settings' || m === 'playback') updMemory();
    if (m === 'camera') requestAnimationFrame(() => fitVF());
  }
  $$('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));

  // ---------- settings tabs ----------
  function tab(id) {
    $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === id));
    $$('.tab').forEach(t => t.classList.toggle('on', t.id === id));
    $('#tabtitle').textContent = $('#' + id).dataset.title;
    $('#s-settings .panel').scrollTop = 0;
    if (id === 't-store') updMemory();
  }
  $$('.tabs button').forEach(b => b.onclick = () => tab(b.dataset.tab));
  $$('[data-goto]').forEach(r => r.onclick = () => tab(r.dataset.goto));

  // ---------- memory readout ----------
  async function updMemory() {
    let txt = '-- GB free';
    try {
      const e = await navigator.storage.estimate();
      if (e && e.quota) txt = `${((e.quota - (e.usage || 0)) / 1e9).toFixed(1)} GB free`;
    } catch (err) {}
    $$('.memfree').forEach(el => el.textContent = txt);
    $('#storelbl').textContent = 'iPHONE (' + txt.replace(' free', '') + ')';
  }
  updMemory();

  // ---------- 3-position mode switch on the power screen ----------
  const sw = $('#pswitch'), knob = sw.querySelector('.knob');
  const stops = ['off', 'camera', 'playback'];
  let pos = 0;
  const FR = [0, 0.415, 1];                        // knob stops, as in the mockup's slot
  const near = f => FR.reduce((bi, v, i) => Math.abs(v - f) < Math.abs(FR[bi] - f) ? i : bi, 0);
  function place(i, animate = true) {
    pos = i; knob.style.transition = animate ? '' : 'none';
    knob.style.left = `${FR[i] * (100 - 205 / 6.06)}%`;
    $$('.modelbl span').forEach(s => s.classList.toggle('lit', s.dataset.m === stops[i]));
  }
  place(0, false);
  let drag = null;
  knob.addEventListener('pointerdown', e => {
    if (body.classList.contains('booting')) return;
    const r = sw.getBoundingClientRect();
    drag = { r, x0: e.clientX, l0: knob.offsetLeft };
    knob.style.transition = 'none'; knob.setPointerCapture(e.pointerId); e.preventDefault();
  });
  knob.addEventListener('pointermove', e => {
    if (!drag) return;
    const max = drag.r.width - knob.offsetWidth;
    const l = Math.max(0, Math.min(max, drag.l0 + e.clientX - drag.x0));
    knob.style.left = l + 'px';
    const i = near(l / max);
    $$('.modelbl span').forEach(s => s.classList.toggle('lit', s.dataset.m === stops[i]));
  });
  const release = () => {
    if (!drag) return;
    const max = drag.r.width - knob.offsetWidth, i = near(knob.offsetLeft / max);
    drag = null; place(i);
    if (i > 0) powerOn(stops[i]);
  };
  knob.addEventListener('pointerup', release); knob.addEventListener('pointercancel', release);
  // tapping a label also moves the switch there
  $$('.modelbl span').forEach((s, i) => s.onclick = () => { if (body.classList.contains('booting')) return; place(i); if (i > 0) powerOn(stops[i]); });
  $('#pset').onclick = () => { if (body.classList.contains('booting')) return; place(1); powerOn('camera'); };
  $('#pmenu').onclick = () => { if (body.classList.contains('booting')) return; place(1); powerOn('settings'); };
  function resetSwitch() { place(0); }

  // ---------- camera D-pad: ▲▼ gain, ◀▶ GL2/VHS look, OK display on/off ----------
  let msgT;
  function osdMsg(t) { const m = $('#osd-msg'); m.textContent = t; clearTimeout(msgT); msgT = setTimeout(() => m.textContent = '', 1400); }
  $$('#camdpad button').forEach(b => b.onclick = () => {
    const d = b.dataset.d, G = [0, 6, 12, 18];
    if (d === 'up' || d === 'dn') {
      const i = Math.max(0, Math.min(3, G.indexOf(+S.gain) + (d === 'up' ? 1 : -1)));
      S.gain = G[i]; saveSettings(); syncSettings(); osdMsg(`GAIN ${S.gain ? '+' : ''}${S.gain}dB`);
    } else if (d === 'lt' || d === 'rt') {
      if (rec) return;
      S.cam = S.cam === 'vhs' ? 'gl2' : 'vhs'; saveSettings(); syncSettings(); osdMsg(S.cam === 'vhs' ? 'CKC021 VHS-C' : 'GL2 MiniDV');
    } else {
      body.classList.toggle('osdoff');
    }
  });

  // ---------- playback ----------
  let clips = [], shown = [], selIdx = 0, filter = 'all';
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const p2 = n => String(n).padStart(2, '0');
  const dateOf = t => { const d = new Date(t); return `${MON[d.getMonth()]}. ${d.getDate()} ${d.getFullYear()}`; };
  const timeOf = t => { const d = new Date(t); let h = d.getHours(); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return `${h}:${p2(d.getMinutes())} ${ap}`; };
  const stampOf = t => `${dateOf(t)} ${timeOf(t)}`;
  const dur = s => (isFinite(s) && s >= 0) ? `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(Math.floor(s % 60))}` : '--:--:--';
  const isImport = c => /_DV_\d/.test(c.name) && !/^DV_/.test(c.name);
  function renderClips(all) {
    clips = all.slice().reverse();
    const n = clips.length;
    $('#clipsbtn').textContent = 'Clips';
    $('#pcount').textContent = n;
    $('#clipcount').textContent = n;
    $('#clipsize').textContent = `${(clips.reduce((t, c) => t + (c.blob ? c.blob.size : 0), 0) / 1e6).toFixed(1)} MB`;
    draw();
  }
  function draw() {
    shown = clips.filter(c => filter === 'all' || (filter === 'fav' ? c.fav : filter === 'import' ? isImport(c) : !isImport(c)));
    const g = $('#cliplist');
    g.querySelectorAll('video').forEach(v => { URL.revokeObjectURL(v.src.split('#')[0]); });
    g.innerHTML = '';
    if (!shown.length) {
      g.innerHTML = `<div class="empty">${filter === 'fav' ? 'No favourites yet.<br>Pick a clip and tap its star.' : 'No clips yet.<br>Press REC to record.'}</div>`;
      selIdx = 0; sb(); return;
    }
    selIdx = Math.min(selIdx, shown.length - 1);
    shown.forEach((c, i) => {
      const el = document.createElement('div'); el.className = 'thumb' + (i === selIdx ? ' cur' : '') + (c.fav ? ' isfav' : '');
      el.innerHTML = `<video muted playsinline preload="metadata"></video><svg class="ic"><use href="#i-cam"/></svg>
        <button class="fav" aria-label="Favourite"><svg><use href="#${c.fav ? 'i-starf' : 'i-star'}"/></svg></button>
        <div class="meta"><span>${dateOf(c.created)}<span class="t">${timeOf(c.created)}</span></span><span class="d">--:--:--</span></div>`;
      const v = el.querySelector('video');
      if (c.blob && c.blob.size) {
        v.src = URL.createObjectURL(c.blob) + '#t=0.1';
        v.onloadedmetadata = () => { el.querySelector('.d').textContent = dur(v.duration); };
      } else el.querySelector('.d').textContent = 'EMPTY';
      el.onclick = e => {
        if (e.target.closest('.fav')) { setFav(c, !c.fav); return; }
        if (i === selIdx) openPlayer(); else select(i);
      };
      g.appendChild(el);
    });
    sb();
  }
  function select(i) {
    if (!shown.length) return;
    selIdx = Math.max(0, Math.min(shown.length - 1, i));
    $$('#cliplist .thumb').forEach((t, j) => t.classList.toggle('cur', j === selIdx));
    const t = $$('#cliplist .thumb')[selIdx]; if (t) t.scrollIntoView({ block: 'nearest' });
    disarmDelete();
  }
  const grid = $('#cliplist');
  function sb() {
    const th = $('#sbthumb'), h = grid.scrollHeight, ch = grid.clientHeight;
    if (h <= ch + 2) { th.style.display = 'none'; return; }
    th.style.display = ''; th.style.height = `${100 * ch / h}%`; th.style.top = `${100 * grid.scrollTop / h}%`;
  }
  grid.addEventListener('scroll', sb, { passive: true });
  $$('.ptabs button').forEach(b => b.onclick = () => {
    filter = b.dataset.filter; selIdx = 0;
    $$('.ptabs button').forEach(x => x.classList.toggle('on', x === b)); closePlayer(); draw();
  });

  // player inside the LCD
  const player = $('#player'), pv = player.querySelector('video');
  let vol = 0.8, volT;
  function openPlayer() {
    const c = shown[selIdx]; if (!c || !c.blob || !c.blob.size) return;
    if (pv.src) URL.revokeObjectURL(pv.src);
    pv.src = URL.createObjectURL(c.blob); pv.volume = vol;
    $('#pname').textContent = stampOf(c.created);
    player.classList.add('open'); pv.play().catch(() => {});
  }
  function closePlayer() { if (!player.classList.contains('open')) return; pv.pause(); player.classList.remove('open'); }
  pv.ontimeupdate = () => {
    $('#ptime').textContent = dur(pv.currentTime);
    $('#pprog').style.width = `${100 * pv.currentTime / (isFinite(pv.duration) && pv.duration ? pv.duration : 1)}%`;
  };
  pv.onended = () => { $('#ptport [data-t=play]').classList.remove('on'); };
  pv.onplay = () => $('#ptport [data-t=play]').classList.add('on');
  pv.onpause = () => $('#ptport [data-t=play]').classList.remove('on');
  player.onclick = () => closePlayer();
  $$('#ptport button').forEach(b => b.onclick = () => {
    const t = b.dataset.t, open = player.classList.contains('open');
    if (t === 'play') { if (!open) openPlayer(); else pv.play(); }
    else if (t === 'pause') { if (open) pv.paused ? pv.play() : pv.pause(); }
    else if (t === 'rew') { if (open) pv.currentTime = Math.max(0, pv.currentTime - 5); else select(selIdx - 1); }
    else if (t === 'ff') { if (open) pv.currentTime = Math.min((pv.duration || 0), pv.currentTime + 5); else select(selIdx + 1); }
  });
  $$('#pdpad button').forEach(b => b.onclick = () => {
    const d = b.dataset.d, open = player.classList.contains('open');
    if (d === 'ok') { open ? (pv.paused ? pv.play() : pv.pause()) : openPlayer(); return; }
    if (open) { if (d === 'lt') pv.currentTime = Math.max(0, pv.currentTime - 5); if (d === 'rt') pv.currentTime += 5; if (d === 'up' || d === 'dn') closePlayer(); return; }
    select(selIdx + { up: -2, dn: 2, lt: -1, rt: 1 }[d]);
  });
  // T/W rocker = volume in playback
  (() => {
    const el = $('#volctl'); let dr = null, r = 0;
    el.addEventListener('pointerdown', e => { const b = el.getBoundingClientRect(); dr = { y: e.clientY, half: (b.height - 36) / 2 }; el.setPointerCapture(e.pointerId); e.preventDefault(); });
    el.addEventListener('pointermove', e => { if (!dr) return; r = Math.max(-1, Math.min(1, (e.clientY - dr.y) / dr.half)); el.style.setProperty('--r', r.toFixed(3)); });
    const up = () => { dr = null; r = 0; el.style.setProperty('--r', 0); };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    setInterval(() => {
      if (!r) return;
      vol = Math.max(0, Math.min(1, vol + r * 0.04)); pv.volume = vol;
      const o = $('#volosd'); o.textContent = 'VOL ' + '▮'.repeat(Math.round(vol * 10)).padEnd(10, '▯'); o.classList.add('on');
      clearTimeout(volT); volT = setTimeout(() => o.classList.remove('on'), 900);
    }, 80);
  })();
  // delete: two presses
  const del = $('#delbtn'); let delT;
  function disarmDelete() { del.classList.remove('armed'); del.textContent = 'Delete'; clearTimeout(delT); }
  del.onclick = async () => {
    const c = shown[selIdx]; if (!c) return;
    if (!del.classList.contains('armed')) { del.classList.add('armed'); del.textContent = 'Sure?'; delT = setTimeout(disarmDelete, 3000); return; }
    disarmDelete(); closePlayer(); await deleteClip(c.id);
  };
  $('#savebtn').onclick = e => { e.stopPropagation(); const c = shown[selIdx]; if (c) saveClip(c); };

  addEventListener('resize', () => { if (mode === 'camera') fitVF(); sb(); });
  return { go, renderClips, resetSwitch, osdMsg };
})();
refreshClips();

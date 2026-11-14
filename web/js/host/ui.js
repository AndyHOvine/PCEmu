// The page's toolbar, panels and touch controls for PCEmu (from GBEmu's and ZXEmu's, by HEWCO).
// GPL v2 or later, see LICENSE.

import { JOY_BUTTONS, JOY_LABELS, JOY_BITS, keyLabel } from './input.js';
import { SLOT_COUNT } from './savestates.js';

const ICONS = {
  reset: '<path d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/>',
  warp: '<path d="M3 6l8 6-8 6zm9 0l8 6-8 6z"/>',
  crt: '<path d="M3 4h18v13H3zm2 2v9h14V6zM8 19h8v2H8zM6 8h12v1H6zm0 3h12v1H6z"/>',
  mouse: '<path d="M12 2a6 6 0 0 0-6 6v8a6 6 0 0 0 12 0V8a6 6 0 0 0-6-6zm-1 2.1V9H8V8a4 4 0 0 1 3-3.9zm2 0A4 4 0 0 1 16 8v1h-3zM8 11h8v5a4 4 0 0 1-8 0z"/>',
  sound: '<path d="M4 9h4l5-4v14l-5-4H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/>',
  mute: '<path d="M4 9h4l5-4v14l-5-4H4zm12.6.4L18 8l2 2 2-2 1.4 1.4-2 2 2 2L22 15l-2-2-2 2-1.4-1.6 2-2z"/>',
  settings: '<path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>',
  load: '<path d="M3 5h7l2 2h9v12H3zm9 4l-4 4h3v4h2v-4h3z"/>',
  fullscreen: '<path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z"/>',
  pause: '<path d="M6 4h4v16H6zm8 0h4v16h-4z"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  states: '<path fill-rule="evenodd" d="M3 3h14l4 4v14H3zm3 2v5h10V5zm6 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/>',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}

function el(tag, attrs = {}, html = '') {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  if (html) e.innerHTML = html;
  return e;
}

const CPU_LABELS = [['286', '80286'], ['386', '80386'], ['486', '80486']];
const MHZ_CHOICES = [6, 8, 10, 12, 16, 20, 25, 33, 40, 50, 66, 100];
const CARD_LABELS = [['vga', 'VGA'], ['ega', 'EGA'], ['cga', 'CGA']];
const SCANLINES = [[0, 'Off'], [0.35, 'Light'], [0.6, 'Strong']];
const MOUSE_LABELS = [['capture', 'Captured (click the picture; Esc lets go)'], ['absolute', 'Follows the pointer'], ['off', 'Off']];

export function createUi(app, container) {
  const o = app.opts.ui;
  container.classList.add('pc');
  container.innerHTML = '';

  const screen = el('div', { class: 'pc-screen' });
  const canvas = el('canvas', { class: 'pc-canvas', tabindex: '0', 'aria-label': 'PC screen' });
  screen.append(canvas);

  const status = el('div', { class: 'pc-status' });
  const warpTag = el('span', { class: 'pc-tag' }, 'WARP');
  status.append(warpTag);
  screen.append(status);

  const toast = el('div', { class: 'pc-toast', role: 'status' });
  screen.append(toast);

  const start = el('div', { class: 'pc-start' },
    `<div class="pc-start-box"><div class="pc-start-title"></div>
     <button class="pc-start-btn" type="button">${icon('play')}<span>Click to start</span></button>
     <div class="pc-start-hint"></div></div>`);
  start.querySelector('.pc-start-title').textContent = o.title || 'PC';
  start.hidden = true;
  screen.append(start);

  const drop = el('div', { class: 'pc-drop' }, '<div>Drop a DOS program (EXE, COM) or a ZIP of a game\'s files</div>');
  drop.hidden = true;
  screen.append(drop);

  container.append(screen);

  const fileInput = el('input', { type: 'file', accept: '.exe,.com,.zip', hidden: '' });
  const btn = (name, title, onclick) => el('button', { class: 'pc-btn', type: 'button', title, 'aria-label': title, onclick }, icon(name));
  const toolbar = el('div', { class: 'pc-toolbar' });
  const h = app.opts.hotkeys;
  const hk = (name) => (h[name] ? ` (${h[name]})` : '');
  const bReset = btn('reset', 'Reset' + hk('reset'), () => app.reset());
  const bPause = btn('pause', 'Pause' + hk('pause'), () => app.pause(!app.paused));
  const bWarp = btn('warp', 'Warp speed' + hk('warp'), () => app.setWarp(!app.warp));
  const bCrt = btn('crt', 'Scanlines', () => app.setDisplay({ scanlines: app.renderer.scanlines > 0 ? 0 : 0.35 }));
  const bMouse = btn('mouse', 'Capture the mouse', () => { app.start(); if (document.pointerLockElement) document.exitPointerLock(); else if (canvas.requestPointerLock) canvas.requestPointerLock(); });
  const bMute = btn('sound', 'Sound', () => { app.start(); app.setMuted(!app.audio.muted); });
  const bLoad = btn('load', 'Load a program', () => fileInput.click());
  const bStates = btn('states', 'Save and load', () => toggleStates());
  const bSettings = btn('settings', 'Settings', () => toggleSettings());
  const bFull = btn('fullscreen', 'Full screen' + hk('fullscreen'), () => toggleFullscreen());
  const left = el('div', { class: 'pc-toolbar-group' });
  const right = el('div', { class: 'pc-toolbar-group' });
  const full = !o.minimal;
  const canLoad = full && o.allowFileDrop;
  if (full) left.append(bReset);
  left.append(bPause);
  if (full) left.append(bWarp);
  if (o.saveStates) right.append(bStates);
  right.append(bCrt);
  if (app.input.mouseMode === 'capture') right.append(bMouse);
  right.append(bMute);
  if (canLoad) right.append(bLoad);
  if (full && o.settings) right.append(bSettings);
  right.append(bFull);
  toolbar.append(left, el('div', { class: 'pc-title' }), right, fileInput);
  toolbar.querySelector('.pc-title').textContent = o.title || '';
  if (o.toolbar) container.append(toolbar);
  else container.classList.add('pc-notoolbar');

  const panel = el('div', { class: 'pc-panel', hidden: '' });
  container.append(panel);
  const statesPanel = el('div', { class: 'pc-panel pc-states', hidden: '' });
  container.append(statesPanel);
  let pausedBefore = false;

  function action(label, fn) {
    return el('button', { class: 'pc-action', type: 'button', onclick: fn }, label);
  }

  // ---------------------------------------------------------------- save states
  function slotTime(t) {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? 'Today ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  async function buildStates() {
    statesPanel.innerHTML = '';
    const head = el('div', { class: 'pc-panel-head' }, '<h2>Save and load</h2>');
    head.append(el('button', { class: 'pc-btn pc-close', type: 'button', 'aria-label': 'Close', onclick: () => toggleStates(false) }, '✕'));
    const list = el('div', { class: 'pc-slots' });
    const help = el('p', { class: 'pc-help' });
    help.textContent = `${h.saveState ? h.saveState + ' saves and ' : ''}${h.loadState ? h.loadState + ' loads ' : ''}` +
      `${h.saveState || h.loadState ? 'the last slot used. ' : ''}Saves are kept in this browser, separately for each game.`;
    statesPanel.append(head, list, help);
    let slots;
    try {
      slots = await app.listStates();
    } catch (e) {
      list.textContent = String(e.message || e);
      return;
    }
    for (let i = 1; i <= SLOT_COUNT; i++) {
      const s = slots[i - 1];
      const card = el('div', { class: 'pc-slot' + (s ? '' : ' empty') + (i === app.quickSlot ? ' quick' : '') });
      const pic = el('div', { class: 'pc-slot-pic' });
      if (s && s.thumb) pic.append(el('img', { src: s.thumb, alt: '' }));
      const info = el('div', { class: 'pc-slot-info' }, '<strong></strong><span></span>');
      info.firstChild.textContent = `Slot ${i}`;
      info.lastChild.textContent = s ? slotTime(s.time) : 'Empty';
      const acts = el('div', { class: 'pc-slot-acts' });
      acts.append(action('Save', () => app.saveState(i)));
      if (s) {
        acts.append(action('Load', async () => { if (await app.loadState(i)) toggleStates(false); }));
        const del = action('✕', () => { if (confirm(`Delete the save in slot ${i}?`)) app.deleteState(i); });
        del.title = 'Delete';
        acts.append(del);
      }
      card.append(pic, info, acts);
      list.append(card);
    }
  }

  function toggleStates(show) {
    const vis = show ?? statesPanel.hidden;
    if (vis === !statesPanel.hidden) return;
    if (vis) {
      toggleSettings(false);
      pausedBefore = app.paused;
      app.pause(true);
      buildStates();
    } else if (!pausedBefore) {
      app.pause(false);
    }
    statesPanel.hidden = !vis;
    bStates.classList.toggle('on', vis);
    app.input.enabled = !vis;
    if (vis) app.input.releaseAll();
  }

  // ---------------------------------------------------------------- settings
  function select(label, options, value, onchange) {
    const row = el('label', { class: 'pc-row' }, '<span></span>');
    row.firstChild.textContent = label;
    const s = el('select');
    for (const [v, t] of options) {
      const opt = el('option', { value: v });
      opt.textContent = t;
      if (String(v) === String(value)) opt.selected = true;
      s.append(opt);
    }
    s.addEventListener('change', () => onchange(s.value));
    row.append(s);
    return row;
  }

  function check(label, value, onchange) {
    const row = el('label', { class: 'pc-row pc-check' }, '<span></span>');
    row.firstChild.textContent = label;
    const c = el('input', { type: 'checkbox' });
    c.checked = !!value;
    c.addEventListener('change', () => onchange(c.checked));
    row.append(c);
    return row;
  }

  function keyRow(name) {
    const row = el('div', { class: 'pc-row' }, '<span></span>');
    row.firstChild.textContent = JOY_LABELS[name];
    const codes = [].concat(app.input.joyConfig[name] || []);
    const pair = el('div', { class: 'pc-keypair' });
    for (const slot of [0, 1]) {
      const b = el('button', { class: 'pc-action pc-keybind', type: 'button', title: `${slot ? 'Secondary' : 'Primary'} key: click, then press a key (Backspace clears)` });
      b.textContent = codes[slot] ? keyLabel(codes[slot]) : 'none';
      b.addEventListener('click', () => {
        b.textContent = 'Press a key';
        const capture = (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.removeEventListener('keydown', capture, true);
          if (e.code === 'Escape') { buildPanel(); return; }
          if (e.code === 'Backspace') { app.setJoyKey(name, null, slot); buildPanel(); return; }
          app.setJoyKey(name, e.code, slot);
          buildPanel();
        };
        window.addEventListener('keydown', capture, true);
      });
      pair.append(b);
    }
    row.append(pair);
    return row;
  }

  function section(title, ...rows) {
    const sec = el('section', { class: 'pc-section' }, '<h3></h3>');
    sec.firstChild.textContent = title;
    sec.append(...rows);
    return sec;
  }

  function buildPanel() {
    panel.innerHTML = '';
    const head = el('div', { class: 'pc-panel-head' }, '<h2>Settings</h2>');
    head.append(el('button', { class: 'pc-btn pc-close', type: 'button', 'aria-label': 'Close', onclick: () => toggleSettings(false) }, '✕'));
    panel.append(head);
    const r = app.renderer;
    const m = app.machine;
    const info = el('p', { class: 'pc-help' });
    info.textContent = app.program ? `${app.program} on an ${m.model === '286' ? '80286' : m.model === '386' ? '80386' : '80486'} at ${m.mhz} MHz with ${m.card.toUpperCase()}` +
      (m.exited ? (m.error ? `: stopped (${m.error})` : `: ended (exit code ${m.exitCode})`) : '') : 'No program';
    const mhz = MHZ_CHOICES.includes(app.mhz) || !app.mhz ? MHZ_CHOICES : [...MHZ_CHOICES, app.mhz].sort((a, b) => a - b);
    panel.append(
      section('Machine',
        info,
        select('Processor', CPU_LABELS, app.cpuChoice, (v) => app.setMachine({ cpu: v })),
        select('Speed', [[0, 'Usual for the processor'], ...mhz.map((v) => [v, `${v} MHz`])], app.mhz || 0, (v) => app.setMachine({ mhz: Number(v) })),
        select('Video card', CARD_LABELS, app.cardChoice, (v) => app.setMachine({ video: v })),
        el('div', { class: 'pc-actions pc-machine' }),
      ),
      section('Display',
        select('Shape', [['4:3', '4:3, as a PC monitor'], ['square', 'Square pixels']], r.aspect, (v) => app.setDisplay({ aspect: v })),
        select('Scanlines', SCANLINES, SCANLINES.reduce((best, s) => (Math.abs(s[0] - r.scanlines) < Math.abs(best - r.scanlines) ? s[0] : best), 0), (v) => app.setDisplay({ scanlines: Number(v) })),
        check('Whole-number scaling', r.integerScale, (v) => app.setDisplay({ integerScale: v })),
        check('Smooth (not sharp) pixels', r.smooth, (v) => app.setDisplay({ smooth: v })),
      ),
      section('Mouse',
        select('Mouse', MOUSE_LABELS, app.input.mouseMode, (v) => app.setMouseMode(v)),
      ),
      section('Joystick',
        select('Joysticks plugged in', [[0, 'None'], [1, 'One'], [2, 'Two']], m ? m.joystick.sticks : 1, (v) => app.setSticks(Number(v))),
        ...JOY_BUTTONS.map(keyRow),
        el('div', { class: 'pc-actions pc-keyreset' }),
        el('p', { class: 'pc-help' }, 'Keys for the joystick (they still type too). Gamepads work by themselves: the left stick and d-pad, south and east buttons for fire 1 and 2; a second gamepad is joystick B.'),
      ),
      section('Drive C:', el('div', { class: 'pc-actions pc-disk' })),
    );
    panel.querySelector('.pc-machine').append(action('Restart', () => app.reset()), action('Unload program', () => app.unload()));
    panel.querySelector('.pc-keyreset').append(action('Default keys', () => { app.resetJoyKeys(); buildPanel(); }));
    const disk = panel.querySelector('.pc-disk');
    const saved = app.savedFileNames();
    disk.append(el('p', { class: 'pc-help' }, saved.length ? `Files the program saved, kept in this browser: ${saved.join(', ')}` : 'The program has saved no files in this browser.'));
    if (saved.length) {
      disk.append(action('Download them', () => app.downloadSavedFiles()));
      disk.append(action('Erase them', () => { if (confirm('Erase the files this game saved, and restart?')) app.eraseSavedFiles(); }));
    }
  }

  function toggleSettings(show) {
    const vis = show ?? panel.hidden;
    if (vis) { toggleStates(false); buildPanel(); }
    panel.hidden = !vis;
    bSettings.classList.toggle('on', vis);
    app.input.enabled = !vis;
    if (vis) app.input.releaseAll();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (container.requestFullscreen) Promise.resolve(container.requestFullscreen()).catch(() => {});
    else if (container.webkitRequestFullscreen) container.webkitRequestFullscreen();
  }

  // ---------------------------------------------------------------- touch controls
  // A d-pad on the left, two fire buttons on the right: the joystick, and the keys the config
  // gives them (the arrows, Space and Enter unless it says otherwise)
  const touchWanted = o.touchControls === true ||
    (o.touchControls === 'auto' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  if (touchWanted) {
    const touch = el('div', { class: 'pc-touch' });
    const dpad = el('div', { class: 'pc-dpad' }, '<div class="pc-dpad-h"></div><div class="pc-dpad-v"></div>');
    const ab = el('div', { class: 'pc-ab' });
    const b1 = el('div', { class: 'pc-round pc-a' }, '1');
    const b2 = el('div', { class: 'pc-round pc-b' }, '2');
    ab.append(b2, b1);
    touch.append(dpad, el('div', { class: 'pc-startselect' }), ab);
    container.append(touch);
    const targets = [[b1, JOY_BITS.fire1], [b2, JOY_BITS.fire2]];
    const fingers = new Map();
    const bitsAt = (x, y) => {
      const r = dpad.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
      if (d <= r.width * 0.6) {
        if (d < r.width * 0.12) return 0;
        const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) & 7;
        const B = JOY_BITS;
        return [B.right, B.right | B.down, B.down, B.down | B.left, B.left, B.left | B.up, B.up, B.up | B.right][oct];
      }
      let bits = 0;
      for (const [node, bit] of targets) {
        const b = node.getBoundingClientRect();
        const pad = 10;
        if (x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad) bits |= bit;
      }
      return bits;
    };
    let lastBits = 0;
    const refresh = () => {
      let bits = 0;
      for (const f of fingers.values()) bits |= f;
      for (const [node, bit] of targets) node.classList.toggle('on', !!(bits & bit));
      app.input.setTouch(bits);
      app.touchKeys(bits, lastBits);
      lastBits = bits;
    };
    const elsewhere = (t) => [toolbar, panel, statesPanel].some((n) => n.contains(t));
    container.addEventListener('pointerdown', (e) => {
      if (elsewhere(e.target) || e.pointerType === 'mouse' && o.touchControls !== true) return;
      const bits = bitsAt(e.clientX, e.clientY);
      if (!bits && !touch.contains(e.target)) return;
      e.preventDefault();
      app.start();
      fingers.set(e.pointerId, bits);
      refresh();
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId, bitsAt(e.clientX, e.clientY));
      refresh();
    });
    const lift = (e) => { if (fingers.delete(e.pointerId)) refresh(); };
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', lift);
  }

  let toastTimer = 0;
  const ui = {
    canvas,
    message(text, ms = 2000) {
      toast.textContent = text;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      if (ms) toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
    },
    showStart() {
      start.hidden = false;
      start.querySelector('.pc-start-hint').textContent = app.input.mouseMode === 'capture'
        ? 'The keyboard is the PC\'s. Click the picture to use the mouse; Esc lets it go.' : 'The keyboard is the PC\'s.';
    },
    hideStart() { start.hidden = true; toast.classList.remove('show'); canvas.focus({ preventScroll: true }); },
    toggleFullscreen,
    resize() {
      const r = screen.getBoundingClientRect();
      app.renderer.alignTop = touchWanted && r.height > r.width;
      app.renderer.resize(r.width, r.height, window.devicePixelRatio || 1);
      app.redraw();
    },
    update() {
      bWarp.classList.toggle('on', app.warp);
      bCrt.classList.toggle('on', app.renderer.scanlines > 0);
      bMouse.classList.toggle('on', document.pointerLockElement === canvas);
      bMute.innerHTML = icon(app.audio.muted ? 'mute' : 'sound');
      bPause.innerHTML = icon(app.paused ? 'play' : 'pause');
      bPause.title = (app.paused ? 'Resume' : 'Pause') + hk('pause');
    },
    refreshPanel() { if (!panel.hidden) buildPanel(); },
    refreshStates() { if (!statesPanel.hidden) buildStates(); },
    tick(warping) { warpTag.classList.toggle('on', !!warping); },
    attachInput() {
      const begin = () => app.start();
      start.addEventListener('click', begin);
      window.addEventListener('keydown', (e) => {
        if (!app.started && !start.hidden) begin();
        if (e.code === 'Escape' && !statesPanel.hidden) toggleStates(false);
      });
      screen.addEventListener('pointerdown', () => { app.start(); canvas.focus({ preventScroll: true }); });
      document.addEventListener('pointerlockchange', () => ui.update());
      fileInput.addEventListener('change', () => {
        if (fileInput.files[0]) app.loadFile(fileInput.files[0]).catch((e) => ui.message(String(e.message || e), 5000));
        fileInput.value = '';
      });
      if (canLoad) {
        let depth = 0;
        container.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; drop.hidden = false; });
        container.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
        container.addEventListener('dragover', (e) => e.preventDefault());
        container.addEventListener('drop', (e) => {
          e.preventDefault();
          depth = 0;
          drop.hidden = true;
          const f = e.dataTransfer.files[0];
          if (f) app.loadFile(f).catch((err) => ui.message(String(err.message || err), 5000));
        });
      }
      if (window.ResizeObserver) new ResizeObserver(() => ui.resize()).observe(screen);
      window.addEventListener('resize', () => ui.resize());
      document.addEventListener('fullscreenchange', () => ui.resize());
    },
  };
  return ui;
}

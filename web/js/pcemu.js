// PCEmu: an IBM PC compatible running DOS programs in the web page (from GBEmu's and ZXEmu's
// pages, by HEWCO). GPL v2 or later, see LICENSE.

import { PC, MHZ } from './emu/pc.js';
import { expand, pickProgram, dosName } from './emu/media.js';
import { Renderer, DISPLAY_DEFAULTS } from './host/renderer.js';
import { Audio } from './host/audio.js';
import { Input, DEFAULT_JOY_KEYS } from './host/input.js';
import { createUi } from './host/ui.js';
import { SaveStates } from './host/savestates.js';

export const DEFAULTS = {
  romPath: 'roms/', // not used: PCEmu needs no ROMs (kept so pages can pass it)
  cpu: '386',
  mhz: 0, // 0: the processor's usual speed (12, 33 or 66 MHz)
  video: 'vga',
  joysticks: 1,
  adlib: true,
  blaster: true,
  media: {},
  joystick: { keys: DEFAULT_JOY_KEYS, keysOnly: false },
  touchKeys: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', fire1: 'Space', fire2: 'Enter' },
  gamepad: { enabled: true },
  mouse: 'capture',
  display: { ...DISPLAY_DEFAULTS },
  audio: { volume: 0.7, muted: false },
  ui: {
    title: 'PC', toolbar: true, settings: true, minimal: false, clickToStart: true, touchControls: 'auto',
    allowFileDrop: true, saveStates: true,
  },
  hotkeys: { pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' },
  disk: true,
  persist: true,
  persistShared: true,
  urlParams: true,
};

const PREF_KEYS = ['aspect', 'scanlines', 'integerScale', 'smooth', 'volume', 'muted', 'joyKeys', 'cpu', 'mhz', 'video', 'mouse', 'sticks'];
const SHARED_PREF_KEYS = ['aspect', 'scanlines', 'integerScale', 'smooth', 'volume', 'muted'];
const SHARED_PREFS_KEY = 'pcemu:shared';
const DISK_PREFIX = 'pcemu:disk:';

function merge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

function fingerprint(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

function fileName(url) {
  return decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop());
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

// a ZIP of files (stored, not compressed): for downloading the saved files
function zipFiles(files) {
  const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = new TextEncoder().encode(name.replace(/\\/g, '/'));
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, n.length, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
}

const flag = (v) => !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());

function urlOptions() {
  const p = new URLSearchParams(location.search);
  const o = {};
  const media = {};
  if (p.has('file') || p.has('rom')) media.file = p.get('file') || p.get('rom');
  if (p.has('run')) media.run = p.get('run');
  if (p.has('args')) media.args = p.get('args');
  if (Object.keys(media).length) o.media = media;
  if (p.has('cpu')) o.cpu = p.get('cpu');
  if (p.has('mhz')) o.mhz = Number(p.get('mhz')) || 0;
  if (p.has('video')) o.video = p.get('video');
  if (p.has('mouse')) o.mouse = p.get('mouse');
  const display = {};
  if (p.has('aspect')) display.aspect = p.get('aspect');
  if (p.has('scanlines')) display.scanlines = Number(p.get('scanlines')) || 0;
  if (p.has('integer')) display.integerScale = flag(p.get('integer'));
  if (Object.keys(display).length) o.display = display;
  const ui = {};
  if (p.has('title')) ui.title = p.get('title');
  if (p.has('minimal')) ui.minimal = flag(p.get('minimal'));
  if (p.has('touch')) ui.touchControls = p.get('touch') === 'auto' ? 'auto' : flag(p.get('touch'));
  if (Object.keys(ui).length) o.ui = ui;
  return o;
}

export class PCEmu {
  static async create(container, options = {}) {
    const p = new PCEmu(container, options);
    await p.init();
    return p;
  }

  constructor(container, options = {}) {
    let opts = merge(DEFAULTS, options);
    if (opts.urlParams) {
      const fromUrl = urlOptions();
      opts = merge(opts, fromUrl);
      if (fromUrl.media) opts.media = { ...opts.media, ...fromUrl.media };
    }
    this.opts = opts;
    this.container = container;
    this.prefsKey = 'pcemu:' + location.pathname;
    this.prefs = this.loadPrefs();
    this.paused = false;
    this.warp = false;
    this.started = false;
    this.media = { files: [], program: null, args: opts.media.args || '' };
    this.gameId = null;
    this.machine = null;
    this.states = new SaveStates();
    this.quickSlot = 1;
    this.listeners = {};
    this.cpuChoice = String(this.pref('cpu', opts.cpu));
    this.cardChoice = this.pref('video', opts.video);
    this.mhz = Number(this.pref('mhz', opts.mhz)) || 0;
    this.sticks = this.pref('sticks', opts.joysticks);
    this.audio = new Audio();
    this.diskDirty = new Set();
  }

  isShared(key) { return this.opts.persistShared && SHARED_PREF_KEYS.includes(key); }

  loadPrefs() {
    if (!this.opts.persist) return {};
    const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
    const page = read(this.prefsKey), shared = read(SHARED_PREFS_KEY);
    const prefs = {};
    for (const [k, v] of Object.entries(page)) if (!this.isShared(k)) prefs[k] = v;
    for (const [k, v] of Object.entries(shared)) if (this.isShared(k)) prefs[k] = v;
    return prefs;
  }

  savePref(key, value) {
    this.prefs[key] = value;
    if (!this.opts.persist) return;
    const store = this.isShared(key) ? SHARED_PREFS_KEY : this.prefsKey;
    try {
      const saved = JSON.parse(localStorage.getItem(store)) || {};
      if (value === undefined) delete saved[key]; else saved[key] = value;
      localStorage.setItem(store, JSON.stringify(saved));
    } catch { }
  }

  pref(key, fallback) {
    return PREF_KEYS.includes(key) && this.prefs[key] !== undefined ? this.prefs[key] : fallback;
  }

  async init() {
    const o = this.opts;
    this.input = new Input({
      joyKeys: this.pref('joyKeys', o.joystick.keys),
      joyKeysOnly: o.joystick.keysOnly,
      gamepad: o.gamepad.enabled,
      mouse: this.pref('mouse', o.mouse),
    });
    this.ui = createUi(this, this.container);
    this.ui.message('Loading…');
    this.renderer = new Renderer(this.ui.canvas);
    this.renderer.configure({
      aspect: this.pref('aspect', o.display.aspect),
      scanlines: this.pref('scanlines', o.display.scanlines),
      integerScale: this.pref('integerScale', o.display.integerScale),
      smooth: this.pref('smooth', o.display.smooth),
    });
    this.audio.setVolume(this.pref('volume', o.audio.volume));
    this.audio.setMuted(this.pref('muted', o.audio.muted));
    this.audio.onReady = (rate) => { if (this.machine) this.machine.sound.setSampleRate(rate); };
    this.setupHotkeys();

    try {
      await this.loadConfiguredMedia();
    } catch (e) {
      console.error(e);
      this.ui.message(String(e.message || e), 6000);
    }
    this.boot();

    this.input.attach(window);
    this.input.attachMouse(this.ui.canvas, this.renderer);
    this.ui.attachInput();
    this.ui.resize();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.audio.suspend(); this.saveDisk(); } else { if (!this.paused) this.audio.resume(); this.lastTime = 0; }
    });
    window.addEventListener('pagehide', () => this.saveDisk());
    this.diskTimer = setInterval(() => this.saveDisk(), 3000);

    if (!o.ui.clickToStart) this.start();
    else this.ui.showStart();
    if (!this.media.program) this.ui.message('No program: drop a DOS .EXE, .COM or a ZIP of a game here', 0);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  setupHotkeys() {
    const h = this.opts.hotkeys, hk = this.input.hotkeys;
    const minimal = this.opts.ui.minimal;
    if (h.pause) hk[h.pause] = () => this.pause(!this.paused);
    if (h.warp && !minimal) hk[h.warp] = () => this.setWarp(!this.warp);
    if (h.fullscreen) hk[h.fullscreen] = () => this.ui.toggleFullscreen();
    if (h.reset && !minimal) hk[h.reset] = () => this.reset();
    if (this.opts.ui.saveStates) {
      if (h.saveState) hk[h.saveState] = () => this.saveState(this.quickSlot);
      if (h.loadState) hk[h.loadState] = () => this.loadState(this.quickSlot);
    }
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.ui.hideStart();
    try { await this.audio.start(); } catch (e) { console.warn(e); }
  }

  // called once at the start to load the config's media; a host may replace it (Hewco's
  // panel puts its own program in with addFile)
  async loadConfiguredMedia() {
    const m = this.opts.media || {};
    const url = m.file || m.rom;
    if (url) await this.addFile(fileName(url), await fetchBytes(url));
    for (const [name, u] of Object.entries(m.files || {})) await this.addFile(name, await fetchBytes(u), 'file');
  }

  // a file for the next boot: a program ('exe' or 'com'), a ZIP of a game's files (all onto
  // C:, the program chosen among them), or ('file') a data file for C:. Returns the kinds added.
  async addFile(name, bytes, type) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let items;
    if (type === 'exe' || type === 'com' || type === 'file') items = [{ name: dosName(name.split(/[\\/]/).pop()), type, data: bytes }];
    else items = await expand(name, bytes);
    const program = pickProgram(items, this.opts.media.run);
    if (program) {
      this.media.files = items;
      this.media.program = program;
      this.gameId = fingerprint(items.find((f) => f.name === program).data);
      return ['program'];
    }
    for (const it of items) {
      this.media.files = this.media.files.filter((f) => f.name !== it.name);
      this.media.files.push(it);
    }
    return items.length ? ['file'] : [];
  }

  // a file the player chose or dropped: a program or a ZIP starts at once; another file goes
  // onto C: and the program restarts
  async loadFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.saveDisk();
    const added = await this.addFile(file.name, bytes);
    if (!added.length) { this.ui.message(`Nothing to use in ${file.name}`, 4000); return; }
    this.boot();
    this.ui.message(added.includes('program') ? `Loaded ${this.media.program}` : `${file.name} is on C:`, 2500);
    this.start();
  }

  get program() { return this.media.program; }

  // a machine made afresh with the program in, as just switched on
  boot() {
    this.saveDisk();
    const m = this.freshMachine({ cpu: this.cpuChoice, video: this.cardChoice, mhz: this.mhz });
    // the new machine is emu.machine before the program goes in, so a host that wraps
    // PC.prototype.loadExe (a debugger putting in its traps) finds it there
    this.machine = m;
    for (const f of this.media.files) m.files.set(f.name, f.data.slice());
    this.loadDisk(m);
    m.onFileWrite = (name) => this.diskDirty.add(name);
    m.onExit = (code) => {
      this.saveDisk();
      this.ui.message(m.error ? `Stopped: ${m.error}` : `The program ended (exit code ${code})`, 4000);
      this.ui.refreshPanel();
    };
    if (this.media.program) {
      try {
        m.loadExe(m.files.get(this.media.program), { args: this.media.args, name: this.media.program });
      } catch (e) {
        console.error(e);
        this.ui.message(String(e.message || e), 6000);
      }
    }
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    this.ui.update();
    this.ui.refreshPanel();
    this.redraw();
    this.emit('boot', m);
    return true;
  }

  // the PC as just switched on: the one there is, set up again (a new PC object would run
  // about a third slower, its code compiled by the browser for the first one's objects)
  freshMachine({ cpu, video, mhz }) {
    const m = this.machine;
    if (m && m.sound.sampleRate === this.audio.sampleRate && typeof m.configure === 'function') {
      m.onExit = m.onConsole = m.onFileWrite = null;
      m.configure({ cpu, video, mhz });
      m.joystick.sticks = this.sticks;
      return m;
    }
    return new PC({ cpu, video, mhz, sampleRate: this.audio.sampleRate, adlib: this.opts.adlib, blaster: this.opts.blaster, joysticks: this.sticks });
  }

  reset() {
    this.boot();
    this.ui.message('Reset', 1200);
  }

  unload() {
    this.saveDisk();
    this.media = { files: [], program: null, args: '' };
    this.gameId = null;
    this.boot();
    this.ui.message('No program: drop a DOS .EXE, .COM or a ZIP of a game here', 0);
  }

  // the processor, its speed or the video card changed: a new machine
  setMachine({ cpu, mhz, video } = {}) {
    if (cpu !== undefined) { this.cpuChoice = String(cpu); this.savePref('cpu', this.cpuChoice === String(this.opts.cpu) ? undefined : this.cpuChoice); }
    if (mhz !== undefined) { this.mhz = Number(mhz) || 0; this.savePref('mhz', this.mhz === (this.opts.mhz || 0) ? undefined : this.mhz); }
    if (video !== undefined) { this.cardChoice = video; this.savePref('video', video === this.opts.video ? undefined : video); }
    this.boot();
    const m = this.machine;
    this.ui.message(`${m.model === '286' ? '80286' : m.model === '386' ? '80386' : '80486'} at ${m.mhz} MHz, ${m.card.toUpperCase()}`, 1800);
  }

  setSticks(n) {
    this.sticks = n;
    this.savePref('sticks', n);
    if (this.machine) this.machine.joystick.sticks = n;
  }

  // ---------------------------------------------------------------- the C: drive in the browser
  get diskKey() { return this.opts.disk && this.gameId ? DISK_PREFIX + this.gameId : null; }

  readDisk() {
    try { return JSON.parse(localStorage.getItem(this.diskKey)) || {}; } catch { return {}; }
  }

  loadDisk(m) {
    if (!this.diskKey) return;
    for (const [name, b64] of Object.entries(this.readDisk())) {
      if (b64 === null) m.files.delete(name); else m.files.set(name, fromBase64(b64));
    }
  }

  // the files the program wrote, into the browser (a deleted file is remembered as gone)
  saveDisk() {
    const m = this.machine;
    if (!m || !this.diskKey || !this.diskDirty.size) return;
    const saved = this.readDisk();
    for (const name of this.diskDirty) {
      const f = m.files.get(name);
      saved[name] = f ? toBase64(f) : null;
    }
    try {
      localStorage.setItem(this.diskKey, JSON.stringify(saved));
      this.diskDirty.clear();
    } catch (e) { console.warn('Could not keep the saved files', e); }
  }

  savedFileNames() {
    if (!this.diskKey) return [];
    this.saveDisk();
    return Object.entries(this.readDisk()).filter(([, v]) => v !== null).map(([k]) => k);
  }

  downloadSavedFiles() {
    const names = this.savedFileNames();
    if (!names.length) return;
    const saved = this.readDisk();
    const one = names.length === 1;
    const blob = one ? new Blob([fromBase64(saved[names[0]])]) : zipFiles(names.map((n) => [n, fromBase64(saved[n])]));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = one ? names[0].split('\\').pop() : (this.media.program || 'game').replace(/\..*$/, '').toLowerCase() + '-saves.zip';
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  eraseSavedFiles() {
    if (this.diskKey) try { localStorage.removeItem(this.diskKey); } catch { }
    this.diskDirty.clear();
    this.boot();
  }

  // ---------------------------------------------------------------- settings
  setWarp(on) {
    this.warp = !!on;
    this.ui.message(on ? 'Warp ON' : 'Warp OFF', 1200);
    this.ui.update();
  }

  setDisplay(opts) {
    this.renderer.configure(opts);
    for (const k of ['aspect', 'scanlines', 'integerScale', 'smooth']) if (opts[k] !== undefined) this.savePref(k, this.renderer[k]);
    this.ui.update();
    this.redraw();
  }

  setMouseMode(mode) {
    this.input.mouseMode = ['capture', 'absolute', 'off'].includes(mode) ? mode : 'capture';
    this.savePref('mouse', this.input.mouseMode);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  setVolume(v) { this.audio.setVolume(v); this.savePref('volume', this.audio.volume); }
  setMuted(m) { this.audio.setMuted(m); this.savePref('muted', !!m); this.ui.update(); }

  setJoyKey(button, code, slot = 0) {
    const map = {};
    for (const [b, codes] of Object.entries(this.input.joyConfig)) map[b] = [].concat(codes || []).filter((c) => c && c !== code);
    const pair = [].concat(this.input.joyConfig[button] || []).slice(0, 2);
    pair[slot] = code;
    map[button] = pair.filter(Boolean);
    this.input.setJoyKeys(map);
    this.savePref('joyKeys', map);
  }

  resetJoyKeys() {
    this.input.setJoyKeys(this.opts.joystick.keys);
    this.savePref('joyKeys', undefined);
  }

  // the touch controls' keys going down and up as their joystick bits change
  touchKeys(bits, last) {
    const keys = this.opts.touchKeys || {};
    const names = { 1: 'up', 2: 'down', 4: 'left', 8: 'right', 16: 'fire1', 32: 'fire2' };
    for (const [bit, name] of Object.entries(names)) {
      const b = Number(bit), code = keys[name];
      if (!code || !this.machine) continue;
      if ((bits & b) && !(last & b)) this.machine.key(code, true);
      if (!(bits & b) && (last & b)) this.machine.key(code, false);
    }
  }

  pause(p = true) {
    this.paused = !!p;
    if (this.paused) this.audio.suspend(); else { this.audio.resume(); this.lastTime = 0; }
    this.ui.update();
  }

  on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this.listeners[ev] || []) fn(...args); }

  // ---------------------------------------------------------------- save states
  stateId() { return this.gameId || 'none'; }

  listStates() { return this.states.list(this.stateId()); }

  async saveState(slot) {
    if (!this.media.program) { this.ui.message('No program to save', 1500); return; }
    try {
      const state = this.machine.saveState();
      await this.states.save(this.stateId(), slot, { time: Date.now(), thumb: this.thumbnail() }, state);
      this.quickSlot = slot;
      this.ui.message(`Saved to slot ${slot}`, 1500);
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not save: ${e.message || e}`, 4000);
    }
    this.ui.refreshStates();
  }

  async loadState(slot) {
    try {
      const state = await this.states.load(this.stateId(), slot);
      if (!state) { this.ui.message(`Slot ${slot} is empty`, 1500); return false; }
      this.restoreState(state);
      this.quickSlot = slot;
      this.ui.message(`Loaded slot ${slot}`, 1500);
      return true;
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not load: ${e.message || e}`, 4000);
      return false;
    } finally {
      this.ui.refreshStates();
    }
  }

  async deleteState(slot) {
    try { await this.states.remove(this.stateId(), slot); } catch (e) { console.error(e); }
    this.ui.refreshStates();
  }

  restoreState(state) {
    this.saveDisk();
    const m = this.freshMachine({ cpu: state.model, video: state.card, mhz: state.mhz });
    // (a state that won't go in: the program started again, not left half-loaded)
    try { m.loadState(state); } catch (e) { this.boot(); throw e; }
    this.machine = m;
    m.onFileWrite = (name) => this.diskDirty.add(name);
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    this.redraw();
    this.ui.update();
    this.ui.refreshPanel();
    this.emit('boot', m);
  }

  thumbnail() {
    const v = this.machine.video;
    const src = document.createElement('canvas');
    src.width = v.width; src.height = v.height;
    const img = src.getContext('2d').createImageData(v.width, v.height);
    new Uint32Array(img.data.buffer).set(v.fb.subarray(0, v.width * v.height));
    src.getContext('2d').putImageData(img, 0, 0);
    const out = document.createElement('canvas');
    out.width = 320; out.height = 240;
    out.getContext('2d').drawImage(src, 0, 0, 320, 240);
    return out.toDataURL('image/png');
  }

  // ---------------------------------------------------------------- running
  redraw() {
    if (this.renderer && this.machine) this.renderer.draw(this.machine.video);
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    const m = this.machine;
    if (!m || this.paused || document.hidden) return;
    this.input.pollGamepads();
    if (!this.lastTime) this.lastTime = now;
    const dt = Math.min(now - this.lastTime, 100);
    this.lastTime = now;
    const t = m.video.timing;
    const frameMs = t ? t.total * t.lineSeconds * 1000 : 1000 / 70;
    let ran = 0;
    const snd = m.sound;
    if (this.warp) {
      snd.enabled = false;
      const t0 = performance.now();
      do { m.runFrame(); ran++; } while (performance.now() - t0 < 14);
      this.acc = 0;
      this.audio.clear();
      snd.take();
    } else {
      snd.enabled = this.started && this.audio.ready;
      this.acc += dt;
      while (this.acc >= frameMs && ran < 4) {
        snd.setRateTrim(this.audio.trim(this.audio.sampleRate * 0.06));
        m.runFrame();
        this.acc -= frameMs;
        ran++;
      }
      if (ran === 4) this.acc = 0;
      const samples = snd.take();
      if (snd.enabled) this.audio.push(samples);
    }
    if (ran) {
      this.renderer.draw(m.video);
      this.ui.tick(this.warp);
    }
  }
}

export { MHZ };
export default PCEmu;

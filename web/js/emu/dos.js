// DOS for PCEmu, written in JavaScript for it in 2026. GPL v2 or later, see LICENSE.
//
// No Microsoft code is used. DOS 5.0 as a program sees it through INT 21h (and INT 20h, 27h,
// 28h, 29h, 2Fh): the console, the C: drive (machine.files, a Map of names to bytes, which the
// host fills and reads back), memory in a real chain of memory control blocks, the PSP, the
// environment and the command tail, the vectors, the date and time, IOCTL basics. Programs
// are loaded as DOS loads them: an MZ .EXE (header, relocations, the minimum and maximum
// memory, SS:SP and CS:IP) or a .COM at PSP:0100h.
//
// There is one program and no COMMAND.COM: when it ends (INT 21h 4Ch or 00h, INT 20h, or a
// TSR's 31h / INT 27h) the machine stops and keeps the exit code. EXEC (4Bh) and the FCB
// file functions are not there; they fail as DOS would on a missing file.

const DOSSEG = 0x0060; // DOS's own bytes: the InDOS flag, the list of lists
const FIRST_MCB = 0x0100;
const LAST_PARA = 0x9fff; // the free memory ends at 9FFFFh (640K)
const ERR = { FUNCTION: 1, NOT_FOUND: 2, PATH: 3, HANDLES: 4, DENIED: 5, HANDLE: 6, MEMORY: 8, BLOCK: 9, ENVIRONMENT: 10, FORMAT: 11, DRIVE: 15, CURRENT: 16, NO_MORE: 18, EXISTS: 0x50 };
const DEVICES = ['CON', 'NUL', 'PRN', 'AUX', 'CLOCK$', 'COM1', 'COM2', 'LPT1', 'LPT2'];

export class Dos {
  constructor(m) {
    this.m = m;
    this.stores = new Map(); // name: { buf, size } (the growable copy behind machine.files)
    this.resetState();
  }

  resetState() {
    this.handles = [{ dev: 'CON' }, { dev: 'CON' }, { dev: 'CON' }, { dev: 'AUX' }, { dev: 'PRN' }];
    this.cwd = ''; // the current folder on C:, without the leading backslash
    this.dirs = new Set();
    this.psp = 0;
    this.dta = { seg: 0, off: 0x80 };
    this.finds = {}; // DTA address: { list, next }
    this.lastError = 0;
    this.line = null; // the line being typed for AH=0Ah / reading handle 0
    this.pendingScan = -1; // the second half of an extended key for AH=01h/07h/08h
    this.verify = 0;
    this.strategy = 0;
    this.breakFlag = 0;
  }

  get cpu() { return this.m.cpu; }
  setCF(on) { this.m.bios.setCF(on); }
  setZF(on) { this.m.bios.setZF(on); }
  fail(code) { this.lastError = code; this.cpu.ax = code; this.setCF(true); }
  ok() { this.setCF(false); }

  install() {
    const m = this.m, b = m.bios;
    this.resetState();
    b.service(0x21, () => this.int21());
    b.service(0x20, () => m.exit(0));
    b.service(0x27, () => m.exit(0));
    b.service(0x29, () => this.out(this.cpu.al));
    b.service(0x2f, () => this.int2f());
    if (m.xms) { m.xms.reset(); m.xms.install(b); }
    b.setVector(0x24, b.r16(0x24 * 4 + 2), b.stub([0xb0, 0x03, 0xcf])); // critical error: fail
    // the memory: one free block from FIRST_MCB to 640K
    this.writeMcb(FIRST_MCB, 0x5a, 0, LAST_PARA - FIRST_MCB);
    // the list of lists (its word before: the first MCB), the InDOS flag
    const dos = DOSSEG << 4;
    m.mem.fill(0, dos, dos + 0x100);
    b.w16(dos + 0x24, FIRST_MCB);
  }

  // ---------------------------------------------------------------- memory
  writeMcb(seg, kind, owner, size) {
    const a = seg << 4, b = this.m.bios;
    this.m.mem[a] = kind;
    b.w16(a + 1, owner);
    b.w16(a + 3, size);
  }

  mcbs() {
    const out = [], b = this.m.bios;
    let seg = FIRST_MCB;
    for (let i = 0; i < 4096; i++) {
      const a = seg << 4;
      const kind = this.m.mem[a];
      if (kind !== 0x4d && kind !== 0x5a) break;
      out.push({ seg, kind, owner: b.r16(a + 1), size: b.r16(a + 3) });
      if (kind === 0x5a) break;
      seg += b.r16(a + 3) + 1;
    }
    return out;
  }

  // joins free blocks that follow each other
  merge() {
    const list = this.mcbs();
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], n = list[i + 1];
      if (a.owner === 0 && n.owner === 0 && a.seg + a.size + 1 === n.seg) {
        this.writeMcb(a.seg, n.kind, 0, a.size + n.size + 1);
        return this.merge();
      }
    }
  }

  largest() {
    this.merge();
    return this.mcbs().filter((b) => b.owner === 0).reduce((m, b) => Math.max(m, b.size), 0);
  }

  // paras of memory for owner: the block's segment (after its MCB), or -1
  alloc(paras, owner) {
    this.merge();
    const free = this.mcbs().filter((b) => b.owner === 0 && b.size >= paras);
    if (!free.length) return -1;
    const strat = this.strategy & 3;
    const blk = strat === 1 ? free.reduce((a, b) => (b.size < a.size ? b : a)) : strat === 2 ? free[free.length - 1] : free[0];
    if (blk.size > paras) {
      const rest = blk.seg + paras + 1;
      this.writeMcb(rest, blk.kind, 0, blk.size - paras - 1);
      this.writeMcb(blk.seg, 0x4d, owner, paras);
    } else this.writeMcb(blk.seg, blk.kind, owner, blk.size);
    return blk.seg + 1;
  }

  free(seg) {
    const blk = this.mcbs().find((b) => b.seg + 1 === seg);
    if (!blk) return false;
    this.writeMcb(blk.seg, blk.kind, 0, blk.size);
    this.merge();
    return true;
  }

  // a block grown or shrunk: true, or the most it could be
  resize(seg, paras) {
    this.merge();
    const list = this.mcbs();
    const i = list.findIndex((b) => b.seg + 1 === seg);
    if (i < 0) return { ok: false, err: ERR.BLOCK, max: 0 };
    const blk = list[i], next = list[i + 1];
    let room = blk.size;
    if (next && next.owner === 0 && blk.kind === 0x4d) room += next.size + 1;
    if (paras > room) return { ok: false, err: ERR.MEMORY, max: room };
    const kind = next && next.owner === 0 && blk.kind === 0x4d ? next.kind : blk.kind;
    if (room > paras) {
      this.writeMcb(blk.seg, 0x4d, blk.owner, paras);
      this.writeMcb(blk.seg + paras + 1, kind, 0, room - paras - 1);
    } else this.writeMcb(blk.seg, kind, blk.owner, paras);
    this.merge();
    return { ok: true };
  }

  // ---------------------------------------------------------------- loading
  load(bytes, { args = '', name = '' } = {}) {
    const m = this.m, b = m.bios, c = m.cpu;
    const isExe = bytes.length >= 28 && ((bytes[0] === 0x4d && bytes[1] === 0x5a) || (bytes[0] === 0x5a && bytes[1] === 0x4d));
    const progName = (name ? name.split(/[\\/]/).pop() : isExe ? 'PROGRAM.EXE' : 'PROGRAM.COM').toUpperCase();
    if (!m.files.has(progName)) this.setFile(progName, bytes.slice());
    // the environment (and the Sound Blaster's settings when there is one)
    const env = `PATH=C:\\\0COMSPEC=C:\\COMMAND.COM\0PROMPT=$P$G\0${m.blaster ? 'BLASTER=A220 I7 D1 T3\0' : ''}\0`;
    const envBytes = [...env].map((ch) => ch.charCodeAt(0)).concat([1, 0], [...`C:\\${progName}\0`].map((ch) => ch.charCodeAt(0)));
    const envSeg = this.alloc(Math.ceil(envBytes.length / 16) + 1, 8); // owned by DOS until the PSP is known
    m.mem.set(envBytes, envSeg << 4);
    // the program's memory
    let need, max, image, hdr;
    const word = (o) => bytes[o] | (bytes[o + 1] << 8);
    if (isExe) {
      hdr = { lastPage: word(2), pages: word(4), relocs: word(6), headerParas: word(8), minAlloc: word(10), maxAlloc: word(12), ss: word(14), sp: word(16), ip: word(20), cs: word(22), relocAt: word(24) };
      let size = hdr.pages * 512 - (hdr.lastPage ? 512 - hdr.lastPage : 0) - hdr.headerParas * 16;
      size = Math.max(0, Math.min(size, bytes.length - hdr.headerParas * 16));
      image = bytes.subarray(hdr.headerParas * 16, hdr.headerParas * 16 + size);
      need = 0x10 + Math.ceil(size / 16) + hdr.minAlloc;
      max = Math.min(0xffff, 0x10 + Math.ceil(size / 16) + hdr.maxAlloc);
    } else {
      image = bytes;
      need = 0x10 + Math.ceil(bytes.length / 16) + 0x10;
      max = 0xffff;
    }
    const largest = this.largest();
    if (largest < need) { m.fail(`not enough memory to load ${progName}`); return false; }
    const paras = Math.min(largest, max);
    const psp = this.alloc(paras, 0);
    // the blocks belong to the program
    for (const blk of this.mcbs()) {
      if (blk.seg + 1 === psp || blk.seg + 1 === envSeg) {
        b.w16((blk.seg << 4) + 1, psp);
        const n = progName.replace(/\..*$/, '').slice(0, 8);
        for (let i = 0; i < 8; i++) m.mem[(blk.seg << 4) + 8 + i] = i < n.length ? n.charCodeAt(i) : 0;
      }
    }
    this.psp = psp;
    this.makePsp(psp, envSeg, psp + paras, args);
    const loadSeg = psp + 0x10;
    if (isExe) {
      m.mem.set(image, loadSeg << 4);
      for (let i = 0; i < hdr.relocs; i++) {
        const at = hdr.relocAt + i * 4;
        const off = word(at), seg = word(at + 2);
        const a = (((loadSeg + seg) & 0xffff) << 4) + off;
        b.w16(a, (b.r16(a) + loadSeg) & 0xffff);
      }
      c.cs = (loadSeg + hdr.cs) & 0xffff; c.ip = hdr.ip;
      c.ss = (loadSeg + hdr.ss) & 0xffff; c.sp = hdr.sp;
    } else {
      m.mem.set(image.subarray(0, Math.min(image.length, 0xff00)), (psp << 4) + 0x100);
      c.cs = psp; c.ip = 0x100; c.ss = psp;
      const top = paras >= 0x1000 ? 0xfffe : paras * 16 - 2;
      c.sp = top;
      b.w16((psp << 4) + top, 0);
    }
    c.ds = psp; c.es = psp;
    c.ax = 0; c.bx = 0; c.cx = 0x00ff; c.dx = psp; c.si = c.ip; c.di = c.sp; c.bp = 0x091c;
    c.flags = c.level === 0 ? 0x0202 : 0x7202;
    c.halted = false;
    this.dta = { seg: psp, off: 0x80 };
    m.programName = progName;
    return true;
  }

  makePsp(psp, envSeg, end, args) {
    const m = this.m, b = m.bios, a = psp << 4;
    m.mem.fill(0, a, a + 0x100);
    m.mem[a] = 0xcd; m.mem[a + 1] = 0x20;
    b.w16(a + 2, Math.min(end, 0xa000));
    m.mem[a + 5] = 0x9a; // the old CALL to DOS: to INT 21h's stub
    b.w16(a + 6, b.stubs[0x21]); b.w16(a + 8, 0xf000);
    for (const [at, n] of [[0x0a, 0x22], [0x0e, 0x23], [0x12, 0x24]]) { b.w16(a + at, b.r16(n * 4)); b.w16(a + at + 2, b.r16(n * 4 + 2)); }
    b.w16(a + 0x16, psp);
    const jft = [1, 1, 1, 0, 2];
    for (let i = 0; i < 20; i++) m.mem[a + 0x18 + i] = i < 5 ? jft[i] : 0xff;
    b.w16(a + 0x2c, envSeg);
    b.w16(a + 0x32, 20); b.w16(a + 0x34, 0x18); b.w16(a + 0x36, psp);
    m.mem[a + 0x50] = 0xcd; m.mem[a + 0x51] = 0x21; m.mem[a + 0x52] = 0xcb;
    // the FCBs from the first two arguments, and the command tail
    const words = String(args).trim().split(/\s+/).filter(Boolean);
    for (const [at, i] of [[0x5c, 0], [0x6c, 1]]) {
      m.mem.fill(0x20, a + at + 1, a + at + 12);
      const w = (words[i] || '').toUpperCase();
      if (!w || w.startsWith('/')) continue;
      const f = w.replace(/^[A-Z]:/, '');
      const [n, e = ''] = f.split('.');
      for (let k = 0; k < 8 && k < n.length; k++) m.mem[a + at + 1 + k] = n.charCodeAt(k);
      for (let k = 0; k < 3 && k < e.length; k++) m.mem[a + at + 9 + k] = e.charCodeAt(k);
    }
    let tail = String(args);
    if (tail && !tail.startsWith(' ')) tail = ' ' + tail;
    tail = tail.slice(0, 126);
    m.mem[a + 0x80] = tail.length;
    for (let i = 0; i < tail.length; i++) m.mem[a + 0x81 + i] = tail.charCodeAt(i) & 0xff;
    m.mem[a + 0x81 + tail.length] = 0x0d;
  }

  // ---------------------------------------------------------------- the console
  out(ch) {
    this.m.bios.tty(ch & 0xff, 7);
    this.m.print(String.fromCharCode(ch & 0xff));
  }

  outText(s) { for (const ch of s) this.out(ch.charCodeAt(0)); }

  // a key for DOS: the character, or 0 and then the scan code for extended keys; -1 if none
  getKey() {
    if (this.pendingScan >= 0) { const s = this.pendingScan; this.pendingScan = -1; return s; }
    const k = this.m.bios.popKey();
    if (k < 0) return -1;
    const ch = k & 0xff;
    if ((ch === 0 || ch === 0xe0) && k >> 8) { this.pendingScan = k >> 8; return 0; }
    return ch;
  }

  keyWaiting() { return this.pendingScan >= 0 || this.m.bios.peekKey() >= 0; }

  // a line typed at the keyboard (for AH=0Ah and reading the console): the text when Enter
  // comes, or null to wait for more keys
  readLine(max) {
    if (this.line === null) this.line = '';
    for (;;) {
      const k = this.getKey();
      if (k < 0) return null;
      if (k === 0) { this.getKey(); continue; } // extended keys are left out
      if (k === 0x0d) { const s = this.line; this.line = null; this.out(0x0d); return s; }
      if (k === 0x08) { if (this.line.length) { this.line = this.line.slice(0, -1); this.outText('\b \b'); } continue; }
      if (k === 0x1b) { while (this.line.length) { this.line = this.line.slice(0, -1); this.outText('\b \b'); } continue; }
      if (this.line.length < max - 1 && k >= 0x20) { this.line += String.fromCharCode(k); this.out(k); }
    }
  }

  // ---------------------------------------------------------------- files
  // a path as a name on C: (upper case, \ between folders, no drive or leading \), or null
  // for a device, '?' for another drive
  resolve(path) {
    let p = String(path).toUpperCase().replace(/\//g, '\\');
    if (/^[A-Z]:/.test(p)) { if (p[0] !== 'C') return '?'; p = p.slice(2); }
    const dev = p.split('\\').pop().replace(/\..*$/, '').replace(/:$/, '');
    if (DEVICES.includes(dev)) return { dev };
    const parts = p.startsWith('\\') ? [] : this.cwd ? this.cwd.split('\\') : [];
    for (const part of p.split('\\')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop(); else parts.push(part);
    }
    return parts.join('\\');
  }

  str(seg, off) {
    let s = '';
    for (let i = 0; i < 260; i++) {
      const ch = this.m.peek(seg, (off + i) & 0xffff);
      if (!ch) break;
      s += String.fromCharCode(ch);
    }
    return s;
  }

  isDir(name) {
    if (name === '') return true;
    if (this.dirs.has(name)) return true;
    for (const k of this.m.files.keys()) if (k.startsWith(name + '\\')) return true;
    return false;
  }

  parentOk(name) {
    const i = name.lastIndexOf('\\');
    return i < 0 || this.isDir(name.slice(0, i));
  }

  // the bytes of a file, and making room to write
  store(name) {
    let s = this.stores.get(name);
    const cur = this.m.files.get(name);
    if (!s || s.view !== cur) {
      const data = cur || new Uint8Array(0);
      s = { buf: new Uint8Array(Math.max(256, data.length)), size: data.length, view: null };
      s.buf.set(data);
      s.view = s.buf.subarray(0, s.size);
      this.stores.set(name, s);
      this.m.files.set(name, s.view);
    }
    return s;
  }

  setFile(name, bytes) {
    this.stores.delete(name);
    this.m.files.set(name, bytes);
  }

  changed(name) { if (this.m.onFileWrite) this.m.onFileWrite(name); }

  newHandle(h) {
    let i = this.handles.findIndex((x, n) => n >= 5 && !x);
    if (i < 0) i = this.handles.length;
    if (i >= 255) return -1;
    this.handles[i] = h;
    return i;
  }

  open(path, mode, create, mustBeNew = false) {
    const name = this.resolve(path);
    if (name === '?') return -ERR.PATH;
    if (typeof name === 'object') return this.newHandle({ dev: name.dev });
    if (!name || this.isDir(name) && !this.m.files.has(name)) return -ERR.DENIED;
    if (!this.parentOk(name)) return -ERR.PATH;
    const exists = this.m.files.has(name);
    if (create && mustBeNew && exists) return -ERR.EXISTS;
    if (!create && !exists) return -ERR.NOT_FOUND;
    if (create) { this.setFile(name, new Uint8Array(0)); this.changed(name); }
    return this.newHandle({ name, pos: 0, mode: create ? 2 : mode & 3 });
  }

  read(h, count, seg, off) {
    const m = this.m;
    if (h.dev === 'CON') {
      const line = this.readLine(count);
      if (line === null) return null;
      const s = (line + '\r\n').slice(0, count);
      for (let i = 0; i < s.length; i++) m.poke(seg, (off + i) & 0xffff, s.charCodeAt(i));
      this.out(0x0a);
      return s.length;
    }
    if (h.dev) return 0;
    if (h.mode === 1) return -ERR.DENIED;
    const data = m.files.get(h.name) || new Uint8Array(0);
    const n = Math.max(0, Math.min(count, data.length - h.pos));
    for (let i = 0; i < n; i++) m.poke(seg, (off + i) & 0xffff, data[h.pos + i]);
    h.pos += n;
    return n;
  }

  write(h, count, seg, off) {
    const m = this.m;
    if (h.dev === 'CON' || h.dev === 'AUX' || h.dev === 'PRN') {
      if (h.dev === 'CON') for (let i = 0; i < count; i++) this.out(m.peek(seg, (off + i) & 0xffff));
      return count;
    }
    if (h.dev) return count;
    if (h.mode === 0) return -ERR.DENIED;
    const s = this.store(h.name);
    if (count === 0) { // a write of nothing cuts (or extends) the file at the position
      this.grow(s, h.pos);
      s.size = h.pos;
    } else {
      this.grow(s, h.pos + count);
      if (h.pos > s.size) s.buf.fill(0, s.size, h.pos);
      for (let i = 0; i < count; i++) s.buf[h.pos + i] = m.peek(seg, (off + i) & 0xffff);
      h.pos += count;
      s.size = Math.max(s.size, h.pos);
    }
    s.view = s.buf.subarray(0, s.size);
    m.files.set(h.name, s.view);
    this.changed(h.name);
    return count;
  }

  grow(s, size) {
    if (size <= s.buf.length) return;
    const b = new Uint8Array(Math.max(size, s.buf.length * 2));
    b.set(s.buf.subarray(0, s.size));
    s.buf = b;
  }

  // DOS's match of a name against a pattern with * and ?
  matches(name, pattern) {
    const split = (s) => { const i = s.lastIndexOf('.'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
    const pad = (s, n) => {
      let out = '';
      for (let i = 0; i < n; i++) {
        const ch = s[i];
        if (ch === '*') { out += '?'.repeat(n - i); break; }
        out += ch === undefined ? ' ' : ch;
      }
      return out;
    };
    const [pn, pe] = split(pattern), [nn, ne] = split(name);
    const P = pad(pn, 8) + pad(pe, 3), N = pad(nn, 8) + pad(ne, 3);
    for (let i = 0; i < 11; i++) if (P[i] !== '?' && P[i] !== N[i]) return false;
    return true;
  }

  findFirst(path, attr) {
    const full = this.resolve(path);
    if (typeof full !== 'string' || full === '?') return false;
    const i = full.lastIndexOf('\\');
    const dir = i < 0 ? '' : full.slice(0, i), pattern = i < 0 ? full : full.slice(i + 1);
    if (!this.isDir(dir)) return -ERR.PATH;
    const seen = new Set(), list = [];
    const prefix = dir ? dir + '\\' : '';
    for (const [k, v] of this.m.files) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const slash = rest.indexOf('\\');
      if (slash < 0) { if (this.matches(rest, pattern)) list.push({ name: rest, size: v.length, attr: 0x20 }); }
      else if (attr & 0x10) seen.add(rest.slice(0, slash));
    }
    if (attr & 0x10) {
      for (const d of this.dirs) if (d.startsWith(prefix) && !d.slice(prefix.length).includes('\\')) seen.add(d.slice(prefix.length));
      for (const d of seen) if (this.matches(d, pattern)) list.push({ name: d, size: 0, attr: 0x10 });
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    const key = (this.dta.seg << 4) + this.dta.off;
    this.finds[key] = { list, next: 0 };
    return this.findNext();
  }

  findNext() {
    const m = this.m, key = (this.dta.seg << 4) + this.dta.off;
    const f = this.finds[key];
    if (!f || f.next >= f.list.length) return -ERR.NO_MORE;
    const e = f.list[f.next++];
    const { seg, off } = this.dta;
    const put = (i, v) => m.poke(seg, (off + i) & 0xffff, v);
    put(0x15, e.attr);
    put(0x16, 0x00); put(0x17, 0x60); // 12:00
    const date = ((2026 - 1980) << 9) | (11 << 5) | 14;
    put(0x18, date & 0xff); put(0x19, date >> 8);
    for (let i = 0; i < 4; i++) put(0x1a + i, (e.size >>> (8 * i)) & 0xff);
    for (let i = 0; i < 13; i++) put(0x1e + i, i < e.name.length ? e.name.charCodeAt(i) : 0);
    return true;
  }

  // ---------------------------------------------------------------- INT 21h
  int21() {
    const c = this.cpu, m = this.m, b = m.bios;
    const ah = c.ah;
    switch (ah) {
      case 0x00: m.exit(0); return;
      case 0x01: case 0x07: case 0x08: {
        const k = this.getKey();
        if (k < 0) { b.wait(0x21); return; }
        c.al = k;
        if (ah === 0x01 && k) this.out(k);
        return;
      }
      case 0x02: this.out(c.dl); c.al = c.dl; return;
      case 0x03: case 0x04: case 0x05: return;
      case 0x06:
        if (c.dl === 0xff) {
          const k = this.getKey();
          this.setZF(k < 0);
          c.al = k < 0 ? 0 : k;
        } else { this.out(c.dl); c.al = c.dl; }
        return;
      case 0x09: {
        let off = c.dx;
        for (let i = 0; i < 65536; i++) {
          const ch = m.peek(c.ds, off);
          if (ch === 0x24) break;
          this.out(ch);
          off = (off + 1) & 0xffff;
        }
        c.al = 0x24;
        return;
      }
      case 0x0a: {
        const max = m.peek(c.ds, c.dx);
        if (!max) return;
        const line = this.readLine(max);
        if (line === null) { b.wait(0x21); return; }
        m.poke(c.ds, (c.dx + 1) & 0xffff, line.length);
        for (let i = 0; i < line.length; i++) m.poke(c.ds, (c.dx + 2 + i) & 0xffff, line.charCodeAt(i));
        m.poke(c.ds, (c.dx + 2 + line.length) & 0xffff, 0x0d);
        return;
      }
      case 0x0b: c.al = this.keyWaiting() ? 0xff : 0; return;
      case 0x0c: {
        if (!this.flushing) { while (b.popKey() >= 0); this.pendingScan = -1; this.flushing = true; }
        const fn = c.al;
        if (![0x01, 0x06, 0x07, 0x08, 0x0a].includes(fn)) { this.flushing = false; c.al = 0; return; }
        c.ah = fn;
        this.int21();
        if (!(m.cpu.halted)) this.flushing = false;
        c.ah = 0x0c;
        return;
      }
      case 0x0d: return;
      case 0x0e: c.al = 5; return; // 5 drives (A: to E:), C: always current
      case 0x19: c.al = 2; return;
      case 0x1a: this.dta = { seg: c.ds, off: c.dx }; return;
      case 0x25: b.setVector(c.al, c.ds, c.dx); return;
      case 0x2a: {
        const d = this.now();
        c.al = d.getDay(); c.cx = d.getFullYear(); c.dh = d.getMonth() + 1; c.dl = d.getDate();
        return;
      }
      case 0x2b: c.al = 0; return;
      case 0x2c: {
        const d = this.now();
        c.ch = d.getHours(); c.cl = d.getMinutes(); c.dh = d.getSeconds(); c.dl = Math.floor(d.getMilliseconds() / 10);
        return;
      }
      case 0x2d: c.al = 0; return;
      case 0x2e: this.verify = c.al & 1; return;
      case 0x2f: c.es = this.dta.seg; c.bx = this.dta.off; return;
      case 0x30: c.ax = 0x0005; c.bx = 0xff00; c.cx = 0; return;
      case 0x31: m.exit(c.al); return; // a TSR: the machine stops as for any exit
      case 0x33:
        if (c.al === 0) c.dl = this.breakFlag;
        else if (c.al === 1) this.breakFlag = c.dl & 1;
        else if (c.al === 5) c.dl = 3;
        else if (c.al === 6) { c.bx = 0x0005; c.dx = 0; }
        return;
      case 0x34: c.es = DOSSEG; c.bx = 0; return;
      case 0x35: { const v = b.vector(c.al); c.es = v.seg; c.bx = v.off; return; }
      case 0x36:
        if (c.dl !== 0 && c.dl !== 3) { c.ax = 0xffff; return; }
        c.ax = 8; c.bx = 0x7fff; c.cx = 512; c.dx = 0xffff;
        return;
      case 0x37: if (c.al === 0) c.dl = 0x2f; c.al = 0; return;
      case 0x38: {
        for (let i = 0; i < 34; i++) m.poke(c.ds, (c.dx + i) & 0xffff, 0);
        const put = (i, v) => m.poke(c.ds, (c.dx + i) & 0xffff, v);
        put(2, 0x24); put(7, 0x2c); put(9, 0x2e); put(11, 0x2d); put(13, 0x3a); put(16, 2);
        c.bx = 1;
        this.ok();
        return;
      }
      case 0x39: case 0x3a: case 0x3b: {
        const name = this.resolve(this.str(c.ds, c.dx));
        if (typeof name !== 'string' || name === '?') { this.fail(ERR.PATH); return; }
        if (ah === 0x39) {
          if (this.isDir(name) || m.files.has(name) || !this.parentOk(name)) { this.fail(ERR.DENIED); return; }
          this.dirs.add(name);
        } else if (ah === 0x3a) {
          if (!this.dirs.has(name)) { this.fail(this.isDir(name) ? ERR.DENIED : ERR.PATH); return; }
          this.dirs.delete(name);
        } else {
          if (!this.isDir(name)) { this.fail(ERR.PATH); return; }
          this.cwd = name;
        }
        this.ok();
        return;
      }
      case 0x3c: case 0x3d: case 0x5b: {
        const h = this.open(this.str(c.ds, c.dx), c.al, ah !== 0x3d, ah === 0x5b);
        if (h < 0) { this.fail(-h); return; }
        c.ax = h;
        this.ok();
        return;
      }
      case 0x3e: {
        const h = this.handles[c.bx];
        if (!h) { this.fail(ERR.HANDLE); return; }
        if (c.bx >= 5 || !h.dev) this.handles[c.bx] = null;
        this.ok();
        return;
      }
      case 0x3f: case 0x40: {
        const h = this.handles[c.bx];
        if (!h) { this.fail(ERR.HANDLE); return; }
        const n = ah === 0x3f ? this.read(h, c.cx, c.ds, c.dx) : this.write(h, c.cx, c.ds, c.dx);
        if (n === null) { b.wait(0x21); return; }
        if (n < 0) { this.fail(-n); return; }
        c.ax = n;
        this.ok();
        return;
      }
      case 0x41: {
        const name = this.resolve(this.str(c.ds, c.dx));
        if (typeof name !== 'string' || !m.files.has(name)) { this.fail(ERR.NOT_FOUND); return; }
        m.files.delete(name);
        this.stores.delete(name);
        this.changed(name);
        this.ok();
        return;
      }
      case 0x42: {
        const h = this.handles[c.bx];
        if (!h) { this.fail(ERR.HANDLE); return; }
        if (h.dev) { c.ax = 0; c.dx = 0; this.ok(); return; }
        const off = ((c.cx << 16) | c.dx) | 0;
        const size = (m.files.get(h.name) || []).length;
        const base = c.al === 0 ? 0 : c.al === 1 ? h.pos : c.al === 2 ? size : -1;
        if (base < 0) { this.fail(ERR.FUNCTION); return; }
        const pos = c.al === 0 ? off >>> 0 : base + off;
        if (pos < 0) { this.fail(0x19); return; }
        h.pos = pos;
        c.dx = (pos >>> 16) & 0xffff; c.ax = pos & 0xffff;
        this.ok();
        return;
      }
      case 0x43: {
        const name = this.resolve(this.str(c.ds, c.dx));
        if (typeof name !== 'string') { c.cx = 0; this.ok(); return; }
        if (m.files.has(name)) { if (c.al === 0) c.cx = 0x20; this.ok(); return; }
        if (this.isDir(name)) { if (c.al === 0) c.cx = 0x10; this.ok(); return; }
        this.fail(ERR.NOT_FOUND);
        return;
      }
      case 0x44: this.ioctl(); return;
      case 0x45: case 0x46: {
        const h = this.handles[c.bx];
        if (!h) { this.fail(ERR.HANDLE); return; }
        if (ah === 0x45) {
          const n = this.newHandle(h);
          if (n < 0) { this.fail(ERR.HANDLES); return; }
          c.ax = n;
        } else this.handles[c.cx] = h;
        this.ok();
        return;
      }
      case 0x47: {
        const s = this.cwd;
        for (let i = 0; i <= s.length; i++) m.poke(c.ds, (c.si + i) & 0xffff, i < s.length ? s.charCodeAt(i) : 0);
        c.ax = 0x0100;
        this.ok();
        return;
      }
      case 0x48: {
        const seg = this.alloc(c.bx, this.psp);
        if (seg < 0) { c.bx = this.largest(); this.fail(ERR.MEMORY); return; }
        c.ax = seg;
        this.ok();
        return;
      }
      case 0x49: if (this.free(c.es)) this.ok(); else this.fail(ERR.BLOCK); return;
      case 0x4a: {
        const r = this.resize(c.es, c.bx);
        if (r.ok) { this.ok(); return; }
        if (r.err === ERR.MEMORY) c.bx = r.max;
        this.fail(r.err);
        return;
      }
      case 0x4b: this.fail(ERR.NOT_FOUND); return; // EXEC: one program only
      case 0x4c: m.exit(c.al); return;
      case 0x4d: c.ax = 0; return;
      case 0x4e: case 0x4f: {
        const r = ah === 0x4e ? this.findFirst(this.str(c.ds, c.dx), c.cx) : this.findNext();
        if (r !== true) { this.fail(r === false ? ERR.NOT_FOUND : -r); return; }
        c.ax = 0;
        this.ok();
        return;
      }
      case 0x50: this.psp = c.bx; return;
      case 0x51: case 0x62: c.bx = this.psp; return;
      case 0x52: c.es = DOSSEG; c.bx = 0x26; return;
      case 0x54: c.al = this.verify; return;
      case 0x56: {
        const from = this.resolve(this.str(c.ds, c.dx)), to = this.resolve(this.str(c.es, c.di));
        if (typeof from !== 'string' || !m.files.has(from)) { this.fail(ERR.NOT_FOUND); return; }
        if (typeof to !== 'string' || to === '?' || m.files.has(to)) { this.fail(ERR.DENIED); return; }
        m.files.set(to, m.files.get(from).slice());
        m.files.delete(from);
        this.stores.delete(from);
        this.changed(from); this.changed(to);
        this.ok();
        return;
      }
      case 0x57: if (c.al === 0) { c.cx = 0x6000; c.dx = ((2026 - 1980) << 9) | (11 << 5) | 14; } this.ok(); return;
      case 0x58:
        if (c.al === 0) c.ax = this.strategy;
        else if (c.al === 1) this.strategy = c.bx;
        else if (c.al === 2) c.al = 0;
        this.ok();
        return;
      case 0x59: c.ax = this.lastError; c.bh = 1; c.bl = 4; c.ch = 1; return;
      case 0x63: c.ds = DOSSEG; c.si = 0x40; c.al = 0; this.ok(); return;
      case 0x66: if (c.al === 1) { c.bx = 437; c.dx = 437; } this.ok(); return;
      case 0x67: case 0x68: case 0x6a: this.ok(); return;
      case 0x6c: {
        const name = this.str(c.ds, c.si);
        const action = c.dx;
        const key = this.resolve(name);
        const exists = typeof key === 'string' && m.files.has(key);
        let h, taken;
        if (exists) {
          if ((action & 0x0f) === 0) { this.fail(ERR.EXISTS); return; }
          if ((action & 0x0f) === 2) { h = this.open(name, 2, true); taken = 3; } else { h = this.open(name, c.bl, false); taken = 1; }
        } else {
          if (!(action & 0x10)) { this.fail(ERR.NOT_FOUND); return; }
          h = this.open(name, 2, true); taken = 2;
        }
        if (h < 0) { this.fail(-h); return; }
        c.ax = h; c.cx = taken;
        this.ok();
        return;
      }
      case 0x29: c.al = 0; return;
    }
    // anything else: not there
    c.al = 0;
    this.fail(ERR.FUNCTION);
  }

  ioctl() {
    const c = this.cpu;
    const h = this.handles[c.bx];
    switch (c.al) {
      case 0x00:
        if (!h) { this.fail(ERR.HANDLE); return; }
        c.dx = h.dev === 'CON' ? 0x80d3 : h.dev === 'NUL' ? 0x8084 : h.dev ? 0x80c0 : 0x0002;
        this.ok();
        return;
      case 0x01: this.ok(); return;
      case 0x06:
        if (!h) { this.fail(ERR.HANDLE); return; }
        c.al = h.dev === 'CON' ? (this.keyWaiting() ? 0xff : 0) : h.dev ? 0xff : h.pos < (this.m.files.get(h.name) || []).length ? 0xff : 0;
        this.ok();
        return;
      case 0x07: c.al = 0xff; this.ok(); return;
      case 0x08: c.ax = 1; this.ok(); return;
      case 0x09: c.dx = 0; this.ok(); return;
      case 0x0e: c.al = 0; this.ok(); return;
    }
    this.fail(ERR.FUNCTION);
  }

  now() { return new Date(this.m.startTime.getTime() + this.m.time * 1000); }

  // ---------------------------------------------------------------- INT 2Fh
  int2f() {
    const c = this.cpu;
    switch (c.ax) {
      case 0x1600: c.al = 0; return; // no Windows
      case 0x4300: c.al = this.m.xms ? 0x80 : 0; return; // XMS (xms.js) when the PC has it
      case 0x4310: if (this.m.xms) { c.es = 0xf000; c.bx = this.m.xms.entry; } return;
      case 0x1680: c.al = 0x80; return;
      case 0x1a00: c.al = 0; return; // no ANSI.SYS
    }
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return JSON.parse(JSON.stringify({
      handles: this.handles, cwd: this.cwd, dirs: [...this.dirs], psp: this.psp, dta: this.dta, finds: this.finds,
      lastError: this.lastError, line: this.line, pendingScan: this.pendingScan, verify: this.verify, strategy: this.strategy, breakFlag: this.breakFlag,
    }));
  }

  loadState(s) {
    Object.assign(this, s);
    this.dirs = new Set(s.dirs);
    this.stores.clear();
  }
}

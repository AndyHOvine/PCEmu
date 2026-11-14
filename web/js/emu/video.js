// The PC's video card for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// A VGA, worked from its registers as programs set them: the sequencer (3C4h/3C5h: map mask,
// chain 4, odd/even, the 8/9-dot and half clocks), the graphics controller (3CEh/3CFh: write
// modes 0-3, read modes 0-1, the four latches, set/reset, rotate and the logical function,
// bit mask, read map select, odd/even, the CGA and 256-colour shift modes, the memory map),
// the attribute controller (3C0h/3C1h: the 16 palette registers, mode control, overscan,
// colour plane enable, horizontal pel panning, colour select), the CRTC (3D4h/3D5h: start
// address, offset, maximum scan line and double scanning, byte/word/doubleword addressing,
// the CGA and Hercules row-scan address bits, line compare, the cursor, the vertical timing),
// the DAC (3C6h-3C9h, 6 bits a colour) and the status registers (3DAh: vertical retrace in
// bit 3, display disabled in bit 0, by the line's real timing).
//
// The picture is drawn a scanline at a time as the frame runs, from the registers as they
// are when that line starts, so a palette or start address changed part way down the screen
// shows from that line on. The start address is latched at the start of vertical retrace, as
// on a real VGA. The frame is 449 scanlines at 31.47 kHz (70 Hz) in the 400-line modes and
// 525 (60 Hz) in the 480-line modes, worked out from the CRTC's timing registers.
//
// fb is the picture: one pixel for each of the mode's own pixels (320 x 200 in mode 13h,
// 320 x 240 in Mode X, 640 x 480 in mode 12h, 720 x 400 in 80-column text), the scanlines a
// mode repeats (200-line modes on the VGA's 400 lines) drawn once. Each pixel is 0xAABBGGRR.
//
// card 'ega' is the same without the DAC (the palette registers choose from the EGA's 64
// colours) and refuses the VGA's own modes. card 'cga' is IBM's CGA: 16K at B8000h, the mode
// and colour registers at 3D8h/3D9h, its 6845 CRTC, and 262 lines at 15.7 kHz (60 Hz).

import { FONT8 } from './font.js';

export const CGA_COLOURS = [
  0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa,
  0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff,
];

// an EGA colour (rgbRGB: bits 0-2 two thirds, bits 3-5 one third) as 0xRRGGBB
export function egaColour(i) {
  const c = (hi, lo) => ((i >> hi) & 1) * 0xaa + ((i >> lo) & 1) * 0x55;
  return (c(2, 5) << 16) | (c(1, 4) << 8) | c(0, 3);
}

const rgba = (rgb) => (0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff)) >>> 0;
const EGA_RGBA = Uint32Array.from({ length: 64 }, (_, i) => rgba(egaColour(i)));
const CGA_RGBA = Uint32Array.from(CGA_COLOURS, rgba);

// a 6-bit palette value as a 200-line (CGA-type) monitor sees it: RGBI, bit 4 the intensity,
// bits 3 and 5 not connected (the CGA's colour number, with its brown)
export const rgbiColour = (c) => CGA_COLOURS[(c & 7) | ((c >> 1) & 8)];
const RGBI_RGBA = Uint32Array.from({ length: 64 }, (_, i) => rgba(rgbiColour(i)));

export class Video {
  constructor(m, card = 'vga') {
    this.m = m;
    this.setCard(card);
    this.planes = new Uint8Array(0x40000);
    this.cgaMem = new Uint8Array(0x4000);
    this.fb = new Uint32Array(320 * 200);
    this.dacRgba = new Uint32Array(256);
    this.lineBuf = new Uint32Array(1024);
    this.idx = new Uint8Array(1024); // a line's colour numbers before the palette
    this.reset();
  }

  // the CGA, EGA or VGA (then reset())
  setCard(card) {
    this.card = card;
    this.isCga = card === 'cga';
    this.isEga = card === 'ega';
  }

  reset() {
    this.seq = new Uint8Array(8);
    this.gc = new Uint8Array(16);
    this.ac = new Uint8Array(32);
    this.crtc = new Uint8Array(32);
    this.misc = 0x67;
    this.dac = new Uint8Array(768);
    this.dacWrite = 0; this.dacRead = 0; this.dacComp = 0; this.dacState = 0;
    this.pelMask = 0xff;
    this.seqIndex = 0; this.gcIndex = 0; this.crtcIndex = 0;
    this.acIndex = 0x20; this.acFlip = false;
    this.latch = new Uint8Array(4);
    this.cgaMode = 0x29; this.cgaColour = 0x30;
    this.rgbi = false; // the EGA on a 200-line monitor: palette values as RGBI (set with the mode)
    this.width = 320; this.height = 200;
    this.fb = new Uint32Array(320 * 200);
    // the frame being drawn
    this.line = 0; // the scanline now (0 at the top of the display)
    this.lineStart = 0; // when it began, in seconds
    this.latchedStart = 0;
    this.frameCompleted = 0;
    this.frames = 0;
    this.rowMA = 0; this.rowScan = 0; this.sub = 0;
    this.timing = null;
    this.planes.fill(0);
    this.cgaMem.fill(0);
    for (let i = 0; i < 256; i++) this.updateDac(i);
    this.newFrame();
  }

  // ---------------------------------------------------------------- memory
  // the window the graphics controller maps (A0000h-BFFFFh): [start, size]
  window() {
    switch ((this.gc[6] >> 2) & 3) {
      case 0: return 0;
      case 1: return 0xa0000;
      case 2: return 0xb0000;
      default: return 0xb8000;
    }
  }

  offset(a) {
    const map = (this.gc[6] >> 2) & 3;
    if (map === 0) return a - 0xa0000;
    if (map === 1) return a < 0xb0000 ? a - 0xa0000 : -1;
    if (map === 2) return a >= 0xb0000 && a < 0xb8000 ? a - 0xb0000 : -1;
    return a >= 0xb8000 ? a - 0xb8000 : -1;
  }

  memRead(a) {
    if (this.isCga) return a >= 0xb8000 ? this.cgaMem[a & 0x3fff] : 0xff;
    let off = this.offset(a);
    if (off < 0) return 0xff;
    const P = this.planes, l = this.latch;
    if (this.seq[4] & 8) { // chain 4: plane off & 3, and bits 14-15 into the plane address's 0-1
      off &= 0xffff;
      const b = (off & 0xfffc) | ((off >> 14) & 3);
      l[0] = P[b]; l[1] = P[0x10000 | b]; l[2] = P[0x20000 | b]; l[3] = P[0x30000 | b];
      return l[off & 3];
    }
    if (this.gc[5] & 0x10) { // odd/even
      const b = off & 0xfffe;
      l[0] = P[b]; l[1] = P[0x10000 | b]; l[2] = P[0x20000 | b]; l[3] = P[0x30000 | b];
      return l[(this.gc[4] & 2) | (off & 1)];
    }
    off &= 0xffff;
    l[0] = P[off]; l[1] = P[0x10000 | off]; l[2] = P[0x20000 | off]; l[3] = P[0x30000 | off];
    if (!(this.gc[5] & 8)) return l[this.gc[4] & 3];
    // read mode 1: the bits where every plane (that matters) has the compare colour
    const cc = this.gc[2], dc = this.gc[7];
    let diff = 0;
    for (let p = 0; p < 4; p++) if (dc & (1 << p)) diff |= l[p] ^ (cc & (1 << p) ? 0xff : 0);
    return ~diff & 0xff;
  }

  memWrite(a, v) {
    if (this.isCga) { if (a >= 0xb8000) this.cgaMem[a & 0x3fff] = v; return; }
    let off = this.offset(a);
    if (off < 0) return;
    const P = this.planes;
    let planes = this.seq[2] & 0xf;
    if (this.seq[4] & 8) { // chain 4: the address's low bits choose the plane (as memRead)
      off &= 0xffff;
      const p = off & 3;
      if (planes & (1 << p)) P[(p << 16) | (off & 0xfffc) | ((off >> 14) & 3)] = v;
      return;
    }
    if (!(this.seq[4] & 4)) { // odd/even: even addresses to planes 0 and 2, odd to 1 and 3
      planes &= off & 1 ? 0xa : 0x5;
      off &= 0xfffe;
    }
    off &= 0xffff;
    const gc = this.gc, l = this.latch;
    const mode = gc[5] & 3, fn = (gc[3] >> 3) & 3, mask = gc[8];
    const rot = gc[3] & 7;
    const r = rot ? ((v >> rot) | (v << (8 - rot))) & 0xff : v;
    for (let p = 0; p < 4; p++) {
      if (!(planes & (1 << p))) continue;
      let d, m = mask;
      switch (mode) {
        case 0: d = gc[1] & (1 << p) ? (gc[0] & (1 << p) ? 0xff : 0) : r; break;
        case 1: P[(p << 16) | off] = l[p]; continue;
        case 2: d = v & (1 << p) ? 0xff : 0; break;
        default: d = gc[0] & (1 << p) ? 0xff : 0; m = r & mask;
      }
      if (fn === 1) d &= l[p]; else if (fn === 2) d |= l[p]; else if (fn === 3) d ^= l[p];
      P[(p << 16) | off] = (d & m) | (l[p] & ~m);
    }
  }

  // ---------------------------------------------------------------- ports
  portIn(port) {
    if (this.isCga) {
      if (port === 0x3da) return this.status();
      if (port === 0x3d5) return this.crtcIndex >= 14 && this.crtcIndex <= 17 ? this.crtc[this.crtcIndex] : 0xff;
      return 0xff;
    }
    const mono = !(this.misc & 1);
    switch (port) {
      case 0x3c0: return this.acIndex;
      case 0x3c1: return this.ac[this.acIndex & 0x1f];
      case 0x3c2: return 0x10; // switch sense: a colour monitor
      case 0x3c4: return this.seqIndex;
      case 0x3c5: return this.seq[this.seqIndex & 7];
      case 0x3c6: return this.pelMask;
      case 0x3c7: return this.dacState;
      case 0x3c8: return this.dacWrite;
      case 0x3c9: {
        if (this.isEga) return 0xff;
        const v = this.dac[this.dacRead * 3 + this.dacComp];
        if (++this.dacComp === 3) { this.dacComp = 0; this.dacRead = (this.dacRead + 1) & 0xff; }
        return v;
      }
      case 0x3ca: return 0;
      case 0x3cc: return this.misc;
      case 0x3ce: return this.gcIndex;
      case 0x3cf: return this.gc[this.gcIndex & 15];
      case 0x3d4: case 0x3b4: return (port === 0x3b4) === mono ? this.crtcIndex : 0xff;
      case 0x3d5: case 0x3b5: return (port === 0x3b5) === mono ? this.crtc[this.crtcIndex & 0x1f] : 0xff;
      case 0x3da: case 0x3ba:
        if ((port === 0x3ba) !== mono) return 0xff;
        this.acFlip = false;
        return this.status();
    }
    return 0xff;
  }

  portOut(port, v) {
    if (this.isCga) { this.cgaOut(port, v); return; }
    const mono = !(this.misc & 1);
    switch (port) {
      case 0x3c0: case 0x3c1:
        if (!this.acFlip) this.acIndex = v & 0x3f;
        else if ((this.acIndex & 0x1f) < 0x15) this.ac[this.acIndex & 0x1f] = v;
        this.acFlip = !this.acFlip;
        return;
      case 0x3c2: this.misc = v; return;
      case 0x3c4: this.seqIndex = v & 7; return;
      case 0x3c5: this.seq[this.seqIndex] = v; return;
      case 0x3c6: this.pelMask = v; return;
      case 0x3c7: this.dacRead = v; this.dacComp = 0; this.dacState = 0; return;
      case 0x3c8: this.dacWrite = v; this.dacComp = 0; this.dacState = 3; return;
      case 0x3c9: {
        if (this.isEga) return;
        const i = this.dacWrite;
        this.dac[i * 3 + this.dacComp] = v & 0x3f;
        if (++this.dacComp === 3) { this.dacComp = 0; this.updateDac(i); this.dacWrite = (i + 1) & 0xff; }
        return;
      }
      case 0x3ce: this.gcIndex = v & 15; return;
      case 0x3cf: this.gc[this.gcIndex] = v; return;
      case 0x3d4: case 0x3b4: if ((port === 0x3b4) === mono) this.crtcIndex = v & 0x1f; return;
      case 0x3d5: case 0x3b5:
        if ((port === 0x3b5) !== mono) return;
        // registers 0-7 are write-protected by bit 7 of register 11h (except 7's line compare bit)
        if (this.crtcIndex <= 7 && this.crtc[0x11] & 0x80) {
          if (this.crtcIndex === 7) this.crtc[7] = (this.crtc[7] & ~0x10) | (v & 0x10);
          return;
        }
        this.crtc[this.crtcIndex] = v;
        return;
    }
  }

  // a 16-bit OUT to an index register writes the index and then the data
  portOut16(port, v) {
    if (port === 0x3c4 || port === 0x3ce || port === 0x3d4 || port === 0x3b4) {
      this.portOut(port, v & 0xff);
      this.portOut(port + 1, (v >> 8) & 0xff);
      return true;
    }
    return false;
  }

  cgaOut(port, v) {
    switch (port) {
      case 0x3d4: this.crtcIndex = v & 0x1f; return;
      case 0x3d5: this.crtc[this.crtcIndex] = v; return;
      case 0x3d8: this.cgaMode = v; return;
      case 0x3d9: this.cgaColour = v; return;
    }
  }

  setDac(i, r, g, b) {
    this.dac[i * 3] = r & 0x3f; this.dac[i * 3 + 1] = g & 0x3f; this.dac[i * 3 + 2] = b & 0x3f;
    this.updateDac(i);
  }

  updateDac(i) {
    const w = (c) => (c << 2) | (c >> 4);
    const d = this.dac;
    this.dacRgba[i] = (0xff000000 | (w(d[i * 3 + 2]) << 16) | (w(d[i * 3 + 1]) << 8) | w(d[i * 3])) >>> 0;
  }

  // ---------------------------------------------------------------- timing
  // the frame's shape, from the CRTC (the CGA's is fixed)
  computeTiming() {
    if (this.isCga) {
      const rows = (this.crtc[6] || 25) * ((this.crtc[9] & 0x1f) + 1);
      return { total: 262, displayEnd: Math.min(rows, 240), vrStart: 224, vrEnd: 228, lineSeconds: 1 / 15699.8, hDisplay: 0.71, lineCompare: 0x3ff };
    }
    const c = this.crtc, ovf = c[7];
    let total = (c[6] | ((ovf & 1) << 8) | ((ovf & 0x20) << 4)) + 2;
    let displayEnd = (c[0x12] | ((ovf & 2) << 7) | ((ovf & 0x40) << 3)) + 1;
    let vrStart = c[0x10] | ((ovf & 4) << 6) | ((ovf & 0x80) << 2);
    displayEnd = Math.max(1, Math.min(displayEnd, 1024));
    if (total < displayEnd + 2) total = displayEnd + 2;
    if (vrStart < displayEnd || vrStart >= total) vrStart = Math.min(total - 1, displayEnd);
    let vrEnd = (vrStart & ~15) | (c[0x11] & 15);
    if (vrEnd <= vrStart) vrEnd += 16;
    const charW = this.seq[1] & 1 ? 8 : 9;
    const dot = (this.misc >> 2) & 3 ? 28.322e6 : 25.175e6;
    const htotal = (c[0] || 0x5f) + 5;
    const lineSeconds = (htotal * charW * (this.seq[1] & 8 ? 2 : 1)) / dot;
    const hDisplay = Math.min(1, ((c[1] || 0x4f) + 1) / htotal);
    const lineCompare = c[0x18] | ((ovf & 0x10) << 4) | ((c[9] & 0x40) << 3);
    return { total, displayEnd, vrStart, vrEnd, lineSeconds, hDisplay, lineCompare };
  }

  // 3DAh: bit 3 in vertical retrace, bit 0 the display is not showing (blanking)
  status() {
    const t = this.timing;
    const now = this.m.time;
    const frac = (now - this.lineStart) / t.lineSeconds;
    const line = this.line;
    let v = 0;
    if (line >= t.vrStart && line < t.vrEnd) v |= 8;
    if (line >= t.displayEnd || frac >= t.hDisplay) v |= 1;
    return v | (this.isCga ? 0xf0 : 0);
  }

  // ---------------------------------------------------------------- the frame
  // the start of the frame (line 0): the shape of this frame's picture
  newFrame() {
    this.timing = this.computeTiming();
    const t = this.timing;
    let w, rep;
    if (this.isCga) {
      const hires = this.cgaMode & 0x10, graphics = this.cgaMode & 2, cols = this.crtc[1] || 40;
      w = graphics ? (hires ? 640 : 320) : cols * 8;
      rep = 1;
    } else {
      const chars = (this.crtc[1] || 0x4f) + 1;
      const text = !(this.gc[6] & 1);
      if (text) w = chars * (this.seq[1] & 1 ? 8 : 9);
      else w = chars * (this.gc[5] & 0x40 ? 4 : 8);
      const dbl = this.crtc[9] & 0x80 ? 2 : 1;
      const msl = (this.crtc[9] & 0x1f) + 1;
      rep = dbl * (!text && (this.crtc[0x17] & 3) === 3 ? msl : 1);
    }
    w = Math.max(8, Math.min(w, 1024));
    const h = Math.max(1, Math.ceil(t.displayEnd / rep));
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.fb = new Uint32Array(w * h);
    }
    this.rep = rep;
    this.rowMA = this.latchedStart;
    this.rowScan = this.isCga ? 0 : this.crtc[8] & 0x1f;
    this.sub = 0;
    this.blinkOn = (this.frames & 16) !== 0;
    this.blinkChars = (this.frames & 32) !== 0;
  }

  // a scanline begins (now: its time in seconds); draws it if it is in the display
  beginLine(now) {
    this.lineStart = now;
    if (this.line === 0) this.newFrame();
    const t = this.timing;
    const n = this.line;
    if (n >= t.displayEnd) return;
    if (this.isCga) { this.cgaLine(n); return; }
    if (n === t.lineCompare) {
      this.rowMA = 0;
      this.rowScan = 0;
      this.sub = 0;
      this.split = true;
    } else if (n === 0) this.split = false;
    if (n % this.rep === 0) {
      const y = n / this.rep;
      if (y < this.height) this.drawLine(y);
    }
    // the next scanline's row and address
    if (!(this.crtc[9] & 0x80) || this.sub) {
      if (this.rowScan >= (this.crtc[9] & 0x1f)) {
        this.rowScan = 0;
        this.rowMA = (this.rowMA + this.crtc[0x13] * 2) & 0xffff;
      } else this.rowScan++;
    }
    if (this.crtc[9] & 0x80) this.sub ^= 1;
  }

  // the scanline ends: the next one, and the end of the frame at the start of vertical retrace
  endLine() {
    const t = this.timing;
    this.line++;
    if (this.line >= t.total) this.line = 0;
    if (this.line === t.vrStart) {
      this.latchedStart = this.isCga ? (((this.crtc[12] & 0x3f) << 8) | this.crtc[13]) : ((this.crtc[12] << 8) | this.crtc[13]);
      this.frames++;
      this.frameCompleted = 1;
      return true;
    }
    return false;
  }

  // the plane address the CRTC reads for memory address ma on row scan rs
  address(ma, rs) {
    const c17 = this.crtc[0x17];
    let a;
    if (this.crtc[0x14] & 0x40) a = (ma << 2) | ((ma >> 12) & 3);
    else if (!(c17 & 0x40)) a = (ma << 1) | ((c17 & 0x20 ? ma >> 15 : ma >> 13) & 1);
    else a = ma;
    if (!(c17 & 1)) a = (a & ~0x2000) | ((rs & 1) << 13);
    if (!(c17 & 2)) a = (a & ~0x4000) | ((rs & 2) << 13);
    return a & 0xffff;
  }

  drawLine(y) {
    const w = this.width, fb = this.fb, base = y * w;
    // the screen off (sequencer) or the palette being changed (attribute index bit 5 clear)
    if (this.seq[1] & 0x20 || !(this.acIndex & 0x20)) {
      fb.fill(0xff000000, base, base + w);
      return;
    }
    if (!(this.gc[6] & 1)) { this.textLine(y); return; }
    const P = this.planes, idx = this.idx, ac = this.ac;
    const chars = (this.crtc[1] || 0x4f) + 1;
    const step = this.crtc[0x14] & 0x20 ? 4 : this.crtc[0x17] & 8 ? 2 : 1;
    const ma0 = this.rowMA, rs = this.rowScan;
    const mode256 = (this.gc[5] & 0x40) !== 0;
    const shiftCga = (this.gc[5] & 0x20) !== 0;
    let pan = this.split && ac[0x10] & 0x20 ? 0 : ac[0x13] & 15;
    let x = 0;
    for (let ch = 0; ch <= chars; ch++) {
      const a = this.address((ma0 + Math.floor(ch / step)) & 0xffff, rs);
      const p0 = P[a], p1 = P[0x10000 | a], p2 = P[0x20000 | a], p3 = P[0x30000 | a];
      if (mode256) {
        idx[x++] = p0; idx[x++] = p1; idx[x++] = p2; idx[x++] = p3;
      } else if (shiftCga) {
        for (let k = 0; k < 4; k++) idx[x++] = ((p0 >> (6 - 2 * k)) & 3) | (((p2 >> (6 - 2 * k)) & 3) << 2);
        for (let k = 0; k < 4; k++) idx[x++] = ((p1 >> (6 - 2 * k)) & 3) | (((p3 >> (6 - 2 * k)) & 3) << 2);
      } else {
        for (let b = 7; b >= 0; b--) idx[x++] = ((p0 >> b) & 1) | (((p1 >> b) & 1) << 1) | (((p2 >> b) & 1) << 2) | (((p3 >> b) & 1) << 3);
      }
    }
    if (mode256) {
      pan = (pan >> 1) & 3;
      const dac = this.dacRgba, mask = this.pelMask;
      if (this.isEga) for (let i = 0; i < w; i++) fb[base + i] = (this.rgbi ? RGBI_RGBA : EGA_RGBA)[idx[i + pan] & 0x3f];
      else for (let i = 0; i < w; i++) fb[base + i] = dac[idx[i + pan] & mask];
    } else {
      const pal = this.palette16();
      for (let i = 0; i < w; i++) fb[base + i] = pal[idx[i + (pan & 7)] & 15];
    }
  }

  // the 16 colours the attribute controller makes of 4-bit pixels now
  palette16() {
    const ac = this.ac, out = this.pal16 || (this.pal16 = new Uint32Array(16));
    const enable = ac[0x12] & 15;
    for (let v = 0; v < 16; v++) {
      let c = ac[v & enable] & 0x3f;
      if (this.isEga) { out[v] = (this.rgbi ? RGBI_RGBA : EGA_RGBA)[c]; continue; }
      if (ac[0x10] & 0x80) c = (c & 0x0f) | ((ac[0x14] & 3) << 4);
      c |= (ac[0x14] & 0x0c) << 4;
      out[v] = this.dacRgba[c & this.pelMask];
    }
    return out;
  }

  textLine(y) {
    const P = this.planes, fb = this.fb, w = this.width, base = y * w;
    const chars = (this.crtc[1] || 0x4f) + 1;
    const nine = !(this.seq[1] & 1);
    const cw = nine ? 9 : 8;
    const rs = this.rowScan, ma0 = this.rowMA;
    const pal = this.palette16();
    const blink = (this.ac[0x10] & 8) !== 0;
    const lineGraphics = (this.ac[0x10] & 4) !== 0;
    const s3 = this.seq[3];
    const mapA = ((s3 >> 5) & 1) << 2 | ((s3 >> 2) & 3), mapB = ((s3 >> 4) & 1) << 2 | (s3 & 3);
    const mapBase = (n) => (n < 4 ? n * 0x4000 : (n - 4) * 0x4000 + 0x2000);
    const cursorAt = ((this.crtc[0x0e] << 8) | this.crtc[0x0f]) & 0xffff;
    const curStart = this.crtc[0x0a] & 0x1f, curEnd = this.crtc[0x0b] & 0x1f;
    const cursorShown = !(this.crtc[0x0a] & 0x20) && this.blinkOn && rs >= curStart && rs <= curEnd;
    let pan = this.ac[0x13] & 15;
    pan = nine ? (pan >= 8 ? 0 : pan + 1) % 9 : pan & 7;
    const out = this.lineBuf;
    let x = 0;
    for (let col = 0; col <= chars; col++) {
      const ma = (ma0 + col) & 0xffff;
      const a = this.address(ma, rs);
      const code = P[a], attr = P[0x10000 | a];
      const font = 0x20000 + mapBase(attr & 8 ? mapA : mapB) + code * 32 + rs;
      let bits = P[font & 0x3ffff];
      let fg = attr & 15, bg = attr >> 4;
      if (blink) { bg &= 7; if (attr & 0x80 && !this.blinkChars) fg = bg; }
      if (cursorShown && ma === cursorAt) bits = 0xff;
      const f = pal[fg], b = pal[bg];
      for (let k = 7; k >= 0; k--) out[x++] = bits & (1 << k) ? f : b;
      if (nine) out[x++] = lineGraphics && code >= 0xc0 && code <= 0xdf && bits & 1 ? f : b;
    }
    for (let i = 0; i < w; i++) fb[base + i] = out[i + pan];
    void cw;
  }

  // ---------------------------------------------------------------- the CGA
  cgaLine(n) {
    const fb = this.fb, w = this.width, base = n * w;
    if (n >= this.height) return;
    const mode = this.cgaMode, mem = this.cgaMem;
    if (!(mode & 8)) { fb.fill(0xff000000, base, base + w); return; }
    const msl = (this.crtc[9] & 0x1f) + 1;
    const row = Math.floor(n / msl), sl = n % msl;
    const cols = this.crtc[1] || (mode & 1 ? 80 : 40);
    const start = this.latchedStart;
    if (mode & 2) {
      const bytes = cols * 2;
      const off = ((sl & 1) << 13);
      const rowAddr = (start * 2 + row * bytes) & 0x1fff;
      if (mode & 0x10) {
        const fg = CGA_RGBA[this.cgaColour & 15];
        for (let i = 0; i < bytes && i * 8 < w; i++) {
          const b = mem[off | ((rowAddr + i) & 0x1fff)];
          for (let k = 0; k < 8; k++) fb[base + i * 8 + k] = b & (0x80 >> k) ? fg : CGA_RGBA[0];
        }
      } else {
        const c = this.cgaColour, hi = c & 0x10 ? 8 : 0;
        const set = mode & 4 ? [3, 4, 7] : c & 0x20 ? [3, 5, 7] : [2, 4, 6];
        const pal = [CGA_RGBA[c & 15], CGA_RGBA[set[0] | hi], CGA_RGBA[set[1] | hi], CGA_RGBA[set[2] | hi]];
        for (let i = 0; i < bytes && i * 4 < w; i++) {
          const b = mem[off | ((rowAddr + i) & 0x1fff)];
          for (let k = 0; k < 4; k++) fb[base + i * 4 + k] = pal[(b >> (6 - 2 * k)) & 3];
        }
      }
      return;
    }
    // text: 8 x 8 characters from the CGA's own font
    const cursorAt = ((this.crtc[14] & 0x3f) << 8) | this.crtc[15];
    const curStart = this.crtc[10] & 0x1f, curEnd = this.crtc[11] & 0x1f;
    const cursorShown = (this.crtc[10] & 0x60) !== 0x20 && this.blinkOn && sl >= curStart && sl <= curEnd;
    for (let col = 0; col < cols && col * 8 < w; col++) {
      const ma = (start + row * cols + col) & 0x3fff;
      const code = mem[(ma * 2) & 0x3fff], attr = mem[(ma * 2 + 1) & 0x3fff];
      let bits = sl < 8 ? FONT8[code * 8 + sl] : 0;
      let fg = attr & 15, bg = attr >> 4;
      if (mode & 0x20) { bg &= 7; if (attr & 0x80 && !this.blinkChars) fg = bg; }
      if (cursorShown && ma === cursorAt) bits = 0xff;
      for (let k = 0; k < 8; k++) fb[base + col * 8 + k] = CGA_RGBA[bits & (0x80 >> k) ? fg : bg];
    }
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    const s = {};
    for (const k of ['seq', 'gc', 'ac', 'crtc', 'dac', 'latch']) s[k] = this[k].slice();
    for (const k of ['misc', 'dacWrite', 'dacRead', 'dacComp', 'dacState', 'pelMask', 'seqIndex', 'gcIndex', 'crtcIndex', 'acIndex', 'acFlip', 'cgaMode', 'cgaColour', 'rgbi', 'line', 'lineStart', 'latchedStart', 'frames', 'rowMA', 'rowScan', 'sub', 'split']) s[k] = this[k];
    s.planes = this.planes.slice();
    s.cgaMem = this.cgaMem.slice();
    return s;
  }

  loadState(s) {
    for (const k of ['seq', 'gc', 'ac', 'crtc', 'dac', 'latch', 'planes', 'cgaMem']) this[k].set(s[k]);
    for (const k of ['misc', 'dacWrite', 'dacRead', 'dacComp', 'dacState', 'pelMask', 'seqIndex', 'gcIndex', 'crtcIndex', 'acIndex', 'acFlip', 'cgaMode', 'cgaColour', 'rgbi', 'line', 'lineStart', 'latchedStart', 'frames', 'rowMA', 'rowScan', 'sub', 'split']) this[k] = s[k];
    for (let i = 0; i < 256; i++) this.updateDac(i);
    const line = this.line;
    this.line = 0;
    this.newFrame();
    this.line = line;
  }
}

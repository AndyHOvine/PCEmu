// The PC's BIOS for PCEmu, written in JavaScript for it in 2026. GPL v2 or later, see LICENSE.
//
// No IBM or other BIOS code is used. The interrupt vectors point at small stubs in the ROM
// area (F000h) that call back into JavaScript with FE 38 nn nn, so programs can hook and
// chain them as usual. What is here:
// - the BIOS data area (0040h): the equipment word, memory size, the keyboard flags and
//   buffer, the video mode, columns, rows, page and cursors, the timer's tick count
// - INT 08h (the timer: ticks, INT 1Ch, EOI) and INT 09h (the keyboard: scan codes from port
//   60h into key codes in the buffer, the shift flags, EOI)
// - INT 10h: modes 00h-07h, 0Dh, 0Eh, 10h, 11h, 12h, 13h (as the card allows), the cursor,
//   pages, scrolling, characters and the teletype in text and graphics modes, pixels, the
//   palette and DAC functions, the fonts, the display combination and EGA information
// - INT 11h, 12h, 13h (no disks), 14h, 15h (waits, the A20 gate, the configuration table),
//   16h (the keyboard), 17h, 1Ah (ticks and the clock)
// - INT 33h, a Microsoft-compatible mouse driver, its cursor drawn over the picture
//
// The fonts are PCEmu's own (font.js); INT 43h and INT 1Fh point at them in the ROM.

import { FONT8, FONT14, FONT16 } from './font.js';
import { biosKey, KF } from './keys.js';
import { egaColour, rgbiColour } from './video.js';

export const ROM = 0xf000;
const STUBS = 0x1000; // F000:1000 on: the interrupt stubs
const FONTS = { 8: 0xa000, 14: 0xa800, 16: 0xb600 }; // F000:A000 on: the fonts
const CONFIG = 0xe6f5; // the configuration table INT 15h C0h gives

// the VGA's registers for each mode: misc, sequencer 1-4, CRTC 0-24, graphics 0-8, attribute 0-20
const R = (misc, seq, crtc, gc, ac) => ({ misc, seq, crtc, gc, ac });
const AC16 = [0, 1, 2, 3, 4, 5, 0x14, 7, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f];
const CRTC40 = [0x2d, 0x27, 0x28, 0x90, 0x2b, 0xa0, 0xbf, 0x1f, 0x00, 0x4f, 0x0d, 0x0e, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x14, 0x1f, 0x96, 0xb9, 0xa3, 0xff];
const CRTC80 = [0x5f, 0x4f, 0x50, 0x82, 0x55, 0x81, 0xbf, 0x1f, 0x00, 0x4f, 0x0d, 0x0e, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x28, 0x1f, 0x96, 0xb9, 0xa3, 0xff];
const CRTC200 = [0x2d, 0x27, 0x28, 0x90, 0x2b, 0x80, 0xbf, 0x1f, 0x00, 0xc0, 0, 0, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x14, 0x00, 0x96, 0xb9, 0xe3, 0xff];
const CRTC640 = [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0xbf, 0x1f, 0x00, 0xc0, 0, 0, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x28, 0x00, 0x96, 0xb9, 0xe3, 0xff];
const CRTC480 = [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0x0b, 0x3e, 0x00, 0x40, 0, 0, 0, 0, 0, 0, 0xea, 0x8c, 0xdf, 0x28, 0x00, 0xe7, 0x04, 0xe3, 0xff];
const GC_TEXT = [0, 0, 0, 0, 0, 0x10, 0x0e, 0x00, 0xff];
const GC_PLANAR = [0, 0, 0, 0, 0, 0x00, 0x05, 0x0f, 0xff];
const REGS = {
  text40: R(0x67, [0x08, 0x03, 0x00, 0x02], CRTC40, GC_TEXT, [...AC16, 0x0c, 0x00, 0x0f, 0x08, 0x00]),
  text80: R(0x67, [0x00, 0x03, 0x00, 0x02], CRTC80, GC_TEXT, [...AC16, 0x0c, 0x00, 0x0f, 0x08, 0x00]),
  // the EGA's 350-line text (8 x 14 characters)
  text40e: R(0xa3, [0x09, 0x03, 0x00, 0x02], [0x2d, 0x27, 0x28, 0x90, 0x2b, 0xa0, 0xbf, 0x1f, 0x00, 0x4d, 0x0b, 0x0c, 0, 0, 0, 0, 0x83, 0x85, 0x5d, 0x14, 0x1f, 0x63, 0xba, 0xa3, 0xff], GC_TEXT, [...AC16, 0x08, 0x00, 0x0f, 0x00, 0x00]),
  text80e: R(0xa3, [0x01, 0x03, 0x00, 0x02], [0x5f, 0x4f, 0x50, 0x82, 0x55, 0x81, 0xbf, 0x1f, 0x00, 0x4d, 0x0b, 0x0c, 0, 0, 0, 0, 0x83, 0x85, 0x5d, 0x28, 0x1f, 0x63, 0xba, 0xa3, 0xff], GC_TEXT, [...AC16, 0x08, 0x00, 0x0f, 0x00, 0x00]),
  mono: R(0x66, [0x00, 0x03, 0x00, 0x02], CRTC80, [0, 0, 0, 0, 0, 0x10, 0x0a, 0x00, 0xff], [0, 8, 8, 8, 8, 8, 8, 8, 0x10, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x0e, 0x00, 0x0f, 0x08, 0x00]),
  cga4: R(0x63, [0x09, 0x03, 0x00, 0x02], [0x2d, 0x27, 0x28, 0x90, 0x2b, 0x80, 0xbf, 0x1f, 0x00, 0xc1, 0, 0, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x14, 0x00, 0x96, 0xb9, 0xa2, 0xff],
    [0, 0, 0, 0, 0, 0x30, 0x0f, 0x00, 0xff], [0x00, 0x13, 0x15, 0x17, 0x02, 0x04, 0x06, 0x07, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x01, 0x00, 0x03, 0x00, 0x00]),
  cga2: R(0x63, [0x01, 0x01, 0x00, 0x06], [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0xbf, 0x1f, 0x00, 0xc1, 0, 0, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x28, 0x00, 0x96, 0xb9, 0xc2, 0xff],
    [0, 0, 0, 0, 0, 0x00, 0x0d, 0x00, 0xff], [0x00, ...new Array(15).fill(0x17), 0x01, 0x00, 0x01, 0x00, 0x00]),
  ega320: R(0x63, [0x09, 0x0f, 0x00, 0x06], CRTC200, GC_PLANAR, [0, 1, 2, 3, 4, 5, 6, 7, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x01, 0x00, 0x0f, 0x00, 0x00]),
  ega640: R(0x63, [0x01, 0x0f, 0x00, 0x06], CRTC640, GC_PLANAR, [0, 1, 2, 3, 4, 5, 6, 7, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x01, 0x00, 0x0f, 0x00, 0x00]),
  ega350: R(0xa3, [0x01, 0x0f, 0x00, 0x06], [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0xbf, 0x1f, 0x00, 0x40, 0, 0, 0, 0, 0, 0, 0x83, 0x85, 0x5d, 0x28, 0x0f, 0x63, 0xba, 0xe3, 0xff], GC_PLANAR, [...AC16, 0x01, 0x00, 0x0f, 0x00, 0x00]),
  vga2: R(0xe3, [0x01, 0x0f, 0x00, 0x06], CRTC480, GC_PLANAR, [0, ...new Array(15).fill(0x3f), 0x01, 0x00, 0x0f, 0x00, 0x00]),
  vga16: R(0xe3, [0x01, 0x0f, 0x00, 0x06], CRTC480, GC_PLANAR, [...AC16, 0x01, 0x00, 0x0f, 0x00, 0x00]),
  vga256: R(0x63, [0x01, 0x0f, 0x00, 0x0e], [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0xbf, 0x1f, 0x00, 0x41, 0, 0, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x28, 0x40, 0x96, 0xb9, 0xa3, 0xff],
    [0, 0, 0, 0, 0, 0x40, 0x05, 0x0f, 0xff], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0x41, 0x00, 0x0f, 0x00, 0x00]),
};

// the modes: kind, size, where the memory is, the registers, the cards that have them
export const MODES = {
  0x00: { kind: 'text', cols: 40, rows: 25, seg: 0xb800, page: 0x800, regs: 'text40', cards: 'cga ega vga', cga: 0x2c },
  0x01: { kind: 'text', cols: 40, rows: 25, seg: 0xb800, page: 0x800, regs: 'text40', cards: 'cga ega vga', cga: 0x28 },
  0x02: { kind: 'text', cols: 80, rows: 25, seg: 0xb800, page: 0x1000, regs: 'text80', cards: 'cga ega vga', cga: 0x2d },
  0x03: { kind: 'text', cols: 80, rows: 25, seg: 0xb800, page: 0x1000, regs: 'text80', cards: 'cga ega vga', cga: 0x29 },
  0x04: { kind: 'cga4', w: 320, h: 200, seg: 0xb800, page: 0x4000, regs: 'cga4', cards: 'cga ega vga', cga: 0x2a, charH: 8 },
  0x05: { kind: 'cga4', w: 320, h: 200, seg: 0xb800, page: 0x4000, regs: 'cga4', cards: 'cga ega vga', cga: 0x2e, charH: 8 },
  0x06: { kind: 'cga2', w: 640, h: 200, seg: 0xb800, page: 0x4000, regs: 'cga2', cards: 'cga ega vga', cga: 0x1e, charH: 8 },
  0x07: { kind: 'text', cols: 80, rows: 25, seg: 0xb000, page: 0x1000, regs: 'mono', cards: 'vga', mono: true },
  0x0d: { kind: 'planar', w: 320, h: 200, seg: 0xa000, page: 0x2000, regs: 'ega320', cards: 'ega vga', charH: 8 },
  0x0e: { kind: 'planar', w: 640, h: 200, seg: 0xa000, page: 0x4000, regs: 'ega640', cards: 'ega vga', charH: 8 },
  0x10: { kind: 'planar', w: 640, h: 350, seg: 0xa000, page: 0x8000, regs: 'ega350', cards: 'ega vga', charH: 14 },
  0x11: { kind: 'planar', w: 640, h: 480, seg: 0xa000, page: 0xa000, regs: 'vga2', cards: 'vga', charH: 16 },
  0x12: { kind: 'planar', w: 640, h: 480, seg: 0xa000, page: 0xa000, regs: 'vga16', cards: 'vga', charH: 16 },
  0x13: { kind: 'vga256', w: 320, h: 200, seg: 0xa000, page: 0x10000, regs: 'vga256', cards: 'vga', charH: 8 },
};

// the VGA's default 256 colours for mode 13h (made here, in the same pattern as IBM's):
// the 16 CGA colours, 16 greys, then 24 hues at 3 brightnesses and 3 saturations
export function defaultPalette256() {
  const pal = [];
  for (let i = 0; i < 16; i++) {
    const c = egaColour([0, 1, 2, 3, 4, 5, 0x14, 7, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f][i]);
    pal.push([(c >> 18) & 0x3f, (c >> 10) & 0x3f, (c >> 2) & 0x3f]);
  }
  const greys = [0, 5, 8, 11, 14, 17, 20, 24, 28, 32, 36, 40, 45, 50, 56, 63];
  for (const g of greys) pal.push([g, g, g]);
  for (const hi of [63, 28, 16]) {
    for (const sat of [0, 0.45, 0.7]) {
      const lo = Math.round(hi * sat);
      const step = (k) => Math.round(lo + (hi - lo) * k / 4);
      // blue to magenta to red to yellow to green to cyan and back towards blue
      const ramp = [];
      for (let k = 0; k < 4; k++) ramp.push([step(k), lo, hi]);
      for (let k = 4; k > 0; k--) ramp.push([hi, lo, step(k)]);
      for (let k = 0; k < 4; k++) ramp.push([hi, step(k), lo]);
      for (let k = 4; k > 0; k--) ramp.push([step(k), hi, lo]);
      for (let k = 0; k < 4; k++) ramp.push([lo, hi, step(k)]);
      for (let k = 4; k > 0; k--) ramp.push([lo, step(k), hi]);
      pal.push(...ramp);
    }
  }
  while (pal.length < 256) pal.push([0, 0, 0]);
  return pal;
}

// the CGA's colour k as the EGA's 6-bit code
const cgaToEga = (k) => (k === 6 ? 0x14 : (k & 7) | (k & 8 ? 0x38 : 0));
// ... and as the RGBI code of the 200-line modes (bit 4 the intensity)
const cgaToRgbi = (k) => (k & 7) | ((k & 8) << 1);
// the 200-line modes, where the EGA drives a CGA-type monitor and the VGA's BIOS loads a
// CGA-type DAC table: palette values are RGBI
const RGBI_MODES = [0x04, 0x05, 0x06, 0x0d, 0x0e];

// the default graphics mouse cursor: an arrow (screen mask, cursor mask), 16 rows
const ARROW_SCREEN = [0x3fff, 0x1fff, 0x0fff, 0x07ff, 0x03ff, 0x01ff, 0x00ff, 0x007f, 0x003f, 0x001f, 0x01ff, 0x10ff, 0x30ff, 0xf87f, 0xf87f, 0xfc3f];
const ARROW_CURSOR = [0x0000, 0x4000, 0x6000, 0x7000, 0x7800, 0x7c00, 0x7e00, 0x7f00, 0x7f80, 0x7c00, 0x6c00, 0x4600, 0x0600, 0x0300, 0x0300, 0x0000];

export class Bios {
  constructor(m) {
    this.m = m;
    this.mouse = new Mouse(m, this);
    this.next = STUBS;
    this.stubs = {};
    this.e0 = false;
    this.pauseBytes = 0;
  }

  // ---------------------------------------------------------------- memory helpers
  r8(a) { return this.m.mem[a]; }
  r16(a) { return this.m.mem[a] | (this.m.mem[a + 1] << 8); }
  w8(a, v) { this.m.mem[a] = v & 0xff; }
  w16(a, v) { this.m.mem[a] = v & 0xff; this.m.mem[a + 1] = (v >> 8) & 0xff; }
  w32(a, v) { this.w16(a, v & 0xffff); this.w16(a + 2, (v >>> 16) & 0xffff); }
  r32(a) { return (this.r16(a) | (this.r16(a + 2) << 16)) >>> 0; }
  setVector(n, seg, off) { this.w16(n * 4, off); this.w16(n * 4 + 2, seg); }
  vector(n) { return { seg: this.r16(n * 4 + 2), off: this.r16(n * 4) }; }

  setCF(on) { const c = this.m.cpu; c.flags = on ? c.flags | 1 : c.flags & ~1; }
  setZF(on) { const c = this.m.cpu; c.flags = on ? c.flags | 0x40 : c.flags & ~0x40; }

  // ---------------------------------------------------------------- the ROM
  // a stub in the ROM: bytes, with {cb: fn} replaced by FE 38 nn nn; its offset
  stub(parts) {
    const at = this.next, mem = this.m.mem, base = ROM << 4;
    let p = at;
    for (const part of parts) {
      if (typeof part === 'function') {
        const n = this.m.callbacks.length;
        this.m.callbacks.push(part);
        mem[base + p++] = 0xfe; mem[base + p++] = 0x38; mem[base + p++] = n & 0xff; mem[base + p++] = n >> 8;
      } else mem[base + p++] = part;
    }
    this.next = p;
    return at;
  }

  // an interrupt handled in JavaScript: sti, the callback, retf 2 (the flags it set are kept)
  service(n, fn, sti = true) {
    const off = this.stub([...(sti ? [0xfb] : []), fn, 0xca, 0x02, 0x00]);
    this.setVector(n, ROM, off);
    this.stubs[n] = off;
    return off;
  }

  // makes the service run again (the CPU halted until an interrupt): for waiting for a key
  wait(n) {
    const c = this.m.cpu;
    c.setSeg(1, ROM);
    c.ip = this.stubs[n];
    c.halted = true;
  }

  install() {
    const m = this.m, mem = m.mem;
    m.callbacks.length = 0;
    this.next = STUBS;
    this.stubs = {};
    const EOI = [0x50, 0xb0, 0x20, 0xe6, 0x20, 0x58]; // push ax; mov al,20h; out 20h,al; pop ax
    const iret = this.stub([0xcf]);
    const eoiIret = this.stub([...EOI, 0xcf]);
    for (let i = 0; i < 256; i++) this.setVector(i, ROM, iret);
    for (let i = 8; i < 16; i++) this.setVector(i, ROM, eoiIret);
    // the CPU's exceptions
    this.setVector(0, ROM, this.stub([() => this.divideError(), 0xcf]));
    this.setVector(6, ROM, this.stub([() => this.invalidOpcode(), 0xcf]));
    // the timer and the keyboard
    this.setVector(8, ROM, this.stub([() => this.tick(), 0xcd, 0x1c, ...EOI, 0xcf]));
    this.setVector(9, ROM, this.stub([() => this.keyboardIrq(), ...EOI, 0xcf]));
    this.service(0x10, () => this.int10());
    this.service(0x11, () => { m.cpu.ax = this.r16(0x410); });
    this.service(0x12, () => { m.cpu.ax = 640; });
    this.service(0x13, () => { m.cpu.ah = m.cpu.ah === 0 ? 0 : 0x01; this.setCF(m.cpu.ah !== 0); });
    this.service(0x14, () => { m.cpu.ah = 0x80; });
    this.service(0x15, () => this.int15());
    this.service(0x16, () => this.int16());
    this.service(0x17, () => { m.cpu.ah = 0x90; });
    this.service(0x18, () => m.exit(0));
    this.service(0x19, () => m.exit(0));
    this.service(0x1a, () => this.int1a());
    this.service(0x33, () => this.mouse.int33());
    // the mouse driver's call of the program's handler (see Mouse.service)
    this.mouseStub = this.stub([0x60, 0x1e, 0x06, () => this.mouse.prepare(), 0x2e, 0xff, 0x1e, 0, 0, () => this.mouse.done(), 0x07, 0x1f, 0x61, 0xcf]);
    this.mousePtr = this.mouseStub + 10; // where the call's address is (CALL FAR CS:[nnnn])
    this.w16((ROM << 4) + this.mousePtr, this.next);
    this.next += 4; // the far pointer itself
    // the fonts, and their vectors
    mem.set(FONT8, (ROM << 4) + FONTS[8]);
    mem.set(FONT14, (ROM << 4) + FONTS[14]);
    mem.set(FONT16, (ROM << 4) + FONTS[16]);
    this.setVector(0x1f, ROM, FONTS[8] + 1024);
    mem.set(FONT8.subarray(0, 1024), (ROM << 4) + 0xfa6e); // F000:FA6E: characters 0-127, as on every PC
    this.setVector(0x43, ROM, FONTS[8]);
    // the configuration table, the model byte, the date, the reset vector
    mem.set([8, 0, 0xfc, 0x00, 0x01, 0x74, 0x40, 0x00, 0x00, 0x00], (ROM << 4) + CONFIG);
    mem[0xffffe] = 0xfc;
    mem.set(Array.from('11/14/26', (c) => c.charCodeAt(0)), 0xffff5);
    mem.set([0xcd, 0x19], 0xffff0); // INT 19h: back to DOS (the machine stops)
    // the BIOS data area
    this.w16(0x400, 0); this.w16(0x402, 0); this.w16(0x408, 0x378);
    this.w16(0x410, 0x0024 | (m.joystick.sticks ? 0x1000 : 0)); // 80x25 colour, a mouse, a game port
    this.w16(0x413, 640);
    this.w8(0x417, KF.NUM); this.w8(0x418, 0); this.w8(0x496, 0x10); this.w8(0x497, 2);
    this.w16(0x41a, 0x1e); this.w16(0x41c, 0x1e); this.w16(0x480, 0x1e); this.w16(0x482, 0x3e);
    const t = m.startTime;
    const secs = t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds() + t.getMilliseconds() / 1000;
    this.w32(0x46c, Math.floor(secs * 1193182 / 65536));
    this.w8(0x470, 0);
    this.w8(0x489, 0x11); // VGA: default palette loading on, 400 lines
    this.mouse.reset(false);
    this.setMode(m.card === 'cga' ? 0x03 : 0x03);
  }

  // ---------------------------------------------------------------- the CPU's exceptions
  divideError() {
    this.m.print('Divide overflow\r\n');
    this.m.exit(0);
  }

  invalidOpcode() {
    const c = this.m.cpu, sp = c.sp;
    const ip = this.m.peekWord(c.ss, sp), cs = this.m.peekWord(c.ss, (sp + 2) & 0xffff);
    const bytes = [0, 1, 2, 3].map((i) => this.m.peek(cs, (ip + i) & 0xffff).toString(16).padStart(2, '0')).join(' ');
    this.m.fail(`invalid instruction ${bytes} at ${cs.toString(16).padStart(4, '0')}:${ip.toString(16).padStart(4, '0')}`);
  }

  // ---------------------------------------------------------------- INT 08h
  tick() {
    let t = this.r32(0x46c) + 1;
    if (t >= 0x1800b0) { t = 0; this.w8(0x470, 1); }
    this.w32(0x46c, t);
  }

  // ---------------------------------------------------------------- INT 09h
  keyboardIrq() {
    const scan = this.m.portIn(0x60);
    if (this.pauseBytes) { this.pauseBytes--; return; }
    if (scan === 0xe0) { this.e0 = true; return; }
    if (scan === 0xe1) { this.pauseBytes = 5; return; }
    const ext = this.e0;
    this.e0 = false;
    const code = scan & 0x7f, up = (scan & 0x80) !== 0;
    let f = this.r8(0x417), f2 = this.r8(0x418), f3 = this.r8(0x496);
    const bit = (v, b, on) => (on ? v | b : v & ~b);
    switch (code) {
      case 0x2a: if (!ext) f = bit(f, KF.LSHIFT, !up); break;
      case 0x36: if (!ext) f = bit(f, KF.RSHIFT, !up); break;
      case 0x1d:
        if (ext) f3 = bit(f3, 4, !up); else f2 = bit(f2, 1, !up);
        f = bit(f, KF.CTRL, (f2 & 1) || (f3 & 4));
        break;
      case 0x38:
        if (ext) f3 = bit(f3, 8, !up); else f2 = bit(f2, 2, !up);
        f = bit(f, KF.ALT, (f2 & 2) || (f3 & 8));
        break;
      case 0x3a: if (!up && !(f2 & 0x40)) f ^= KF.CAPS; f2 = bit(f2, 0x40, !up); break;
      case 0x45: if (!ext) { if (!up && !(f2 & 0x20)) f ^= KF.NUM; f2 = bit(f2, 0x20, !up); } break;
      case 0x46: if (!ext) { if (!up && !(f2 & 0x10)) f ^= KF.SCROLL; f2 = bit(f2, 0x10, !up); } break;
      case 0x52: if (!up && !(f2 & 0x80) && !(f & (KF.CTRL | KF.ALT))) f ^= KF.INSERT; f2 = bit(f2, 0x80, !up); break;
    }
    this.w8(0x417, f); this.w8(0x418, f2); this.w8(0x496, (f3 & ~2) | (ext ? 2 : 0));
    if (up || code === 0x2a || code === 0x36 || code === 0x1d || code === 0x38 || code === 0x3a || code === 0x45 || code === 0x46) return;
    const k = biosKey(code, ext, f);
    if (k >= 0) this.pushKey(k);
  }

  pushKey(k) {
    const head = this.r16(0x41a), tail = this.r16(0x41c);
    const start = this.r16(0x480), end = this.r16(0x482);
    let next = tail + 2;
    if (next >= end) next = start;
    if (next === head) return false; // full
    this.w16(0x400 + tail, k);
    this.w16(0x41c, next);
    return true;
  }

  peekKey() {
    const head = this.r16(0x41a), tail = this.r16(0x41c);
    return head === tail ? -1 : this.r16(0x400 + head);
  }

  popKey() {
    const head = this.r16(0x41a), tail = this.r16(0x41c);
    if (head === tail) return -1;
    const k = this.r16(0x400 + head);
    let next = head + 2;
    if (next >= this.r16(0x482)) next = this.r16(0x480);
    this.w16(0x41a, next);
    return k;
  }

  // ---------------------------------------------------------------- INT 16h
  int16() {
    const c = this.m.cpu, fn = c.ah;
    const plain = (k) => ((k & 0xff) === 0xe0 && k >> 8 ? k & 0xff00 : k);
    switch (fn) {
      case 0x00: case 0x10: {
        const k = this.popKey();
        if (k < 0) { this.wait(0x16); return; }
        c.ax = fn === 0 ? plain(k) : k;
        return;
      }
      case 0x01: case 0x11: {
        const k = this.peekKey();
        this.setZF(k < 0);
        if (k >= 0) c.ax = fn === 1 ? plain(k) : k;
        return;
      }
      case 0x02: c.al = this.r8(0x417); return;
      case 0x12: c.al = this.r8(0x417); c.ah = (this.r8(0x418) & 0x73) | (this.r8(0x496) & 0x0c ? 0 : 0) | ((this.r8(0x418) & 3) ? 0 : 0); return;
      case 0x05: c.al = this.pushKey(c.cx) ? 0 : 1; this.setCF(c.al !== 0); return;
      case 0x09: c.al = 0x20; return;
    }
  }

  // ---------------------------------------------------------------- INT 1Ah
  int1a() {
    const c = this.m.cpu, m = this.m;
    const bcd = (v) => ((Math.floor(v / 10) << 4) | (v % 10)) & 0xff;
    const now = new Date(m.startTime.getTime() + m.time * 1000);
    switch (c.ah) {
      case 0x00: { const t = this.r32(0x46c); c.cx = t >>> 16; c.dx = t & 0xffff; c.al = this.r8(0x470); this.w8(0x470, 0); return; }
      case 0x01: this.w32(0x46c, (c.cx << 16) | c.dx); this.w8(0x470, 0); return;
      case 0x02: c.ch = bcd(now.getHours()); c.cl = bcd(now.getMinutes()); c.dh = bcd(now.getSeconds()); c.dl = 0; this.setCF(false); return;
      case 0x04: c.ch = bcd(Math.floor(now.getFullYear() / 100)); c.cl = bcd(now.getFullYear() % 100); c.dh = bcd(now.getMonth() + 1); c.dl = bcd(now.getDate()); this.setCF(false); return;
      case 0x03: case 0x05: this.setCF(false); return;
    }
    this.setCF(true);
  }

  // ---------------------------------------------------------------- INT 15h
  int15() {
    const c = this.m.cpu, m = this.m;
    switch (c.ah) {
      case 0x4f: this.setCF(true); return;
      case 0x86: { // wait CX:DX microseconds
        if (this.waitUntil === undefined) this.waitUntil = m.time + ((c.cx << 16) | c.dx) / 1e6;
        if (m.time < this.waitUntil) { m.wakeAt = this.waitUntil; this.wait(0x15); return; }
        this.waitUntil = undefined;
        this.setCF(false);
        c.ah = 0;
        return;
      }
      case 0x88: c.ax = 0; this.setCF(false); return;
      case 0xc0: c.es = ROM; c.bx = CONFIG; c.ah = 0; this.setCF(false); return;
      case 0x90: case 0x91: c.ah = 0; this.setCF(false); return;
      case 0x24: // the A20 gate
        if (c.al === 0 || c.al === 1) { m.kbd.a20 = c.al === 1; m.setA20(); c.ah = 0; }
        else if (c.al === 2) { c.al = m.cpu.a20 ? 1 : 0; c.ah = 0; }
        else if (c.al === 3) { c.bx = 3; c.ah = 0; }
        this.setCF(false);
        return;
    }
    c.ah = 0x86;
    this.setCF(true);
  }

  // ---------------------------------------------------------------- INT 10h
  get mode() { return this.r8(0x449) & 0x7f; }
  get info() { return MODES[this.mode] || MODES[3]; }
  get cols() { return this.r16(0x44a); }
  get rows() { return this.r8(0x484) + 1; }
  get charH() { return this.r16(0x485) || 8; }
  get page() { return this.r8(0x462); }

  int10() {
    const c = this.m.cpu;
    switch (c.ah) {
      case 0x00: this.setMode(c.al); return;
      case 0x01: this.setCursorShape(c.ch, c.cl); return;
      case 0x02: this.setCursor(c.bh & 7, c.dh, c.dl); return;
      case 0x03: { const p = c.bh & 7; c.dl = this.r8(0x450 + p * 2); c.dh = this.r8(0x451 + p * 2); c.cx = this.r16(0x460); return; }
      case 0x04: c.ah = 0; return; // light pen
      case 0x05: this.setPage(c.al & 7); return;
      case 0x06: case 0x07: this.scroll(c.ah === 0x06, c.al, c.bh, c.ch, c.cl, c.dh, c.dl); return;
      case 0x08: { const [ch, at] = this.readCell(c.bh & 7); c.al = ch; c.ah = at; return; }
      case 0x09: case 0x0a: this.writeChars(c.al, c.bl, c.bh & 7, c.cx, c.ah === 0x09); return;
      case 0x0b: this.setCgaPalette(c.bh, c.bl); return;
      case 0x0c: this.putPixel(c.cx, c.dx, c.al, true); return;
      case 0x0d: c.al = this.getPixel(c.cx, c.dx); return;
      case 0x0e: this.tty(c.al, c.bl); return;
      case 0x0f: c.al = this.r8(0x449); c.ah = this.cols; c.bh = this.page; return;
      case 0x10: this.paletteFn(); return;
      case 0x11: this.fontFn(); return;
      case 0x12:
        if (c.bl === 0x10 && this.m.card !== 'cga') { c.bh = 0; c.bl = 3; c.ch = 0; c.cl = 9; }
        else if (c.bl === 0x30 && this.m.card === 'vga') c.al = 0x12;
        return;
      case 0x13: this.writeString(); return;
      case 0x1a:
        if (this.m.card === 'vga' && c.al === 0) { c.al = 0x1a; c.bx = 0x0008; }
        return;
      case 0x1b: if (this.m.card === 'vga') this.stateInfo(); return;
    }
  }

  // ---------------------------------------------------------------- modes
  setMode(mode) {
    const m = this.m, v = m.video, card = m.card;
    const noClear = (mode & 0x80) !== 0;
    mode &= 0x7f;
    const info = MODES[mode];
    if (!info || !info.cards.includes(card)) return false;
    const ega = card === 'ega';
    let charH = info.kind === 'text' ? (card === 'vga' ? 16 : ega ? 14 : 8) : info.charH;
    if (card === 'cga') {
      v.cgaMode = info.cga;
      v.cgaColour = mode === 6 ? 0x3f : 0x30;
      const text = info.kind === 'text';
      v.crtc.fill(0);
      v.crtc[1] = text ? info.cols : 40;
      v.crtc[6] = text ? 25 : 100;
      v.crtc[9] = text ? 7 : 1;
      v.crtc[10] = 6; v.crtc[11] = 7;
      if (!noClear) v.cgaMem.fill(0);
      if (!noClear && text) for (let i = 0; i < 0x4000; i += 2) { v.cgaMem[i] = 0x20; v.cgaMem[i + 1] = 0x07; }
      if (mode === 6 || info.kind === 'text') { /* nothing more */ }
    } else {
      let regs = REGS[info.regs];
      if (ega && info.kind === 'text') regs = REGS[info.cols === 40 ? 'text40e' : 'text80e'];
      v.misc = regs.misc;
      v.seq[0] = 3;
      for (let i = 0; i < 4; i++) v.seq[i + 1] = regs.seq[i];
      v.crtc.fill(0);
      for (let i = 0; i < 25; i++) v.crtc[i] = regs.crtc[i];
      for (let i = 0; i < 9; i++) v.gc[i] = regs.gc[i];
      for (let i = 0; i < 21; i++) v.ac[i] = regs.ac[i];
      v.acIndex = 0x20;
      v.acFlip = false;
      v.rgbi = RGBI_MODES.includes(mode);
      v.pelMask = 0xff;
      // the DAC: the EGA's 64 colours, or the 256 of mode 13h
      if (!ega && !(this.r8(0x489) & 8)) {
        if (info.kind === 'vga256') {
          defaultPalette256().forEach(([r, g, b], i) => v.setDac(i, r, g, b));
        } else if (info.mono) {
          for (let i = 0; i < 64; i++) { const g = [0, 0x2a, 0x2a, 0x3f][((i >> 3) & 1) | ((i >> 3) & 2) | ((i & 0x10) ? 2 : 0) & 3]; v.setDac(i, g, g, g); }
        } else {
          const colour = RGBI_MODES.includes(mode) ? rgbiColour : egaColour;
          for (let i = 0; i < 64; i++) { const c = colour(i); v.setDac(i, (c >> 18) & 0x3f, (c >> 10) & 0x3f, (c >> 2) & 0x3f); }
        }
      }
      if (!noClear) {
        if (info.kind === 'text') {
          v.planes.fill(0, 0, 0x8000);
          v.planes.fill(0, 0x10000, 0x18000);
          for (let i = 0; i < 0x8000; i += 2) { v.planes[i] = 0x20; v.planes[0x10000 | i] = 0x07; }
        } else {
          v.planes.fill(0);
        }
      }
      if (info.kind === 'text') this.loadFont(charH === 16 ? FONT16 : charH === 14 ? FONT14 : FONT8, charH, 0, 0, 256);
    }
    // the BIOS data area
    const cols = info.kind === 'text' ? info.cols : info.w / 8;
    const rows = info.kind === 'text' ? info.rows : Math.floor(info.h / charH);
    this.w8(0x449, mode | (noClear ? 0x80 : 0));
    this.w16(0x44a, cols);
    this.w16(0x44c, info.page);
    this.w16(0x44e, 0);
    for (let i = 0; i < 16; i++) this.w8(0x450 + i, 0);
    this.w8(0x462, 0);
    this.w16(0x463, info.mono ? 0x3b4 : 0x3d4);
    this.w8(0x465, info.cga || 0x29);
    this.w8(0x466, mode === 6 ? 0x3f : 0x30);
    this.w8(0x484, rows - 1);
    this.w16(0x485, charH);
    this.w8(0x487, 0x60);
    this.w8(0x488, 0xf9);
    const eq = this.r16(0x410) & ~0x30;
    this.w16(0x410, eq | (info.mono ? 0x30 : 0x20));
    // the graphics font for INT 43h
    this.setVector(0x43, ROM, FONTS[charH === 14 ? 14 : charH === 16 ? 16 : 8]);
    this.setCursorShape(6, 7);
    this.setCursor(0, 0, 0);
    if (card !== 'cga') { v.crtc[0x0c] = 0; v.crtc[0x0d] = 0; }
    this.mouse.modeChanged();
    return true;
  }

  // a font into plane 2 (block, first character, count), with bytes per character h
  loadFont(font, h, block, first, count, src = null) {
    const v = this.m.video;
    const base = 0x20000 + (block < 4 ? block * 0x4000 : (block - 4) * 0x4000 + 0x2000);
    for (let ch = 0; ch < count; ch++) {
      const at = base + (first + ch) * 32;
      for (let r = 0; r < 32; r++) v.planes[at + r] = r < h ? (src ? src(ch * h + r) : font[(first + ch) * h + r]) : 0;
    }
  }

  setCursorShape(start, end) {
    const m = this.m, v = m.video;
    this.w8(0x460, end); this.w8(0x461, start);
    if (m.card === 'cga') { v.crtc[10] = start; v.crtc[11] = end; return; }
    const h = this.charH;
    let s = start & 0x1f, e = end & 0x1f;
    if (h > 8 && s < 8 && e < 8) {
      // the VGA BIOS's cursor emulation: 6-7 becomes the bottom two lines of the cell
      s = s === 6 ? h - 3 : Math.floor(s * h / 8);
      e = e === 7 ? h - 2 : Math.floor(e * h / 8);
    }
    v.crtc[0x0a] = s | (start & 0x20);
    v.crtc[0x0b] = e;
  }

  setCursor(page, row, col) {
    this.w8(0x450 + page * 2, col);
    this.w8(0x451 + page * 2, row);
    if (page === this.page) {
      const v = this.m.video;
      const at = ((this.r16(0x44e) >> 1) + row * this.cols + col) & 0xffff;
      v.crtc[0x0e] = (at >> 8) & 0xff;
      v.crtc[0x0f] = at & 0xff;
      if (this.m.card === 'cga') { v.crtc[14] = (at >> 8) & 0x3f; v.crtc[15] = at & 0xff; }
    }
  }

  setPage(p) {
    const info = this.info, v = this.m.video;
    this.w8(0x462, p);
    const off = p * info.page;
    this.w16(0x44e, off);
    const start = info.kind === 'text' || info.kind === 'cga4' || info.kind === 'cga2' ? off >> 1 : off;
    v.crtc[0x0c] = (start >> 8) & 0xff;
    v.crtc[0x0d] = start & 0xff;
    this.setCursor(p, this.r8(0x451 + p * 2), this.r8(0x450 + p * 2));
  }

  // ---------------------------------------------------------------- text and pixels
  cellAddr(page, row, col) {
    const info = this.info;
    return (info.seg << 4) + page * info.page + (row * this.cols + col) * 2;
  }

  readCell(page) {
    const info = this.info;
    const col = this.r8(0x450 + page * 2), row = this.r8(0x451 + page * 2);
    if (info.kind !== 'text') return [0, 0];
    const a = this.cellAddr(page, row, col);
    return [this.m.peekLinear(a), this.m.peekLinear(a + 1)];
  }

  // characters at the cursor (with their attribute, or keeping it), the cursor stays
  writeChars(ch, attr, page, count, withAttr) {
    const info = this.info, cols = this.cols;
    let col = this.r8(0x450 + page * 2), row = this.r8(0x451 + page * 2);
    for (let i = 0; i < count && row < this.rows; i++) {
      this.putChar(page, row, col, ch, attr, withAttr);
      if (++col >= cols) { col = 0; row++; }
    }
    void info;
  }

  putChar(page, row, col, ch, attr, withAttr = true) {
    const info = this.info, m = this.m;
    if (info.kind === 'text') {
      const a = this.cellAddr(page, row, col);
      m.pokeLinear(a, ch);
      if (withAttr) m.pokeLinear(a + 1, attr);
      return;
    }
    // graphics: the character from the INT 43h font, in colour attr (bit 7: XOR)
    const h = this.charH, font = this.vector(0x43);
    const x0 = col * 8, y0 = row * h;
    const xor = (attr & 0x80) !== 0 && info.kind !== 'vga256';
    for (let r = 0; r < h; r++) {
      const bits = m.peek(font.seg, (font.off + ch * h + r) & 0xffff);
      for (let k = 0; k < 8; k++) {
        const on = (bits & (0x80 >> k)) !== 0;
        if (xor) { if (on) this.putPixel(x0 + k, y0 + r, attr, true); } else this.putPixel(x0 + k, y0 + r, on ? attr : 0, false);
      }
    }
  }

  // a pixel in a graphics mode (xor: bit 7 of the colour XORs, as INT 10h AH=0Ch does)
  putPixel(x, y, colour, xor) {
    const info = this.info, m = this.m, v = m.video;
    if (info.kind === 'text' || x < 0 || y < 0 || x >= info.w || y >= info.h) return;
    const doXor = xor && (colour & 0x80) && info.kind !== 'vga256';
    if (info.kind === 'vga256') { m.pokeLinear(0xa0000 + y * 320 + x, colour); return; }
    if (info.kind === 'cga4' || info.kind === 'cga2') {
      const bpp = info.kind === 'cga4' ? 2 : 1;
      const a = 0xb8000 + ((y & 1) << 13) + (y >> 1) * 80 + ((x * bpp) >> 3);
      const shift = 8 - bpp - ((x * bpp) & 7);
      const mask = ((1 << bpp) - 1) << shift;
      const old = m.peekLinear(a);
      const c = ((colour & ((1 << bpp) - 1)) << shift) & mask;
      m.pokeLinear(a, doXor ? old ^ c : (old & ~mask) | c);
      return;
    }
    // planar: straight into the planes
    const off = (this.r16(0x44e) + y * (info.w >> 3) + (x >> 3)) & 0xffff;
    const bit = 0x80 >> (x & 7);
    for (let p = 0; p < 4; p++) {
      const i = (p << 16) | off;
      const on = (colour >> p) & 1;
      if (doXor) { if (on) v.planes[i] ^= bit; } else v.planes[i] = on ? v.planes[i] | bit : v.planes[i] & ~bit;
    }
  }

  getPixel(x, y) {
    const info = this.info, m = this.m, v = m.video;
    if (info.kind === 'text' || x < 0 || y < 0 || x >= info.w || y >= info.h) return 0;
    if (info.kind === 'vga256') return m.peekLinear(0xa0000 + y * 320 + x);
    if (info.kind === 'cga4' || info.kind === 'cga2') {
      const bpp = info.kind === 'cga4' ? 2 : 1;
      const a = 0xb8000 + ((y & 1) << 13) + (y >> 1) * 80 + ((x * bpp) >> 3);
      return (m.peekLinear(a) >> (8 - bpp - ((x * bpp) & 7))) & ((1 << bpp) - 1);
    }
    const off = (this.r16(0x44e) + y * (info.w >> 3) + (x >> 3)) & 0xffff;
    let c = 0;
    for (let p = 0; p < 4; p++) if (v.planes[(p << 16) | off] & (0x80 >> (x & 7))) c |= 1 << p;
    return c;
  }

  // INT 10h AH=06h/07h: a window scrolled up or down by n lines (0: cleared)
  scroll(up, n, attr, top, left, bottom, right, page = this.page) {
    const info = this.info, m = this.m;
    const cols = this.cols, rows = this.rows;
    bottom = Math.min(bottom, rows - 1);
    right = Math.min(right, cols - 1);
    if (top > bottom || left > right) return;
    const height = bottom - top + 1;
    if (n === 0 || n > height) n = height;
    if (info.kind === 'text') {
      const move = (fromRow, toRow) => {
        for (let x = left; x <= right; x++) {
          const a = this.cellAddr(page, fromRow, x), b = this.cellAddr(page, toRow, x);
          m.pokeLinear(b, m.peekLinear(a));
          m.pokeLinear(b + 1, m.peekLinear(a + 1));
        }
      };
      const blank = (row) => { for (let x = left; x <= right; x++) { const a = this.cellAddr(page, row, x); m.pokeLinear(a, 0x20); m.pokeLinear(a + 1, attr); } };
      if (up) { for (let r = top; r + n <= bottom; r++) move(r + n, r); for (let r = bottom - n + 1; r <= bottom; r++) blank(r); }
      else { for (let r = bottom; r - n >= top; r--) move(r - n, r); for (let r = top; r < top + n; r++) blank(r); }
      return;
    }
    const h = this.charH, x0 = left * 8, x1 = (right + 1) * 8;
    const y0 = top * h, y1 = (bottom + 1) * h, d = n * h;
    const copy = (from, to) => { for (let x = x0; x < x1; x++) this.putPixel(x, to, this.getPixel(x, from), false); };
    const fill = (y) => { for (let x = x0; x < x1; x++) this.putPixel(x, y, attr, false); };
    if (up) { for (let y = y0; y + d < y1; y++) copy(y + d, y); for (let y = y1 - d; y < y1; y++) fill(y); }
    else { for (let y = y1 - 1; y - d >= y0; y--) copy(y - d, y); for (let y = y0; y < y0 + d; y++) fill(y); }
  }

  // INT 10h AH=0Eh: the teletype (colour: for graphics modes)
  tty(ch, colour, page = this.page) {
    const cols = this.cols, rows = this.rows;
    let col = this.r8(0x450 + page * 2), row = this.r8(0x451 + page * 2);
    switch (ch) {
      case 7: return;
      case 8: if (col > 0) col--; break;
      case 10: row++; break;
      case 13: col = 0; break;
      default: {
        const info = this.info;
        if (info.kind === 'text') this.putChar(page, row, col, ch, 0, false);
        else this.putChar(page, row, col, ch, colour & (info.kind === 'vga256' ? 0xff : 0x7f));
        col++;
        if (col >= cols) { col = 0; row++; }
      }
    }
    if (row >= rows) {
      const info = this.info;
      const attr = info.kind === 'text' ? this.m.peekLinear(this.cellAddr(page, rows - 1, cols - 1) + 1) : 0;
      this.scroll(true, 1, attr, 0, 0, rows - 1, cols - 1, page);
      row = rows - 1;
    }
    this.setCursor(page, row, col);
  }

  // text on the screen as DOS's console writes it
  write(text) {
    for (const ch of text) this.tty(ch.charCodeAt(0) & 0xff, 7);
  }

  writeString() {
    const c = this.m.cpu, page = c.bh & 7;
    const oldCol = this.r8(0x450 + page * 2), oldRow = this.r8(0x451 + page * 2);
    this.setCursor(page, c.dh, c.dl);
    let attr = c.bl, p = c.bp;
    for (let i = 0; i < c.cx; i++) {
      const ch = this.m.peek(c.es, p); p = (p + 1) & 0xffff;
      if (c.al & 2) { attr = this.m.peek(c.es, p); p = (p + 1) & 0xffff; }
      if (ch === 7 || ch === 8 || ch === 10 || ch === 13) { this.tty(ch, attr, page); continue; }
      const col = this.r8(0x450 + page * 2), row = this.r8(0x451 + page * 2);
      this.putChar(page, row, col, ch, attr, true);
      if (col + 1 >= this.cols) { this.setCursor(page, row, this.cols - 1); this.tty(13, attr, page); this.tty(10, attr, page); } else this.setCursor(page, row, col + 1);
    }
    if (!(c.al & 1)) this.setCursor(page, oldRow, oldCol);
  }

  // INT 10h AH=0Bh: the CGA's background / border colour and palette
  setCgaPalette(bh, bl) {
    const m = this.m, v = m.video;
    let sel = this.r8(0x466);
    if (bh === 0) sel = (sel & 0xe0) | (bl & 0x1f);
    else sel = (sel & ~0x20) | (bl & 1 ? 0x20 : 0);
    this.w8(0x466, sel);
    if (m.card === 'cga') { v.cgaColour = sel; return; }
    const info = this.info;
    const code = v.rgbi ? cgaToRgbi : cgaToEga;
    const bg = code(sel & 15);
    if (info.kind === 'cga4') {
      const hi = sel & 0x10 ? 8 : 0;
      const set = sel & 0x20 ? [3, 5, 7] : [2, 4, 6];
      v.ac[0] = bg;
      for (let i = 0; i < 3; i++) v.ac[i + 1] = code(set[i] | hi);
      v.ac[0x11] = bg;
    } else if (info.kind === 'text' || bh === 0) {
      v.ac[0x11] = bg;
      if (info.kind === 'planar' || info.kind === 'cga2') v.ac[0] = bg;
    }
  }

  // ---------------------------------------------------------------- INT 10h AH=10h
  paletteFn() {
    const c = this.m.cpu, m = this.m, v = m.video;
    if (m.card === 'cga') return;
    switch (c.al) {
      case 0x00: if (c.bl < 16) v.ac[c.bl] = c.bh; return;
      case 0x01: v.ac[0x11] = c.bh; return;
      case 0x02: for (let i = 0; i < 17; i++) v.ac[i < 16 ? i : 0x11] = m.peek(c.es, (c.dx + i) & 0xffff); return;
      case 0x03: v.ac[0x10] = c.bl ? v.ac[0x10] | 8 : v.ac[0x10] & ~8; return;
      case 0x07: c.bh = v.ac[c.bl & 0x1f]; return;
      case 0x08: c.bh = v.ac[0x11]; return;
      case 0x09: for (let i = 0; i < 17; i++) m.poke(c.es, (c.dx + i) & 0xffff, v.ac[i < 16 ? i : 0x11]); return;
      case 0x10: v.setDac(c.bx & 0xff, c.dh, c.ch, c.cl); return;
      case 0x12: for (let i = 0; i < c.cx; i++) { const a = (c.dx + i * 3) & 0xffff; v.setDac((c.bx + i) & 0xff, m.peek(c.es, a), m.peek(c.es, (a + 1) & 0xffff), m.peek(c.es, (a + 2) & 0xffff)); } return;
      case 0x13:
        if (c.bl === 0) v.ac[0x10] = c.bh & 1 ? v.ac[0x10] | 0x80 : v.ac[0x10] & ~0x80;
        else v.ac[0x14] = v.ac[0x10] & 0x80 ? c.bh & 0x0f : (c.bh & 3) << 2;
        return;
      case 0x15: { const i = c.bx & 0xff; c.dh = v.dac[i * 3]; c.ch = v.dac[i * 3 + 1]; c.cl = v.dac[i * 3 + 2]; return; }
      case 0x17: for (let i = 0; i < c.cx; i++) { const d = ((c.bx + i) & 0xff) * 3, a = (c.dx + i * 3) & 0xffff; for (let k = 0; k < 3; k++) m.poke(c.es, (a + k) & 0xffff, v.dac[d + k]); } return;
      case 0x18: v.pelMask = c.bl; return;
      case 0x19: c.bl = v.pelMask; return;
      case 0x1a: c.bl = v.ac[0x10] >> 7; c.bh = v.ac[0x14] & 0x0f; return;
      case 0x1b: for (let i = 0; i < c.cx; i++) { const d = ((c.bx + i) & 0xff); const r = v.dac[d * 3], g = v.dac[d * 3 + 1], b = v.dac[d * 3 + 2]; const y = Math.round(0.3 * r + 0.59 * g + 0.11 * b); v.setDac(d, y, y, y); } return;
    }
  }

  // ---------------------------------------------------------------- INT 10h AH=11h
  fontFn() {
    const c = this.m.cpu, m = this.m, v = m.video;
    if (m.card === 'cga') return;
    const al = c.al;
    const textFont = (font, h) => {
      this.loadFont(font, h, c.bl & 7, 0, 256);
      if (al & 0x10) this.setCharHeight(h);
    };
    switch (al) {
      case 0x00: case 0x10: {
        const h = c.bh || 16, es = c.es, bp = c.bp;
        this.loadFont(null, h, c.bl & 7, c.dx & 0xff, c.cx, (i) => m.peek(es, (bp + i) & 0xffff));
        if (al === 0x10) this.setCharHeight(h);
        return;
      }
      case 0x01: case 0x11: textFont(FONT14, 14); return;
      case 0x02: case 0x12: textFont(FONT8, 8); return;
      case 0x04: case 0x14: textFont(FONT16, 16); return;
      case 0x03: v.seq[3] = c.bl; return;
      case 0x20: this.setVector(0x1f, c.es, c.bp); return;
      case 0x21: case 0x22: case 0x23: case 0x24: {
        const h = al === 0x21 ? c.cx : al === 0x22 ? 14 : al === 0x23 ? 8 : 16;
        if (al === 0x21) this.setVector(0x43, c.es, c.bp); else this.setVector(0x43, ROM, FONTS[h]);
        this.w16(0x485, h);
        const info = this.info;
        const rows = c.bl === 0 ? c.dl : c.bl === 1 ? 14 : c.bl === 2 ? 25 : 43;
        if (info.kind !== 'text') this.w8(0x484, (rows || Math.floor(info.h / h)) - 1);
        return;
      }
      case 0x30: {
        const ptr = { 0: this.vector(0x1f), 1: this.vector(0x43) }[c.bh];
        const fonts = { 2: 14, 3: 8, 4: 8, 5: 14, 6: 16, 7: 16 };
        if (ptr) { c.es = ptr.seg; c.bp = ptr.off; } else { const h = fonts[c.bh] || 8; c.es = ROM; c.bp = FONTS[h] + (c.bh === 4 ? 1024 : 0); }
        c.cx = this.charH;
        c.dl = this.rows - 1;
        return;
      }
    }
  }

  // text rows from a new character height (as INT 10h AX=1111h, 1112h, 1114h do)
  setCharHeight(h) {
    const v = this.m.video;
    v.crtc[9] = (v.crtc[9] & 0xe0) | (h - 1);
    const lines = (v.crtc[0x12] | ((v.crtc[7] & 2) << 7) | ((v.crtc[7] & 0x40) << 3)) + 1;
    const rows = Math.floor(lines / h);
    this.w8(0x484, rows - 1);
    this.w16(0x485, h);
    this.w16(0x44c, rows * this.cols * 2);
    v.crtc[0x0a] = h - 3; v.crtc[0x0b] = h - 2;
  }

  // INT 10h AH=1Bh: the state information (the useful part)
  stateInfo() {
    const c = this.m.cpu, m = this.m;
    const es = c.es, di = c.di;
    for (let i = 0; i < 64; i++) m.poke(es, (di + i) & 0xffff, 0);
    m.pokeWord(es, di, 0); m.pokeWord(es, di + 2, ROM);
    m.poke(es, di + 4, this.r8(0x449));
    m.pokeWord(es, di + 5, this.cols);
    m.pokeWord(es, di + 7, this.r16(0x44c));
    m.pokeWord(es, di + 9, this.r16(0x44e));
    for (let i = 0; i < 16; i++) m.poke(es, di + 11 + i, this.r8(0x450 + i));
    m.poke(es, di + 0x22, this.rows);
    m.pokeWord(es, di + 0x23, this.charH);
    m.poke(es, di + 0x25, 8);
    m.pokeWord(es, di + 0x27, this.info.kind === 'vga256' ? 256 : this.info.kind === 'cga4' ? 4 : this.info.kind === 'cga2' ? 2 : 16);
    m.poke(es, di + 0x29, 8);
    c.al = 0x1b;
  }

  // the text screen as lines of characters (for tests)
  screenText() {
    const info = this.info;
    if (info.kind !== 'text') return '';
    const lines = [];
    for (let r = 0; r < this.rows; r++) {
      let s = '';
      for (let col = 0; col < this.cols; col++) {
        const ch = this.m.peekLinear(this.cellAddr(this.page, r, col));
        s += ch >= 32 && ch < 127 ? String.fromCharCode(ch) : ch === 0 ? ' ' : '.';
      }
      lines.push(s.replace(/\s+$/, ''));
    }
    return lines.join('\n').replace(/\n+$/, '');
  }

  saveState() { return { e0: this.e0, pauseBytes: this.pauseBytes, waitUntil: this.waitUntil, mouse: this.mouse.saveState() }; }
  loadState(s) { this.e0 = s.e0; this.pauseBytes = s.pauseBytes; this.waitUntil = s.waitUntil; this.mouse.loadState(s.mouse); }
}

// ---------------------------------------------------------------- INT 33h
// A Microsoft-compatible mouse driver with two buttons (a third, the middle, also counts).
// Positions are in the driver's virtual screen: 640 x 200 in the CGA modes, 13h and 80- or
// 40-column text (8 or 16 to a character), 640 x 350 in mode 10h, 640 x 480 in 11h and 12h.
// The cursor is drawn over the finished picture (not into video memory, so programs that read
// the screen back don't see it), as an arrow in graphics modes and as an inverted cell in text.
export class Mouse {
  constructor(m, bios) {
    this.m = m;
    this.bios = bios;
    this.buttons = 0;
    this.reset(false);
  }

  // the virtual screen for the mode now: [width, height]
  virtual() {
    const info = this.bios.info;
    if (info.kind === 'text') return [640, this.bios.rows * 8];
    if (info.kind === 'planar' && info.h > 200) return [640, info.h];
    return [640, 200];
  }

  reset(hardware = true) {
    const [w, h] = this.m.bios ? this.virtual() : [640, 200];
    this.x = w >> 1; this.y = h >> 1;
    this.minX = 0; this.maxX = w - 1; this.minY = 0; this.maxY = h - 1;
    this.hidden = -1; // shown when 0
    this.fracX = 0; this.fracY = 0;
    this.mickX = 0; this.mickY = 0; // for function 0Bh
    this.rawX = 0; this.rawY = 0; // for the handler's SI and DI
    this.ratioX = 8; this.ratioY = 16;
    this.presses = [0, 0, 0]; this.releases = [0, 0, 0];
    this.pressAt = [[0, 0], [0, 0], [0, 0]]; this.releaseAt = [[0, 0], [0, 0], [0, 0]];
    this.mask = 0; this.handlerSeg = 0; this.handlerOff = 0;
    this.events = 0;
    this.inHandler = false;
    this.screenMask = 0x77ff; this.cursorMask = 0x7700; this.textHardware = false;
    this.gScreen = ARROW_SCREEN.slice(); this.gCursor = ARROW_CURSOR.slice(); this.hotX = 0; this.hotY = 0;
    this.enabled = true;
    if (hardware) this.buttons = this.buttons & 7;
  }

  modeChanged() {
    const [w, h] = this.virtual();
    this.minX = 0; this.maxX = w - 1; this.minY = 0; this.maxY = h - 1;
    this.x = Math.min(this.x, this.maxX); this.y = Math.min(this.y, this.maxY);
  }

  clamp() {
    this.x = Math.max(this.minX, Math.min(this.maxX, this.x));
    this.y = Math.max(this.minY, Math.min(this.maxY, this.y));
  }

  move(dx, dy, buttons) {
    if (dx || dy) {
      this.mickX += dx; this.mickY += dy;
      this.rawX = (this.rawX + dx) & 0xffff; this.rawY = (this.rawY + dy) & 0xffff;
      this.fracX += dx * 8 / this.ratioX;
      this.fracY += dy * 8 / this.ratioY;
      const ix = Math.trunc(this.fracX), iy = Math.trunc(this.fracY);
      this.fracX -= ix; this.fracY -= iy;
      const ox = this.x, oy = this.y;
      this.x += ix; this.y += iy;
      this.clamp();
      if (this.x !== ox || this.y !== oy || dx || dy) this.events |= 1;
    }
    this.setButtons(buttons);
  }

  setPosition(x, y, buttons) {
    const ox = this.x, oy = this.y;
    this.x = Math.round(x); this.y = Math.round(y);
    this.clamp();
    if (this.x !== ox || this.y !== oy) {
      const dx = Math.round((this.x - ox) * this.ratioX / 8), dy = Math.round((this.y - oy) * this.ratioY / 8);
      this.mickX += dx; this.mickY += dy;
      this.rawX = (this.rawX + dx) & 0xffff; this.rawY = (this.rawY + dy) & 0xffff;
      this.events |= 1;
    }
    this.setButtons(buttons);
  }

  setButtons(b) {
    b &= 7;
    const changed = b ^ this.buttons;
    for (let i = 0; i < 3; i++) {
      if (!(changed & (1 << i))) continue;
      const bitIdx = [0, 2, 4][i];
      if (b & (1 << i)) { this.presses[i]++; this.pressAt[i] = [this.x, this.y]; this.events |= 2 << bitIdx; }
      else { this.releases[i]++; this.releaseAt[i] = [this.x, this.y]; this.events |= 4 << bitIdx; }
    }
    this.buttons = b;
  }

  // between scanlines: the program's handler called for the events it asked for
  service() {
    const m = this.m, c = m.cpu;
    if (!this.mask || !(this.events & this.mask) || this.inHandler || m.exited) return;
    if (!(c.flags & 0x200) || c.inhibit) return;
    if (!this.handlerSeg && !this.handlerOff) return;
    this.inHandler = true;
    // as an interrupt: the mouse stub runs, calls the handler, and returns with IRET
    c.push16(c.flags); c.push16(c.cs); c.push16(c.ip);
    c.flags &= ~0x300;
    c.halted = false;
    c.setSeg(1, ROM);
    c.ip = this.bios.mouseStub;
  }

  // the registers for the handler (in the stub, before its call)
  prepare() {
    const c = this.m.cpu, b = this.bios;
    const ev = this.events & this.mask;
    this.events &= ~this.mask;
    b.w16((ROM << 4) + b.r16((ROM << 4) + b.mousePtr), this.handlerOff);
    b.w16((ROM << 4) + b.r16((ROM << 4) + b.mousePtr) + 2, this.handlerSeg);
    c.ax = ev; c.bx = this.buttons; c.cx = this.x; c.dx = this.y; c.si = this.rawX; c.di = this.rawY;
  }

  done() { this.inHandler = false; }

  int33() {
    const c = this.m.cpu, m = this.m;
    switch (c.ax) {
      case 0x00: case 0x21: this.reset(c.ax === 0); this.modeChanged(); this.x = (this.maxX + 1) >> 1; this.y = (this.maxY + 1) >> 1; c.ax = 0xffff; c.bx = 2; return;
      case 0x01: if (this.hidden < 0) this.hidden++; return;
      case 0x02: case 0x10: this.hidden--; return;
      case 0x03: c.bx = this.buttons; c.cx = this.x; c.dx = this.y; return;
      case 0x04: this.x = c.cx; this.y = c.dx; this.clamp(); return;
      case 0x05: case 0x06: {
        const i = Math.min(c.bx, 2), press = c.ax === 5;
        c.ax = this.buttons;
        c.bx = press ? this.presses[i] : this.releases[i];
        const at = press ? this.pressAt[i] : this.releaseAt[i];
        c.cx = at[0]; c.dx = at[1];
        if (press) this.presses[i] = 0; else this.releases[i] = 0;
        return;
      }
      case 0x07: this.minX = Math.min(c.cx, c.dx); this.maxX = Math.max(c.cx, c.dx); this.clamp(); return;
      case 0x08: this.minY = Math.min(c.cx, c.dx); this.maxY = Math.max(c.cx, c.dx); this.clamp(); return;
      case 0x09:
        this.hotX = (c.bx << 16) >> 16; this.hotY = (c.cx << 16) >> 16;
        for (let i = 0; i < 16; i++) { this.gScreen[i] = m.peekWord(c.es, (c.dx + i * 2) & 0xffff); this.gCursor[i] = m.peekWord(c.es, (c.dx + 32 + i * 2) & 0xffff); }
        return;
      case 0x0a: this.textHardware = c.bx === 1; this.screenMask = c.cx; this.cursorMask = c.dx; return;
      case 0x0b: c.cx = this.mickX & 0xffff; c.dx = this.mickY & 0xffff; this.mickX = 0; this.mickY = 0; return;
      case 0x0c: this.mask = c.cx; this.handlerSeg = c.es; this.handlerOff = c.dx; return;
      case 0x0f: this.ratioX = c.cx || 8; this.ratioY = c.dx || 16; return;
      case 0x13: return;
      case 0x14: {
        const mask = this.mask, seg = this.handlerSeg, off = this.handlerOff;
        this.mask = c.cx; this.handlerSeg = c.es; this.handlerOff = c.dx;
        c.cx = mask; c.es = seg; c.dx = off;
        return;
      }
      case 0x15: c.bx = 64; return;
      case 0x16: case 0x17: return;
      case 0x1a: this.ratioX = c.bx || 8; this.ratioY = c.cx || 16; return;
      case 0x1b: c.bx = this.ratioX; c.cx = this.ratioY; c.dx = 64; return;
      case 0x1d: case 0x1e: if (c.ax === 0x1e) c.bx = 0; return;
      case 0x1f: this.enabled = false; c.ax = 0x001f; return;
      case 0x20: this.enabled = true; return;
      case 0x24: c.bx = 0x0800; c.ch = 4; c.cl = 0; return;
      case 0x26: c.bx = 0; c.cx = this.maxX; c.dx = this.maxY; return;
    }
  }

  // over the finished picture, when the cursor is shown
  drawCursor() {
    if (this.hidden !== 0 || !this.enabled) return;
    const v = this.m.video, fb = v.fb, w = v.width, h = v.height;
    const info = this.bios.info;
    const [vw, vh] = this.virtual();
    if (info.kind === 'text') {
      const cols = this.bios.cols, rows = this.bios.rows;
      const col = Math.floor(this.x * cols / vw), row = Math.floor(this.y * rows / vh);
      const cw = w / cols, chh = h / rows;
      for (let y = Math.floor(row * chh); y < Math.floor((row + 1) * chh) && y < h; y++) {
        for (let x = Math.floor(col * cw); x < Math.floor((col + 1) * cw) && x < w; x++) {
          const p = fb[y * w + x];
          fb[y * w + x] = (p & 0xff000000) | (~p & 0xffffff);
        }
      }
      return;
    }
    // the arrow, at the mode's own pixels (320 wide: half the virtual x)
    const sx = w / vw, sy = h / vh;
    const px = Math.round(this.x * sx) - this.hotX, py = Math.round(this.y * sy) - this.hotY;
    for (let r = 0; r < 16; r++) {
      const y = py + r;
      if (y < 0 || y >= h) continue;
      for (let k = 0; k < 16; k++) {
        const x = px + k;
        if (x < 0 || x >= w) continue;
        const and = (this.gScreen[r] >> (15 - k)) & 1, xor = (this.gCursor[r] >> (15 - k)) & 1;
        const i = y * w + x;
        if (!and) fb[i] = xor ? 0xffffffff : 0xff000000;
        else if (xor) fb[i] = (fb[i] & 0xff000000) | (~fb[i] & 0xffffff);
      }
    }
  }

  saveState() {
    const s = {};
    for (const k of Object.keys(this)) if (k !== 'm' && k !== 'bios') s[k] = JSON.parse(JSON.stringify(this[k]));
    return s;
  }

  loadState(s) { Object.assign(this, s); }
}

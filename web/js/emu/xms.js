// Extended memory through XMS, as HIMEM.SYS gives it, for PCEmu, written for it in 2026. GPL v2
// or later, see LICENSE.
//
// A program finds the driver with INT 2Fh AX=4300h (AL=80h back: it is there) and its entry
// with AX=4310h (ES:BX), then calls it far with the function in AH: 00h the version, 08h the
// free memory, 09h allocate (DX KB: a handle back in DX), 0Ah free, 0Bh move (DS:SI points
// at the move's 16 bytes: the length, the source handle and offset, the destination handle
// and offset; handle 0 is conventional memory, its offset a segment:offset), 0Eh a block's
// size, 0Fh resize, 03h-07h the A20 line. AX is 1 when it worked, else 0 with the error in BL,
// as the XMS 3.0 specification has them. There is no HMA and there are no upper memory blocks.
//
// The extended memory is kept apart from the 1 MB the CPU addresses (a block a handle): a
// program reaches it only through the moves, as a real-mode program does.

const HANDLES = 32;

export class Xms {
  // kb: the extended memory's size
  constructor(m, kb) {
    this.m = m;
    this.kb = kb;
    this.reset();
  }

  reset() {
    this.blocks = new Map(); // handle -> Uint8Array
    this.nextHandle = 1;
  }

  saveState() { return { blocks: [...this.blocks].map(([h, b]) => [h, b.slice()]), nextHandle: this.nextHandle }; }

  loadState(s) {
    this.blocks = new Map(s.blocks.map(([h, b]) => [h, b.slice()]));
    this.nextHandle = s.nextHandle;
  }

  get usedKb() { let n = 0; for (const b of this.blocks.values()) n += b.length >> 10; return n; }

  // the driver's entry (a far call from the program): the callback, RETF
  install(bios) {
    this.entry = bios.stub([() => this.call(), 0xcb]);
  }

  call() {
    const c = this.m.cpu;
    const ok = () => { c.ax = 1; c.bl = 0; };
    const fail = (code) => { c.ax = 0; c.bl = code; };
    switch (c.ah) {
      case 0x00: c.ax = 0x0300; c.bx = 0x0300; c.dx = 0; return; // version 3.0, no HMA
      case 0x01: case 0x02: fail(0x90); return; // (no HMA)
      case 0x03: case 0x05: this.m.kbd.a20 = true; this.m.setA20(); ok(); return;
      case 0x04: case 0x06: this.m.kbd.a20 = false; this.m.setA20(); ok(); return;
      case 0x07: c.ax = this.m.cpu.a20 ? 1 : 0; c.bl = 0; return;
      case 0x08: { const free = this.kb - this.usedKb; c.ax = free; c.dx = free; c.bl = 0; return; }
      case 0x09: {
        if (c.dx > this.kb - this.usedKb) { fail(0xa0); return; }
        if (this.blocks.size >= HANDLES) { fail(0xa1); return; }
        const h = this.nextHandle++;
        this.blocks.set(h, new Uint8Array(c.dx * 1024));
        c.ax = 1; c.dx = h; c.bl = 0;
        return;
      }
      case 0x0a: if (this.blocks.delete(c.dx)) ok(); else fail(0xa2); return;
      case 0x0b: this.move(ok, fail); return;
      case 0x0c: fail(0x80); return; // (a lock's 32-bit address means nothing here)
      case 0x0d: if (this.blocks.has(c.dx)) ok(); else fail(0xa2); return;
      case 0x0e: {
        const b = this.blocks.get(c.dx);
        if (!b) { fail(0xa2); return; }
        c.ax = 1; c.bh = 0; c.bl = HANDLES - this.blocks.size; c.dx = b.length >> 10;
        return;
      }
      case 0x0f: {
        const b = this.blocks.get(c.dx);
        if (!b) { fail(0xa2); return; }
        if (c.bx * 1024 > b.length && c.bx - (b.length >> 10) > this.kb - this.usedKb) { fail(0xa0); return; }
        const nb = new Uint8Array(c.bx * 1024);
        nb.set(b.subarray(0, Math.min(b.length, nb.length)));
        this.blocks.set(c.dx, nb);
        ok();
        return;
      }
      default: fail(0x80); // (UMBs and the rest: not there)
    }
  }

  // function 0Bh: the move described at DS:SI
  move(ok, fail) {
    const m = this.m, c = m.cpu;
    const at = ((c.ds << 4) + c.si) & 0xfffff;
    const rd16 = (a) => m.mem[a] | (m.mem[a + 1] << 8);
    const rd32 = (a) => (rd16(a) | (rd16(a + 2) << 16)) >>> 0;
    const len = rd32(at), sh = rd16(at + 4), so = rd32(at + 6), dh = rd16(at + 10), dof = rd32(at + 12);
    if (len & 1) { fail(0xa7); return; }
    const side = (h, off, bad) => {
      if (h === 0) {
        const lin = ((off >>> 16) << 4) + (off & 0xffff);
        if (lin + len > 0x110000) return { bad };
        return { conv: lin };
      }
      const b = this.blocks.get(h);
      if (!b) return { bad: bad - 1 };
      if (off + len > b.length) return { bad };
      return { block: b, off };
    };
    const s = side(sh, so, 0xa4), d = side(dh, dof, 0xa6);
    if (s.bad) { fail(s.bad); return; }
    if (d.bad) { fail(d.bad); return; }
    // conventional memory a byte at a time through the CPU's own reads and writes (the video
    // memory is the card's)
    const src = s.block ? s.block.subarray(s.off, s.off + len) : Uint8Array.from({ length: len }, (_, i) => c.rb(s.conv + i));
    if (d.block) d.block.set(src, d.off);
    else for (let i = 0; i < len; i++) c.wb(d.conv + i, src[i]);
    ok();
  }
}

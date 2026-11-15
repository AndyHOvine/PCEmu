// The x86 CPU for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// An 80286 in real mode, with the 80386's real-mode additions (the 66h and 67h size prefixes,
// 32-bit registers, FS and GS, the new 0Fh instructions) and the 80486's (BSWAP, XADD,
// CMPXCHG, CPUID, the AC flag), chosen with `model`: '286', '386' or '486'. There is no
// protected mode: LMSW or MOV CR0 that would set PE stops with an error. There is no FPU:
// the ESC instructions (D8h-DFh) do nothing but work out their operand's address, and WAIT
// does nothing, so programs that test for an FPU find none.
//
// Memory is a Uint8Array over linear addresses, given by the machine, with an optional `io`
// object (the machine) for the video memory at A0000h-BFFFFh and the I/O ports. A20 is a
// mask the machine sets: with it off (the default for a PC) addresses wrap at 1 MB as on an
// 8086; with it on, FFFF:0010 and up reach the 64K above 1 MB.
//
// As on a real 286 and 386, a word or doubleword that crosses offset FFFFh of its segment
// raises exception 13 (12 for the stack), and a fault pushes the address of the instruction
// that faulted (with its prefixes). Interrupts come from the machine's PIC (`intr`, then
// pic.ack()). Time is counted in `cycles`, roughly from the 286/386/486 timing tables.
//
// The emulator's own BIOS and DOS are reached through FE 38 nn nn (an undefined form of
// INC/DEC) in their ROM stubs: it calls onCallback(nn) when the machine has set it.

const CF = 0x1, PF = 0x4, AF = 0x10, ZF = 0x40, SF = 0x80, TF = 0x100, IF = 0x200, DF = 0x400, OF = 0x800;
const ARITH = CF | PF | AF | ZF | SF | OF;
export const FLAGS = { CF, PF, AF, ZF, SF, TF, IF, DF, OF };

const MASK = [0xff, 0xffff, 0xffffffff];
const SIGN = [0x80, 0x8000, 0x80000000];
const SIZE = [1, 2, 4];

// the prefix bytes: the 286's, and the 386's and 486's (with FS, GS and the two sizes)
const PREFIX_286 = new Uint8Array(256), PREFIX_386 = new Uint8Array(256);
for (const b of [0x26, 0x2e, 0x36, 0x3e, 0xf0, 0xf2, 0xf3]) PREFIX_286[b] = PREFIX_386[b] = 1;
for (const b of [0x64, 0x65, 0x66, 0x67]) PREFIX_386[b] = 1;

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let b = i, n = 0;
  while (b) { n += b & 1; b >>= 1; }
  PARITY[i] = n & 1 ? 0 : PF;
}

// segment register numbers, as the instructions encode them
export const ES = 0, CS = 1, SS = 2, DS = 3, FS = 4, GS = 5;
// general registers, as the instructions encode them
const EAX = 0, ECX = 1, EDX = 2, EBX = 3, ESP = 4, EBP = 5, ESI = 6, EDI = 7;

// rough clocks for each kind of instruction: [286, 386, 486]
const TIMES = {
  rr: [2, 2, 1], rm: [7, 6, 2], mr: [7, 7, 3], load: [5, 4, 1], store: [3, 2, 1], imm: [2, 2, 1],
  push: [3, 2, 1], pushm: [5, 5, 4], pop: [5, 4, 1], popm: [5, 5, 6], pusha: [17, 18, 11], popa: [19, 24, 9],
  jcc: [7, 7, 3], jccn: [3, 3, 1], jmp: [7, 7, 3], jmpfar: [11, 12, 17], call: [7, 7, 3], callfar: [13, 17, 18],
  ret: [11, 10, 5], retf: [15, 18, 13], int: [23, 37, 30], iret: [17, 22, 15], loop: [8, 11, 6],
  mul8: [13, 12, 13], mul16: [21, 22, 13], mul32: [21, 38, 13], div8: [14, 14, 16], div16: [22, 22, 24],
  div32: [22, 38, 40], idiv8: [17, 19, 19], idiv16: [25, 27, 27], idiv32: [25, 43, 43],
  shift: [5, 3, 3], shiftm: [8, 7, 4], movs: [4, 4, 3], stos: [3, 4, 3], lods: [5, 5, 5], cmps: [9, 10, 8],
  scas: [7, 7, 6], ins: [5, 15, 17], outs: [5, 14, 17], io: [5, 12, 14], sreg: [2, 2, 3], lptr: [7, 7, 6],
  xchg: [3, 3, 3], lea: [3, 2, 1], flag: [2, 2, 2], pushf: [3, 4, 4], popf: [5, 5, 9], hlt: [2, 5, 4],
  enter: [11, 10, 14], leave: [5, 4, 5], bound: [13, 10, 7], bit: [3, 3, 3], bsf: [10, 11, 6], misc: [3, 3, 2],
  xlat: [5, 5, 4], bcd: [3, 4, 3], aam: [16, 17, 15], aad: [14, 19, 14],
};

export class CpuFault {
  constructor(n) { this.n = n; }
}

export class Cpu {
  // mem: Uint8Array of at least 1 MB + 64K + 4. io: the machine (memRead/memWrite for
  // A0000h-BFFFFh, portIn/portOut) or null
  constructor({ model = '386', mem = null, io = null } = {}) {
    this.t = null;
    this.setModel(model);
    this.mem = mem || new Uint8Array(0x110010);
    this.io = io;
    this.r = new Uint32Array(8);
    this.s = new Uint16Array(6);
    this.base = new Uint32Array(6);
    this.trapFlags = null; // a Uint8Array over linear addresses: onTrap(addr) is asked before the instruction there
    this.onTrap = null; // true: the instruction is skipped
    this.onCallback = null; // (n): FE 38 nn nn in the ROM's stubs
    this.pic = null; // the machine's interrupt controller: ack() gives the vector
    this.romStart = 0x100000; // writes from here to 1 MB are ignored (the machine's ROM)
    this.reset();
  }

  // the 286, 386 or 486 (then reset()): its instructions and their times
  setModel(model) {
    this.model = model;
    this.level = model === '286' ? 0 : model === '386' ? 1 : 2;
    this.is386 = this.level >= 1;
    this.maxLen = this.level === 0 ? 10 : 15; // an instruction's bytes at most
    this.prefix = this.level === 0 ? PREFIX_286 : PREFIX_386;
    // fb's quick way ends here: the 286's IP wraps at FFFFh, so its last byte goes the slow way
    this.ipCap = this.level === 0 ? 0xffff : 0x10000;
    // (made in one go: an object filled a key at a time goes slow, into dictionary mode)
    this.t = Object.fromEntries(Object.entries(TIMES).map(([k, v]) => [k, v[this.level]]));
  }

  reset() {
    this.r.fill(0);
    this.s.fill(0);
    this.base.fill(0);
    this.csBase = 0; // base[CS], kept at hand for fetching
    this.ip = 0;
    this.flags = 2;
    this.cycles = 0;
    this.halted = false;
    this.intr = false; // the PIC has an interrupt for the CPU
    this.inhibit = false; // no interrupt before the next instruction (after STI, MOV SS, POP SS)
    this.amask = 0xfffff; // A20 off
    this.cr0 = this.level === 0 ? 0xfff0 : this.level === 1 ? 0x7fffffe0 : 0x60000010;
    if (this.level >= 1) this.cr0 = this.level === 2 ? 0x00000010 : 0;
    this.cr2 = 0; this.cr3 = 0;
    this.dr = new Uint32Array(8);
    this.gdtBase = 0; this.gdtLimit = 0xffff;
    this.idtBase = 0; this.idtLimit = 0x3ff;
    this.instructions = 0;
    this.resume = false;
    this.faultKeepsRegs = false;
    this.left = false; // run() leaves after this instruction (a trap was asked)
    this.ip0 = 0; this.sp0 = 0; this.ipEnd = 0; // the instruction's start, and fb's quick end
  }

  // ---------------------------------------------------------------- registers by name
  get eax() { return this.r[0]; } set eax(v) { this.r[0] = v; }
  get ecx() { return this.r[1]; } set ecx(v) { this.r[1] = v; }
  get edx() { return this.r[2]; } set edx(v) { this.r[2] = v; }
  get ebx() { return this.r[3]; } set ebx(v) { this.r[3] = v; }
  get esp() { return this.r[4]; } set esp(v) { this.r[4] = v; }
  get ebp() { return this.r[5]; } set ebp(v) { this.r[5] = v; }
  get esi() { return this.r[6]; } set esi(v) { this.r[6] = v; }
  get edi() { return this.r[7]; } set edi(v) { this.r[7] = v; }
  get ax() { return this.r[0] & 0xffff; } set ax(v) { this.set16(0, v); }
  get cx() { return this.r[1] & 0xffff; } set cx(v) { this.set16(1, v); }
  get dx() { return this.r[2] & 0xffff; } set dx(v) { this.set16(2, v); }
  get bx() { return this.r[3] & 0xffff; } set bx(v) { this.set16(3, v); }
  get sp() { return this.r[4] & 0xffff; } set sp(v) { this.set16(4, v); }
  get bp() { return this.r[5] & 0xffff; } set bp(v) { this.set16(5, v); }
  get si() { return this.r[6] & 0xffff; } set si(v) { this.set16(6, v); }
  get di() { return this.r[7] & 0xffff; } set di(v) { this.set16(7, v); }
  get al() { return this.r[0] & 0xff; } set al(v) { this.set8(0, v); }
  get cl() { return this.r[1] & 0xff; } set cl(v) { this.set8(1, v); }
  get dl() { return this.r[2] & 0xff; } set dl(v) { this.set8(2, v); }
  get bl() { return this.r[3] & 0xff; } set bl(v) { this.set8(3, v); }
  get ah() { return (this.r[0] >> 8) & 0xff; } set ah(v) { this.set8(4, v); }
  get ch() { return (this.r[1] >> 8) & 0xff; } set ch(v) { this.set8(5, v); }
  get dh() { return (this.r[2] >> 8) & 0xff; } set dh(v) { this.set8(6, v); }
  get bh() { return (this.r[3] >> 8) & 0xff; } set bh(v) { this.set8(7, v); }
  get es() { return this.s[ES]; } set es(v) { this.setSeg(ES, v); }
  get cs() { return this.s[CS]; } set cs(v) { this.setSeg(CS, v); }
  get ss() { return this.s[SS]; } set ss(v) { this.setSeg(SS, v); }
  get ds() { return this.s[DS]; } set ds(v) { this.setSeg(DS, v); }
  get fs() { return this.s[FS]; } set fs(v) { this.setSeg(FS, v); }
  get gs() { return this.s[GS]; } set gs(v) { this.setSeg(GS, v); }
  get eip() { return this.ip; } set eip(v) { this.ip = v >>> 0; }
  get eflags() { return this.flags >>> 0; } set eflags(v) { this.flags = v >>> 0; }
  // the linear address of the next instruction
  get pc() { return (this.base[CS] + this.ip) & this.amask; }
  get a20() { return this.amask !== 0xfffff; }
  set a20(on) { this.amask = on ? 0x1fffff : 0xfffff; }

  set16(i, v) { this.r[i] = (this.r[i] & 0xffff0000) | (v & 0xffff); }
  set8(i, v) {
    if (i < 4) this.r[i] = (this.r[i] & 0xffffff00) | (v & 0xff);
    else this.r[i - 4] = (this.r[i - 4] & 0xffff00ff) | ((v & 0xff) << 8);
  }
  setSeg(i, v) {
    this.s[i] = v;
    this.base[i] = (v & 0xffff) << 4;
    if (i === CS) this.csBase = (v & 0xffff) << 4;
  }

  getR(sz, i) {
    if (sz === 0) return i < 4 ? this.r[i] & 0xff : (this.r[i - 4] >> 8) & 0xff;
    if (sz === 1) return this.r[i] & 0xffff;
    return this.r[i];
  }

  setR(sz, i, v) {
    if (sz === 0) this.set8(i, v);
    else if (sz === 1) this.r[i] = (this.r[i] & 0xffff0000) | (v & 0xffff);
    else this.r[i] = v;
  }

  // ---------------------------------------------------------------- memory
  rb(a) {
    a &= this.amask;
    if (a >= 0xa0000 && a < 0xc0000 && this.io !== null) return this.io.memRead(a);
    return this.mem[a];
  }

  wb(a, v) {
    a &= this.amask;
    if (a >= 0xa0000) {
      if (a < 0xc0000) { if (this.io !== null) { this.io.memWrite(a, v & 0xff); return; } }
      else if (a >= this.romStart && a < 0x100000) return;
    }
    this.mem[a] = v;
  }

  // a segment's offset checked against its 64K limit for an access of n bytes
  check(s, off, n) {
    if (off > 0x10000 - n) throw new CpuFault(s === SS && this.level ? 12 : 13);
  }

  // (each has a quick way for the usual case: every byte in the RAM below A0000h, where the
  // A20 mask changes nothing; the rest goes byte by byte through rb and wb)
  rd8(s, off) {
    if (off > 0xffff) this.check(s, off, 1);
    const a = this.base[s] + off;
    return a < 0xa0000 ? this.mem[a] : this.rb(a);
  }
  rd16(s, off) {
    if (off > 0xfffe) this.check(s, off, 2);
    const a = this.base[s] + off;
    if (a < 0x9ffff) { const m = this.mem; return m[a] | (m[a + 1] << 8); }
    return this.rb(a) | (this.rb(a + 1) << 8);
  }
  rd32(s, off) { return this.rd32i(s, off) >>> 0; }
  // the same as an int32, for where that will do (it needs no box: see alu)
  rd32i(s, off) {
    if (off > 0xfffc) this.check(s, off, 4);
    const a = this.base[s] + off;
    if (a < 0x9fffd) { const m = this.mem; return m[a] | (m[a + 1] << 8) | (m[a + 2] << 16) | (m[a + 3] << 24); }
    return this.rb(a) | (this.rb(a + 1) << 8) | (this.rb(a + 2) << 16) | (this.rb(a + 3) << 24);
  }
  wr8(s, off, v) {
    if (off > 0xffff) this.check(s, off, 1);
    const a = this.base[s] + off;
    if (a < 0xa0000) this.mem[a] = v; else this.wb(a, v & 0xff);
  }
  wr16(s, off, v) {
    if (off > 0xfffe) this.check(s, off, 2);
    const a = this.base[s] + off;
    if (a < 0x9ffff) { const m = this.mem; m[a] = v; m[a + 1] = v >> 8; return; }
    this.wb(a, v & 0xff); this.wb(a + 1, (v >> 8) & 0xff);
  }
  wr32(s, off, v) {
    if (off > 0xfffc) this.check(s, off, 4);
    const a = this.base[s] + off;
    if (a < 0x9fffd) { const m = this.mem; m[a] = v; m[a + 1] = v >> 8; m[a + 2] = v >> 16; m[a + 3] = v >>> 24; return; }
    this.wb(a, v & 0xff); this.wb(a + 1, (v >> 8) & 0xff); this.wb(a + 2, (v >> 16) & 0xff); this.wb(a + 3, (v >>> 24) & 0xff);
  }
  rdm(sz, s, off) { return sz === 0 ? this.rd8(s, off) : sz === 1 ? this.rd16(s, off) : this.rd32(s, off); }
  wrm(sz, s, off, v) { if (sz === 0) this.wr8(s, off, v); else if (sz === 1) this.wr16(s, off, v); else this.wr32(s, off, v); }

  // instruction bytes. exec() sets ipEnd: below it, IP is in the segment, the instruction not
  // too long yet and the byte in the RAM below A0000h, so only the byte need be read.
  fb() {
    const ip = this.ip;
    if (ip < this.ipEnd) {
      this.ip = ip + 1;
      return this.mem[this.csBase + ip];
    }
    return this.fbSlow();
  }

  // a byte at the end of the segment, or past the most an instruction can have (10 bytes on
  // the 286, 15 on the 386 and 486)
  fbSlow() {
    if (this.ip > 0xffff) { if (this.level) throw new CpuFault(13); this.ip &= 0xffff; }
    const len = ((this.ip - this.ip0) & 0xffff) + 1; // this one included
    this.ipEnd = 0; // (the 286's IP can wrap to 0: its next bytes come this way too)
    const v = this.rb(this.base[CS] + this.ip);
    this.ip = this.level ? this.ip + 1 : (this.ip + 1) & 0xffff;
    if (len > this.maxLen) throw new CpuFault(13);
    return v;
  }
  // (a word or doubleword in one go when all of it is in fb's quick reach)
  fw() {
    const ip = this.ip;
    if (ip + 1 < this.ipEnd) { this.ip = ip + 2; const m = this.mem, a = this.csBase + ip; return m[a] | (m[a + 1] << 8); }
    const lo = this.fb();
    return lo | (this.fb() << 8);
  }
  fd() { return this.fdi() >>> 0; }
  fdi() { // (as int32: see alu)
    const ip = this.ip;
    if (ip + 3 < this.ipEnd) { this.ip = ip + 4; const m = this.mem, a = this.csBase + ip; return m[a] | (m[a + 1] << 8) | (m[a + 2] << 16) | (m[a + 3] << 24); }
    const lo = this.fw();
    return lo | (this.fw() << 16);
  }
  fimm(sz) { return sz === 0 ? this.fb() : sz === 1 ? this.fw() : this.fd(); }
  fs8() { return (this.fb() << 24) >> 24; }

  // the stack (always 16-bit SP in real mode)
  push16(v) { const sp = (this.r[ESP] - 2) & 0xffff; this.wr16(SS, sp, v); this.set16(ESP, sp); }
  push32(v) { const sp = (this.r[ESP] - 4) & 0xffff; this.wr32(SS, sp, v); this.set16(ESP, sp); }
  pop16() { const sp = this.r[ESP] & 0xffff; const v = this.rd16(SS, sp); this.set16(ESP, sp + 2); return v; }
  pop32() { const sp = this.r[ESP] & 0xffff; const v = this.rd32(SS, sp); this.set16(ESP, sp + 4); return v; }
  pushv(v) { if (this.os) this.push32(v); else this.push16(v); }
  popv() { return this.os ? this.pop32() : this.pop16(); }
  // a segment register popped: with o32 only the low word is read, but SP moves by 4
  popSeg() {
    if (!this.os) return this.pop16();
    const sp = this.r[ESP] & 0xffff;
    const v = this.rd16(SS, sp);
    this.set16(ESP, sp + 4);
    return v;
  }

  // ---------------------------------------------------------------- ModR/M
  modrm() {
    const b = this.fb();
    this.mod = b >> 6;
    this.reg = (b >> 3) & 7;
    this.rm = b & 7;
    if (this.mod !== 3) {
      if (this.as) this.ea32(); else this.ea16();
    }
  }

  // (the registers' low halves only, so the sum stays a small integer)
  ea16() {
    const r = this.r, mod = this.mod;
    let off, seg = DS;
    switch (this.rm) {
      case 0: off = (r[EBX] & 0xffff) + (r[ESI] & 0xffff); break;
      case 1: off = (r[EBX] & 0xffff) + (r[EDI] & 0xffff); break;
      case 2: off = (r[EBP] & 0xffff) + (r[ESI] & 0xffff); seg = SS; break;
      case 3: off = (r[EBP] & 0xffff) + (r[EDI] & 0xffff); seg = SS; break;
      case 4: off = r[ESI] & 0xffff; break;
      case 5: off = r[EDI] & 0xffff; break;
      case 6: if (mod === 0) { off = this.fw(); } else { off = r[EBP] & 0xffff; seg = SS; } break;
      default: off = r[EBX] & 0xffff;
    }
    if (mod === 1) off += this.fs8();
    else if (mod === 2) off += this.fw();
    this.eoff = off & 0xffff;
    this.eseg = this.seg >= 0 ? this.seg : seg;
  }

  ea32() {
    const r = this.r, mod = this.mod;
    let off, seg = DS;
    if (this.rm === 4) {
      const sib = this.fb();
      const scale = sib >> 6, index = (sib >> 3) & 7, base = sib & 7;
      const disp = base === 5 && mod === 0;
      if (disp) off = this.fd();
      else { off = r[base]; if (base === ESP || base === EBP) seg = SS; }
      if (index !== 4) off += r[index] * (1 << scale);
      else if (scale && !disp) off = off * (1 << scale); // the 386 scales the base when there is no index
    } else if (this.rm === 5 && mod === 0) {
      off = this.fd();
    } else {
      off = r[this.rm];
      if (this.rm === EBP) seg = SS;
    }
    if (mod === 1) off += this.fs8();
    else if (mod === 2) off += this.fd();
    this.eoff = off >>> 0;
    this.eseg = this.seg >= 0 ? this.seg : seg;
  }

  getE(sz) { return this.mod === 3 ? this.getR(sz, this.rm) : this.rdm(sz, this.eseg, this.eoff); }
  getE32() { return this.mod === 3 ? this.r[this.rm] | 0 : this.rd32i(this.eseg, this.eoff); } // (as int32)
  setE(sz, v) { if (this.mod === 3) this.setR(sz, this.rm, v); else this.wrm(sz, this.eseg, this.eoff, v); }
  memOnly() { if (this.mod === 3) throw new CpuFault(6); }

  // ---------------------------------------------------------------- flags
  setFlags16(v) {
    if (this.level === 0) this.flags = (v & 0x0fd5) | 2;
    else this.flags = (this.flags & 0xffff0000) | (v & 0x7fd5) | 2;
  }

  setFlags32(v) {
    // the 486 adds AC and ID; the rest of the high half can't be changed in real mode
    const mask = this.level === 2 ? 0x247fd5 : 0x7fd5;
    this.flags = ((this.flags & ~mask) | (v & mask) | 2) >>> 0;
  }

  // EFLAGS as PUSHFD stores it (VM and RF read 0)
  pushedFlags() { return (this.flags & (this.level === 2 ? 0x247fff : 0x7fff)) >>> 0; }

  szp(r, sz) {
    return PARITY[r & 0xff] | ((sz === 2 ? r >>> 0 : r) === 0 ? ZF : 0) | (r & SIGN[sz] ? SF : 0);
  }

  // ADD OR ADC SBB AND SUB XOR CMP. A 32-bit operand can come as int32 or uint32 (alu32
  // does those), and the result goes back as int32: V8 keeps an int32 without a box, where a
  // uint32 of 2^31 or more passed or returned has to be put in one.
  alu(op, a, b, sz) {
    if (sz === 2) return this.alu32(op, a | 0, b | 0);
    const m = MASK[sz], sb = SIGN[sz];
    let r, f = this.flags & ~ARITH;
    switch (op) {
      case 0: r = a + b; if (r > m) f |= CF; r &= m; if ((a ^ r) & (b ^ r) & sb) f |= OF; f |= (a ^ b ^ r) & AF; break;
      case 2: { const c = this.flags & CF; r = a + b + c; if (r > m) f |= CF; r &= m; if ((a ^ r) & (b ^ r) & sb) f |= OF; f |= (a ^ b ^ r) & AF; break; }
      case 3: { const c = this.flags & CF; r = a - b - c; if (a < b + c) f |= CF; r &= m; if ((a ^ b) & (a ^ r) & sb) f |= OF; f |= (a ^ b ^ r) & AF; break; }
      case 5: case 7: r = a - b; if (a < b) f |= CF; r &= m; if ((a ^ b) & (a ^ r) & sb) f |= OF; f |= (a ^ b ^ r) & AF; break;
      case 1: r = a | b; break;
      case 4: r = a & b; break;
      default: r = a ^ b;
    }
    this.flags = f | PARITY[r & 0xff] | (r === 0 ? ZF : 0) | (r & sb ? SF : 0);
    return r;
  }

  // the same on int32s: the carries come from comparing unsigned (the sum is below an
  // operand when it carried)
  alu32(op, a, b) {
    let r, f = this.flags & ~ARITH;
    switch (op) {
      case 0: r = (a + b) | 0; if (r >>> 0 < a >>> 0) f |= CF; if ((a ^ r) & (b ^ r) & 0x80000000) f |= OF; break;
      case 2: {
        const c = this.flags & CF;
        r = (a + b + c) | 0;
        if (c ? r >>> 0 <= a >>> 0 : r >>> 0 < a >>> 0) f |= CF;
        if ((a ^ r) & (b ^ r) & 0x80000000) f |= OF;
        break;
      }
      case 3: {
        const c = this.flags & CF;
        r = (a - b - c) | 0;
        if (c ? a >>> 0 <= b >>> 0 : a >>> 0 < b >>> 0) f |= CF;
        if ((a ^ b) & (a ^ r) & 0x80000000) f |= OF;
        break;
      }
      case 5: case 7: r = (a - b) | 0; if (a >>> 0 < b >>> 0) f |= CF; if ((a ^ b) & (a ^ r) & 0x80000000) f |= OF; break;
      case 1: r = a | b; this.flags = f | PARITY[r & 0xff] | (r === 0 ? ZF : 0) | (r < 0 ? SF : 0); return r;
      case 4: r = a & b; this.flags = f | PARITY[r & 0xff] | (r === 0 ? ZF : 0) | (r < 0 ? SF : 0); return r;
      default: r = a ^ b; this.flags = f | PARITY[r & 0xff] | (r === 0 ? ZF : 0) | (r < 0 ? SF : 0); return r;
    }
    this.flags = f | ((a ^ b ^ r) & AF) | PARITY[r & 0xff] | (r === 0 ? ZF : 0) | (r < 0 ? SF : 0);
    return r;
  }

  // (a 32-bit value can come as int32 or uint32, and goes back as int32: see alu)
  inc(v, sz) {
    if (sz === 2) v >>>= 0;
    const m = MASK[sz];
    const r = sz === 2 ? (v + 1) >>> 0 : (v + 1) & m;
    let f = (this.flags & ~(ARITH & ~CF)) | this.szp(r, sz);
    if (r === SIGN[sz] >>> 0) f |= OF;
    if ((r & 0xf) === 0) f |= AF;
    this.flags = f;
    return sz === 2 ? r | 0 : r;
  }

  dec(v, sz) {
    if (sz === 2) v >>>= 0;
    const m = MASK[sz];
    const r = sz === 2 ? (v - 1) >>> 0 : (v - 1) & m;
    let f = (this.flags & ~(ARITH & ~CF)) | this.szp(r, sz);
    if (v === SIGN[sz] >>> 0) f |= OF;
    if ((v & 0xf) === 0) f |= AF;
    this.flags = f;
    return sz === 2 ? r | 0 : r;
  }

  cond(c) {
    const f = this.flags;
    switch (c >> 1) {
      case 0: return !!(f & OF) !== !!(c & 1);
      case 1: return !!(f & CF) !== !!(c & 1);
      case 2: return !!(f & ZF) !== !!(c & 1);
      case 3: return !!(f & (CF | ZF)) !== !!(c & 1);
      case 4: return !!(f & SF) !== !!(c & 1);
      case 5: return !!(f & PF) !== !!(c & 1);
      case 6: return (!!(f & SF) !== !!(f & OF)) !== !!(c & 1);
      default: return ((f & ZF) !== 0 || !!(f & SF) !== !!(f & OF)) !== !!(c & 1);
    }
  }

  // ROL ROR RCL RCR SHL SHR SAL SAR, the count already taken. A 32-bit value can come as
  // int32 or uint32, and goes back as int32 (see alu).
  shift(op, v, count, sz) {
    count &= 0x1f;
    if (count === 0) return v;
    const bits = SIZE[sz] * 8, m = MASK[sz], top = bits - 1;
    let f = this.flags, r = v;
    switch (op) {
      case 0: { // ROL
        const n = count % bits;
        if (n) r = sz === 2 ? ((r << n) | (r >>> (bits - n))) >>> 0 : ((r << n) | (r >>> (bits - n))) & m;
        const c = r & 1;
        f = (f & ~(CF | OF)) | c | ((((r >>> top) & 1) ^ c) ? OF : 0);
        break;
      }
      case 1: { // ROR
        const n = count % bits;
        if (n) r = sz === 2 ? ((r >>> n) | (r << (bits - n))) >>> 0 : ((r >>> n) | (r << (bits - n))) & m;
        const c = (r >>> top) & 1;
        f = (f & ~(CF | OF)) | c | ((c ^ ((r >>> (top - 1)) & 1)) ? OF : 0);
        break;
      }
      case 2: { // RCL
        let c = f & CF;
        const n = sz === 0 ? count % 9 : sz === 1 ? count % 17 : count;
        for (let i = 0; i < n; i++) {
          const out = (r >>> top) & 1;
          r = sz === 2 ? ((r << 1) | c) >>> 0 : ((r << 1) | c) & m;
          c = out;
        }
        f = (f & ~(CF | OF)) | c | ((((r >>> top) & 1) ^ c) ? OF : 0);
        break;
      }
      case 3: { // RCR
        let c = f & CF;
        const n = sz === 0 ? count % 9 : sz === 1 ? count % 17 : count;
        for (let i = 0; i < n; i++) {
          const out = r & 1;
          r = sz === 2 ? ((r >>> 1) | (c << top)) >>> 0 : (r >>> 1) | (c << top);
          c = out;
        }
        f = (f & ~(CF | OF)) | c | ((((r >>> top) & 1) ^ ((r >>> (top - 1)) & 1)) ? OF : 0);
        break;
      }
      case 4: case 6: { // SHL
        let c;
        if (count <= bits) {
          c = (r >>> (bits - count)) & 1;
          r = count === bits ? 0 : sz === 2 ? (r << count) >>> 0 : (r << count) & m;
        } else { c = 0; r = 0; }
        f = (f & ~ARITH) | c | this.szp(r, sz) | ((((r >>> top) & 1) ^ c) ? OF : 0);
        break;
      }
      case 5: { // SHR
        let c;
        if (count <= bits) { c = (r >>> (count - 1)) & 1; r = count === bits ? 0 : r >>> count; } else { c = 0; r = 0; }
        f = (f & ~ARITH) | c | this.szp(r, sz) | (count === 1 && (v >>> top) & 1 ? OF : 0);
        break;
      }
      default: { // SAR
        const sv = sz === 0 ? (v << 24) >> 24 : sz === 1 ? (v << 16) >> 16 : v | 0;
        const n = count >= bits ? bits - 1 : count;
        const c = count >= bits ? (sv < 0 ? 1 : 0) : (sv >> (n - 1)) & 1;
        r = sz === 2 ? (sv >> n) >>> 0 : (sv >> n) & m;
        f = (f & ~ARITH) | c | this.szp(r, sz);
      }
    }
    if (op >= 4) f |= 0; // AF is left clear by the shifts here (undefined on the real CPUs)
    this.flags = f;
    return sz === 2 ? r | 0 : r;
  }

  // ---------------------------------------------------------------- interrupts
  // through the real-mode interrupt table (at the IDT's base, 0 unless LIDT moved it)
  interrupt(n) {
    const t = this.idtBase + n * 4;
    const ip = this.rb(t) | (this.rb(t + 1) << 8);
    const cs = this.rb(t + 2) | (this.rb(t + 3) << 8);
    this.push16(this.flags);
    this.push16(this.s[CS]);
    this.push16(this.ip);
    this.flags &= this.level === 2 ? ~(IF | TF | 0x40000) : ~(IF | TF);
    this.setSeg(CS, cs);
    this.ip = ip;
    this.cycles += this.t.int;
  }

  // ---------------------------------------------------------------- running
  // one instruction (or a waiting interrupt taken, or a few rounds of a REP string)
  step() {
    if (this.intr && !this.inhibit && (this.flags & IF)) {
      const v = this.pic.ack();
      if (v >= 0) {
        this.halted = false;
        this.interrupt(v);
        return;
      }
    }
    this.inhibit = false;
    if (this.halted) { this.cycles += 4; return; }
    const tf = this.trapFlags;
    if (tf !== null && !this.resume) {
      const pc = (this.base[CS] + this.ip) & this.amask;
      if (pc < tf.length && tf[pc] !== 0 && this.onTrap !== null && this.onTrap(pc)) return;
    }
    this.resume = false;
    const trap = this.flags & TF;
    try {
      this.exec();
    } catch (e) {
      this.fault(e);
      return;
    }
    this.instructions++;
    if (trap && !this.resume) this.interrupt(1);
  }

  // steps (as step() does them) until the cycles reach `stop` or the CPU halts, in one loop
  // for speed. It also stops straight after a step that took no time (true is returned for
  // that: a trap that skipped its instruction, say), and after a trap or a callback (which
  // can end the frame for a debugger, or change the machine).
  run(stop) {
    let n = 0; // the instructions done, counted here and added up as run() leaves
    try {
      while (this.cycles < stop && !this.halted) {
        const c = this.cycles;
        if (this.intr && !this.inhibit && (this.flags & IF)) {
          const v = this.pic.ack();
          if (v >= 0) {
            this.interrupt(v);
            continue;
          }
        }
        this.inhibit = false;
        const tf = this.trapFlags;
        if (tf !== null && !this.resume) {
          const pc = (this.base[CS] + this.ip) & this.amask;
          if (pc < tf.length && tf[pc] !== 0 && this.onTrap !== null) {
            if (this.onTrap(pc)) return this.cycles === c;
            // the instruction runs, then the loop is left (below)
            this.left = true;
          }
        }
        this.resume = false;
        const trap = this.flags & TF;
        try {
          this.exec();
        } catch (e) {
          this.fault(e);
          if (this.left) { this.left = false; return false; }
          continue;
        }
        n++;
        if (trap && !this.resume) this.interrupt(1);
        if (this.cycles === c) return true;
        if (this.left) { this.left = false; return false; }
      }
      return false;
    } finally {
      this.instructions += n;
    }
  }

  // the instruction exec() was running faulted (anything else thrown goes on up): it is
  // taken back to its start and the fault's interrupt taken
  fault(e) {
    if (!(e instanceof CpuFault)) { this.left = false; throw e; }
    this.ip = this.ip0;
    if (!this.faultKeepsRegs) this.r[ESP] = this.sp0;
    this.faultKeepsRegs = false;
    this.halted = false;
    this.resume = false;
    this.interrupt(e.n);
  }

  exec() {
    const ip0 = this.ip;
    this.ip0 = ip0;
    this.sp0 = this.r[ESP] | 0; // (as int32, which needs no box)
    this.seg = -1;
    this.rep = 0;
    // the quick fetch's end (fb): none when the instruction could reach past the RAM
    const end = ip0 + this.maxLen, ipEnd = end < this.ipCap ? end : this.ipCap;
    this.ipEnd = this.csBase + ipEnd <= 0xa0000 ? ipEnd : 0;

    let os = 0, as = 0, op = this.fb(), lock = false;
    // the prefixes (most instructions have none, and prefix[] says so at once)
    const prefix = this.prefix;
    while (prefix[op] !== 0) {
      switch (op) {
        case 0x26: this.seg = ES; break;
        case 0x2e: this.seg = CS; break;
        case 0x36: this.seg = SS; break;
        case 0x3e: this.seg = DS; break;
        case 0x64: this.seg = FS; break;
        case 0x65: this.seg = GS; break;
        case 0x66: os = 1; break;
        case 0x67: as = 1; break;
        case 0xf0: lock = true; break;
        default: this.rep = op; // F2h, F3h
      }
      op = this.fb();
    }
    this.os = os;
    this.as = as;
    if (lock && this.level && !this.lockable(op)) throw new CpuFault(6);
    const osz = os ? 2 : 1; // the operand size for word instructions
    const t = this.t;
    const r = this.r;

    if (op < 0x40 && (op & 7) < 6) {
      // the eight ALU operations in their six forms
      const kind = op >> 3, form = op & 7;
      let sz, a, b, res;
      switch (form) {
        case 0: case 1:
          sz = form === 0 ? 0 : osz;
          this.modrm();
          // (registers and memory each their own way, without getE and setE)
          if (this.mod === 3) {
            const d = this.rm;
            if (sz === 2) { res = this.alu32(kind, r[d] | 0, r[this.reg] | 0); if (kind !== 7) r[d] = res; }
            else { res = this.alu(kind, this.getR(sz, d), this.getR(sz, this.reg), sz); if (kind !== 7) this.setR(sz, d, res); }
            this.cycles += t.rr;
            return;
          }
          res = sz === 2 ? this.alu32(kind, this.rd32i(this.eseg, this.eoff), r[this.reg] | 0) : this.alu(kind, this.rdm(sz, this.eseg, this.eoff), this.getR(sz, this.reg), sz);
          if (kind !== 7) this.wrm(sz, this.eseg, this.eoff, res);
          this.cycles += t.mr;
          return;
        case 2: case 3:
          sz = form === 2 ? 0 : osz;
          this.modrm();
          if (this.mod === 3) {
            if (sz === 2) { res = this.alu32(kind, r[this.reg] | 0, r[this.rm] | 0); if (kind !== 7) r[this.reg] = res; }
            else { res = this.alu(kind, this.getR(sz, this.reg), this.getR(sz, this.rm), sz); if (kind !== 7) this.setR(sz, this.reg, res); }
            this.cycles += t.rr;
            return;
          }
          res = sz === 2 ? this.alu32(kind, r[this.reg] | 0, this.rd32i(this.eseg, this.eoff)) : this.alu(kind, this.getR(sz, this.reg), this.rdm(sz, this.eseg, this.eoff), sz);
          if (kind !== 7) this.setR(sz, this.reg, res);
          this.cycles += t.rm;
          return;
        default:
          sz = form === 4 ? 0 : osz;
          b = this.fimm(sz);
          res = this.alu(kind, this.getR(sz, 0), b, sz);
          if (kind !== 7) this.setR(sz, 0, res);
          this.cycles += t.imm;
          return;
      }
    }

    switch (op) {
      case 0x06: this.pushv(this.s[ES]); this.cycles += t.push; return;
      case 0x0e: this.pushv(this.s[CS]); this.cycles += t.push; return;
      case 0x16: this.pushv(this.s[SS]); this.cycles += t.push; return;
      case 0x1e: this.pushv(this.s[DS]); this.cycles += t.push; return;
      case 0x07: this.setSeg(ES, this.popSeg()); this.cycles += t.pop; return;
      case 0x17: this.setSeg(SS, this.popSeg()); this.inhibit = true; this.cycles += t.pop; return;
      case 0x1f: this.setSeg(DS, this.popSeg()); this.cycles += t.pop; return;
      case 0x0f: this.exec0f(osz); return;
      case 0x27: this.daa(); return;
      case 0x2f: this.das(); return;
      case 0x37: this.aaa(); return;
      case 0x3f: this.aas(); return;

      case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: case 0x45: case 0x46: case 0x47:
        if (osz === 2) r[op & 7] = this.inc(r[op & 7] | 0, 2); else this.set16(op & 7, this.inc(r[op & 7] & 0xffff, 1));
        this.cycles += t.rr; return;
      case 0x48: case 0x49: case 0x4a: case 0x4b: case 0x4c: case 0x4d: case 0x4e: case 0x4f:
        if (osz === 2) r[op & 7] = this.dec(r[op & 7] | 0, 2); else this.set16(op & 7, this.dec(r[op & 7] & 0xffff, 1));
        this.cycles += t.rr; return;
      case 0x50: case 0x51: case 0x52: case 0x53: case 0x54: case 0x55: case 0x56: case 0x57:
        this.pushv(this.getR(osz, op & 7)); this.cycles += t.push; return;
      case 0x58: case 0x59: case 0x5a: case 0x5b: case 0x5c: case 0x5d: case 0x5e: case 0x5f:
        this.setR(osz, op & 7, this.popv()); this.cycles += t.pop; return;

      case 0x60: { // PUSHA
        const sp = r[ESP];
        for (let i = 0; i < 8; i++) this.pushv(i === ESP ? (os ? sp : sp & 0xffff) : this.getR(osz, i));
        this.cycles += t.pusha;
        return;
      }
      case 0x61: // POPA
        for (let i = 7; i >= 0; i--) {
          const v = this.popv();
          if (i !== ESP) this.setR(osz, i, v);
          else if (os) r[ESP] = (v & 0xffff0000) | (r[ESP] & 0xffff); // POPAD keeps the popped ESP's high half
        }
        this.cycles += t.popa;
        return;
      case 0x62: { // BOUND
        this.modrm(); this.memOnly();
        let lo, hi, v;
        if (os) { lo = this.rd32(this.eseg, this.eoff) | 0; hi = this.rd32(this.eseg, (this.eoff + 4) & (this.as ? 0xffffffff : 0xffff)) | 0; v = r[this.reg] | 0; }
        else { lo = (this.rd16(this.eseg, this.eoff) << 16) >> 16; hi = (this.rd16(this.eseg, (this.eoff + 2) & (this.as ? 0xffffffff : 0xffff)) << 16) >> 16; v = (r[this.reg] << 16) >> 16; }
        this.cycles += t.bound;
        if (v < lo || v > hi) throw new CpuFault(5);
        return;
      }
      case 0x68: this.pushv(this.fimm(osz)); this.cycles += t.push; return;
      case 0x6a: this.pushv(this.fs8() & MASK[osz]); this.cycles += t.push; return;
      case 0x69: case 0x6b: { // IMUL r, r/m, imm
        this.modrm();
        const a = this.getE(osz);
        const b = op === 0x69 ? this.fimm(osz) : this.fs8();
        this.setR(osz, this.reg, this.imul2(a, b, osz));
        this.cycles += osz === 2 ? t.mul32 : t.mul16;
        return;
      }
      case 0x6c: case 0x6d: case 0x6e: case 0x6f: this.string(op, osz); return;

      case 0x70: case 0x71: case 0x72: case 0x73: case 0x74: case 0x75: case 0x76: case 0x77:
      case 0x78: case 0x79: case 0x7a: case 0x7b: case 0x7c: case 0x7d: case 0x7e: case 0x7f: {
        const d = this.fs8();
        if (this.cond(op & 15)) { this.jump(this.ip + d); this.cycles += t.jcc; } else this.cycles += t.jccn;
        return;
      }

      case 0x80: case 0x81: case 0x82: case 0x83: { // the ALU with an immediate
        const sz = op & 1 ? osz : 0;
        this.modrm();
        if (sz === 2) { // (as int32s: see alu)
          const a = this.getE32();
          const res = this.alu32(this.reg, a, op === 0x83 ? this.fs8() : this.fdi());
          if (this.reg !== 7) { if (this.mod === 3) r[this.rm] = res; else this.wr32(this.eseg, this.eoff, res); }
          this.cycles += this.mod === 3 ? t.rr : t.mr;
          return;
        }
        const a = this.getE(sz);
        const b = op === 0x83 ? this.fs8() & MASK[sz] : this.fimm(sz);
        const res = this.alu(this.reg, a, b, sz);
        if (this.reg !== 7) this.setE(sz, res);
        this.cycles += this.mod === 3 ? t.rr : t.mr;
        return;
      }
      case 0x84: case 0x85: {
        const sz = op & 1 ? osz : 0;
        this.modrm();
        this.alu(4, this.getE(sz), this.getR(sz, this.reg), sz);
        this.cycles += this.mod === 3 ? t.rr : t.rm;
        return;
      }
      case 0x86: case 0x87: {
        const sz = op & 1 ? osz : 0;
        this.modrm();
        const a = this.getE(sz), b = this.getR(sz, this.reg);
        this.setE(sz, b); this.setR(sz, this.reg, a);
        this.cycles += t.xchg;
        return;
      }
      case 0x88: case 0x89: { // MOV r/m, r
        const sz = op & 1 ? osz : 0;
        this.modrm();
        if (this.mod === 3) { if (sz === 2) r[this.rm] = r[this.reg]; else this.setR(sz, this.rm, this.getR(sz, this.reg)); this.cycles += t.rr; return; }
        if (sz === 0) this.wr8(this.eseg, this.eoff, this.getR(0, this.reg)); else if (sz === 1) this.wr16(this.eseg, this.eoff, r[this.reg] & 0xffff); else this.wr32(this.eseg, this.eoff, r[this.reg] | 0);
        this.cycles += t.store;
        return;
      }
      case 0x8a: case 0x8b: { // MOV r, r/m
        const sz = op & 1 ? osz : 0;
        this.modrm();
        if (this.mod === 3) { if (sz === 2) r[this.reg] = r[this.rm]; else this.setR(sz, this.reg, this.getR(sz, this.rm)); this.cycles += t.rr; return; }
        if (sz === 0) this.set8(this.reg, this.rd8(this.eseg, this.eoff));
        else if (sz === 1) this.set16(this.reg, this.rd16(this.eseg, this.eoff));
        else r[this.reg] = this.rd32i(this.eseg, this.eoff);
        this.cycles += t.load;
        return;
      }
      case 0x8c: // MOV r/m, sreg
        this.modrm();
        if (this.reg > (this.level ? 5 : 3)) throw new CpuFault(6);
        if (this.mod === 3) this.setR(osz, this.rm, this.s[this.reg]);
        else this.wr16(this.eseg, this.eoff, this.s[this.reg]);
        this.cycles += t.sreg;
        return;
      case 0x8d: // LEA
        this.modrm(); this.memOnly();
        this.setR(osz, this.reg, this.eoff);
        this.cycles += t.lea;
        return;
      case 0x8e: { // MOV sreg, r/m
        this.modrm();
        if (this.reg === CS || this.reg > (this.level ? 5 : 3)) throw new CpuFault(6);
        this.setSeg(this.reg, this.getE(1));
        if (this.reg === SS) this.inhibit = true;
        this.cycles += t.sreg;
        return;
      }
      case 0x8f: { // POP r/m: SP moves before the address is worked out
        const v = this.popv();
        const sp = r[ESP];
        try {
          this.modrm();
          if (this.reg !== 0) throw new CpuFault(6);
          this.setE(osz, v);
        } catch (e) { r[ESP] = sp; if (this.level === 0 && e.n === 13) this.faultKeepsRegs = true; throw e; }
        this.cycles += t.popm;
        return;
      }

      case 0x90:
        this.cycles += t.misc; return;
      case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: {
        const a = this.getR(osz, 0);
        this.setR(osz, 0, this.getR(osz, op & 7));
        this.setR(osz, op & 7, a);
        this.cycles += t.xchg;
        return;
      }
      case 0x98: // CBW, CWDE
        if (os) r[EAX] = (r[EAX] << 16) >> 16; else this.set16(EAX, (r[EAX] << 24) >> 24);
        this.cycles += t.misc; return;
      case 0x99: // CWD, CDQ
        if (os) r[EDX] = r[EAX] & 0x80000000 ? 0xffffffff : 0; else this.set16(EDX, r[EAX] & 0x8000 ? 0xffff : 0);
        this.cycles += t.misc; return;
      case 0x9a: { // CALL far
        const ip = this.fimm(osz), cs = this.fw();
        this.pushv(this.s[CS]); this.pushv(this.ip);
        this.farJump(cs, ip);
        this.cycles += t.callfar;
        return;
      }
      case 0x9b: this.cycles += t.misc; return; // WAIT: no FPU to wait for
      case 0x9c: // PUSHF
        if (os) this.push32(this.pushedFlags()); else this.push16(this.flags);
        this.cycles += t.pushf; return;
      case 0x9d: // POPF
        if (os) this.setFlags32(this.pop32()); else this.setFlags16(this.pop16());
        this.cycles += t.popf; return;
      case 0x9e: this.flags = (this.flags & ~(SF | ZF | AF | PF | CF)) | (this.getR(0, 4) & (SF | ZF | AF | PF | CF)); this.cycles += t.flag; return;
      case 0x9f: this.set8(4, (this.flags & 0xd7) | 2); this.cycles += t.flag; return;

      case 0xa0: case 0xa1: case 0xa2: case 0xa3: { // MOV with an address
        const sz = op & 1 ? osz : 0;
        const off = as ? this.fd() : this.fw();
        const seg = this.seg >= 0 ? this.seg : DS;
        if (op < 0xa2) {
          if (sz === 2) r[EAX] = this.rd32i(seg, off); else this.setR(sz, 0, this.rdm(sz, seg, off));
          this.cycles += t.load;
        } else {
          if (sz === 2) this.wr32(seg, off, r[EAX] | 0); else this.wrm(sz, seg, off, this.getR(sz, 0));
          this.cycles += t.store;
        }
        return;
      }
      case 0xa4: case 0xa5: case 0xa6: case 0xa7: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf:
        this.string(op, osz); return;
      case 0xa8: this.alu(4, this.getR(0, 0), this.fb(), 0); this.cycles += t.imm; return;
      case 0xa9: this.alu(4, this.getR(osz, 0), this.fimm(osz), osz); this.cycles += t.imm; return;

      case 0xb0: case 0xb1: case 0xb2: case 0xb3: case 0xb4: case 0xb5: case 0xb6: case 0xb7:
        this.set8(op & 7, this.fb()); this.cycles += t.imm; return;
      case 0xb8: case 0xb9: case 0xba: case 0xbb: case 0xbc: case 0xbd: case 0xbe: case 0xbf:
        this.setR(osz, op & 7, this.fimm(osz)); this.cycles += t.imm; return;

      case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
        const sz = op & 1 ? osz : 0;
        this.modrm();
        const v = sz === 2 ? this.getE32() : this.getE(sz);
        const n = op < 0xd0 ? this.fb() : op < 0xd2 ? 1 : r[ECX] & 0xff;
        this.setE(sz, this.shift(this.reg, v, n, sz));
        this.cycles += (this.mod === 3 ? t.shift : t.shiftm) + (this.level === 0 ? n & 31 : 0);
        return;
      }
      case 0xc2: { const n = this.fw(); this.farIp(this.popv()); this.set16(ESP, r[ESP] + n); this.cycles += t.ret; return; }
      case 0xc3: this.farIp(this.popv()); this.cycles += t.ret; return;
      case 0xc4: case 0xc5: this.loadPtr(op === 0xc4 ? ES : DS, osz); return;
      case 0xc6: case 0xc7: {
        const sz = op & 1 ? osz : 0;
        this.modrm();
        if (this.reg !== 0) throw new CpuFault(6);
        this.setE(sz, this.fimm(sz));
        this.cycles += t.store;
        return;
      }
      case 0xc8: this.enter(); return;
      case 0xc9: // LEAVE
        this.set16(ESP, r[EBP]);
        this.setR(osz, EBP, this.popv());
        this.cycles += t.leave; return;
      case 0xca: { const n = this.fw(); const ip = this.popv(); const cs = this.popv(); this.farJump(cs, ip); this.set16(ESP, r[ESP] + n); this.cycles += t.retf; return; }
      case 0xcb: { const ip = this.popv(); const cs = this.popv(); this.farJump(cs, ip); this.cycles += t.retf; return; }
      case 0xcc: this.interrupt(3); return;
      case 0xcd: { const n = this.fb(); this.interrupt(n); return; }
      case 0xce: if (this.flags & OF) this.interrupt(4); else this.cycles += t.misc; return;
      case 0xcf: { // IRET
        const ip = this.popv(), cs = this.popv(), f = this.popv();
        this.farJump(cs, ip);
        if (os) this.setFlags32(f); else this.setFlags16(f);
        this.cycles += t.iret;
        return;
      }

      case 0xd4: { // AAM
        const n = this.fb();
        if (n === 0) throw new CpuFault(0);
        const al = r[EAX] & 0xff;
        this.set16(EAX, (Math.floor(al / n) << 8) | (al % n));
        this.flags = (this.flags & ~ARITH) | this.szp(al % n, 0);
        this.cycles += t.aam;
        return;
      }
      case 0xd5: { // AAD
        const n = this.fb();
        const res = this.alu(0, r[EAX] & 0xff, (((r[EAX] >> 8) & 0xff) * n) & 0xff, 0);
        this.set16(EAX, res);
        this.cycles += t.aad;
        return;
      }
      case 0xd6: this.set8(0, this.flags & CF ? 0xff : 0); this.cycles += t.misc; return; // SALC
      case 0xd7: { // XLAT
        const off = as ? (r[EBX] + (r[EAX] & 0xff)) >>> 0 : (r[EBX] + (r[EAX] & 0xff)) & 0xffff;
        this.set8(0, this.rd8(this.seg >= 0 ? this.seg : DS, off));
        this.cycles += t.xlat;
        return;
      }
      case 0xd8: case 0xd9: case 0xda: case 0xdb: case 0xdc: case 0xdd: case 0xde: case 0xdf:
        this.modrm(); // ESC: no FPU, nothing happens (but its operand's address is checked)
        if (this.mod !== 3 && this.eoff > 0xfffe) this.check(this.eseg, this.eoff, 2);
        this.cycles += t.misc;
        return;

      case 0xe0: case 0xe1: case 0xe2: { // LOOPNZ, LOOPZ, LOOP
        const d = this.fs8();
        let c;
        if (as) { c = r[ECX] = r[ECX] - 1; } else { c = (r[ECX] - 1) & 0xffff; this.set16(ECX, c); }
        const go = c !== 0 && (op === 0xe2 || (op === 0xe1) === !!(this.flags & ZF));
        if (go) this.jump(this.ip + d);
        this.cycles += t.loop;
        return;
      }
      case 0xe3: { // JCXZ
        const d = this.fs8();
        if ((as ? r[ECX] : r[ECX] & 0xffff) === 0) { this.jump(this.ip + d); this.cycles += t.jcc; } else this.cycles += t.jccn;
        return;
      }
      case 0xe4: this.set8(0, this.portIn(this.fb(), 0)); this.cycles += t.io; return;
      case 0xe5: this.setR(osz, 0, this.portIn(this.fb(), osz)); this.cycles += t.io; return;
      case 0xe6: this.portOut(this.fb(), r[EAX] & 0xff, 0); this.cycles += t.io; return;
      case 0xe7: this.portOut(this.fb(), this.getR(osz, 0), osz); this.cycles += t.io; return;
      case 0xec: this.set8(0, this.portIn(r[EDX] & 0xffff, 0)); this.cycles += t.io; return;
      case 0xed: this.setR(osz, 0, this.portIn(r[EDX] & 0xffff, osz)); this.cycles += t.io; return;
      case 0xee: this.portOut(r[EDX] & 0xffff, r[EAX] & 0xff, 0); this.cycles += t.io; return;
      case 0xef: this.portOut(r[EDX] & 0xffff, this.getR(osz, 0), osz); this.cycles += t.io; return;
      case 0xe8: { // CALL near
        const d = this.fimm(osz);
        this.pushv(this.ip);
        this.jump(this.ip + (os ? d | 0 : (d << 16) >> 16));
        this.cycles += t.call;
        return;
      }
      case 0xe9: { const d = this.fimm(osz); this.jump(this.ip + (os ? d | 0 : (d << 16) >> 16)); this.cycles += t.jmp; return; }
      case 0xea: { const ip = this.fimm(osz), cs = this.fw(); this.farJump(cs, ip); this.cycles += t.jmpfar; return; }
      case 0xeb: { const d = this.fs8(); this.jump(this.ip + d); this.cycles += t.jmp; return; }

      case 0xf1: if (this.level) { this.interrupt(1); return; } throw new CpuFault(6);
      case 0xf4: this.halted = true; this.cycles += t.hlt; return;
      case 0xf5: this.flags ^= CF; this.cycles += t.flag; return;
      case 0xf6: case 0xf7: this.group3(op & 1 ? osz : 0); return;
      case 0xf8: this.flags &= ~CF; this.cycles += t.flag; return;
      case 0xf9: this.flags |= CF; this.cycles += t.flag; return;
      case 0xfa: this.flags &= ~IF; this.cycles += t.flag; return;
      case 0xfb: if (!(this.flags & IF)) this.inhibit = true; this.flags |= IF; this.cycles += t.flag; return;
      case 0xfc: this.flags &= ~DF; this.cycles += t.flag; return;
      case 0xfd: this.flags |= DF; this.cycles += t.flag; return;
      case 0xfe: {
        this.modrm();
        if (this.reg === 0) this.setE(0, this.inc(this.getE(0), 0));
        else if (this.reg === 1) this.setE(0, this.dec(this.getE(0), 0));
        else if (this.reg === 7 && this.mod === 0 && this.rm === 0 && !this.as && this.onCallback !== null) {
          // the BIOS's and DOS's way back to JavaScript: FE 38 nn nn
          const n = this.fw();
          this.onCallback(n);
        } else throw new CpuFault(6);
        this.cycles += this.mod === 3 ? t.rr : t.mr;
        return;
      }
      case 0xff: this.group5(osz); return;
    }
    throw new CpuFault(6);
  }

  // LOCK is only allowed (on the 386 and 486) before these, with a memory operand
  lockable(op) {
    const peek = (n) => this.rb(this.base[CS] + ((this.ip + n) & 0xffff));
    let m = peek(0);
    if (op === 0x0f) {
      const op2 = m;
      m = peek(1);
      if (m >= 0xc0) return false;
      const reg = (m >> 3) & 7;
      return op2 === 0xab || op2 === 0xb3 || op2 === 0xbb || (op2 === 0xba && reg >= 5) || op2 === 0xb0 || op2 === 0xb1 || op2 === 0xc0 || op2 === 0xc1;
    }
    if (m >= 0xc0) return false;
    const reg = (m >> 3) & 7;
    if (op < 0x40) return (op & 7) < 2 && (op >> 3) !== 7;
    if (op >= 0x80 && op <= 0x83) return reg !== 7;
    if (op === 0x86 || op === 0x87) return true;
    if (op === 0xf6 || op === 0xf7) return reg === 2 || reg === 3;
    if (op === 0xfe || op === 0xff) return reg < 2;
    return false;
  }

  // a jump within the code segment
  jump(ip) {
    if (this.os) {
      ip >>>= 0;
      if (ip > 0xffff) throw new CpuFault(13);
      this.ip = ip;
    } else this.ip = ip & 0xffff;
  }

  farJump(cs, ip) {
    if (this.os && ip > 0xffff) throw new CpuFault(13);
    this.setSeg(CS, cs);
    this.ip = ip & 0xffff;
  }

  farIp(ip) {
    if (this.os && ip > 0xffff) throw new CpuFault(13);
    this.ip = ip & 0xffff;
  }

  portIn(port, sz) {
    if (this.io === null) return MASK[sz];
    if (sz === 0) return this.io.portIn(port) & 0xff;
    if (sz === 1) return (this.io.portIn(port) | (this.io.portIn((port + 1) & 0xffff) << 8)) & 0xffff;
    return (this.io.portIn(port) | (this.io.portIn((port + 1) & 0xffff) << 8) | (this.io.portIn((port + 2) & 0xffff) << 16) | (this.io.portIn((port + 3) & 0xffff) << 24)) >>> 0;
  }

  portOut(port, v, sz) {
    if (this.io === null) return;
    if (sz === 1 && this.io.portOut16 && this.io.portOut16(port, v & 0xffff)) return;
    this.io.portOut(port, v & 0xff);
    if (sz >= 1) this.io.portOut((port + 1) & 0xffff, (v >> 8) & 0xff);
    if (sz === 2) { this.io.portOut((port + 2) & 0xffff, (v >> 16) & 0xff); this.io.portOut((port + 3) & 0xffff, (v >>> 24) & 0xff); }
  }

  loadPtr(seg, osz) {
    this.modrm(); this.memOnly();
    const off = this.rdm(osz, this.eseg, this.eoff);
    const sel = this.rd16(this.eseg, (this.eoff + SIZE[osz]) & (this.as ? 0xffffffff : 0xffff));
    this.setR(osz, this.reg, off);
    this.setSeg(seg, sel);
    if (seg === SS) this.inhibit = true;
    this.cycles += this.t.lptr;
  }

  enter() {
    const size = this.fw();
    const level = this.fb() & 31;
    const os = this.os, r = this.r;
    this.pushv(os ? r[EBP] : r[EBP] & 0xffff);
    const frame = r[ESP] & 0xffff;
    if (level > 0) {
      let bp = r[EBP] & 0xffff;
      for (let i = 1; i < level; i++) {
        bp = (bp - (os ? 4 : 2)) & 0xffff;
        this.pushv(os ? this.rd32(SS, bp) : this.rd16(SS, bp));
      }
      this.pushv(frame);
    }
    if (os) r[EBP] = frame; else this.set16(EBP, frame);
    this.set16(ESP, (r[ESP] - size) & 0xffff);
    this.cycles += this.t.enter + level * 4;
  }

  // ---------------------------------------------------------------- BCD
  daa() {
    const al = this.r[EAX] & 0xff, cf = this.flags & CF;
    let v = al, f = this.flags & ~ARITH;
    if ((al & 0xf) > 9 || this.flags & AF) { v += 6; f |= AF; if (v > 0xff) f |= CF; }
    if (al > 0x99 || cf) { v += 0x60; f |= CF; }
    v &= 0xff;
    this.set8(0, v);
    this.flags = f | this.szp(v, 0) | ((~al & v & 0x80) ? OF : 0);
    this.cycles += this.t.bcd;
  }

  das() {
    const al = this.r[EAX] & 0xff, cf = this.flags & CF;
    let v = al, f = this.flags & ~ARITH;
    if ((al & 0xf) > 9 || this.flags & AF) { v -= 6; f |= AF; if (v < 0) f |= CF; }
    if (al > 0x99 || cf) { v -= 0x60; f |= CF; }
    v &= 0xff;
    this.set8(0, v);
    this.flags = f | this.szp(v, 0) | ((al & ~v & 0x80) ? OF : 0);
    this.cycles += this.t.bcd;
  }

  aaa() {
    let ax = this.r[EAX] & 0xffff, f = this.flags & ~ARITH;
    if ((ax & 0xf) > 9 || this.flags & AF) { ax += 0x106; f |= AF | CF; }
    ax &= 0xff0f;
    this.set16(EAX, ax);
    this.flags = f | this.szp(ax & 0xff, 0);
    this.cycles += this.t.bcd;
  }

  aas() {
    let ax = this.r[EAX] & 0xffff, f = this.flags & ~ARITH;
    if ((ax & 0xf) > 9 || this.flags & AF) { ax = (ax - 6) & 0xffff; ax = (ax - 0x100) & 0xffff; f |= AF | CF; }
    ax &= 0xff0f;
    this.set16(EAX, ax);
    this.flags = f | this.szp(ax & 0xff, 0);
    this.cycles += this.t.bcd;
  }

  // ---------------------------------------------------------------- multiply and divide
  // two- and three-operand IMUL: the low half, CF and OF if it didn't fit
  imul2(a, b, sz) {
    let res, over;
    if (sz === 1) {
      const p = ((a << 16) >> 16) * ((b << 16) >> 16);
      res = p & 0xffff;
      over = p !== ((res << 16) >> 16);
      if (this.level === 0) {
        // the 286 sets SF, ZF and PF from the high half of the product
        this.flags = (this.flags & ~ARITH) | (over ? CF | OF : 0) | this.szp((p >> 16) & 0xffff, 1);
        return res;
      }
    } else {
      const p = (a | 0) * (b | 0);
      res = Math.imul(a, b) >>> 0;
      over = p < -0x80000000 || p > 0x7fffffff;
    }
    this.flags = (this.flags & ~ARITH) | (over ? CF | OF : 0) | this.szp(res, sz);
    return res;
  }

  group3(sz) {
    this.modrm();
    const t = this.t, r = this.r;
    switch (this.reg) {
      case 0: case 1: this.alu(4, this.getE(sz), this.fimm(sz), sz); this.cycles += t.rm; return;
      case 2: this.setE(sz, sz === 2 ? ~this.getE(sz) >>> 0 : ~this.getE(sz) & MASK[sz]); this.cycles += t.rr; return;
      case 3: { const v = this.getE(sz); this.setE(sz, this.alu(5, 0, v, sz)); this.cycles += t.rr; return; }
      case 4: case 5: { // MUL, IMUL
        const v = this.getE(sz), signed = this.reg === 5;
        let over;
        if (sz === 0) {
          const al = r[EAX] & 0xff;
          const p = signed ? ((al << 24) >> 24) * ((v << 24) >> 24) : al * v;
          this.set16(EAX, p);
          over = signed ? p !== ((p << 24) >> 24) : p > 0xff;
          this.flags = (this.flags & ~ARITH) | this.szp(p & 0xff, 0);
          this.cycles += t.mul8;
        } else if (sz === 1) {
          const ax = r[EAX] & 0xffff;
          const p = signed ? ((ax << 16) >> 16) * ((v << 16) >> 16) : ax * v;
          this.set16(EAX, p & 0xffff);
          this.set16(EDX, (p >> 16) & 0xffff);
          over = signed ? p !== ((p << 16) >> 16) : p > 0xffff;
          this.flags = (this.flags & ~ARITH) | this.szp(p & 0xffff, 1);
          this.cycles += t.mul16;
        } else {
          const lo = signed ? imul64(r[EAX], v) : mul64(r[EAX], v), hi = mulHigh;
          r[EAX] = lo; r[EDX] = hi;
          over = signed ? hi !== ((lo | 0) < 0 ? 0xffffffff : 0) : hi !== 0;
          this.flags = (this.flags & ~ARITH) | this.szp(lo, 2);
          this.cycles += t.mul32;
        }
        if (over) this.flags |= CF | OF;
        return;
      }
      case 6: case 7: { // DIV, IDIV
        const v = this.getE(sz), signed = this.reg === 7;
        if (v === 0) throw new CpuFault(0);
        if (sz === 0) {
          const ax = r[EAX] & 0xffff;
          let q, rem;
          if (signed) {
            const n = (ax << 16) >> 16, d = (v << 24) >> 24;
            q = Math.trunc(n / d); rem = n - q * d;
            if (q > 127 || q < -128) throw new CpuFault(0);
          } else {
            q = Math.floor(ax / v); rem = ax % v;
            if (q > 0xff) throw new CpuFault(0);
          }
          this.set16(EAX, ((rem & 0xff) << 8) | (q & 0xff));
          this.cycles += signed ? t.idiv8 : t.div8;
        } else if (sz === 1) {
          const n0 = ((r[EDX] & 0xffff) << 16 | (r[EAX] & 0xffff)) >>> 0;
          let q, rem;
          if (signed) {
            const n = n0 | 0, d = (v << 16) >> 16;
            q = Math.trunc(n / d); rem = n - q * d;
            if (q > 32767 || q < -32768) throw new CpuFault(0);
          } else {
            q = Math.floor(n0 / v); rem = n0 - q * v;
            if (q > 0xffff) throw new CpuFault(0);
          }
          this.set16(EAX, q); this.set16(EDX, rem);
          this.cycles += signed ? t.idiv16 : t.div16;
        } else {
          let n = (BigInt(r[EDX]) << 32n) | BigInt(r[EAX]), d = BigInt(v), q, rem;
          if (signed) {
            n = BigInt.asIntN(64, n); d = BigInt.asIntN(32, d);
            q = n / d; rem = n % d;
            if (q > 0x7fffffffn || q < -0x80000000n) throw new CpuFault(0);
          } else {
            q = n / d; rem = n % d;
            if (q > 0xffffffffn) throw new CpuFault(0);
          }
          r[EAX] = Number(BigInt.asUintN(32, q)); r[EDX] = Number(BigInt.asUintN(32, rem));
          this.cycles += signed ? t.idiv32 : t.div32;
        }
        return;
      }
    }
  }

  group5(osz) {
    this.modrm();
    const t = this.t;
    switch (this.reg) {
      case 0: this.setE(osz, this.inc(this.getE(osz), osz)); this.cycles += this.mod === 3 ? t.rr : t.mr; return;
      case 1: this.setE(osz, this.dec(this.getE(osz), osz)); this.cycles += this.mod === 3 ? t.rr : t.mr; return;
      case 2: { const ip = this.getE(osz); this.pushv(this.ip); this.farIp(ip); this.cycles += t.call; return; }
      case 3: { // CALL far [m]
        this.memOnly();
        const ip = this.rdm(osz, this.eseg, this.eoff);
        const cs = this.rd16(this.eseg, (this.eoff + SIZE[osz]) & (this.as ? 0xffffffff : 0xffff));
        this.pushv(this.s[CS]); this.pushv(this.ip);
        this.farJump(cs, ip);
        this.cycles += t.callfar;
        return;
      }
      case 4: this.farIp(this.getE(osz)); this.cycles += t.jmp; return;
      case 5: { // JMP far [m]
        this.memOnly();
        const ip = this.rdm(osz, this.eseg, this.eoff);
        const cs = this.rd16(this.eseg, (this.eoff + SIZE[osz]) & (this.as ? 0xffffffff : 0xffff));
        this.farJump(cs, ip);
        this.cycles += t.jmpfar;
        return;
      }
      case 6: this.pushv(this.getE(osz)); this.cycles += t.pushm; return;
    }
    throw new CpuFault(6);
  }

  // ---------------------------------------------------------------- strings
  // MOVS CMPS STOS LODS SCAS INS OUTS, with REP: up to 64 rounds a step, then the
  // instruction runs again (so interrupts can come between)
  string(op, osz) {
    const sz = op & 1 ? osz : 0, n = SIZE[sz];
    const r = this.r, as = this.as, t = this.t;
    const amask = as ? 0xffffffff : 0xffff;
    const d = this.flags & DF ? -n : n;
    const src = this.seg >= 0 ? this.seg : DS;
    const rep = this.rep;
    const kind = op & 0xfe;
    let count = rep ? (as ? r[ECX] : r[ECX] & 0xffff) : 1;
    if (count === 0) { this.cycles += t.misc; return; }
    let rounds = 0;
    for (;;) {
      const si = as ? r[ESI] : r[ESI] & 0xffff, di = as ? r[EDI] : r[EDI] & 0xffff;
      let stop = false;
      let stage = 0; // which access is under way: 0 the first, 1 the second
      try {
        switch (kind) {
          case 0xa4: { const v = this.rdm(sz, src, si); stage = 1; this.wrm(sz, ES, di, v); this.setIndex(ESI, (si + d) & amask); this.setIndex(EDI, (di + d) & amask); this.cycles += t.movs; break; }
          case 0xa6: {
            const b = this.rdm(sz, ES, di); stage = 1; // ES:DI is read first
            const a = this.rdm(sz, src, si);
            this.alu(7, a, b, sz);
            this.setIndex(ESI, (si + d) & amask); this.setIndex(EDI, (di + d) & amask);
            if (rep) stop = (rep === 0xf3) !== !!(this.flags & ZF);
            this.cycles += t.cmps;
            break;
          }
          case 0xaa: this.wrm(sz, ES, di, this.getR(sz, 0)); this.setIndex(EDI, (di + d) & amask); this.cycles += t.stos; break;
          case 0xac: this.setR(sz, 0, this.rdm(sz, src, si)); this.setIndex(ESI, (si + d) & amask); this.cycles += t.lods; break;
          case 0xae: {
            this.alu(7, this.getR(sz, 0), this.rdm(sz, ES, di), sz);
            this.setIndex(EDI, (di + d) & amask);
            if (rep) stop = (rep === 0xf3) !== !!(this.flags & ZF);
            this.cycles += t.scas;
            break;
          }
          case 0x6c: this.wrm(sz, ES, di, this.portIn(r[EDX] & 0xffff, sz)); this.setIndex(EDI, (di + d) & amask); this.cycles += t.ins; break;
          case 0x6e: this.portOut(r[EDX] & 0xffff, this.rdm(sz, src, si), sz); this.setIndex(ESI, (si + d) & amask); this.cycles += t.outs; break;
        }
      } catch (e) {
        // on the 286, a word access at offset FFFFh faults after moving the pointers of the
        // accesses made so far (and REP's count)
        if (e instanceof CpuFault && this.level === 0) {
          const usesSI = kind === 0xa4 || kind === 0xa6 || kind === 0xac || kind === 0x6e;
          const usesDI = kind === 0xa4 || kind === 0xa6 || kind === 0xaa || kind === 0xae || kind === 0x6c;
          if (kind === 0xa6) { this.setIndex(EDI, (di + d) & amask); if (stage === 1) this.setIndex(ESI, (si + d) & amask); }
          else {
            if (usesSI) this.setIndex(ESI, (si + d) & amask);
            if (usesDI && (stage === 1 || !usesSI)) this.setIndex(EDI, (di + d) & amask);
          }
          // REP's count goes down too (this matches most of the 286's cases, not all)
          if (rep) { count = (count - 1) & 0xffff; if (as) r[ECX] = count; else this.set16(ECX, count); }
          this.faultKeepsRegs = true;
        }
        throw e;
      }
      if (!rep) return;
      count = (count - 1) >>> 0;
      if (as) r[ECX] = count; else this.set16(ECX, count);
      if (count === 0 || stop) return;
      if (++rounds === 64) {
        // more to do: run the instruction again next step
        this.ip = this.ip0;
        this.resume = true;
        return;
      }
    }
  }

  // SI or DI (i) after a string's round: all of it with a 32-bit address, else the low half
  setIndex(i, v) { if (this.as) this.r[i] = v; else this.set16(i, v); }

  // ---------------------------------------------------------------- 0F xx
  exec0f(osz) {
    const op = this.fb(), t = this.t, r = this.r, lv = this.level;
    switch (op) {
      case 0x00: throw new CpuFault(6); // SLDT and the rest: protected mode only
      case 0x01: {
        this.modrm();
        switch (this.reg) {
          case 0: case 1: { // SGDT, SIDT
            this.memOnly();
            const base = this.reg ? this.idtBase : this.gdtBase, limit = this.reg ? this.idtLimit : this.gdtLimit;
            this.wr16(this.eseg, this.eoff, limit);
            const hi = lv === 0 ? 0xff000000 : this.os ? 0 : 0;
            this.wr32(this.eseg, (this.eoff + 2) & (this.as ? 0xffffffff : 0xffff), lv === 0 ? (base & 0xffffff) | hi : this.os ? base : base & 0xffffff);
            this.cycles += t.store;
            return;
          }
          case 2: case 3: { // LGDT, LIDT
            this.memOnly();
            const limit = this.rd16(this.eseg, this.eoff);
            let base = this.rd32(this.eseg, (this.eoff + 2) & (this.as ? 0xffffffff : 0xffff));
            if (!this.os) base &= 0xffffff;
            if (this.reg === 2) { this.gdtBase = base; this.gdtLimit = limit; } else { this.idtBase = base; this.idtLimit = limit; }
            this.cycles += t.load;
            return;
          }
          case 4: // SMSW
            if (this.mod === 3) this.setR(osz, this.rm, lv === 0 ? this.cr0 & 0xffff : this.cr0); else this.wr16(this.eseg, this.eoff, this.cr0);
            this.cycles += t.misc;
            return;
          case 6: { // LMSW
            const v = this.getE(1);
            if (v & 1) throw new Error('PCEmu: LMSW would enter protected mode, which PCEmu does not have');
            this.cr0 = (this.cr0 & ~0xe) | (v & 0xe);
            this.cycles += t.misc;
            return;
          }
          case 7: if (lv === 2) { this.memOnly(); this.cycles += t.misc; return; } break; // INVLPG
        }
        throw new CpuFault(6);
      }
      case 0x06: this.cr0 &= ~8; this.cycles += t.misc; return; // CLTS
      case 0x08: case 0x09: if (lv === 2) { this.cycles += t.misc; return; } break; // INVD, WBINVD
      case 0x0b: throw new CpuFault(6); // UD2
    }
    if (lv === 0) throw new CpuFault(6);
    switch (op) {
      case 0x20: case 0x22: { // MOV r32, CRn / MOV CRn, r32
        const b = this.fb(), reg = (b >> 3) & 7, rm = b & 7;
        if (op === 0x20) {
          const v = reg === 0 ? this.cr0 : reg === 2 ? this.cr2 : reg === 3 ? this.cr3 : -1;
          if (v < 0) throw new CpuFault(6);
          r[rm] = v >>> 0;
        } else {
          const v = r[rm];
          if (reg === 0) {
            if (v & 1) throw new Error('PCEmu: MOV CR0 would enter protected mode, which PCEmu does not have');
            this.cr0 = v >>> 0;
          } else if (reg === 2) this.cr2 = v; else if (reg === 3) this.cr3 = v; else throw new CpuFault(6);
        }
        this.cycles += t.misc;
        return;
      }
      case 0x21: case 0x23: { // MOV with the debug registers
        const b = this.fb(), reg = (b >> 3) & 7, rm = b & 7;
        if (op === 0x21) r[rm] = this.dr[reg]; else this.dr[reg] = r[rm];
        this.cycles += t.misc;
        return;
      }
      case 0xa0: this.pushv(this.s[FS]); this.cycles += t.push; return;
      case 0xa1: this.setSeg(FS, this.popSeg()); this.cycles += t.pop; return;
      case 0xa8: this.pushv(this.s[GS]); this.cycles += t.push; return;
      case 0xa9: this.setSeg(GS, this.popSeg()); this.cycles += t.pop; return;
      case 0xa2: // CPUID (the later 486s)
        if (lv < 2) break;
        if (r[EAX] === 0) { r[EAX] = 1; r[EBX] = 0x756e6547; r[EDX] = 0x49656e69; r[ECX] = 0x6c65746e; }
        else { r[EAX] = 0x0480; r[EBX] = 0; r[ECX] = 0; r[EDX] = 0; }
        this.cycles += 14;
        return;
      case 0xa3: case 0xab: case 0xb3: case 0xbb: this.bitOp(op === 0xa3 ? 0 : op === 0xab ? 1 : op === 0xb3 ? 2 : 3, osz, false); return;
      case 0xba: {
        this.modrm();
        if (this.reg < 4) throw new CpuFault(6);
        this.bitOp(this.reg - 4, osz, true);
        return;
      }
      case 0xa4: case 0xa5: case 0xac: case 0xad: this.shiftDouble(op, osz); return;
      case 0xaf: this.modrm(); this.setR(osz, this.reg, this.imul2(this.getR(osz, this.reg), this.getE(osz), osz)); this.cycles += osz === 2 ? t.mul32 : t.mul16; return;
      case 0xb2: this.loadPtr(SS, osz); return;
      case 0xb4: this.loadPtr(FS, osz); return;
      case 0xb5: this.loadPtr(GS, osz); return;
      case 0xb6: case 0xb7: case 0xbe: case 0xbf: { // MOVZX, MOVSX
        this.modrm();
        const src = op & 1 ? 1 : 0;
        let v = this.getE(src);
        if (op >= 0xbe) v = src === 0 ? (v << 24) >> 24 : (v << 16) >> 16;
        this.setR(osz, this.reg, v);
        this.cycles += this.mod === 3 ? t.rr : t.load;
        return;
      }
      case 0xbc: case 0xbd: { // BSF, BSR
        this.modrm();
        const v = this.getE(osz) >>> 0;
        if (v === 0) { this.flags |= ZF; this.cycles += t.bsf; return; }
        let i;
        if (op === 0xbc) i = 31 - Math.clz32(v & -v); else i = 31 - Math.clz32(v);
        this.setR(osz, this.reg, i);
        this.flags = (this.flags & ~ZF);
        this.cycles += t.bsf;
        return;
      }
      case 0xb0: case 0xb1: { // CMPXCHG
        if (lv < 2) break;
        const sz = op & 1 ? osz : 0;
        this.modrm();
        const dst = this.getE(sz), acc = this.getR(sz, 0);
        this.alu(7, acc, dst, sz);
        if (this.flags & ZF) this.setE(sz, this.getR(sz, this.reg));
        else { this.setE(sz, dst); this.setR(sz, 0, dst); }
        this.cycles += 6;
        return;
      }
      case 0xc0: case 0xc1: { // XADD
        if (lv < 2) break;
        const sz = op & 1 ? osz : 0;
        this.modrm();
        const dst = this.getE(sz), src = this.getR(sz, this.reg);
        const sum = this.alu(0, dst, src, sz);
        this.setR(sz, this.reg, dst);
        this.setE(sz, sum);
        this.cycles += 4;
        return;
      }
    }
    if (op >= 0x80 && op <= 0x8f) { // Jcc near
      const d = this.fimm(osz);
      if (this.cond(op & 15)) { this.jump(this.ip + (this.os ? d | 0 : (d << 16) >> 16)); this.cycles += t.jcc; } else this.cycles += t.jccn;
      return;
    }
    if (op >= 0x90 && op <= 0x9f) { // SETcc
      this.modrm();
      this.setE(0, this.cond(op & 15) ? 1 : 0);
      this.cycles += t.rr;
      return;
    }
    if (op >= 0xc8 && op <= 0xcf && lv === 2) { // BSWAP
      const v = r[op & 7];
      r[op & 7] = ((v >>> 24) | ((v >> 8) & 0xff00) | ((v << 8) & 0xff0000) | (v << 24)) >>> 0;
      this.cycles += 1;
      return;
    }
    throw new CpuFault(6);
  }

  // BT BTS BTR BTC (op 0-3), with a register's bit number (which can reach past the operand
  // in memory) or an immediate one (the ModR/M already read)
  bitOp(op, osz, imm) {
    if (!imm) this.modrm();
    const bits = osz === 2 ? 32 : 16;
    let n, seg = this.eseg, off = this.eoff;
    if (imm) n = this.fb() & (bits - 1);
    else {
      n = this.getR(osz, this.reg);
      if (this.mod !== 3) {
        const sn = osz === 2 ? n | 0 : (n << 16) >> 16;
        const step = Math.floor(sn / bits) * (bits / 8);
        off = (off + step) & (this.as ? 0xffffffff : 0xffff);
        off >>>= 0;
      }
      n &= bits - 1;
    }
    let v = this.mod === 3 ? this.getR(osz, this.rm) : this.rdm(osz, seg, off);
    const bit = (v >>> n) & 1;
    this.flags = (this.flags & ~CF) | bit;
    if (op !== 0) {
      const m = (1 << n) >>> 0;
      v = op === 1 ? v | m : op === 2 ? v & ~m : v ^ m;
      if (osz === 2) v >>>= 0; else v &= 0xffff;
      if (this.mod === 3) this.setR(osz, this.rm, v); else this.wrm(osz, seg, off, v);
    }
    this.cycles += this.t.bit;
  }

  // SHLD, SHRD
  shiftDouble(op, osz) {
    this.modrm();
    const n = (op & 1 ? this.r[ECX] & 0xff : this.fb()) & 31;
    if (n === 0) { this.getE(osz); return; } // the operand is still read (and its address checked)
    const bits = osz === 2 ? 32 : 16;
    const dst = this.getE(osz), src = this.getR(osz, this.reg);
    let res, c;
    if (osz === 2) {
      if (op < 0xac) { res = ((dst << n) | (src >>> (32 - n))) >>> 0; c = (dst >>> (32 - n)) & 1; }
      else { res = ((dst >>> n) | (src << (32 - n))) >>> 0; c = (dst >>> (n - 1)) & 1; }
    } else {
      // the 16-bit forms shift through dst:src:src (SHLD) or src:src:dst (SHRD), 48 bits
      const ss = ((src << 16) | src) >>> 0;
      if (op < 0xac) {
        if (n <= 16) { const big = ((dst << 16) | src) >>> 0; res = ((big << n) >>> 16) & 0xffff; c = (big >>> (32 - n)) & 1; }
        else { res = (ss >>> (32 - n)) & 0xffff; c = (ss >>> (48 - n)) & 1; }
      } else {
        if (n <= 16) { const big = ((src << 16) | dst) >>> 0; res = (big >>> n) & 0xffff; c = (big >>> (n - 1)) & 1; }
        else { res = (ss >>> (n - 16)) & 0xffff; c = (ss >>> (n - 17)) & 1; }
      }
    }
    const top = bits - 1;
    this.flags = (this.flags & ~ARITH) | c | this.szp(res, osz) | ((((res >>> top) ^ (dst >>> top)) & 1) ? OF : 0);
    this.setE(osz, res);
    this.cycles += this.mod === 3 ? this.t.shift : this.t.shiftm;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      model: this.model, r: this.r.slice(), s: this.s.slice(), ip: this.ip, flags: this.flags, cycles: this.cycles,
      halted: this.halted, inhibit: this.inhibit, amask: this.amask, cr0: this.cr0, cr2: this.cr2, cr3: this.cr3,
      dr: this.dr.slice(), gdtBase: this.gdtBase, gdtLimit: this.gdtLimit, idtBase: this.idtBase, idtLimit: this.idtLimit,
      instructions: this.instructions, resume: this.resume,
    };
  }

  loadState(st) {
    this.r.set(st.r);
    for (let i = 0; i < 6; i++) this.setSeg(i, st.s[i]);
    this.dr.set(st.dr);
    for (const k of ['ip', 'flags', 'cycles', 'halted', 'inhibit', 'amask', 'cr0', 'cr2', 'cr3', 'gdtBase', 'gdtLimit', 'idtBase', 'idtLimit', 'instructions', 'resume']) this[k] = st[k];
  }
}

// 32 x 32 to 64 bits, unsigned: the low half, and the high half in mulHigh (no array to make)
let mulHigh = 0;
function mul64(a, b) {
  a >>>= 0; b >>>= 0;
  const al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
  const ll = al * bl, lh = al * bh, hl = ah * bl, hh = ah * bh;
  const mid = (ll >>> 16) + (lh & 0xffff) + (hl & 0xffff);
  const lo = ((mid & 0xffff) << 16 | (ll & 0xffff)) >>> 0;
  mulHigh = (hh + (lh >>> 16) + (hl >>> 16) + Math.floor(mid / 0x10000)) >>> 0;
  return lo;
}

// signed, the same way
function imul64(a, b) {
  const lo = mul64(a, b);
  let hi = mulHigh;
  if (a & 0x80000000) hi = (hi - (b >>> 0)) >>> 0;
  if (b & 0x80000000) hi = (hi - (a >>> 0)) >>> 0;
  mulHigh = hi;
  return lo;
}

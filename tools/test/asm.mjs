// A small 16-bit x86 assembler for PCEmu's tests (there is no NASM on the test machines).
// GPL v2 or later, see LICENSE.
//
//   import { assemble, com, exe } from './asm.mjs';
//   const bytes = com(`  mov ah, 9 / mov dx, msg / int 21h / ret / msg: db 'Hi$'`);
//
// Intel syntax, one instruction a line (or several split by ' / '), ';' comments. What it
// knows: the 8- and 16-bit registers and ES CS SS DS FS GS; MOV ADD OR ADC SBB AND SUB XOR CMP
// TEST XCHG INC DEC NOT NEG MUL IMUL DIV IDIV, the shifts and rotates (by 1, CL or a number),
// PUSH POP (registers, segments, numbers, memory), PUSHA POPA PUSHF POPF, LEA LES LDS, JMP
// CALL (near, and FAR seg:off), every Jcc, JCXZ, LOOP LOOPE LOOPNE, RET RETF IRET (with a
// number), INT, IN OUT, the string instructions with REP REPE REPNE and a segment override,
// CBW CWD CLC STC CLI STI CLD STD CMC NOP HLT SAHF LAHF XLAT, OUT DX,AX and the 16-bit
// forms. Memory: [bx+si+disp], [label+2], es:[di], with 'byte' or 'word' where the size is
// not plain. Directives: label:, NAME equ value, org, db, dw, dd (numbers, 'strings',
// labels), times n db v, align n, and 'segment' (for .EXE: starts a new 16-byte aligned
// segment; 'seg label' is the segment of a label, put in the relocation table).
// Numbers: 123, 0x1F, 1Fh, 'A'. Expressions: + - * / with labels and numbers.

const R8 = ['al', 'cl', 'dl', 'bl', 'ah', 'ch', 'dh', 'bh'];
const R16 = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di'];
const SREG = ['es', 'cs', 'ss', 'ds', 'fs', 'gs'];
const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
const SHIFTS = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sal', 'sar'];
const JCC = { jo: 0, jno: 1, jb: 2, jc: 2, jnae: 2, jnb: 3, jae: 3, jnc: 3, je: 4, jz: 4, jne: 5, jnz: 5, jbe: 6, jna: 6, ja: 7, jnbe: 7, js: 8, jns: 9, jp: 10, jpe: 10, jnp: 11, jpo: 11, jl: 12, jnge: 12, jge: 13, jnl: 13, jle: 14, jng: 14, jg: 15, jnle: 15 };
const SIMPLE = { cbw: [0x98], cwd: [0x99], clc: [0xf8], stc: [0xf9], cli: [0xfa], sti: [0xfb], cld: [0xfc], std: [0xfd], cmc: [0xf5], nop: [0x90], hlt: [0xf4], sahf: [0x9e], lahf: [0x9f], xlat: [0xd7], xlatb: [0xd7], pusha: [0x60], popa: [0x61], pushf: [0x9c], popf: [0x9d], iret: [0xcf], movsb: [0xa4], movsw: [0xa5], cmpsb: [0xa6], cmpsw: [0xa7], stosb: [0xaa], stosw: [0xab], lodsb: [0xac], lodsw: [0xad], scasb: [0xae], scasw: [0xaf], insb: [0x6c], insw: [0x6d], outsb: [0x6e], outsw: [0x6f], leave: [0xc9], into: [0xce], int3: [0xcc], aaa: [0x37], aas: [0x3f], daa: [0x27], das: [0x2f] };
const PREFIX = { rep: 0xf3, repe: 0xf3, repz: 0xf3, repne: 0xf2, repnz: 0xf2, lock: 0xf0 };

function splitArgs(s) {
  const out = [];
  let depth = 0, q = null, cur = '';
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

class Asm {
  constructor(src, { org = 0x100 } = {}) {
    this.lines = [];
    for (const raw of src.split('\n')) {
      for (const part of raw.replace(/;.*$/, '').split(' / ')) {
        const t = part.trim();
        if (t) this.lines.push(t);
      }
    }
    this.org0 = org;
    this.labels = {};
    this.equs = {};
  }

  value(expr, pass) {
    let e = expr.trim();
    // terms joined by + and - (and * /)
    const tokens = e.match(/'[^']*'|"[^"]*"|[A-Za-z_.$@?][\w.$@?]*|0x[0-9a-fA-F]+|[0-9][0-9a-fA-F]*[hH]?|[-+*/()]/g);
    if (!tokens) throw new Error(`bad expression: ${expr}`);
    let src = '';
    for (const t of tokens) {
      if (/^[-+*/()]$/.test(t)) src += t;
      else if (/^'.'$|^".?"$/.test(t)) src += t.charCodeAt(1);
      else if (/^0x/i.test(t)) src += parseInt(t, 16);
      else if (/^[0-9][0-9a-f]*h$/i.test(t)) src += parseInt(t.slice(0, -1), 16);
      else if (/^[0-9]+$/.test(t)) src += t;
      else {
        const k = t.toLowerCase();
        if (k in this.equs) src += this.equs[k];
        else if (k in this.labels) src += this.labels[k].off;
        else if (k === '$') src += this.pc;
        else if (pass === 2) throw new Error(`unknown label: ${t}`);
        else src += '0';
      }
    }
    return Math.trunc(Function(`return (${src})`)());
  }

  // an operand: { kind: 'r8'|'r16'|'sreg'|'imm'|'mem', ... }
  operand(s, pass) {
    let t = s.trim(), size = 0;
    const lo = t.toLowerCase();
    let m = /^(byte|word|dword)(\s+ptr)?\s+(.*)$/i.exec(t);
    if (m) { size = { byte: 1, word: 2, dword: 4 }[m[1].toLowerCase()]; t = m[3].trim(); }
    if (R8.includes(t.toLowerCase())) return { kind: 'r8', r: R8.indexOf(t.toLowerCase()), size: 1 };
    if (R16.includes(t.toLowerCase())) return { kind: 'r16', r: R16.indexOf(t.toLowerCase()), size: 2 };
    if (SREG.includes(t.toLowerCase())) return { kind: 'sreg', r: SREG.indexOf(t.toLowerCase()), size: 2 };
    m = /^(es|cs|ss|ds|fs|gs):\s*(\[.*\])$/i.exec(t);
    let seg = -1;
    if (m) { seg = SREG.indexOf(m[1].toLowerCase()); t = m[2]; }
    if (t.startsWith('[')) {
      const inner = t.slice(1, -1);
      let m2 = /^(es|cs|ss|ds|fs|gs):(.*)$/i.exec(inner);
      let body = inner;
      if (m2) { seg = SREG.indexOf(m2[1].toLowerCase()); body = m2[2]; }
      const regs = [];
      let rest = '';
      for (const part of body.replace(/-/g, '+-').split('+')) {
        const p = part.trim();
        if (!p) continue;
        if (['bx', 'bp', 'si', 'di'].includes(p.toLowerCase())) regs.push(p.toLowerCase());
        else rest += (rest ? '+' : '') + p;
      }
      const disp = rest ? this.value(rest, pass) : 0;
      return { kind: 'mem', regs, disp, seg, size, hasDisp: !!rest };
    }
    if (/^seg\s+/i.test(t)) return { kind: 'imm', v: 0, seg: t.replace(/^seg\s+/i, '').trim().toLowerCase(), size };
    if (/^far\s+\[/i.test(lo) || /^far\s+\w\w:\[/i.test(lo)) { const o = this.operand(t.replace(/^far\s+/i, ''), pass); o.size = 4; return o; }
    if (/^far\s+/i.test(lo)) return { kind: 'far', text: t.replace(/^far\s+/i, '') };
    return { kind: 'imm', v: this.value(t, pass), size };
  }

  // ModR/M (and displacement) for a memory or register operand with reg field r
  modrm(op, r) {
    if (op.kind === 'r8' || op.kind === 'r16') return [0xc0 | (r << 3) | op.r];
    const set = op.regs.slice().sort().join('+');
    const RM = { 'bx+si': 0, 'bx+di': 1, 'bp+si': 2, 'bp+di': 3, si: 4, di: 5, bp: 6, bx: 7, 'si+bx': 0, 'di+bx': 1, 'si+bp': 2, 'di+bp': 3 };
    if (!op.regs.length) return [0x06 | (r << 3), op.disp & 0xff, (op.disp >> 8) & 0xff];
    const rm = RM[set];
    if (rm === undefined) throw new Error(`bad address: ${set}`);
    const d = op.disp;
    if (!op.hasDisp && !(rm === 6)) return [(r << 3) | rm];
    if (d >= -128 && d <= 127) return [0x40 | (r << 3) | rm, d & 0xff];
    return [0x80 | (r << 3) | rm, d & 0xff, (d >> 8) & 0xff];
  }

  segPrefix(op) { return op && op.kind === 'mem' && op.seg >= 0 ? [[0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65][op.seg]] : []; }

  imm(v, size) { return size === 1 ? [v & 0xff] : [v & 0xff, (v >> 8) & 0xff]; }

  // one instruction's bytes
  encode(mn, args, pass) {
    const ops = args.map((a) => this.operand(a, pass));
    const [a, b] = ops;
    const sizeOf = (x, y) => (x && (x.kind === 'r8' || x.kind === 'r16' || x.kind === 'sreg') ? x.size : y && (y.kind === 'r8' || y.kind === 'r16') ? y.size : (x && x.size) || (y && y.size) || 2);
    if (SIMPLE[mn]) return SIMPLE[mn];
    const ai = ALU.indexOf(mn);
    if (ai >= 0 || mn === 'mov' || mn === 'test') {
      const sz = sizeOf(a, b), w = sz === 2 ? 1 : 0;
      const pre = this.segPrefix(a).concat(this.segPrefix(b));
      if (mn === 'mov') {
        if (a.kind === 'sreg') return pre.concat([0x8e], this.modrm(b, a.r));
        if (b.kind === 'sreg') return pre.concat([0x8c], this.modrm(a, b.r));
        if ((a.kind === 'r8' || a.kind === 'r16') && b.kind === 'imm') {
          if (b.seg) this.relocHere = 1;
          return [(w ? 0xb8 : 0xb0) + a.r].concat(this.imm(b.v, sz));
        }
        if (a.kind === 'mem' && b.kind === 'imm') return pre.concat([0xc6 | w], this.modrm(a, 0), this.imm(b.v, sz));
        if (b.kind === 'mem' || (a.kind !== 'mem' && b.kind !== 'imm')) return pre.concat([0x8a | w], this.modrm(b, a.r));
        return pre.concat([0x88 | w], this.modrm(a, b.r));
      }
      if (mn === 'test') {
        if (b.kind === 'imm') {
          if ((a.kind === 'r8' || a.kind === 'r16') && a.r === 0) return [0xa8 | w].concat(this.imm(b.v, sz));
          return pre.concat([0xf6 | w], this.modrm(a, 0), this.imm(b.v, sz));
        }
        return pre.concat([0x84 | w], this.modrm(a, b.r));
      }
      if (b.kind === 'imm') {
        if ((a.kind === 'r8' || a.kind === 'r16') && a.r === 0 && !(w && b.v >= -128 && b.v <= 127)) return [(ai << 3) | 4 | w].concat(this.imm(b.v, sz));
        if (w && b.v >= -128 && b.v <= 127) return pre.concat([0x83], this.modrm(a, ai), [b.v & 0xff]);
        return pre.concat([0x80 | w], this.modrm(a, ai), this.imm(b.v, sz));
      }
      if (b.kind === 'mem') return pre.concat([(ai << 3) | 2 | w], this.modrm(b, a.r));
      return pre.concat([(ai << 3) | w], this.modrm(a, b.r));
    }
    const si = SHIFTS.indexOf(mn);
    if (si >= 0) {
      const w = sizeOf(a) === 2 ? 1 : 0, pre = this.segPrefix(a);
      if (b.kind === 'r8' && b.r === 1) return pre.concat([0xd2 | w], this.modrm(a, si));
      if (b.v === 1) return pre.concat([0xd0 | w], this.modrm(a, si));
      return pre.concat([0xc0 | w], this.modrm(a, si), [b.v & 0xff]);
    }
    if (['inc', 'dec'].includes(mn)) {
      if (a.kind === 'r16') return [(mn === 'inc' ? 0x40 : 0x48) + a.r];
      return this.segPrefix(a).concat([sizeOf(a) === 2 ? 0xff : 0xfe], this.modrm(a, mn === 'inc' ? 0 : 1));
    }
    const g3 = ['', '', 'not', 'neg', 'mul', 'imul', 'div', 'idiv'].indexOf(mn);
    if (g3 >= 2 && ops.length === 1) return this.segPrefix(a).concat([sizeOf(a) === 2 ? 0xf7 : 0xf6], this.modrm(a, g3));
    if (mn === 'imul' && ops.length === 3) {
      const v = ops[2].v;
      if (v >= -128 && v <= 127) return [0x6b].concat(this.modrm(b, a.r), [v & 0xff]);
      return [0x69].concat(this.modrm(b, a.r), this.imm(v, 2));
    }
    if (mn === 'push') {
      if (a.kind === 'r16') return [0x50 + a.r];
      if (a.kind === 'sreg') return a.r < 4 ? [[0x06, 0x0e, 0x16, 0x1e][a.r]] : [0x0f, a.r === 4 ? 0xa0 : 0xa8];
      if (a.kind === 'imm') {
        if (a.seg) { this.relocHere = 1; return [0x68].concat(this.imm(0, 2)); }
        return a.v >= -128 && a.v <= 127 ? [0x6a, a.v & 0xff] : [0x68].concat(this.imm(a.v, 2));
      }
      return this.segPrefix(a).concat([0xff], this.modrm(a, 6));
    }
    if (mn === 'pop') {
      if (a.kind === 'r16') return [0x58 + a.r];
      if (a.kind === 'sreg') return a.r < 4 ? [[0x07, 0x0f, 0x17, 0x1f][a.r]] : [0x0f, a.r === 4 ? 0xa1 : 0xa9];
      return this.segPrefix(a).concat([0x8f], this.modrm(a, 0));
    }
    if (mn === 'xchg') {
      const w = sizeOf(a, b) === 2 ? 1 : 0;
      if (w && a.kind === 'r16' && a.r === 0 && b.kind === 'r16') return [0x90 + b.r];
      if (b.kind === 'mem') return this.segPrefix(b).concat([0x86 | w], this.modrm(b, a.r));
      return this.segPrefix(a).concat([0x86 | w], this.modrm(a, b.r));
    }
    if (mn === 'lea') return [0x8d].concat(this.modrm(b, a.r));
    if (mn === 'les' || mn === 'lds') return this.segPrefix(b).concat([mn === 'les' ? 0xc4 : 0xc5], this.modrm(b, a.r));
    if (mn === 'int') return a.v === 3 ? [0xcc] : [0xcd, a.v & 0xff];
    if (mn === 'ret' || mn === 'retf') {
      const base = mn === 'ret' ? 0xc3 : 0xcb;
      return a ? [base - 1].concat(this.imm(a.v, 2)) : [base];
    }
    if (mn === 'in') {
      const w = a.r16 || a.kind === 'r16' ? 1 : 0;
      return b.kind === 'r16' ? [0xec | w] : [0xe4 | w, b.v & 0xff];
    }
    if (mn === 'out') {
      const w = b.kind === 'r16' ? 1 : 0;
      return a.kind === 'r16' ? [0xee | w] : [0xe6 | w, a.v & 0xff];
    }
    // jumps
    const rel = (target, len) => target - (this.pc + len);
    if (mn in JCC || ['jcxz', 'loop', 'loope', 'loopz', 'loopne', 'loopnz'].includes(mn)) {
      const short = { jcxz: 0xe3, loop: 0xe2, loope: 0xe1, loopz: 0xe1, loopne: 0xe0, loopnz: 0xe0 }[mn];
      const target = a.v;
      if (short !== undefined) return [short, rel(target, 2) & 0xff];
      if (!this.longJumps.has(this.lineNo)) return [0x70 + JCC[mn], rel(target, 2) & 0xff];
      return [0x0f, 0x80 + JCC[mn]].concat(this.imm(rel(target, 4), 2));
    }
    if (mn === 'jmp' || mn === 'call') {
      if (a.kind === 'far' || (args[0] && /:/.test(args[0]) && !/\[/.test(args[0]))) {
        const text = a.kind === 'far' ? a.text : args[0];
        const [s, o] = text.split(':').map((x) => this.value(x, pass));
        return [mn === 'jmp' ? 0xea : 0x9a].concat(this.imm(o, 2), this.imm(s, 2));
      }
      if (a.kind === 'mem' || a.kind === 'r16') {
        const far = /^far\s/i.test(args[0]) || a.size === 4;
        return this.segPrefix(a).concat([0xff], this.modrm(a, mn === 'jmp' ? (far ? 5 : 4) : (far ? 3 : 2)));
      }
      if (mn === 'call') return [0xe8].concat(this.imm(rel(a.v, 3), 2));
      if (!this.longJumps.has(this.lineNo)) return [0xeb, rel(a.v, 2) & 0xff];
      return [0xe9].concat(this.imm(rel(a.v, 3), 2));
    }
    throw new Error(`unknown instruction: ${mn} ${args.join(', ')}`);
  }

  run() {
    this.longJumps = new Set();
    let out;
    for (let tries = 0; tries < 10; tries++) {
      this.pass(1);
      out = this.pass(2);
      if (!this.retry) break;
    }
    return out;
  }

  pass(n) {
    this.pc = this.org0;
    this.bytes = [];
    this.relocs = [];
    this.segStart = 0; // the image offset where the current segment starts
    this.segIndex = 0;
    this.retry = false;
    const emit = (arr) => { for (const b of arr) this.bytes.push(b & 0xff); this.pc += arr.length; };
    for (let li = 0; li < this.lines.length; li++) {
      this.lineNo = li;
      let t = this.lines[li];
      let m = /^([A-Za-z_.$@?][\w.$@?]*):\s*(.*)$/.exec(t);
      if (m) {
        const name = m[1].toLowerCase();
        if (n === 1) this.labels[name] = { off: this.pc, seg: this.segIndex, segStart: this.segStart };
        else if (this.labels[name].off !== this.pc) { this.retry = true; this.labels[name] = { off: this.pc, seg: this.segIndex, segStart: this.segStart }; }
        t = m[2];
        if (!t) continue;
      }
      m = /^([A-Za-z_][\w]*)\s+equ\s+(.*)$/i.exec(t);
      if (m) { this.equs[m[1].toLowerCase()] = this.value(m[2], 1); continue; }
      const sp = t.search(/\s/);
      let mn = (sp < 0 ? t : t.slice(0, sp)).toLowerCase();
      let rest = sp < 0 ? '' : t.slice(sp + 1).trim();
      if (mn === 'org') { this.pc = this.value(rest, n); continue; }
      if (mn === 'segment') {
        while (this.bytes.length % 16) emit([0]);
        this.segStart = this.bytes.length;
        this.segIndex = this.bytes.length >> 4;
        this.pc = 0;
        continue;
      }
      if (mn === 'align') { const k = this.value(rest, n); while (this.pc % k) emit([0x90]); continue; }
      if (mn === 'times') {
        const m2 = /^(\S+)\s+(.*)$/.exec(rest);
        const k = this.value(m2[1], n);
        for (let i = 0; i < k; i++) this.data(m2[2], n, emit);
        continue;
      }
      if (['db', 'dw', 'dd'].includes(mn)) { this.data(t, n, emit); continue; }
      const prefixes = [];
      while (PREFIX[mn] !== undefined || /^(es|cs|ss|ds):$/.test(mn)) {
        if (PREFIX[mn] !== undefined) prefixes.push(PREFIX[mn]);
        else prefixes.push([0x26, 0x2e, 0x36, 0x3e][SREG.indexOf(mn.slice(0, 2))]);
        const sp2 = rest.search(/\s/);
        mn = (sp2 < 0 ? rest : rest.slice(0, sp2)).toLowerCase();
        rest = sp2 < 0 ? '' : rest.slice(sp2 + 1).trim();
      }
      const start = this.pc;
      this.relocHere = 0;
      const args = splitArgs(rest);
      let code = this.encode(mn, args, n);
      // 'seg label' in an operand: the paragraph of the label's segment, relocated
      const segArg = args.map((a) => /^seg\s+(.+)$/i.exec(a)).find(Boolean);
      if (segArg && n === 2) {
        const lab = this.labels[segArg[1].trim().toLowerCase()];
        if (!lab) throw new Error(`unknown label: ${segArg[1]}`);
        const at = code.length - 2;
        code[at] = lab.seg & 0xff; code[at + 1] = lab.seg >> 8;
        this.relocs.push(this.segStart + (start - this.org0 * (this.segIndex ? 0 : 1)) + prefixes.length + at);
      }
      // a short jump that doesn't reach: long next time
      if (n === 2 && (mn in JCC || mn === 'jmp') && code.length === 2 && (code[0] === 0xeb || (code[0] & 0xf0) === 0x70)) {
        const target = this.operand(args[0], 2).v;
        const d = target - (start + prefixes.length + 2);
        if (d < -128 || d > 127) { this.longJumps.add(li); this.retry = true; }
      }
      emit(prefixes.concat(code));
    }
    return Uint8Array.from(this.bytes);
  }

  data(t, n, emit) {
    const sp = t.search(/\s/);
    const kind = t.slice(0, sp).toLowerCase(), rest = t.slice(sp + 1);
    const size = { db: 1, dw: 2, dd: 4 }[kind];
    for (const item of splitArgs(rest)) {
      if (/^'.*'$|^".*"$/.test(item) && (size === 1 || item.length > 3)) {
        for (const ch of item.slice(1, -1)) emit([ch.charCodeAt(0)]);
        continue;
      }
      const v = this.value(item, n);
      const out = [];
      for (let i = 0; i < size; i++) out.push((v >>> (8 * i)) & 0xff);
      emit(out);
    }
  }
}

// the bytes of a program at org (0x100 for a .COM), and its labels
export function assemble(src, { org = 0x100 } = {}) {
  const a = new Asm(src, { org });
  const bytes = a.run();
  return { bytes, labels: Object.fromEntries(Object.entries(a.labels).map(([k, v]) => [k, v.off])), relocs: a.relocs };
}

export function com(src) { return assemble(src, { org: 0x100 }).bytes; }

// an MZ .EXE: the code from offset 0 of its first segment; 'seg' words relocated. entry and
// stack: labels (the stack's segment is the label's segment, sp its offset)
export function exe(src, { entry = 'start', stack = null, sp = 0x400, minAlloc = 0x100, maxAlloc = 0xffff } = {}) {
  const a = new Asm(src, { org: 0 });
  const image = a.run();
  const lab = (n) => a.labels[n.toLowerCase()];
  const e = lab(entry);
  if (!e) throw new Error(`no entry label ${entry}`);
  const relocs = a.relocs;
  const headerParas = Math.ceil((28 + relocs.length * 4) / 16);
  const total = headerParas * 16 + image.length;
  const h = new Uint8Array(headerParas * 16);
  const w = (o, v) => { h[o] = v & 0xff; h[o + 1] = (v >> 8) & 0xff; };
  h[0] = 0x4d; h[1] = 0x5a;
  w(2, total % 512); w(4, Math.ceil(total / 512)); w(6, relocs.length); w(8, headerParas);
  w(10, minAlloc); w(12, maxAlloc);
  const st = stack ? lab(stack) : null;
  w(14, st ? st.seg : (image.length + 15) >> 4); w(16, st ? st.off : sp);
  w(20, e.off); w(22, e.seg); w(24, 28);
  relocs.forEach((r, i) => { w(28 + i * 4, r & 15); w(30 + i * 4, r >> 4); });
  const out = new Uint8Array(total);
  out.set(h);
  out.set(image, h.length);
  return out;
}

// Runs the SingleStepTests CPU suites (80286 and 80386 real mode) on PCEmu's CPU. Fetch them
// first with fetch-cpu-tests.mjs; a suite that is not there is skipped. GPL v2 or later, see
// LICENSE.
//
//   node tools/test/cpu-tests.mjs                 every test of both suites
//   node tools/test/cpu-tests.mjs 286             one suite
//   node tools/test/cpu-tests.mjs 386 0FA3 6601   only files whose names start so
//   node tools/test/cpu-tests.mjs --quick         the first 100 tests of each file
//   node tools/test/cpu-tests.mjs --show 3        print up to 3 failures a file
//
// Each test sets the registers and memory, runs to the HLT that ends it, and compares every
// register and the memory listed. Undefined flags and registers are masked as each test's (or
// file's) RMSK / RM32 chunk says; the flags an exception pushes are masked the same way.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Cpu } from '../../web/js/emu/cpu.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SUITES = [
  { cpu: '286', model: '286', dir: path.join(here, 'downloads', '80286', 'v1_real_mode'), revoked: path.join(here, 'downloads', '80286', 'revocation_list.txt') },
  { cpu: '386', model: '386', dir: path.join(here, 'downloads', '80386', 'v1_ex_real_mode'), revoked: path.join(here, 'downloads', '80386', 'revocation_list.txt') },
];
const REGS16 = ['ax', 'bx', 'cx', 'dx', 'cs', 'ss', 'ds', 'es', 'sp', 'bp', 'si', 'di', 'ip', 'flags'];
const REGS32 = ['cr0', 'cr3', 'eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp', 'cs', 'ds', 'es', 'fs', 'gs', 'ss', 'eip', 'eflags', 'dr6', 'dr7'];

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const showAt = args.indexOf('--show');
const show = showAt >= 0 ? Number(args[showAt + 1]) : 1;
const plain = args.includes('--dump') ? args.slice(0, args.indexOf('--dump')) : args.filter((a, i) => !a.startsWith('--') && !(showAt >= 0 && i === showAt + 1));
const cpus = plain.filter((a) => a === '286' || a === '386');
const prefixes = plain.filter((a) => a !== '286' && a !== '386').map((a) => a.toUpperCase());

// ---------------------------------------------------------------- MOO files
function chunks(buf, start, end, fn) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = start;
  while (p + 8 <= end) {
    const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
    const len = dv.getUint32(p + 4, true);
    fn(id, p + 8, len, dv);
    p += 8 + len;
  }
}

function regs(dv, p, wide) {
  const names = wide ? REGS32 : REGS16;
  const mask = wide ? dv.getUint32(p, true) : dv.getUint16(p, true);
  p += wide ? 4 : 2;
  const out = {};
  for (let i = 0; i < names.length; i++) {
    if (mask & (1 << i)) { out[names[i]] = wide ? dv.getUint32(p, true) : dv.getUint16(p, true); p += wide ? 4 : 2; }
  }
  return out;
}

function state(buf, p, len) {
  const s = { regs: {}, ram: [], mask: null };
  chunks(buf, p, p + len, (id, q, n, dv) => {
    if (id === 'REGS') s.regs = regs(dv, q, false);
    else if (id === 'RG32') s.regs = regs(dv, q, true);
    else if (id === 'RMSK') s.mask = regs(dv, q, false);
    else if (id === 'RM32') s.mask = regs(dv, q, true);
    else if (id === 'RAM ') {
      const count = dv.getUint32(q, true);
      for (let i = 0; i < count; i++) s.ram.push([dv.getUint32(q + 4 + i * 5, true), buf[q + 8 + i * 5]]);
    }
  });
  return s;
}

function parse(buf) {
  const tests = [];
  let fileMask = null;
  chunks(buf, 0, buf.length, (id, p, len, dv) => {
    if (id === 'MOO ') return;
    if (id === 'RMSK') { fileMask = regs(dv, p, false); return; }
    if (id === 'RM32') { fileMask = regs(dv, p, true); return; }
    if (id !== 'TEST') return;
    const t = { idx: dv.getUint32(p, true) };
    chunks(buf, p + 4, p + len, (cid, q, n, dv2) => {
      if (cid === 'NAME') t.name = new TextDecoder().decode(buf.subarray(q + 4, q + 4 + dv2.getUint32(q, true)));
      else if (cid === 'BYTS') t.bytes = Array.from(buf.subarray(q + 4, q + 4 + dv2.getUint32(q, true)));
      else if (cid === 'INIT') t.initial = state(buf, q, n);
      else if (cid === 'FINA') t.final = state(buf, q, n);
      else if (cid === 'EXCP') t.exception = { number: buf[q], flagAddress: dv2.getUint32(q + 1, true) };
      else if (cid === 'HASH') t.hash = Array.from(buf.subarray(q, q + 20), (b) => b.toString(16).padStart(2, '0')).join('');
    });
    tests.push(t);
  });
  return { tests, fileMask };
}

// The flags Intel's manuals call undefined after each instruction, for files that give no
// mask of their own (the 386 suite's): bits to ignore, by the file's opcode.
const CF = 1, PF = 4, AF = 0x10, ZF = 0x40, SF = 0x80, OF = 0x800;
function undefinedFlags(file) {
  const op = file.replace('.MOO.gz', '').replace(/^(66|67)+/, '');
  const grp = op.includes('.') ? Number(op.split('.')[1]) : -1;
  const base = op.split('.')[0];
  if (['0FA3', '0FAB', '0FB3', '0FBB', '0FBA'].includes(base)) return OF | SF | ZF | AF | PF;
  if (['0FBC', '0FBD'].includes(base)) return CF | OF | SF | AF | PF;
  if (['0FA4', '0FA5', '0FAC', '0FAD'].includes(base)) return AF | OF;
  if (['0FAF', '69', '6B'].includes(base) || (['F6', 'F7'].includes(base) && (grp === 4 || grp === 5))) return SF | ZF | AF | PF;
  if (['F6', 'F7'].includes(base) && grp >= 6) return CF | OF | SF | ZF | AF | PF;
  if (['C0', 'C1', 'D0', 'D1', 'D2', 'D3'].includes(base)) return grp >= 4 ? AF | OF | CF : AF | OF; // CF too when the count is the size or more
  if (['27', '2F'].includes(base)) return OF;
  if (['37', '3F'].includes(base)) return OF | SF | ZF | PF;
  if (['D4', 'D5'].includes(base)) return OF | AF | CF;
  const logic = ['08', '09', '0A', '0B', '0C', '0D', '20', '21', '22', '23', '24', '25', '30', '31', '32', '33', '34', '35', '84', '85', 'A8', 'A9'];
  if (logic.includes(base) || (['80', '81', '82', '83'].includes(base) && [1, 4, 6].includes(grp)) || (['F6', 'F7'].includes(base) && grp <= 1)) return AF;
  return 0;
}

// ---------------------------------------------------------------- running
const hex = (v, n = 4) => (v >>> 0).toString(16).padStart(n, '0');

function runSuite(suite) {
  if (!fs.existsSync(suite.dir)) {
    console.log(`${suite.cpu}: not downloaded (node tools/test/fetch-cpu-tests.mjs ${suite.cpu}), skipped`);
    return null;
  }
  const revoked = new Set(fs.existsSync(suite.revoked) ? fs.readFileSync(suite.revoked, 'utf8').split(/\s+/).filter(Boolean).map((s) => s.toLowerCase()) : []);
  const mem = new Uint8Array(0x1000000);
  const cpu = new Cpu({ model: suite.model, mem });
  cpu.a20 = true;
  cpu.amask = 0xffffff;
  const wide = suite.model !== '286';
  let files = fs.readdirSync(suite.dir).filter((f) => f.endsWith('.MOO.gz')).sort();
  if (prefixes.length) files = files.filter((f) => prefixes.some((p) => f.startsWith(p)));
  let pass = 0, fail = 0, skipped = 0, masked = 0;
  const failedFiles = [];
  for (const file of files) {
    const { tests, fileMask } = parse(zlib.gunzipSync(fs.readFileSync(path.join(suite.dir, file))));
    let fp = 0, ff = 0, shown = 0;
    const list = quick ? tests.slice(0, 100) : tests;
    let mask = fileMask;
    if (!mask && wide) { const u = undefinedFlags(file); if (u) { mask = { eflags: ~u >>> 0 }; masked++; } }
    for (const t of list) {
      if (revoked.has(t.hash)) { skipped++; continue; }
      const err = runTest(cpu, mem, t, mask, wide, suite.model);
      if (!err) fp++;
      else {
        ff++;
        if (shown++ < show) console.log(`  ${suite.cpu} ${file} #${t.idx} ${t.name} [${t.bytes.map((b) => hex(b, 2)).join(' ')}]${t.exception ? ' exception ' + t.exception.number : ''} sp ${hex(t.initial.regs.sp ?? t.initial.regs.esp)}: ${err}`);
      }
    }
    pass += fp; fail += ff;
    if (ff) failedFiles.push(`${file.replace('.MOO.gz', '')} ${ff}/${fp + ff}`);
  }
  console.log(`${suite.cpu}: ${pass} of ${pass + fail} pass in ${files.length} files${skipped ? ` (${skipped} revoked skipped)` : ''}${masked ? ` (Intel's undefined flags masked in ${masked} files)` : ''}`);
  if (failedFiles.length) console.log(`  files with failures: ${failedFiles.join(', ')}`);
  return { pass, fail };
}

function runTest(cpu, mem, t, fileMask, wide, model) {
  const init = t.initial, fin = t.final;
  cpu.reset();
  cpu.amask = 0xffffff;
  const ir = init.regs;
  if (wide) {
    cpu.eax = ir.eax; cpu.ebx = ir.ebx; cpu.ecx = ir.ecx; cpu.edx = ir.edx;
    cpu.esi = ir.esi; cpu.edi = ir.edi; cpu.ebp = ir.ebp; cpu.esp = ir.esp;
    cpu.cs = ir.cs & 0xffff; cpu.ds = ir.ds & 0xffff; cpu.es = ir.es & 0xffff; cpu.fs = ir.fs & 0xffff; cpu.gs = ir.gs & 0xffff; cpu.ss = ir.ss & 0xffff;
    cpu.ip = ir.eip; cpu.flags = ir.eflags >>> 0; cpu.cr0 = ir.cr0 >>> 0; cpu.cr3 = ir.cr3;
  } else {
    for (const k of ['ax', 'bx', 'cx', 'dx', 'sp', 'bp', 'si', 'di']) cpu[k] = ir[k];
    cpu.cs = ir.cs; cpu.ss = ir.ss; cpu.ds = ir.ds; cpu.es = ir.es;
    cpu.ip = ir.ip;
    cpu.flags = (ir.flags & 0x0fd7) | 2;
  }
  for (const [a, v] of init.ram) mem[a] = v;
  let err = null;
  try {
    for (let n = 0; n < 2000 && !cpu.halted; n++) cpu.step();
    if (!cpu.halted) err = 'did not reach HLT';
  } catch (e) {
    err = 'threw ' + (e.message || e);
  }
  if (!err) {
    const mask = { ...(fileMask || {}), ...(fin.mask || {}) };
    const want = { ...ir, ...fin.regs };
    const names = wide ? ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp', 'cs', 'ds', 'es', 'fs', 'gs', 'ss', 'eip', 'eflags']
      : ['ax', 'bx', 'cx', 'dx', 'cs', 'ss', 'ds', 'es', 'sp', 'bp', 'si', 'di', 'ip', 'flags'];
    const bad = [];
    for (const k of names) {
      const m = mask[k] !== undefined ? mask[k] : wide ? 0xffffffff : 0xffff;
      let have = k === 'eflags' ? cpu.flags : k === 'flags' ? cpu.flags & 0xffff : cpu[k];
      let exp = want[k];
      if (['cs', 'ds', 'es', 'fs', 'gs', 'ss'].includes(k)) { have &= 0xffff; exp &= 0xffff; }
      if (((have ^ exp) & m) >>> 0) bad.push(`${k} ${hex(have, wide ? 8 : 4)} want ${hex(exp, wide ? 8 : 4)}`);
    }
    const fmask = mask[wide ? 'eflags' : 'flags'];
    const fa = t.exception ? t.exception.flagAddress : -1;
    for (const [a, v] of fin.ram) {
      let have = mem[a], exp = v;
      if (fmask !== undefined && (a === fa || a === fa + 1)) {
        const m = a === fa ? fmask & 0xff : (fmask >> 8) & 0xff;
        have &= m; exp &= m;
      }
      if (have !== exp) { bad.push(`[${hex(a, 6)}] ${hex(have, 2)} want ${hex(exp, 2)}`); if (bad.length > 6) break; }
    }
    if (bad.length) err = bad.join(', ');
  }
  // clear what the test used
  for (const [a] of init.ram) mem[a] = 0;
  for (const [a] of fin.ram) mem[a] = 0;
  return err;
}

// --dump FILE n...: the tests as JSON (registers, flags, masks), for looking into failures
const dumpAt = args.indexOf('--dump');
if (dumpAt >= 0) {
  const suite = SUITES.find((s) => s.cpu === (cpus[0] || '286'));
  const { tests, fileMask } = parse(zlib.gunzipSync(fs.readFileSync(path.join(suite.dir, args[dumpAt + 1].toUpperCase() + '.MOO.gz'))));
  console.log('file mask', JSON.stringify(fileMask));
  for (const n of args.slice(dumpAt + 2)) {
    const t = tests[Number(n)];
    console.log(JSON.stringify({ n, name: t.name, bytes: t.bytes.map((b) => hex(b, 2)).join(' '), init: Object.fromEntries(Object.entries(t.initial.regs).map(([k, v]) => [k, hex(v)])), fin: Object.fromEntries(Object.entries(t.final.regs).map(([k, v]) => [k, hex(v)])), mask: t.final.mask, exc: t.exception }));
  }
  process.exit(0);
}

let failed = 0, any = false;
for (const s of SUITES) {
  if (cpus.length && !cpus.includes(s.cpu)) continue;
  const r = runSuite(s);
  if (r) { any = true; failed += r.fail; }
}
if (!any) console.log('No CPU suites downloaded: node tools/test/fetch-cpu-tests.mjs');
process.exit(0);

// The AdLib's Yamaha YM3812 (OPL2) for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// What is emulated:
// - 9 two-operator FM channels (FM or additive), with feedback on each channel's first operator.
// - Each operator's phase generator (F-number, block, multiple), the four waveforms (with the
//   waveform-select enable bit), the log-sin and exponential tables the chip uses to make its
//   output, total level, key scale level, and the envelope generator (attack, decay, sustain,
//   release, key scale rate, sustained or percussive envelopes).
// - Tremolo (3.7 Hz) and vibrato (6.1 Hz) with both depths.
// - Rhythm mode: bass drum, snare, tom-tom, top cymbal and hi-hat, with the noise generator.
// - The two timers and the status register, timed from the machine time given with each write
//   and read, as games use them to find the card.
// The chip runs at its own rate (49716 Hz) and is resampled to the output rate.
// Not emulated: CSM speech mode (the bit is stored but never keys the channels on).

export const OPL_RATE = 49716;

const ATTACK = 0;
const DECAY = 1;
const SUSTAIN = 2;
const RELEASE = 3;
const OFF = 4;

const SIGN = 0x8000;      // a wave table entry with this bit set is negative
const SILENT = 0x1000;    // a wave table entry this large makes no sound
const SCALE = 0.25 / 4096; // one channel at full volume is about 0.25
const EPS = 1e-9;          // seconds of slack when comparing timer times

// Frequency multiples, doubled so 0.5 is a whole number.
const MULT2 = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30];

// Key scale level by the top 4 bits of the F-number (the datasheet's table, in 0.375 dB steps
// at block 8).
const KSL_ROM = [0, 32, 40, 45, 48, 51, 53, 55, 56, 58, 59, 60, 61, 62, 63, 64];
// KSL register value -> right shift of the 6 dB/octave level (0 is handled as none).
const KSL_SHIFT = [0, 1, 2, 0];

// Envelope step patterns for the low 2 bits of a rate: 4, 5, 6 or 7 steps in 8.
const EG_PATTERN = new Uint8Array([
  0, 1, 0, 1, 0, 1, 0, 1,
  0, 1, 0, 1, 1, 1, 0, 1,
  0, 1, 1, 1, 0, 1, 1, 1,
  0, 1, 1, 1, 1, 1, 1, 1,
]);

// Register offset (low 5 bits of 20h-F5h) -> operator slot 0-17, or -1 for the holes.
const SLOT_OF = new Int8Array(32).fill(-1);
for (let off = 0; off < 32; off++) {
  const group = off >> 3;
  const n = off & 7;
  if (group < 3 && n < 6) SLOT_OF[off] = group * 6 + n;
}

// The tables, worked out from the documented formulas.
// LOGSIN: -log2(sin) of a quarter wave, in 1/256ths. EXP: 2^-x for the fraction, doubled.
const LOGSIN = new Uint16Array(256);
const EXP = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  LOGSIN[i] = Math.round(-Math.log2(Math.sin((i + 0.5) * Math.PI / 512)) * 256);
  EXP[i] = (Math.round((2 ** ((255 - i) / 256) - 1) * 1024) + 1024) * 2;
}

// The four waveforms over a 10-bit phase, as a log attenuation plus the sign bit.
const WAVES = new Uint16Array(4 * 1024);
for (let p = 0; p < 1024; p++) {
  const quarter = LOGSIN[p & 0x100 ? ~p & 0xFF : p & 0xFF];
  const neg = p & 0x200;
  WAVES[p] = quarter | (neg ? SIGN : 0);                 // 0: sine
  WAVES[1024 + p] = neg ? SILENT : quarter;              // 1: half sine
  WAVES[2048 + p] = quarter;                             // 2: absolute sine
  WAVES[3072 + p] = p & 0x100 ? SILENT : LOGSIN[p & 0xFF]; // 3: quarter sine pulses
}

// How much an envelope moves this sample at a given rate (0-63).
function egStep(rate, cnt) {
  if (rate === 0) return 0;
  const shift = rate >> 2;
  const row = (rate & 3) << 3;
  if (shift <= 12) {
    const sh = 12 - shift;
    if (cnt & ((1 << sh) - 1)) return 0;
    return EG_PATTERN[row + ((cnt >> sh) & 7)];
  }
  return EG_PATTERN[row + (cnt & 7)] << (shift - 12);
}

// One of the 18 operators.
class Operator {
  constructor(ch) {
    this.ch = ch;
    this.reset();
  }

  reset() {
    // Register fields.
    this.am = 0; this.vib = 0; this.egt = 0; this.ksr = 0; this.mult = 0;
    this.ksl = 0; this.tl = 0; this.ar = 0; this.dr = 0; this.sl = 0; this.rr = 0; this.ws = 0;
    // Worked out from the registers.
    this.waveBase = 0; this.base = 0; this.inc = 0; this.slEnv = 0;
    this.arRate = 0; this.drRate = 0; this.rrRate = 0;
    // Running state.
    this.phase = 0; this.ph = 0;
    this.env = 511; this.state = OFF; this.att8 = 511 << 3;
    this.keyBits = 0;
    this.o1 = 0; this.o2 = 0;
  }

  setRates(rks) {
    const k = this.ksr ? rks : rks >> 2;
    this.arRate = this.ar ? Math.min(63, this.ar * 4 + k) : 0;
    this.drRate = this.dr ? Math.min(63, this.dr * 4 + k) : 0;
    this.rrRate = this.rr ? Math.min(63, this.rr * 4 + k) : 0;
    this.slEnv = this.sl === 15 ? 496 : this.sl << 4;
  }

  // mask 1 = the channel's key, 2 = the rhythm key.
  setKey(mask, on) {
    const old = this.keyBits;
    const now = on ? old | mask : old & ~mask;
    this.keyBits = now;
    if (!old && now) this.keyOn();
    else if (old && !now) this.keyOff();
  }

  keyOn() {
    this.phase = 0;
    this.state = ATTACK;
    if (this.arRate >= 60) {
      this.env = 0;
      this.state = DECAY;
    }
  }

  keyOff() {
    if (this.state !== OFF) this.state = RELEASE;
  }

  // Moves the envelope and phase on one chip sample.
  tick(cnt, trem) {
    let env = this.env;
    switch (this.state) {
      case ATTACK:
        if (this.arRate >= 60) {
          env = 0;
        } else {
          const n = egStep(this.arRate, cnt);
          if (n) env += (~env * n) >> 3;
        }
        if (env <= 0) {
          env = 0;
          this.state = DECAY;
        }
        break;
      case DECAY:
        env += egStep(this.drRate, cnt);
        if (env >= this.slEnv) this.state = SUSTAIN;
        break;
      case SUSTAIN:
        if (!this.egt) env += egStep(this.rrRate, cnt);
        break;
      case RELEASE:
        env += egStep(this.rrRate, cnt);
        if (env >= 511) this.state = OFF;
        break;
    }
    if (env > 511) env = 511;
    this.env = env;
    let att = env + this.base + (this.am ? trem : 0);
    if (att > 511) att = 511;
    this.att8 = att << 3;
    this.ph = this.phase >> 11;
    this.phase = (this.phase + this.inc) & 0x1FFFFF;
  }

  // The output for this sample (about -4084..4084), with mod added to the phase.
  output(mod) {
    const v = WAVES[this.waveBase + ((this.ph + mod) & 1023)];
    const a = (v & 0x7FFF) + this.att8;
    if (a >= 0xD00) return 0;
    const o = EXP[a & 255] >> (a >> 8);
    return v & SIGN ? -o : o;
  }
}

// One of the 9 channels: two operators.
class Channel {
  constructor(m, c) {
    this.m = m;
    this.c = c;
    this.reset();
  }

  reset() {
    this.fnum = 0; this.block = 0; this.key = 0; this.fb = 0; this.cnt = 0;
  }

  // Runs the modulator (with feedback) and returns the modulator's output.
  modulator() {
    const m = this.m;
    const fbMod = this.fb ? (m.o1 + m.o2) >> (9 - this.fb) : 0;
    const mo = m.output(fbMod);
    m.o2 = m.o1;
    m.o1 = mo;
    return mo;
  }

  output() {
    const mo = this.modulator();
    if (this.cnt) return mo + this.c.output(0);
    return this.c.output(mo);
  }
}

// A timer: counts up from its preset every tick seconds and overflows after 255.
class Timer {
  constructor(tick) {
    this.tick = tick;
    this.reset();
  }

  reset() {
    this.preset = 0; this.on = 0; this.mask = 0; this.flag = 0; this.next = 0;
  }

  period() {
    return (256 - this.preset) * this.tick;
  }

  // Catches up to machine time now.
  update(now) {
    if (!this.on || now + EPS < this.next) return;
    const p = this.period();
    this.next += (Math.floor((now + EPS - this.next) / p) + 1) * p;
    if (!this.mask) this.flag = 1;
  }

  start(now) {
    if (this.on) return;
    this.on = 1;
    this.next = now + this.period();
  }
}

export class Opl2 {
  constructor({ sampleRate = 48000 } = {}) {
    this.regs = new Uint8Array(256);
    this.ops = [];
    for (let s = 0; s < 18; s++) this.ops.push(new Operator(((s / 6) | 0) * 3 + (s % 6) % 3));
    this.chans = [];
    for (let c = 0; c < 9; c++) {
      const s = ((c / 3) | 0) * 6 + c % 3;
      this.chans.push(new Channel(this.ops[s], this.ops[s + 3]));
    }
    this.timer1 = new Timer(80e-6);
    this.timer2 = new Timer(320e-6);
    this.setSampleRate(sampleRate);
    this.reset();
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.step = OPL_RATE / rate;
  }

  reset() {
    this.regs.fill(0);
    this.addr = 0;
    this.wse = 0; this.csm = 0; this.noteSel = 0;
    this.amDepth = 0; this.vibDepth = 0; this.rhythm = 0;
    this.counter = 0; this.tremPos = 0; this.trem = 0; this.vibPos = 0;
    this.noise = 1;
    this.lastNow = 0;
    this.pos = 0; this.prev = 0; this.cur = 0;
    for (const op of this.ops) op.reset();
    for (const ch of this.chans) ch.reset();
    this.timer1.reset();
    this.timer2.reset();
    this.updateAll();
  }

  writeAddress(v) {
    this.addr = v & 0xFF;
  }

  writeData(v, now) {
    v &= 0xFF;
    const r = this.addr;
    this.regs[r] = v;
    this.updateTimers(now);
    if (r < 0x20) this.writeGlobal(r, v, this.lastNow);
    else if (r < 0xA0 || r >= 0xE0) this.writeSlot(r, v);
    else if (r === 0xBD) this.writeRhythm(v);
    else if (r >= 0xA0 && r <= 0xA8) this.writeFreq(r - 0xA0, v, -1);
    else if (r >= 0xB0 && r <= 0xB8) this.writeFreq(r - 0xB0, -1, v);
    else if (r >= 0xC0 && r <= 0xC8) {
      const ch = this.chans[r - 0xC0];
      ch.fb = (v >> 1) & 7;
      ch.cnt = v & 1;
    }
  }

  readStatus(now) {
    this.updateTimers(now);
    const f1 = this.timer1.flag;
    const f2 = this.timer2.flag;
    return (f1 | f2 ? 0x80 : 0) | (f1 << 6) | (f2 << 5);
  }

  updateTimers(now) {
    if (now === undefined || now < this.lastNow) now = this.lastNow;
    this.lastNow = now;
    this.timer1.update(now);
    this.timer2.update(now);
  }

  writeGlobal(r, v, now) {
    switch (r) {
      case 0x01:
        this.wse = (v >> 5) & 1;
        this.updateAll();
        break;
      case 0x02:
        this.timer1.preset = v;
        break;
      case 0x03:
        this.timer2.preset = v;
        break;
      case 0x04:
        if (v & 0x80) {
          this.timer1.flag = 0;
          this.timer2.flag = 0;
          break;
        }
        this.timer1.mask = (v >> 6) & 1;
        this.timer2.mask = (v >> 5) & 1;
        if (v & 1) this.timer1.start(now); else this.timer1.on = 0;
        if (v & 2) this.timer2.start(now); else this.timer2.on = 0;
        break;
      case 0x08:
        this.csm = (v >> 7) & 1;
        this.noteSel = (v >> 6) & 1;
        this.updateAll();
        break;
    }
  }

  writeSlot(r, v) {
    const s = SLOT_OF[r & 0x1F];
    if (s < 0) return;
    const op = this.ops[s];
    switch (r & 0xE0) {
      case 0x20:
        op.am = (v >> 7) & 1;
        op.vib = (v >> 6) & 1;
        op.egt = (v >> 5) & 1;
        op.ksr = (v >> 4) & 1;
        op.mult = v & 15;
        break;
      case 0x40:
        op.ksl = v >> 6;
        op.tl = v & 63;
        break;
      case 0x60:
        op.ar = v >> 4;
        op.dr = v & 15;
        break;
      case 0x80:
        op.sl = v >> 4;
        op.rr = v & 15;
        break;
      case 0xE0:
        op.ws = v & 3;
        break;
    }
    this.updateOp(op);
  }

  // lo or hi is -1 when not written.
  writeFreq(c, lo, hi) {
    const ch = this.chans[c];
    if (lo >= 0) ch.fnum = (ch.fnum & 0x300) | lo;
    if (hi >= 0) {
      ch.fnum = (ch.fnum & 0xFF) | ((hi & 3) << 8);
      ch.block = (hi >> 2) & 7;
    }
    this.updateOp(ch.m);
    this.updateOp(ch.c);
    if (hi >= 0) {
      ch.key = (hi >> 5) & 1;
      ch.m.setKey(1, ch.key);
      ch.c.setKey(1, ch.key);
    }
  }

  writeRhythm(v) {
    this.amDepth = (v >> 7) & 1;
    const vib = (v >> 6) & 1;
    if (vib !== this.vibDepth) {
      this.vibDepth = vib;
      this.updateAll();
    }
    this.rhythm = (v >> 5) & 1;
    const k = this.rhythm ? v : 0;
    const o = this.ops;
    o[12].setKey(2, k & 0x10); // bass drum
    o[15].setKey(2, k & 0x10);
    o[16].setKey(2, k & 0x08); // snare
    o[14].setKey(2, k & 0x04); // tom-tom
    o[17].setKey(2, k & 0x02); // top cymbal
    o[13].setKey(2, k & 0x01); // hi-hat
  }

  updateAll() {
    for (const op of this.ops) this.updateOp(op);
  }

  // Works out an operator's phase step, levels and rates from its registers and channel.
  updateOp(op) {
    const ch = this.chans[op.ch];
    op.inc = this.phaseInc(op, ch);
    let ksl = 0;
    if (op.ksl) {
      ksl = (KSL_ROM[ch.fnum >> 6] << 2) - ((8 - ch.block) << 5);
      ksl = ksl > 0 ? ksl >> KSL_SHIFT[op.ksl] : 0;
    }
    op.base = (op.tl << 2) + ksl;
    const rks = (ch.block << 1) | ((ch.fnum >> (this.noteSel ? 8 : 9)) & 1);
    op.setRates(rks);
    op.waveBase = (this.wse ? op.ws : 0) << 10;
  }

  // The phase step per chip sample, in 1/2^21ths of a cycle, with vibrato.
  phaseInc(op, ch) {
    let f = ch.fnum;
    if (op.vib) {
      const d = f >> (this.vibDepth ? 7 : 8);
      const p = this.vibPos;
      const dv = (p & 3) === 2 ? d : (p & 1) ? d >> 1 : 0;
      f += p >= 4 ? -dv : dv;
    }
    return (f << ch.block) * MULT2[op.mult];
  }

  // One sample at the chip's rate.
  clock() {
    const cnt = this.counter = (this.counter + 1) & 0xFFFFFFF;
    if ((cnt & 63) === 0) {
      const t = this.tremPos = this.tremPos >= 209 ? 0 : this.tremPos + 1;
      this.trem = (t < 105 ? t : 209 - t) >> (this.amDepth ? 2 : 4);
    }
    if ((cnt & 1023) === 0) {
      this.vibPos = (this.vibPos + 1) & 7;
      for (const op of this.ops) if (op.vib) op.inc = this.phaseInc(op, this.chans[op.ch]);
    }
    const n = this.noise;
    this.noise = (n >> 1) | (((n >> 14) ^ n) & 1) << 22;

    const ops = this.ops;
    const trem = this.trem;
    for (let i = 0; i < 18; i++) ops[i].tick(cnt, trem);

    const chans = this.chans;
    let sum = 0;
    if (this.rhythm) {
      for (let c = 0; c < 6; c++) sum += chans[c].output();
      sum += this.rhythmOutput();
    } else {
      for (let c = 0; c < 9; c++) sum += chans[c].output();
    }
    return sum * SCALE;
  }

  // Channels 6-8 in rhythm mode.
  rhythmOutput() {
    const bd = this.chans[6];
    const mo = bd.modulator();
    let sum = bd.cnt ? bd.c.output(0) : bd.c.output(mo);

    const o = this.ops;
    const hh = o[13];
    const sd = o[16];
    const tom = o[14];
    const tc = o[17];
    const p13 = hh.ph;
    const p17 = tc.ph;
    const noise = this.noise & 1;
    // The cymbal and hi-hat share a phase made from bits of operators 13 and 17.
    const x = (((p13 >> 2) ^ (p13 >> 7)) | ((p13 >> 3) ^ (p17 >> 5)) | ((p17 >> 3) ^ (p17 >> 5))) & 1;
    hh.ph = (x << 9) | ((x ^ noise) ? 0xD0 : 0x34);
    sum += hh.output(0);
    const b8 = (p13 >> 8) & 1;
    sd.ph = (b8 << 9) | ((b8 ^ noise) << 8);
    sum += sd.output(0);
    sum += tom.output(0);
    tc.ph = (x << 9) | 0x80;
    sum += tc.output(0);
    return sum * 2;
  }

  // Adds count samples at sampleRate into out from start.
  render(out, start, count) {
    const step = this.step;
    let pos = this.pos;
    let a = this.prev;
    let b = this.cur;
    const end = start + count;
    for (let i = start; i < end; i++) {
      pos += step;
      while (pos >= 1) {
        pos -= 1;
        a = b;
        b = this.clock();
      }
      out[i] += a + (b - a) * pos;
    }
    this.pos = pos;
    this.prev = a;
    this.cur = b;
  }

  saveState() {
    const opFields = (o) => {
      const s = {};
      for (const k of Object.keys(o)) s[k] = o[k];
      return s;
    };
    return {
      regs: this.regs.slice(),
      addr: this.addr, wse: this.wse, csm: this.csm, noteSel: this.noteSel,
      amDepth: this.amDepth, vibDepth: this.vibDepth, rhythm: this.rhythm,
      counter: this.counter, tremPos: this.tremPos, trem: this.trem, vibPos: this.vibPos,
      noise: this.noise, lastNow: this.lastNow,
      pos: this.pos, prev: this.prev, cur: this.cur,
      ops: this.ops.map(opFields),
      chans: this.chans.map((c) => ({ fnum: c.fnum, block: c.block, key: c.key, fb: c.fb, cnt: c.cnt })),
      timer1: opFields(this.timer1),
      timer2: opFields(this.timer2),
    };
  }

  loadState(s) {
    this.regs.set(s.regs);
    for (const k of ['addr', 'wse', 'csm', 'noteSel', 'amDepth', 'vibDepth', 'rhythm', 'counter',
      'tremPos', 'trem', 'vibPos', 'noise', 'lastNow', 'pos', 'prev', 'cur']) this[k] = s[k];
    s.ops.forEach((o, i) => Object.assign(this.ops[i], o));
    s.chans.forEach((c, i) => Object.assign(this.chans[i], c));
    Object.assign(this.timer1, s.timer1);
    Object.assign(this.timer2, s.timer2);
  }
}

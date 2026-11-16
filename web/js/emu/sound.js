// The PC's sound for PCEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// The PC speaker, the AdLib card and the Sound Blaster's DAC, mixed into one stream of
// samples (stereo, left and right interleaved, as GBEmu's and ZXEmu's sound give them).
//
// The speaker is on when port 61h bit 1 is set; its level is then timer channel 2's output
// (when bit 0 lets the channel run) or simply high (when it doesn't, so a program can play
// samples by flipping bit 1 itself). Each output sample is the speaker's average level over
// its time, worked out exactly for the square wave of mode 3, which keeps high notes clean,
// then passed through a high-pass filter as the real speaker's cone would.
//
// The Sound Blaster (blaster.js) plays its bytes as the output is made: each output sample
// is the DAC's level averaged over the sample's time, so the bytes it took from memory are
// the ones there at their own moments, not later.
//
// The sound is worked out when it is needed: before each change to the speaker, the AdLib or
// the Sound Blaster, at the end of each of the Sound Blaster's blocks, and at the end of each
// frame, everything is run up to the machine's time.

import { Opl2 } from './opl2.js';
import { PIT_HZ } from './devices.js';

export class Sound {
  constructor(m, { sampleRate = 48000, adlib = true } = {}) {
    this.m = m;
    this.sampleRate = sampleRate;
    this.opl = adlib ? new Opl2({ sampleRate }) : null;
    this.buf = new Float32Array(8192);
    this.count = 0; // samples waiting in buf (mono)
    this.enabled = true;
    this.trim = 1;
    this.speakerVolume = 0.2;
    this.sbVolume = 0.5;
    this.sb = null; // the Sound Blaster, when the machine has one (pc.js sets it)
    this.reset();
  }

  reset() {
    this.last = this.m.time; // the time sound has been made up to (seconds)
    this.frac = 0;
    this.count = 0;
    this.hp = 0; // the high-pass filter's memory
    this.hpIn = 0;
    if (this.opl) this.opl.reset();
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    if (this.opl) this.opl.setSampleRate(rate);
  }

  setRateTrim(k) { this.trim = k; }

  // the speaker's level (0 to 1) averaged over the time from a to b (seconds)
  speakerLevel(a, b) {
    const m = this.m;
    if (!(m.port61 & 2)) return 0;
    const c = m.pit.ch[2];
    if (!(m.port61 & 1) || !c.active) return 1;
    if (c.mode !== 3 && c.mode !== 2) return c.out((a + b) / 2 * PIT_HZ) ? 1 : 0;
    const n = c.reload;
    if (c.mode === 2) return 1 - 1 / n;
    const period = n / PIT_HZ, high = Math.ceil(n / 2) / PIT_HZ, s = c.start / PIT_HZ;
    const H = (t) => {
      const u = Math.max(0, t - s);
      const k = Math.floor(u / period);
      return k * high + Math.min(u - k * period, high);
    };
    return (H(b) - H(a)) / (b - a);
  }

  // makes the sound up to now
  update() {
    const now = this.m.time;
    const rate = this.sampleRate * this.trim;
    const want = (now - this.last) * rate + this.frac;
    let n = Math.floor(want);
    const sb = this.sb;
    if (n <= 0) {
      if (sb) sb.advance(this.m.cpu.cycles);
      return;
    }
    this.frac = want - n;
    if (this.count + n > this.buf.length) {
      if (n > 48000) { n = 48000; this.count = 0; } // a long stall: forget it
      const b = new Float32Array(Math.max(this.buf.length * 2, this.count + n));
      b.set(this.buf.subarray(0, this.count));
      this.buf = b;
    }
    const start = this.count, buf = this.buf, step = (now - this.last) / n, vol = this.speakerVolume;
    let t = this.last, hp = this.hp, hpIn = this.hpIn;
    const quiet = !(this.m.port61 & 2) && Math.abs(hp) < 1e-4;
    for (let i = 0; i < n; i++) {
      let x = 0;
      if (!quiet) x = this.speakerLevel(t, t + step) * vol;
      // high-pass (about 20 Hz): the cone comes back to rest
      hp = 0.997 * (hp + x - hpIn);
      hpIn = x;
      buf[start + i] = hp;
      t += step;
    }
    this.hp = hp;
    this.hpIn = hpIn;
    if (sb) this.mixBlaster(sb, start, n, this.last * this.m.hz, step * this.m.hz);
    if (this.opl) this.opl.render(buf, start, n);
    this.count += n;
    this.last = now;
  }

  // the Sound Blaster's DAC into buf[start .. start + n), the output samples from cycle c0,
  // dc cycles apart: each one the level averaged over its time (the bytes played as it goes)
  mixBlaster(sb, start, n, c0, dc) {
    const buf = this.buf, k = this.sbVolume / dc;
    if (sb.next === Infinity && (sb.level === 0 || !sb.speaker)) {
      sb.advance(this.m.cpu.cycles);
      return;
    }
    let a = c0;
    for (let i = 0; i < n; i++) {
      const b = c0 + (i + 1) * dc;
      let acc = 0;
      while (sb.next <= b) {
        acc += sb.level * (sb.next - a);
        a = sb.next;
        sb.step();
      }
      acc += sb.level * (b - a);
      a = b;
      if (sb.speaker) buf[start + i] += acc * k;
    }
    sb.advance(this.m.cpu.cycles);
  }

  // the AdLib's ports
  oplStatus() { return this.opl ? this.opl.readStatus(this.m.time) : 0xff; }
  oplAddress(v) { if (this.opl) this.opl.writeAddress(v); }
  oplData(v) {
    if (!this.opl) return;
    this.update();
    this.opl.writeData(v, this.m.time);
  }

  // the sound since the last take: Float32Array, stereo, interleaved
  take() {
    this.update();
    const n = this.count, out = new Float32Array(n * 2), b = this.buf;
    for (let i = 0; i < n; i++) {
      let v = b[i];
      if (v > 1) v = 1; else if (v < -1) v = -1;
      out[i * 2] = v;
      out[i * 2 + 1] = v;
    }
    this.count = 0;
    if (!this.enabled) return new Float32Array(0);
    return out;
  }

  saveState() {
    return { last: this.last, frac: this.frac, hp: this.hp, hpIn: this.hpIn, opl: this.opl ? this.opl.saveState() : null, sb: this.sb ? this.sb.saveState() : null };
  }

  loadState(s) {
    this.last = s.last; this.frac = s.frac; this.hp = s.hp; this.hpIn = s.hpIn;
    this.count = 0;
    if (this.opl && s.opl) this.opl.loadState(s.opl);
    if (this.sb && s.sb) this.sb.loadState(s.sb);
  }
}
